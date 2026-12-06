import unittest
from unittest.mock import Mock
from uuid import uuid4
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic import ValidationError
from app.expenses import ExpenseInput, ExpenseFilters, router
from app.movement_categories import category_rows

class FilterValidation(unittest.TestCase):
    def test_category_contract(self):
        payload=dict(id=uuid4(),fecha='2026-11-10',descripcion='Cerveza',moneda='ARS',importe='2.50')
        self.assertIsNone(ExpenseInput(**payload).categoria)
        self.assertEqual(ExpenseInput(**payload,categoria='alimentos').categoria,'alimentos')
        for value in ['inventada','',2,{},'sin_categoria']:
            with self.subTest(value=value),self.assertRaises(ValidationError):
                ExpenseInput(**payload,categoria=value)

    def test_search_validation(self):
        self.assertEqual(ExpenseFilters(texto='  10%  ').texto,'10%')
        for value in ['x'*161,'linea\nsiguiente','\x7f']:
            with self.assertRaises(ValidationError): ExpenseFilters(texto=value)

    def test_bad_query_rejected_before_database(self):
        app=FastAPI();app.include_router(router);client=TestClient(app)
        path=f'/spaces/{uuid4()}/accounts/{uuid4()}/expenses'
        for query in [{'desde':'2026-02-30'},{'moneda':'XXX'},{'categoria':'invalida'},{'texto':'\n'},{'texto':'x'*161}]:
            with self.subTest(query=query):self.assertEqual(client.get(path,params=query).status_code,422)


class ExpenseCatalogDefaults(unittest.TestCase):
    def test_daily_expense_categories_have_stable_ids_and_valid_expense_keys(self):
        session = Mock()
        session.execute.return_value.mappings.return_value = []
        first, second = [category_rows(session, uuid4()) for _ in range(2)]
        self.assertEqual(first, second)
        expense_categories = {row['nombre']: row for (kind, _), row in first.items() if kind == 'gasto'}
        for name in ('Carne', 'Verduras', 'Bebidas', 'Nafta', 'Agua', 'Salidas'):
            with self.subTest(name=name):
                category = expense_categories[name]
                self.assertTrue(category['activa'])
                self.assertRegex(category['color'], r'^#[0-9a-f]{6}$')
                expense = ExpenseInput(
                    id=uuid4(), fecha='2026-12-04', descripcion=name, moneda='ARS',
                    importe='10.50', categoria=category['id'],
                )
                self.assertEqual(expense.categoria, category['id'])

    def test_income_and_expense_defaults_have_colors_and_keep_space_overrides(self):
        session = Mock()
        space = uuid4()
        session.execute.return_value.mappings.return_value = []
        rows = category_rows(session, space)
        for row in rows.values():
            self.assertRegex(row['color'], r'^#[0-9a-f]{6}$')
        override = {**rows['ingreso', 'sueldo'], 'color': '#112233', 'nombre': 'Trabajo'}
        session.execute.return_value.mappings.return_value = [override]
        self.assertEqual(category_rows(session, space)['ingreso', 'sueldo'], override)

    def test_keeps_existing_equivalent_and_respects_catalog_overrides(self):
        session = Mock()
        space = uuid4()
        session.execute.return_value.mappings.return_value = []
        default = next(row for row in category_rows(session, space).values() if row['nombre'] == 'Nafta')
        custom = {'id': str(uuid4()), 'tipo': 'gasto', 'nombre': ' B E B I D A S ', 'activa': False, 'color': None}
        renamed = {**default, 'nombre': 'Combustible', 'activa': False}
        session.execute.return_value.mappings.return_value = [custom, renamed]
        rows = category_rows(session, space)
        self.assertEqual(rows['gasto', custom['id']], custom)
        self.assertEqual(rows['gasto', renamed['id']], renamed)
        self.assertFalse(any(row['nombre'] in ('Bebidas', 'Nafta') for row in rows.values()))
