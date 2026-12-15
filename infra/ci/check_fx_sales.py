"""Prueba el saldo, la referencia histórica y los reintentos en la base desechable."""
from datetime import timedelta
from decimal import Decimal
from uuid import UUID, uuid4

from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.db.connection import create_migration_engine, create_runtime_engine
from app.db.unit_of_work import runtime_transaction
from app.expenses import ExpenseInput, create_expense, list_expenses
from app.incomes import IncomeInput, account_balance, create_income, list_incomes
from app.movements import list_movements, parse_cursor, void_movement
from app.payment_quote import PaymentQuote, resolve_payment_quote
from app.usd_holdings import usd_holding
from app.usd_reference import ManualRate, read_rate, save_rate
from app.usd_offers import AcceptOffer, OfferInput, accept_offer, save_offer
from app.usd_sales import SaleInput, list_sales, local_today, sale_analysis, save_sale


def check_fx_sales(runtime_url, migration_url):
    runtime = create_runtime_engine(runtime_url)
    migrator = create_migration_engine(migration_url)
    owner, origin, destination = (uuid4() for _ in range(3))
    day = local_today()
    try:
        with runtime_transaction(runtime, usuario_id=owner) as s:
            s.execute(text('SELECT public.crear_espacio_personal()'))
        with runtime_transaction(runtime, usuario_id=owner, espacio_id=owner) as s:
            s.execute(text("""INSERT INTO public.cuentas(id,espacio_id,nombre,tipo,moneda,saldo_inicial)
                VALUES (:a,:s,'USD','efectivo','USD',100),(:b,:s,'ARS','efectivo','ARS',0)"""),
                {'a': origin, 'b': destination, 's': owner})
            save_rate(s, owner, owner, ManualRate(fecha=day.isoformat(), tasa='1600'), day)
            sale = SaleInput(id=uuid4(), origen_id=origin, destino_id=destination,
                             fecha=day.isoformat(), contraparte='Comprador', usd='25.00', ars='42500.10')
            first = save_sale(s, owner, owner, sale)
            assert first['tasa'] == '1700.0040' and first['referencia'] == '1600.0000'
            assert first['diferencia_pct'] == '6.25'
            save_rate(s, owner, owner, ManualRate(fecha=day.isoformat(), tasa='1750'), day)
            assert save_sale(s, owner, owner, sale) == first
            assert list_sales(s, owner, owner, 0)['items'] == [first]
            totals = {row['moneda']: row for row in account_balance(s, owner, owner)['totales']}
            assert totals['USD']['saldo'] == '75.00' and totals['USD']['gastos'] == '0.00'
            assert totals['ARS']['saldo'] == '42500.10' and totals['ARS']['ingresos'] == '0.00'
        with runtime_transaction(runtime, usuario_id=owner, espacio_id=owner) as s:
            bank_ars = uuid4()
            s.execute(text("""INSERT INTO public.cuentas(id,espacio_id,nombre,tipo,moneda,saldo_inicial)
                VALUES (:a,:s,'Banco solo ARS','banco','ARS',0)"""), {'a': bank_ars, 's': owner})
            wrong = sale.model_copy(update={'id': uuid4(), 'origen_id': bank_ars})
            try:
                save_sale(s, owner, owner, wrong)
            except HTTPException as error:
                assert error.status_code == 422
            else:
                raise AssertionError('La venta aceptó cuentas con monedas incompatibles')
        with runtime_transaction(runtime, usuario_id=owner, espacio_id=owner) as s:
            round_id = uuid4()
            low = OfferInput(id=uuid4(), ronda=round_id, tasa='1700', contraparte='Ana')
            high = OfferInput(id=uuid4(), ronda=round_id, tasa='1800', contraparte='Luis')
            assert save_offer(s, owner, owner, low)['oferta']['referencia'] == '1750.0000'
            save_offer(s, owner, owner, high)
            acceptance = AcceptOffer(oferta_id=low.id, origen_id=origin, destino_id=destination,
                                     usd='5.00', fecha=day.isoformat())
            try:
                accept_offer(s, owner, owner, acceptance)
            except HTTPException as error:
                assert error.status_code == 409
            else:
                raise AssertionError('La aceptación omitió el aviso de la mejor oferta')
            accepted = acceptance.model_copy(update={'confirmar_mejor': True})
            result = accept_offer(s, owner, owner, accepted)
            assert result['venta']['ars'] == '8500.00'
            accepted_sale_id = UUID(result['venta']['id'])
            assert accept_offer(s, owner, owner, accepted) == result
            states = dict(s.execute(text('SELECT id,estado FROM public.ofertas_usd WHERE ronda=:r'),
                                    {'r': round_id}).tuples().all())
            assert states == {low.id: 'aceptada', high.id: 'rechazada'}
            report = sale_analysis(s, owner, owner)
            assert report['rondas'][0]['diferencia_ars'] == '500.00'
            assert report['rondas'][0]['mejor_contraparte'] == 'Luis'
            ranks = {row['contraparte']: row for row in report['contrapartes']}
            assert ranks['Luis']['operaciones'] == 0 and ranks['Luis']['diferencia'] is None
            assert ranks['Ana']['operaciones'] == 1 and ranks['Ana']['comparadas'] == 1
        with runtime_transaction(runtime, usuario_id=owner, espacio_id=owner) as s:
            unusual = sale.model_copy(update={'id': uuid4(), 'ars': sale.ars * 2})
            try:
                save_sale(s, owner, owner, unusual)
            except HTTPException as error:
                assert error.status_code == 409 and error.detail == {
                    'codigo': 'cotizacion_atipica', 'tasa_referencia': '1750.0000',
                }
            else:
                raise AssertionError('Venta atípica aceptada sin confirmar')
            assert save_sale(s, owner, owner, unusual.model_copy(update={'confirmar_atipico': True}))['usd'] == '25.00'
        with runtime_transaction(runtime, usuario_id=owner, espacio_id=owner) as s:
            purchased, receiving = uuid4(), uuid4()
            s.execute(text("""INSERT INTO public.cuentas(id,espacio_id,nombre,tipo,moneda,saldo_inicial)
                VALUES (:a,:s,'Compras USD','efectivo','USD',0),(:b,:s,'Destino USD','efectivo','USD',0)"""),
                {'a': purchased, 'b': receiving, 's': owner})
            buy = SaleInput(id=uuid4(), origen_id=destination, destino_id=purchased, tipo='compra',
                            fecha=day.isoformat(), contraparte='Compra prueba', usd='100.00', ars='160000.00')
            saved = save_sale(s, owner, owner, buy)
            assert saved['tipo'] == 'compra' and save_sale(s, owner, owner, buy) == saved
            assert usd_holding(s, owner, purchased)['costo_promedio'] == '1600.0000'
            save_sale(s, owner, owner, buy.model_copy(update={'id': uuid4(), 'usd': buy.usd / 2, 'ars': buy.ars * 9 / 16}))
            holding = usd_holding(s, owner, purchased)
            assert holding == {
                'usd': '150.00', 'costo_promedio': '1666.6667', 'valor_ars': '262500.00',
                'resultado_ars': '12500.00', 'resultado_pct': '5.00', 'fecha_referencia': day.isoformat(),
            }
            sell = sale.model_copy(update={'id': uuid4(), 'origen_id': purchased})
            save_sale(s, owner, owner, sell)
            usd = account_balance(s, owner, owner, purchased)['totales'][1]
            assert usd['saldo'] == '125.00' and usd['transferencias_entrada'] == '150.00'
            assert account_balance(s, owner, owner, destination)['totales'][0]['transferencias_salida'] == '250000.00'
            s.execute(text("""INSERT INTO public.transferencias
                (id,espacio_id,usuario_id,origen_id,destino_id,fecha,descripcion,moneda,importe)
                VALUES (:id,:s,:s,:a,:b,:day,'Mover USD','USD',25)"""),
                {'id': uuid4(), 's': owner, 'a': purchased, 'b': receiving, 'day': day})
            assert usd_holding(s, owner, purchased)['usd'] == '100.00'
            assert usd_holding(s, owner, receiving)['costo_promedio'] == '1666.6667'
            assert usd_holding(s, owner, origin)['resultado_ars'] is None
            filters = {'desde': day, 'hasta': day, 'tipo': 'cambio', 'moneda': None,
                       'cuenta': purchased, 'texto': ''}
            exchange = list_movements(s, owner, owner, filters, None)
            assert len(exchange['items']) == 3
            by_id = {row['id']: row for row in exchange['items']}
            assert (by_id[str(buy.id)]['moneda'], by_id[str(buy.id)]['importe'],
                    by_id[str(buy.id)]['moneda_destino'], by_id[str(buy.id)]['importe_destino']) == (
                        'ARS', '160000.00', 'USD', '100.00')
            assert exchange['totales'] == [{
                'moneda': 'USD', 'ingresos': '0.00', 'gastos': '0.00', 'transferencias': '0.00',
                'cambio_entrada': '150.00', 'cambio_salida': '25.00', 'variacion_cuenta': '125.00',
            }]
            pesos = filters | {'cuenta': destination, 'moneda': 'ARS', 'texto': 'compra prueba'}
            result = list_movements(s, owner, owner, pesos, None)
            assert len(result['items']) == 2 and result['totales'][0]['variacion_cuenta'] == '-250000.00'
            assert list_movements(s, owner, owner, pesos | {'moneda': 'USD'}, None)['items'] == []
            assert list_movements(s, owner, owner, filters | {'anulados': True}, None)['items'] == []
            assert parse_cursor(f'{day.isoformat()}/cambio/{buy.id}') == (day, 'cambio', buy.id)
            print('OK: cambios en historial, filtros por cuenta y moneda y variación de saldo.', flush=True)
            assert 'Compra prueba' not in {row['contraparte'] for row in sale_analysis(s, owner, owner)['contrapartes']}
            source = PaymentQuote(fuente='ultima_venta')
            assert resolve_payment_quote(s, owner, day, 'USD', source)['tasa_pago'] == Decimal('1700.0040')
            for operation in (buy, sell):
                expected = {'id': str(operation.id), 'anulado': True}
                assert void_movement(s, owner, owner, 'cambio', operation.id) == expected
                assert void_movement(s, owner, owner, 'cambio', operation.id) == expected
                try:
                    save_sale(s, owner, owner, operation)
                except HTTPException as error:
                    assert error.status_code == 409
                else:
                    raise AssertionError('Un reintento volvió a registrar el cambio anulado')
            remaining = account_balance(s, owner, owner, purchased)['totales'][1]
            assert remaining['saldo'] == '25.00' and remaining['transferencias_entrada'] == '50.00'
            assert account_balance(s, owner, owner, destination)['totales'][0]['transferencias_salida'] == '90000.00'
            assert usd_holding(s, owner, purchased)['costo_promedio'] == '1800.0000'
            assert resolve_payment_quote(s, owner, day, 'USD', source)['tasa_pago'] == Decimal('3400.0080')
            audit = list_movements(s, owner, owner, filters | {'anulados': True}, None)
            assert {row['id'] for row in audit['items']} == {str(buy.id), str(sell.id)}
            assert all(row['anulado'] for row in audit['items']) and audit['totales'] == []
            assert {row['id'] for row in list_sales(s, owner, owner, 0)['items'] if row.get('anulado')} == {
                str(buy.id), str(sell.id),
            }
            void_movement(s, owner, owner, 'cambio', accepted_sale_id)
            revised = sale_analysis(s, owner, owner)
            assert revised['rondas'] == []
            assert next(row for row in revised['contrapartes'] if row['contraparte'] == 'Ana')['operaciones'] == 0
            assert s.execute(text('SELECT estado FROM public.ofertas_usd WHERE venta_id=:id'),
                             {'id': accepted_sale_id}).scalar_one() == 'aceptada'
            print('OK: anulaciones, reintentos, dos saldos, costo promedio y referencias vigentes.', flush=True)
        with runtime_transaction(runtime, usuario_id=owner, espacio_id=owner) as s:
            cash, bank = uuid4(), uuid4()
            s.execute(text("""INSERT INTO public.cuentas(id,espacio_id,nombre,tipo,moneda,saldo_inicial)
                VALUES (:cash,:s,'Caja','efectivo','ARS',4000000),(:bank,:s,'Banco','banco','ARS',0)"""),
                {'cash': cash, 'bank': bank, 's': owner})
            buy_cash = SaleInput(id=uuid4(), origen_id=cash, destino_id=cash, tipo='compra',
                                 fecha=day.isoformat(), contraparte='Cambio efectivo', usd='2000', ars='3400000')
            sell_cash = SaleInput(id=uuid4(), origen_id=cash, destino_id=cash,
                                  fecha=day.isoformat(), contraparte='Cambio efectivo', usd='2000', ars='3500000')

            def cash_balances():
                return {row['moneda']: row['saldo'] for row in account_balance(s, owner, owner, cash)['totales']}

            assert save_sale(s, owner, owner, buy_cash)['tipo'] == 'compra'
            assert cash_balances() == {'ARS': '600000.00', 'USD': '2000.00', 'EUR': '0.00'}
            sale_cash = save_sale(s, owner, owner, sell_cash)
            assert sale_cash['origen_id'] == sale_cash['destino_id'] == str(cash)
            assert save_sale(s, owner, owner, sell_cash) == sale_cash
            assert cash_balances() == {'ARS': '4100000.00', 'USD': '0.00', 'EUR': '0.00'}
            expected_sale = {'tasa': sale_cash['tasa'], 'fecha': day.isoformat()}
            assert read_rate(s, owner, owner, day, include_last_sale=True)['ultima_venta'] == expected_sale
            next_day = day + timedelta(days=1)
            assert set(read_rate(s, owner, owner, next_day)) == {'cotizacion'}
            assert read_rate(s, owner, owner, next_day, include_last_sale=True)['ultima_venta'] == expected_sale
            previous = ManualRate(fecha=(day - timedelta(days=1)).isoformat(), tasa='1600')
            assert set(save_rate(s, owner, owner, previous, next_day)) == {'cotizacion'}
            assert save_rate(s, owner, owner, previous, next_day, include_last_sale=True)['ultima_venta'] == expected_sale
            same_account = list_movements(s, owner, owner, filters | {'cuenta': cash}, None)
            assert {row['id'] for row in same_account['items']} == {str(buy_cash.id), str(sell_cash.id)}
            void_movement(s, owner, owner, 'cambio', sell_cash.id)
            assert read_rate(s, owner, owner, next_day, include_last_sale=True)['ultima_venta']['tasa'] == '3400.0080'
            assert cash_balances() == {'ARS': '600000.00', 'USD': '2000.00', 'EUR': '0.00'}
            later_sale = save_sale(s, owner, owner, sell_cash.model_copy(update={'id': uuid4()}))
            assert read_rate(s, owner, owner, day, include_last_sale=True)['ultima_venta']['tasa'] == later_sale['tasa']
            before_quote = cash_balances()
            manual = ManualRate(fecha=day.isoformat(), tasa='1800')
            saved = save_rate(s, owner, owner, manual, day, include_last_sale=True)
            assert saved == {'cotizacion': {'fecha': day.isoformat(), 'tasa': '1800.0000'}}
            assert read_rate(s, owner, owner, day, include_last_sale=True) == saved
            assert cash_balances() == before_quote
            try:
                save_sale(s, owner, owner, sell_cash.model_copy(update={'id': uuid4(), 'origen_id': bank, 'destino_id': bank}))
            except HTTPException as error:
                assert error.status_code == 422
            else:
                raise AssertionError('El cambio interno aceptó una cuenta bancaria de moneda fija')
        with runtime_transaction(runtime, usuario_id=owner, espacio_id=owner) as s:
            cash = uuid4()
            s.execute(text("""INSERT INTO public.cuentas(id,espacio_id,nombre,tipo,moneda,saldo_inicial)
                VALUES (:a,:s,'Caja para ajustar','efectivo','ARS',100000)"""), {'a': cash, 's': owner})

            def adjusted_balances():
                return {row['moneda']: row['saldo'] for row in account_balance(s, owner, owner, cash)['totales']}

            save_sale(s, owner, owner, SaleInput(
                id=uuid4(), origen_id=cash, destino_id=cash, tipo='compra', fecha=day.isoformat(),
                contraparte='Cambio efectivo', usd='20.00', ars='30000.00', confirmar_atipico=True))
            assert adjusted_balances() == {'ARS': '70000.00', 'USD': '20.00', 'EUR': '0.00'}
            adjustment = {'fecha': day.isoformat(), 'descripcion': 'Ajuste de saldo', 'moneda': 'USD'}
            expense = ExpenseInput(id=uuid4(), importe='3.00', **adjustment)
            assert create_expense(s, owner, owner, cash, expense, adjustment=True)['moneda'] == 'USD'
            assert adjusted_balances() == {'ARS': '70000.00', 'USD': '17.00', 'EUR': '0.00'}
            income = IncomeInput(id=uuid4(), importe='5.25', **adjustment)
            assert create_income(s, owner, owner, cash, income, adjustment=True)['moneda'] == 'USD'
            assert create_expense(s, owner, owner, cash, expense, adjustment=True)['id'] == str(expense.id)
            assert create_income(s, owner, owner, cash, income, adjustment=True)['id'] == str(income.id)
            assert adjusted_balances() == {'ARS': '70000.00', 'USD': '22.25', 'EUR': '0.00'}
            changes = list_movements(s, owner, owner, filters | {
                'cuenta': cash, 'tipo': None, 'moneda': 'USD', 'texto': 'Ajuste de saldo',
            }, None)
            assert {row['id'] for row in changes['items']} == {str(expense.id), str(income.id)}
            assert all(row['ajuste_saldo'] for row in changes['items'])
            assert changes['totales'][0]['gastos'] == changes['totales'][0]['ingresos'] == '0.00'
            assert changes['totales'][0]['variacion_cuenta'] == '2.25'
            assert list_expenses(s, owner, owner, cash)['items'] == []
            assert list_incomes(s, owner, owner, cash)['items'] == []
            totals = account_balance(s, owner, owner, cash)['totales'][1]
            assert totals['saldo'] == '22.25' and totals['ajustes'] == '2.25'
            assert totals['gastos'] == totals['ingresos'] == '0.00'

            wallet = uuid4()
            s.execute(text("""INSERT INTO public.cuentas(id,espacio_id,nombre,tipo,moneda,saldo_inicial)
                VALUES (:a,:s,'Mercado Pago','billetera_virtual','ARS',1000)"""), {'a': wallet, 's': owner})
            save_sale(s, owner, owner, SaleInput(
                id=uuid4(), origen_id=cash, destino_id=wallet, fecha=day.isoformat(),
                contraparte='Cambio efectivo', usd='10.00', ars='17150.00'))
            assert adjusted_balances() == {'ARS': '70000.00', 'USD': '12.25', 'EUR': '0.00'}
            wallet_totals = account_balance(s, owner, owner, wallet)['totales'][0]
            assert wallet_totals['saldo'] == '18150.00' and wallet_totals['ingresos'] == '0.00'
            reverse = uuid4()
            s.execute(text("""INSERT INTO public.cuentas(id,espacio_id,nombre,tipo,moneda,saldo_inicial)
                VALUES (:a,:s,'Caja USD para ajustar','efectivo','USD',20)"""), {'a': reverse, 's': owner})
            save_sale(s, owner, owner, SaleInput(
                id=uuid4(), origen_id=reverse, destino_id=reverse, fecha=day.isoformat(),
                contraparte='Cambio efectivo', usd='10.00', ars='17500.00'))
            create_expense(s, owner, owner, reverse, ExpenseInput(
                id=uuid4(), importe='500.00', **(adjustment | {'moneda': 'ARS'})))
            reverse_totals = {row['moneda']: row['saldo'] for row in account_balance(s, owner, owner, reverse)['totales']}
            assert reverse_totals == {'ARS': '17000.00', 'USD': '10.00', 'EUR': '0.00'}

        for account, unsupported in ((bank, 'USD'), (cash, 'EUR')):
            try:
                with runtime_transaction(runtime, usuario_id=owner, espacio_id=owner) as s:
                    create_income(s, owner, owner, account, IncomeInput(
                        id=uuid4(), importe='1.00', **(adjustment | {'moneda': unsupported})))
            except IntegrityError as error:
                assert error.orig.diag.constraint_name == 'moneda_de_cuenta'
            else:
                raise AssertionError('El ajuste aceptó una moneda incompatible')
        print('OK: ajustes en USD sin cambiar ARS y sin duplicar movimientos.', flush=True)
        print('OK: cambios USD, saldos por moneda, referencia congelada, reintentos y costo promedio.', flush=True)
    finally:
        with migrator.begin() as c:
            for table,column in (('ofertas_usd','espacio_id'), ('ventas_usd','espacio_id'), ('transferencias','espacio_id'), ('ingresos','espacio_id'), ('gastos','espacio_id'), ('cuentas','espacio_id'), ('miembros_espacio','espacio_id'),
                                 ('espacios','id'), ('perfiles','usuario_id')):
                c.execute(text(f'DELETE FROM public.{table} WHERE {column}=:u'), {'u': owner})
        runtime.dispose()
        migrator.dispose()
