"""Gastos con importes decimales, moneda explicita y pertenencia al espacio."""
from datetime import date, datetime, timedelta
from zoneinfo import ZoneInfo
from decimal import Decimal
import re
from typing import Literal
from uuid import UUID
from fastapi import APIRouter, HTTPException, Request, Response, Query
from pydantic import BaseModel, ConfigDict, Field, field_validator, StrictBool
from sqlalchemy import text
from app.usd_reference import local_today
from app.budget_alerts import record_budget_alerts
from app.payment_quote import PaymentQuote, matches_payment_quote, public_payment_quote, resolve_payment_quote
from app.accounts import execute, require_member, NO_STORE
from app.expense_search import ExpenseSearch
from app.expense_classification import DEBT_PAYMENT
from app.expense_people import require_expense_people
from app.category_suggestions import suggest_category
from app.movement_categories import ExpenseFilter, ExpenseKey, category_rows, lock_catalog, require_active_category
from app.similar_expenses import similarity

router = APIRouter()
AMOUNT = re.compile(r'(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?')

Category = Literal['alimentos','transporte','vivienda','servicios','salud','educacion','ocio','impuestos','auto','bancario','ropa','otros']
CATEGORIES = ['alimentos', 'transporte', 'vivienda', 'servicios', 'salud', 'educacion', 'ocio', 'impuestos', 'auto', 'bancario', 'ropa', 'otros']
DETAIL_DATES = ('fecha_devengamiento', 'fecha_vencimiento')
OPTIONAL_EXPENSE_FIELDS = ('categoria', 'categorias_adicionales', 'personas', 'nota', *DETAIL_DATES)


class ExpenseDetailsInput(BaseModel):
    model_config = ConfigDict(extra='forbid')
    id: UUID
    descripcion: str
    moneda: Literal['ARS','USD','EUR']
    importe: Decimal
    categoria: ExpenseKey | None = None
    categorias_adicionales: list[ExpenseKey] = Field(default_factory=list, max_length=10)
    personas: list[UUID] = Field(default_factory=list, max_length=25)
    nota: str | None = None
    fecha_devengamiento: date | None = None
    fecha_vencimiento: date | None = None
    confirmar_atipico: StrictBool = False

    @field_validator('personas')
    @classmethod
    def unique_people(cls, value):
        if len(value) != len(set(value)):
            raise ValueError('Elegí cada persona una sola vez')
        return sorted(value)

    @field_validator('categorias_adicionales')
    @classmethod
    def unique_categories(cls, value):
        if len(value) != len(set(value)):
            raise ValueError('Las categorías adicionales deben ser únicas')
        return value

    @field_validator('nota')
    @classmethod
    def note(cls, value):
        if value is None:
            return None
        value = value.strip()
        if len(value) > 500 or any(ord(char) < 32 or ord(char) == 127 for char in value):
            raise ValueError('Nota de hasta 500 caracteres sin controles')
        return value or None

    @field_validator('id')
    @classmethod
    def identifier(cls, value):
        if value.int == 0: raise ValueError('Identificador invalido')
        return value

    @field_validator(*DETAIL_DATES, mode='before')
    @classmethod
    def optional_iso_date(cls, value):
        return None if value is None else iso_expense_date(value)

    @field_validator('descripcion')
    @classmethod
    def description(cls, value):
        value = value.strip()
        if not 1 <= len(value) <= 160 or any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError('Descripcion de 1 a 160 caracteres sin controles')
        return value

    @field_validator('importe', mode='before')
    @classmethod
    def amount(cls, value):
        # JSON string: nunca convertir un float binario a dinero.
        if not isinstance(value, str) or not AMOUNT.fullmatch(value) or Decimal(value) <= 0:
            raise ValueError('Importe positivo, hasta 12 enteros y dos decimales, como texto')
        return Decimal(value)


def iso_expense_date(value):
    if not isinstance(value, str) or not re.fullmatch(r'[0-9]{4}-[0-9]{2}-[0-9]{2}', value):
        raise ValueError('Usar fecha ISO')
    return value


class ExpenseInput(ExpenseDetailsInput):
    fecha: date
    cotizacion_pago: PaymentQuote | None = None

    @field_validator('fecha', mode='before')
    @classmethod
    def iso_date(cls, value):
        return iso_expense_date(value)


class PendingExpenseInput(ExpenseDetailsInput):
    fecha_vencimiento: date = Field(...)


class PendingExpensePayment(BaseModel):
    model_config = ConfigDict(extra='forbid')
    fecha: date
    cotizacion_pago: PaymentQuote | None = None

    @field_validator('fecha', mode='before')
    @classmethod
    def iso_date(cls, value):
        return iso_expense_date(value)


def require_account(session, user, space, account, write=False):
    require_member(session, user, space, write)
    found = session.execute(text('SELECT id FROM public.cuentas WHERE espacio_id=:s AND id=:a'),
                            {'s':space,'a':account}).scalar_one_or_none()
    if found is None:
        raise HTTPException(404, 'Cuenta no disponible', headers=NO_STORE)


class ExpenseEdit(BaseModel):
    model_config = ConfigDict(extra='forbid')
    original: ExpenseInput
    nuevo: ExpenseInput
    cuenta_destino_id: UUID | None = None


def require_additional_categories(session, space, primary, categories, previous=()):
    if categories and (primary is None or primary in categories):
        raise HTTPException(422, 'Elegí una categoría principal distinta de las adicionales', headers=NO_STORE)
    for category in categories:
        if category not in previous:
            require_active_category(session, space, 'gasto', category)


def edit_expense(session, user, space, account, expense_id, body):
    require_account(session, user, space, account, write=True)
    if session.execute(text('SELECT id FROM public.pagos_cuota WHERE espacio_id=:s AND id=:id'),{'s':space,'id':expense_id}).scalar_one_or_none() is not None:
        raise HTTPException(409,'Este gasto corresponde a un pago de cuota y no puede editarse desde gastos',headers=NO_STORE)
    if body.original.id != expense_id or body.nuevo.id != expense_id:
        raise HTTPException(422, 'Identificador inconsistente', headers=NO_STORE)
    destination = body.cuenta_destino_id or account
    if destination != account:
        require_account(session, user, space, destination, write=True)
    params = {'id':expense_id, 's':space, 'a':account, 'destino':destination}
    if body.nuevo.categoria is not None or body.nuevo.categorias_adicionales:
        lock_catalog(session, space)
    row = session.execute(text('''SELECT * FROM public.gastos
        WHERE id=:id AND espacio_id=:s AND cuenta_id IN (:a, :destino) FOR UPDATE'''), params).mappings().one_or_none()
    if row is None or row.get('ajuste_saldo'):
        raise HTTPException(404, 'Gasto no disponible', headers=NO_STORE)
    if row['anulado_en'] is not None:
        raise HTTPException(409, 'El gasto está anulado', headers=NO_STORE)

    if row.get('tasa_pago') is not None and body.nuevo.moneda != row['moneda']:
        raise HTTPException(422, 'Conservá la moneda de un gasto con cotización guardada', headers=NO_STORE)

    def matches(value):
        return (all(row[key] == getattr(value, key) for key in ('fecha','descripcion','moneda','importe'))
                and all(key not in value.model_fields_set or row.get(key, [] if key in ('categorias_adicionales', 'personas') else None) == getattr(value, key)
                        for key in OPTIONAL_EXPENSE_FIELDS))
    # A retry after a lost response returns the already saved state.
    if row['cuenta_id'] == destination and matches(body.nuevo):
        return public_expense(row)
    if row['cuenta_id'] != account or not matches(body.original):
        raise HTTPException(409, 'El gasto cambio; actualiza la lista antes de editar', headers=NO_STORE)
    if destination != account and body.nuevo.moneda != row['moneda']:
        raise HTTPException(422, 'Conservá la moneda al cambiar la cuenta', headers=NO_STORE)
    if 'categoria' in body.nuevo.model_fields_set and body.nuevo.categoria != row['categoria']:
        require_active_category(session, space, 'gasto', body.nuevo.categoria)
    params.update(f=body.nuevo.fecha, d=body.nuevo.descripcion, m=body.nuevo.moneda, i=body.nuevo.importe,
                  **{key: getattr(body.nuevo, key) if key in body.nuevo.model_fields_set else row.get(key, [] if key in ('categorias_adicionales', 'personas') else None)
                     for key in OPTIONAL_EXPENSE_FIELDS})
    require_additional_categories(session, space, params['categoria'], params['categorias_adicionales'],
                                  row.get('categorias_adicionales', []))
    require_expense_people(session, space, params['personas'])
    updated = session.execute(text('''UPDATE public.gastos SET cuenta_id=:destino, fecha=:f, descripcion=:d, moneda=:m, importe=:i,
        categoria=:categoria, categorias_adicionales=CAST(:categorias_adicionales AS text[]),
        personas=CAST(:personas AS uuid[]), nota=:nota, fecha_devengamiento=:fecha_devengamiento, fecha_vencimiento=:fecha_vencimiento
        WHERE id=:id AND espacio_id=:s AND cuenta_id=:a RETURNING *'''),params).mappings().one_or_none()
    if updated is None:
        raise HTTPException(403, 'Sin permiso para editar', headers=NO_STORE)
    return public_expense(updated)


@router.patch('/spaces/{space}/accounts/{account}/expenses/{expense_id}')
def patch_expense(space: UUID, account: UUID, expense_id: UUID, body: ExpenseEdit, request: Request, response: Response):
    return execute(request,response,space,lambda session,user: edit_expense(session,user,space,account,expense_id,body))


def void_expense(session, user, space, account, expense_id):
    require_account(session, user, space, account, write=True)
    params = {'id': expense_id, 's': space, 'a': account}
    row = session.execute(text('''
        SELECT * FROM public.gastos
        WHERE id=:id AND espacio_id=:s AND cuenta_id=:a FOR UPDATE
    '''), params).mappings().one_or_none()
    if row is None:
        raise HTTPException(404, 'Gasto no disponible', headers=NO_STORE)
    if row['anulado_en'] is None:
        payment = session.execute(text('''
            SELECT id FROM public.pagos_cuota WHERE espacio_id=:s AND id=:id
        '''), params).scalar_one_or_none()
        if payment is not None:
            raise HTTPException(409, 'El gasto corresponde a un pago de cuota', headers=NO_STORE)
        updated = session.execute(text('''
            UPDATE public.gastos SET anulado_en=now()
            WHERE id=:id AND espacio_id=:s AND cuenta_id=:a RETURNING id
        '''), params).scalar_one_or_none()
        if updated is None:
            raise HTTPException(403, 'Sin permiso para anular', headers=NO_STORE)
    return {'id': str(expense_id), 'anulado': True}


@router.post('/spaces/{space}/accounts/{account}/expenses/{expense_id}/void')
def post_void_expense(space: UUID, account: UUID, expense_id: UUID, request: Request, response: Response):
    return execute(request, response, space, lambda session, user: void_expense(session, user, space, account, expense_id))


def public_expense(row):
    result = {'id':str(row['id']), 'espacio_id':str(row['espacio_id']), 'cuenta_id':str(row['cuenta_id']),
            'fecha':row['fecha'].isoformat(), 'descripcion':row['descripcion'], 'moneda':row['moneda'],
            'importe':format(row['importe'], '.2f'), 'categoria':row['categoria']} | ({'cuenta_nombre':row['cuenta_nombre']} if 'cuenta_nombre' in row else {})
    if row.get('personas'):
        result['personas'] = [str(person) for person in row['personas']]
    if row.get('categorias_adicionales'):
        result['categorias_adicionales'] = row['categorias_adicionales']
    if row.get('nota') is not None:
        result['nota'] = row['nota']
    for key in DETAIL_DATES:
        if row.get(key) is not None:
            result[key] = row[key].isoformat()
    if row.get('pago_cuota'):
        result['pago_cuota'] = True
    return result | public_payment_quote(row)


ExpenseKind = Literal['gasto', 'deuda', 'todos']
ExpenseOrder = Literal['carga', 'fecha']


class ExpenseFilters(BaseModel):
    model_config = ConfigDict(extra='forbid')
    desde: date | None = None
    hasta: date | None = None
    categoria: ExpenseFilter | None = None
    moneda: Literal['ARS','USD','EUR'] | None = None
    texto: str = ''
    aproximada: bool = True
    solo_principal: bool = False
    tipo: ExpenseKind | None = None
    orden: ExpenseOrder = 'fecha'

    @field_validator('texto')
    @classmethod
    def search(cls, value):
        value = value.strip()
        if len(value) > 160 or any(ord(c) < 32 or ord(c) == 127 for c in value):
            raise ValueError('Texto invalido')
        return value


def list_expenses(session, user, space, account, offset=0, filters=None):
    if account is None: require_member(session, user, space)
    else: require_account(session, user, space, account)
    filters = filters or ExpenseFilters()
    if filters.desde and filters.hasta and filters.desde > filters.hasta:
        raise HTTPException(422, 'La fecha desde no puede superar hasta', headers=NO_STORE)
    conditions = ['espacio_id=:s', 'anulado_en IS NULL', 'NOT ajuste_saldo']
    if account is not None: conditions.append('cuenta_id=:a')
    params = {'s':space,'a':account,'offset':offset}
    for field, operator in [('desde','>='), ('hasta','<=')]:
        value = getattr(filters, field)
        if value:
            conditions.append(f'fecha {operator} :{field}')
            params[field] = value
    if filters.categoria == 'sin_categoria':
        conditions.append('categoria IS NULL')
    elif filters.categoria:
        conditions.append('categoria=:categoria' if filters.solo_principal
                          else '(categoria=:categoria OR :categoria = ANY(categorias_adicionales))')
        params['categoria'] = filters.categoria
    if filters.moneda:
        conditions.append('moneda=:moneda'); params['moneda'] = filters.moneda
    if filters.tipo in ('gasto', 'deuda'):
        conditions.append(DEBT_PAYMENT if filters.tipo == 'deuda' else 'NOT ' + DEBT_PAYMENT)
    include_totals = offset == 0 and any(
        (filters.desde, filters.hasta, filters.categoria, filters.moneda, filters.texto, filters.tipo)
    )
    where = ' FROM public.gastos WHERE ' + ' AND '.join(conditions)
    order = "COALESCE(registrado_en, importado_en, fecha::timestamp AT TIME ZONE 'America/Argentina/Buenos_Aires') DESC, " if filters.orden == 'carga' else ''
    statement = f'''SELECT *,
        (SELECT nombre FROM public.cuentas WHERE id=public.gastos.cuenta_id AND espacio_id=public.gastos.espacio_id) AS cuenta_nombre,
        {DEBT_PAYMENT} AS pago_cuota
        ''' + where + f' ORDER BY {order}fecha DESC, id DESC'
    if not filters.texto:
        rows = session.execute(text(statement + ' LIMIT 101 OFFSET :offset'), params).mappings().all()
        page = {'items': [public_expense(row) for row in rows[:100]],
                'next_offset': offset + 100 if len(rows) > 100 else None}
        if include_totals:
            sums = session.execute(text('SELECT moneda, SUM(importe)' + where + ' GROUP BY moneda ORDER BY moneda'), params)
            page['totales'] = [{'moneda': currency, 'total': format(amount, '.2f')} for currency, amount in sums]
        return page

    # Filtrar antes de paginar: nunca buscar solo en los primeros 100 gastos.
    # El cursor se mantiene dentro de la transaccion runtime y se cierra siempre.
    search = ExpenseSearch(filters.texto, filters.aproximada)
    totals = {}
    result = session.execute(text(statement), params, execution_options={'yield_per':200})
    found = 0
    items = []
    try:
        for row in result.mappings():
            kind = search.match(row['descripcion'])
            if not kind:
                continue
            found += 1
            if include_totals:
                currency = row['moneda']
                totals[currency] = totals.get(currency, 0) + row['importe']
            if offset < found <= offset + 100:
                items.append(public_expense(row) | {'coincidencia_aproximada': kind == 2})
            elif found > offset + 100 and not include_totals:
                break
    finally:
        result.close()
    page = {'items': items, 'next_offset': offset + 100 if found > offset + 100 else None}
    if include_totals:
        page['totales'] = [{'moneda': currency, 'total': format(totals[currency], '.2f')} for currency in sorted(totals)]
    return page


def check_expense_anomaly(session, space, body, day):
    if body.confirmar_atipico or body.categoria is None:
        return
    average = session.execute(text("""
        SELECT avg(importe) FROM public.gastos
        WHERE espacio_id=:s AND categoria=:category AND moneda=:currency AND fecha<=:day AND anulado_en IS NULL AND NOT ajuste_saldo
    """), {'s': space, 'category': body.categoria, 'currency': body.moneda, 'day': day}).scalar_one()
    if average is not None and body.importe > 10 * average:
        raise HTTPException(409, {'codigo': 'importe_atipico'}, headers=NO_STORE)


def create_expense(session, user, space, account, body, *, from_pending=False, adjustment=False):
    require_account(session, user, space, account, write=True)
    if adjustment and (from_pending or body.descripcion != 'Ajuste de saldo' or body.cotizacion_pago
                       or any(getattr(body, key) for key in OPTIONAL_EXPENSE_FIELDS)):
        raise HTTPException(422, 'Ajuste de saldo inválido', headers=NO_STORE)
    params = {'id':body.id,'s':space,'a':account,'u':user,'f':body.fecha,'adjustment':adjustment,
              'd':body.descripcion,'m':body.moneda,'i':body.importe,
              **{key: getattr(body, key) for key in OPTIONAL_EXPENSE_FIELDS}}
    if (body.categoria is not None or body.categorias_adicionales) and not from_pending:
        lock_catalog(session, space)
    existing = session.execute(text('SELECT * FROM public.gastos WHERE id=:id AND espacio_id=:s AND cuenta_id=:a'),
                               params).mappings().one_or_none()
    if existing is None:
        require_expense_people(session, space, body.personas)
        if not from_pending:
            require_additional_categories(session, space, body.categoria, body.categorias_adicionales)
        if body.categoria is not None and not from_pending:
            require_active_category(session, space, 'gasto', body.categoria)
            check_expense_anomaly(session, space, body, body.fecha)
        params.update(resolve_payment_quote(session, space, body.fecha, body.moneda, body.cotizacion_pago))
    else:
        params.update(tasa_pago=existing['tasa_pago'], fuente_tasa_pago=existing['fuente_tasa_pago'])
    inserted = session.execute(text('''INSERT INTO public.gastos(id,espacio_id,cuenta_id,usuario_id,fecha,descripcion,moneda,importe,
                              categoria,categorias_adicionales,personas,nota,fecha_devengamiento,fecha_vencimiento,tasa_pago,fuente_tasa_pago,ajuste_saldo)
                            VALUES (:id,:s,:a,:u,:f,:d,:m,:i,:categoria,CAST(:categorias_adicionales AS text[]),CAST(:personas AS uuid[]),:nota,:fecha_devengamiento,:fecha_vencimiento,:tasa_pago,:fuente_tasa_pago,:adjustment)
                            ON CONFLICT (id) DO NOTHING'''),params)
    if from_pending and inserted.rowcount != 1:
        raise HTTPException(409, 'Identificador usado para otro gasto', headers=NO_STORE)
    row = session.execute(text('SELECT * FROM public.gastos WHERE id=:id AND espacio_id=:s AND cuenta_id=:a'),
                          params).mappings().one_or_none()
    if (row is None or str(row['usuario_id']) != str(user) or row['ajuste_saldo'] != adjustment
            or not matches_payment_quote(row, body.cotizacion_pago) or
            any(row.get(key, [] if key in ('categorias_adicionales', 'personas') else None) != getattr(body, key) for key in ('fecha','descripcion','moneda','importe',*OPTIONAL_EXPENSE_FIELDS))):
        raise HTTPException(409, 'Identificador usado para otro gasto', headers=NO_STORE)
    if inserted.rowcount == 1 and not adjustment:
        record_budget_alerts(session, user, space, body.id, body.fecha, body.categoria)
    return public_expense(row)


def create_pending_expense(session, user, space, account, body):
    require_account(session, user, space, account, write=True)
    fields = ('descripcion', 'moneda', 'importe', *OPTIONAL_EXPENSE_FIELDS)
    params = {'id': body.id, 'space': space, 'account': account, 'user': user,
              **{field: getattr(body, field) for field in fields}}
    if body.categoria is not None or body.categorias_adicionales:
        lock_catalog(session, space)
    active = session.execute(text('SELECT activa FROM public.cuentas WHERE espacio_id=:space AND id=:account'),
                             params).scalar_one()
    existing = session.execute(text('SELECT id FROM public.gastos_pendientes WHERE id=:id AND espacio_id=:space'),
                               params).scalar_one_or_none()
    if existing is None:
        require_expense_people(session, space, body.personas)
        if not active:
            raise HTTPException(409, 'La cuenta está archivada', headers=NO_STORE)
        require_active_category(session, space, 'gasto', body.categoria)
        require_additional_categories(session, space, body.categoria, body.categorias_adicionales)
        check_expense_anomaly(session, space, body, body.fecha_devengamiento or local_today())
    session.execute(text("""
        INSERT INTO public.gastos_pendientes (id, espacio_id, cuenta_id, usuario_id, descripcion, moneda, importe,
            categoria, categorias_adicionales, personas, nota, fecha_devengamiento, fecha_vencimiento)
        VALUES (:id,:space,:account,:user,:descripcion,:moneda,:importe,:categoria,CAST(:categorias_adicionales AS text[]),CAST(:personas AS uuid[]),:nota,:fecha_devengamiento,:fecha_vencimiento)
        ON CONFLICT (id) DO NOTHING
    """), params)
    row = session.execute(text("""
        SELECT * FROM public.gastos_pendientes WHERE id=:id AND espacio_id=:space AND cuenta_id=:account
    """), params).mappings().one_or_none()
    if row is None or str(row['usuario_id']) != str(user) or any(row.get(key, [] if key in ('categorias_adicionales', 'personas') else None) != params[key] for key in fields):
        raise HTTPException(409, 'Identificador usado para otro gasto pendiente', headers=NO_STORE)
    return {'id': str(body.id), 'pendiente': row['gasto_id'] is None}


def pay_pending_expense(session, user, space, account, expense_id, payment):
    require_account(session, user, space, account, write=True)
    params = {'id': expense_id, 'space': space, 'account': account}
    session.execute(text("SELECT pg_advisory_xact_lock(hashtextextended(:key,0))"),
                    {'key': f'gasto-pendiente:{space}:{expense_id}'})
    row = session.execute(text("""
        SELECT * FROM public.gastos_pendientes WHERE id=:id AND espacio_id=:space AND cuenta_id=:account
    """), params).mappings().one_or_none()
    if row is None:
        raise HTTPException(404, 'Gasto pendiente no disponible', headers=NO_STORE)
    if row['gasto_id'] is not None:
        existing = session.execute(text("""
            SELECT * FROM public.gastos WHERE id=:id AND espacio_id=:space AND cuenta_id=:account
        """), params).mappings().one_or_none()
        if (existing is None or existing['fecha'] != payment.fecha or existing['anulado_en'] is not None
                or not matches_payment_quote(existing, payment.cotizacion_pago)):
            raise HTTPException(409, 'El gasto ya fue procesado', headers=NO_STORE)
        return public_expense(existing)
    body = ExpenseInput(
        id=expense_id, fecha=payment.fecha.isoformat(), descripcion=row['descripcion'],
        moneda=row['moneda'], importe=format(row['importe'], '.2f'), categoria=row['categoria'], nota=row['nota'],
        categorias_adicionales=row.get('categorias_adicionales', []), personas=row.get('personas', []),
        fecha_devengamiento=row['fecha_devengamiento'].isoformat() if row['fecha_devengamiento'] else None,
        fecha_vencimiento=row['fecha_vencimiento'].isoformat(),
        cotizacion_pago=payment.cotizacion_pago,
    )
    result = create_expense(session, user, space, account, body, from_pending=True)
    linked = session.execute(text("""
        UPDATE public.gastos_pendientes SET gasto_id=:id WHERE id=:id AND espacio_id=:space AND cuenta_id=:account
    """), params)
    if linked.rowcount != 1:
        raise HTTPException(409, 'El gasto pendiente cambió', headers=NO_STORE)
    return result


@router.post('/spaces/{space}/accounts/{account}/expenses/pending')
def post_pending_expense(space: UUID, account: UUID, body: PendingExpenseInput, request: Request, response: Response):
    return execute(request, response, space, lambda session, user: create_pending_expense(session, user, space, account, body))


@router.post('/spaces/{space}/accounts/{account}/expenses/{expense_id}/pay-pending')
def post_pending_payment(space: UUID, account: UUID, expense_id: UUID, body: PendingExpensePayment,
                         request: Request, response: Response):
    return execute(request, response, space,
                   lambda session, user: pay_pending_expense(session, user, space, account, expense_id, body))


@router.get('/spaces/{space}/accounts/{account}/expenses')
def get_expenses(space: UUID, account: UUID, request: Request, response: Response,
                 offset: int = Query(default=0, ge=0, le=100000),
                 desde: date | None = None, hasta: date | None = None,
                 categoria: ExpenseFilter | None = None,
                 moneda: Literal['ARS','USD','EUR'] | None = None,
                 texto: str = Query(default='', max_length=160, pattern=r'^[^\x00-\x1f\x7f]*$'),
                 aproximada: bool = True, solo_principal: bool = False, tipo: ExpenseKind | None = None,
                 orden: ExpenseOrder = 'fecha'):
    return execute(request,response,space,lambda session,user: list_expenses(session,user,space,account,offset,
        ExpenseFilters(desde=desde,hasta=hasta,categoria=categoria,moneda=moneda,texto=texto,aproximada=aproximada,solo_principal=solo_principal,tipo=tipo,orden=orden)),
        repeatable_read=True)


@router.post('/spaces/{space}/accounts/{account}/expenses')
def post_expense(space: UUID, account: UUID, body: ExpenseInput, request: Request, response: Response):
    adjustment = request.headers.get('x-piggo-balance-adjustment') == 'true'
    return execute(request, response, space, lambda session, user: create_expense(
        session, user, space, account, body, adjustment=adjustment,
    ))


def category_suggestion(session, user, space, account, description):
    require_account(session, user, space, account)
    rows = session.execute(text('''SELECT descripcion, categoria FROM public.gastos
        WHERE espacio_id=:s AND cuenta_id=:a AND anulado_en IS NULL AND NOT ajuste_saldo AND categoria IS NOT NULL
        ORDER BY fecha DESC, id DESC LIMIT 500'''), {'s':space,'a':account}).mappings().all()
    available = {key for (kind, key), category in category_rows(session, space).items()
                 if kind == 'gasto' and category['activa']}
    return suggest_category(description, (row for row in rows if row['categoria'] in available))


@router.get('/spaces/{space}/accounts/{account}/expenses/category-suggestion')
def get_category_suggestion(space: UUID, account: UUID, request: Request, response: Response,
                            descripcion: str = Query(min_length=4,max_length=160,pattern=r'^[^\x00-\x1f\x7f]*$')):
    return execute(request,response,space,lambda session,user: category_suggestion(session,user,space,account,descripcion))


def list_similar_expenses(session,user,space,account,expense_id):
    require_account(session,user,space,account)
    params={'s':space,'a':account,'id':expense_id}
    source=session.execute(text('SELECT descripcion FROM public.gastos WHERE espacio_id=:s AND cuenta_id=:a AND id=:id AND anulado_en IS NULL'),params).scalar_one_or_none()
    if source is None:
        raise HTTPException(404,'Gasto no disponible',headers=NO_STORE)
    result=session.execute(text('SELECT * FROM public.gastos WHERE espacio_id=:s AND cuenta_id=:a AND id<>:id AND anulado_en IS NULL AND NOT ajuste_saldo ORDER BY fecha DESC, id DESC'),params,execution_options={'yield_per':200})
    items=[]
    try:
        for row in result.mappings():
            kind=similarity(source,row['descripcion'])
            if not kind:
                continue
            items.append(public_expense(row)|{'coincidencia_aproximada':kind==2})
            if len(items)==5:
                break
    finally:
        result.close()
    return {'referencia_id':str(expense_id),'items':items}


@router.get('/spaces/{space}/accounts/{account}/expenses/{expense_id}/similar')
def get_similar_expenses(space:UUID,account:UUID,expense_id:UUID,request:Request,response:Response):
    return execute(request,response,space,lambda session,user:list_similar_expenses(session,user,space,account,expense_id))

@router.get('/spaces/{space}/expenses')
def get_all_expenses(space: UUID, request: Request, response: Response,
                 offset: int = Query(default=0, ge=0, le=100000),
                 desde: date | None = None, hasta: date | None = None,
                     categoria: ExpenseFilter | None = None,
                 moneda: Literal['ARS','USD','EUR'] | None = None,
                 texto: str = Query(default='', max_length=160, pattern=r'^[^\x00-\x1f\x7f]*$'),
                 aproximada: bool = True, solo_principal: bool = False, tipo: ExpenseKind | None = None,
                 orden: ExpenseOrder = 'fecha'):
    return execute(request,response,space,lambda session,user: list_expenses(session,user,space,None,offset,
        ExpenseFilters(desde=desde,hasta=hasta,categoria=categoria,moneda=moneda,texto=texto,aproximada=aproximada,solo_principal=solo_principal,tipo=tipo,orden=orden)),
        repeatable_read=True)



def expense_summary(session, user, space, account=None, day=None):
    if account is None: require_member(session, user, space)
    else: require_account(session, user, space, account)
    day = day or datetime.now(ZoneInfo('America/Argentina/Buenos_Aires')).date()
    first = day.replace(day=1)
    until = date(day.year + 1, 1, 1) if day.month == 12 else date(day.year, day.month + 1, 1)
    week = day - timedelta(days=day.weekday())
    week_end = week + timedelta(days=7)
    account_filter = ' AND cuenta_id=:a' if account is not None else ''
    rows = session.execute(text(f"""SELECT moneda,
        COALESCE(SUM(importe) FILTER (WHERE fecha=:d),0) AS dia,
        COALESCE(SUM(importe) FILTER (WHERE fecha>=:f AND fecha<:u),0) AS mes,
        COALESCE(SUM(importe) FILTER (WHERE fecha>=:w AND fecha<:we),0) AS semana,
        COALESCE(SUM(importe) FILTER (WHERE tasa_pago IS NOT NULL AND fecha=:d),0) AS dia_usd_fijado,
        COALESCE(SUM(round(importe*tasa_pago,2)) FILTER (WHERE tasa_pago IS NOT NULL AND fecha=:d),0) AS dia_ars_fijado,
        COALESCE(SUM(importe) FILTER (WHERE tasa_pago IS NOT NULL AND fecha>=:f AND fecha<:u),0) AS mes_usd_fijado,
        COALESCE(SUM(round(importe*tasa_pago,2)) FILTER (WHERE tasa_pago IS NOT NULL AND fecha>=:f AND fecha<:u),0) AS mes_ars_fijado,
        COALESCE(SUM(importe) FILTER (WHERE tasa_pago IS NOT NULL AND fecha>=:w AND fecha<:we),0) AS semana_usd_fijado,
        COALESCE(SUM(round(importe*tasa_pago,2)) FILTER (WHERE tasa_pago IS NOT NULL AND fecha>=:w AND fecha<:we),0) AS semana_ars_fijado
        FROM public.gastos
        WHERE espacio_id=:s AND anulado_en IS NULL AND NOT ajuste_saldo AND NOT {DEBT_PAYMENT} AND fecha>=LEAST(:f,:w) AND fecha<GREATEST(:u,:we)""" + account_filter + ' GROUP BY moneda'),
        {'s':space,'a':account,'d':day,'f':first,'u':until,'w':week,'we':week_end}).mappings().all()
    return {'fecha':day.isoformat(), 'mes':day.strftime('%Y-%m'),'semana_desde':week.isoformat(),'semana_hasta':(week_end-timedelta(days=1)).isoformat(),
            'totales':[{'moneda':r['moneda'],'dia':format(r['dia'],'.2f'),'mes':format(r['mes'],'.2f'),'semana':format(r['semana'],'.2f')} | {
                'fijados': {periodo: {'usd': format(r[periodo+'_usd_fijado'],'.2f'),
                                     'ars': format(r[periodo+'_ars_fijado'],'.2f')}
                            for periodo in ('dia','mes','semana')}
            } if r['moneda']=='USD' and any(r[periodo+'_usd_fijado'] for periodo in ('dia','mes','semana'))
            else {'moneda':r['moneda'],'dia':format(r['dia'],'.2f'),'mes':format(r['mes'],'.2f'),'semana':format(r['semana'],'.2f')}
            for r in rows]}


@router.get('/spaces/{space}/expense-summary')
def get_expense_summary(space: UUID, request: Request, response: Response, account: UUID | None = None):
    return execute(request,response,space,lambda session,user: expense_summary(session,user,space,account))


def expense_category_summary(session, user, space, account=None, day=None):
    if account is None:
        require_member(session, user, space)
    else:
        require_account(session, user, space, account)

    day = day or datetime.now(ZoneInfo('America/Argentina/Buenos_Aires')).date()
    start = day.replace(day=1)
    end = date(day.year + 1, 1, 1) if day.month == 12 else date(day.year, day.month + 1, 1)
    account_filter = ' AND cuenta_id=:account' if account is not None else ''
    rows = session.execute(text(f"""
        SELECT moneda, categoria, SUM(importe) AS total
        FROM public.gastos
        WHERE espacio_id=:space AND anulado_en IS NULL AND NOT ajuste_saldo AND NOT {DEBT_PAYMENT} AND fecha>=:start AND fecha<:end
    """ + account_filter + """
        GROUP BY moneda, categoria
        ORDER BY moneda, total DESC, categoria NULLS LAST
    """), {'space': space, 'start': start, 'end': end, 'account': account}).mappings().all()

    return {
        'desde': start.isoformat(),
        'hasta': (end - timedelta(days=1)).isoformat(),
        'items': [
            {'moneda': row['moneda'], 'categoria': row['categoria'], 'total': format(row['total'], '.2f')}
            for row in rows
        ],
    }


@router.get('/spaces/{space}/expense-category-summary')
def get_expense_category_summary(space: UUID, request: Request, response: Response, account: UUID | None = None,
                                 mes: str | None = Query(default=None, pattern=r'^(19[0-9]{2}|20[0-9]{2})-(0[1-9]|1[0-2])$')):
    day = date.fromisoformat(mes + '-01') if mes is not None else None
    return execute(request, response, space, lambda session, user: expense_category_summary(session, user, space, account, day))


def expense_trend(session, user, space, account=None, day=None):
    if account is None:
        require_member(session, user, space)
    else:
        require_account(session, user, space, account)
    day = day or datetime.now(ZoneInfo('America/Argentina/Buenos_Aires')).date()
    latest = day.year * 12 + day.month - 1
    months = [date(number // 12, number % 12 + 1, 1) for number in range(latest - 11, latest + 2)]
    rows = session.execute(text(f"""
        SELECT to_char(fecha, 'YYYY-MM') AS mes, moneda, categoria, SUM(importe) AS total
        FROM public.gastos
        WHERE espacio_id=:space AND anulado_en IS NULL AND NOT ajuste_saldo AND NOT {DEBT_PAYMENT} AND fecha>=:start AND fecha<:end
          AND (CAST(:account AS uuid) IS NULL OR cuenta_id=:account)
        GROUP BY 1, moneda, categoria ORDER BY 1, moneda, categoria
    """), {'space': space, 'start': months[0], 'end': months[-1], 'account': account}).mappings().all()
    return {
        'meses': [month.isoformat()[:7] for month in months[:-1]],
        'items': [{'mes': row['mes'], 'moneda': row['moneda'], 'categoria': row['categoria'],
                   'total': format(row['total'], '.2f')} for row in rows],
    }


@router.get('/spaces/{space}/expense-trend')
def get_expense_trend(space: UUID, request: Request, response: Response, account: UUID | None = None):
    return execute(request, response, space, lambda session, user: expense_trend(session, user, space, account))
