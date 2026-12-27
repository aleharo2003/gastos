"""Deudas fijas y pagos reales contra PostgreSQL desechable."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date,timedelta
from decimal import Decimal
from uuid import UUID,uuid4
from fastapi import HTTPException
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from app.accounts import AccountInput,create_account
from app.incomes import IncomeInput,create_income,account_balance
from app.expense_people import ExpensePersonInput, list_people, save_person
from app.expenses import ExpenseInput,ExpenseEdit,ExpenseFilters,create_expense,edit_expense,expense_summary,list_expenses,expense_trend
from app.commitments import CommitmentInput,PaymentInput,create_commitment,list_commitments,list_installments,pay_installment,list_payments,monthly_installments,due_overview,skip_installment,today_overview
from app.commitments import InstallmentAmountInput, commitment_payment_trend, correct_installment_amount, installment_detail
from app.movements import list_movements
from app.db.connection import create_runtime_engine,create_migration_engine
from app.db.unit_of_work import runtime_transaction


def check_commitments(runtime_url,migration_url):
    runtime,migrator=create_runtime_engine(runtime_url),create_migration_engine(migration_url)
    owner,other,reader,editor=users=[uuid4() for _ in range(4)]
    bank,second,foreign=[uuid4() for _ in range(3)]
    def call(action,who=owner,space=owner):
        with runtime_transaction(runtime,usuario_id=who,espacio_id=space) as s:return action(s,who,space)
    def body(**changes):
        return CommitmentInput(**(dict(id=uuid4(),cuenta_id=bank,nombre='Deuda',moneda='ARS',importe='100',
            categoria=None,primer_vencimiento='2024-01-31',total_cuotas=3)|changes))
    def payment(**changes):
        return PaymentInput(**(dict(id=uuid4(),cuenta_id=bank,fecha='2026-11-17',importe='30')|changes))
    def create(payload,who=owner,space=owner):return call(lambda s,u,w:create_commitment(s,u,w,payload),who,space)
    def cuotas(commitment,offset=0,who=owner,space=owner):return call(lambda s,u,w:list_installments(s,u,w,commitment,offset),who,space)
    def pay(identifier,payload,who=owner,space=owner):return call(lambda s,u,w:pay_installment(s,u,w,identifier,payload),who,space)
    def balance():return call(lambda s,u,w:account_balance(s,u,w,bank))['totales'][0]['saldo']
    def listed(identifier=None):
        return call(lambda s, u, w: list_commitments(s, u, w, identifier=identifier))['items']
    def denied(action,code):
        try:action()
        except HTTPException as e:assert e.status_code==code
        else:raise AssertionError('Operacion prohibida aceptada')
    def sql_denied(action,code):
        try:action()
        except DBAPIError as e:assert e.orig.sqlstate==code
        else:raise AssertionError('SQL prohibido aceptado')
    try:
        for user in users:
            with runtime_transaction(runtime,usuario_id=user) as s:s.execute(text('SELECT public.crear_espacio_personal()'))
        for user,account in [(owner,bank),(other,foreign)]:
            call(lambda s,u,w:create_account(s,u,w,AccountInput(id=account,nombre='Banco')),user,user)
        call(lambda s,u,w:create_account(s,u,w,AccountInput(
            id=second,nombre='Otra cuenta',tipo='banco',moneda='ARS',saldo_inicial='-200.00')))
        with migrator.begin() as c:c.execute(text('INSERT INTO public.miembros_espacio VALUES (:u,:s,:r)'),
            [{'u':reader,'s':owner,'r':'lector'},{'u':editor,'s':owner,'r':'editor'}])
        call(lambda s,u,w:create_income(s,u,w,bank,IncomeInput(id=uuid4(),fecha='2026-11-17',descripcion='Inicial',moneda='ARS',importe='1000')))
        payload=body()
        with ThreadPoolExecutor(max_workers=2) as pool:created=list(pool.map(lambda _:create(payload),range(2)))
        assert created[0]==created[1] and balance()=='1000.00'
        debt=created[0];schedule=cuotas(debt['id'])['items'];q1,q2,q3=[r['id'] for r in schedule]
        assert [r['vencimiento'] for r in schedule]==['2024-01-31','2024-02-29','2024-03-31']
        assert debt['total']=='300.00' and debt['cuotas_pagadas']==0
        denied(lambda:create(body(id=payload.id,importe='101')),409)
        denied(lambda:create(body(cuenta_id=foreign)),404)
        denied(lambda:create(body(),reader),403)
        denied(lambda:create(body(),other),403)
        outside=create(body(cuenta_id=foreign),other,other)
        foreign_quota=cuotas(outside['id'],who=other,space=other)['items'][0]['id']
        denied(lambda:cuotas(outside['id']),404)
        denied(lambda:pay(foreign_quota,payment()),404)
        denied(lambda:pay(q1,payment(),reader),403)
        denied(lambda:pay(q1,payment(cuenta_id=foreign)),404)
        original=payment()
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(lambda _:pay(q1,original),range(2)))
        assert results[0]==results[1] and balance()=='970.00'

        def check_expense_kinds(session, user, space):
            with session.begin_nested() as savepoint:
                expense = ExpenseInput(id=uuid4(), fecha='2026-11-17', descripcion='Compra diaria',
                                       moneda='ARS', importe='12.50')
                create_expense(session, user, space, bank, expense)
                adjustment = ExpenseInput(id=uuid4(), fecha='2026-11-17', descripcion='Ajuste de saldo',
                                          moneda='ARS', importe='900.00')
                create_expense(session, user, space, bank, adjustment, adjustment=True)
                for account in (bank, None):
                    for kind, identifier, total in (
                        ('gasto', expense.id, '12.50'),
                        ('deuda', original.id, '30.00'),
                    ):
                        result = list_expenses(session, user, space, account, filters=ExpenseFilters(tipo=kind))
                        assert [row['id'] for row in result['items']] == [str(identifier)]
                        assert bool(result['items'][0].get('pago_cuota')) == (kind == 'deuda')
                        assert result['totales'] == [{'moneda': 'ARS', 'total': total}]
                result = list_expenses(session, user, space, bank,
                                       filters=ExpenseFilters(tipo='gasto', texto='Compra', aproximada=False))
                assert result['totales'] == [{'moneda': 'ARS', 'total': '12.50'}]
                overview = today_overview(session, user, space, date(2026, 11, 17))
                assert overview['presupuesto']['gastos'] == [
                    {'moneda': 'ARS', 'dia': '12.50', 'semana': '12.50', 'mes': '12.50'},
                ]
                assert expense_summary(session, user, space, bank, date(2026, 11, 17))['totales'] == (
                    overview['presupuesto']['gastos']
                )
                # Chart and drill-down reconcile over the same real rows, including a linked
                # uncategorized installment and other kinds that must not enter the report.
                report_rows = [
                    ExpenseInput(id=uuid4(), fecha='2026-11-18', descripcion='Ocio', moneda='ARS',
                                 importe='9.00', categoria='ocio', categorias_adicionales=['salud']),
                    ExpenseInput(id=uuid4(), fecha='2026-11-18', descripcion='Salud', moneda='ARS',
                                 importe='6.00', categoria='salud'),
                    ExpenseInput(id=uuid4(), fecha='2026-11-18', descripcion='Otra categoría', moneda='ARS',
                                 importe='8.00', categoria='alimentos', categorias_adicionales=['salud']),
                    ExpenseInput(id=uuid4(), fecha='2026-11-18', descripcion='Otra moneda', moneda='USD',
                                 importe='99.00', categoria='ocio'),
                ]
                with session.begin_nested() as report_savepoint:
                    for row in report_rows:
                        create_expense(session, user, space, bank, row)
                    filters = dict(desde=date(2026,11,1), hasta=date(2026,11,30), tipo='gasto',
                                   moneda='ARS', cuenta=bank, texto='', informe_gastos=True)
                    chart = expense_trend(session, user, space, bank, date(2026,11,18))
                    total = sum(Decimal(row['total']) for row in chart['items']
                                if row['mes']=='2026-11' and row['moneda']=='ARS' and row['categoria'] in ('ocio','salud'))
                    history = list_movements(session, user, space, filters | {'categorias_principales':['ocio','salud']}, None)
                    assert {row['id'] for row in history['items']} == {str(row.id) for row in report_rows[:2]}
                    assert history['totales'][0]['gastos'] == format(total, '.2f') == '15.00'
                    assert list_movements(session, user, space, filters | {'categoria':'salud'}, None)['totales'][0]['gastos'] == '6.00'
                    all_report = list_movements(session, user, space, filters, None)
                    assert all_report['totales'][0]['gastos'] == '35.50'
                    uncategorized = list_movements(session, user, space, filters | {'categoria':'sin_categoria'}, None)
                    assert [row['id'] for row in uncategorized['items']] == [str(expense.id)]
                    ordinary = list_movements(session, user, space, filters | {'informe_gastos':False}, None)
                    assert str(original.id) in {row['id'] for row in ordinary['items']}
                    secondary = list_movements(session, user, space, filters | {'informe_gastos':False,'categoria':'salud'}, None)
                    assert secondary['totales'][0]['gastos'] == '23.00'
                    report_savepoint.rollback()
                people = [
                    ExpensePersonInput(id=UUID(int=1), nombre='Persona A'),
                    ExpensePersonInput(id=UUID(int=2), nombre='Persona B'),
                ]
                for person in people:
                    save_person(session, user, space, person)
                shared = ExpenseInput(id=uuid4(), fecha='2026-11-17', descripcion='Compartido',
                                      moneda='ARS', importe='11.01', personas=[people[1].id, people[0].id])
                create_expense(session, user, space, bank, shared)
                report = list_people(session, user, space, '2026-11')
                assert [(r['persona_id'], r['total']) for r in report['totales']] == [
                    (None, '12.50'), (str(people[0].id), '5.51'), (str(people[1].id), '5.50'),
                ]
                save_person(session, user, space, ExpensePersonInput(id=people[0].id, nombre='Persona editada'))
                assert {'id': str(people[0].id), 'nombre': 'Persona editada'} in list_people(session, user, space)['personas']
                updated = edit_expense(session, user, space, bank, shared.id, ExpenseEdit(
                    original=shared, nuevo=shared.model_copy(update={'personas': []}),
                ))
                assert not updated.get('personas')
                assert list_people(session, user, space, '2026-11')['totales'] == [
                    {'persona_id': None, 'moneda': 'ARS', 'total': '23.51'},
                ]
                backdated = ExpenseInput(id=uuid4(), fecha='2026-11-16', descripcion='Carga posterior',
                                         moneda='ARS', importe='2.00')
                create_expense(session, user, space, bank, backdated)
                for order in ('carga', 'fecha'):
                    result = list_expenses(session, user, space, None, filters=ExpenseFilters(tipo='gasto', orden=order))
                    if order == 'carga':
                        assert result['items'][0]['id'] == str(backdated.id)
                    else:
                        assert result['items'][-1]['id'] == str(backdated.id)
                combined = list_expenses(session, user, space, None, filters=ExpenseFilters(tipo='todos', orden='carga'))
                assert any(row.get('pago_cuota') for row in combined['items'])
                assert combined['totales'] == [{'moneda': 'ARS', 'total': '55.51'}]
                savepoint.rollback()

        call(check_expense_kinds)
        partial=cuotas(debt['id'])['items'][0]
        assert (partial['pagado'],partial['pendiente'],partial['estado'])==('30.00','70.00','parcial')
        linked_quota=call(lambda s,u,w:installment_detail(s,u,w,q1),reader)
        assert linked_quota['pendiente']=='70.00' and linked_quota['cuenta_id']==str(bank)
        denied(lambda:call(lambda s,u,w:installment_detail(s,u,w,q1),other),403)
        denied(lambda:call(lambda s,u,w:installment_detail(s,u,w,foreign_quota)),404)
        monthly=call(lambda s,u,w:monthly_installments(s,u,w,'2024-01',day=date(2024,1,31)))
        assert monthly['totales']==[{'moneda':'ARS','cuotas':1,'cuotas_pagadas':0,'no_aplican':0,'borradores':0,'estimado':'0.00','total':'100.00','pagado':'30.00','pendiente':'70.00','vencido':'0.00'}]
        assert monthly['items'][0]['id']==q1 and not monthly['items'][0]['vencida']
        assert monthly['items'][0]['ultimo_pago'] == {'fecha': '2026-11-17', 'cuenta': 'Banco'}
        assert monthly['pagos_por_cuenta'] == [
            {'moneda': 'ARS', 'cuenta_id': str(bank), 'cuenta': 'Banco', 'importe': '30.00'},
        ]
        overdue=call(lambda s,u,w:monthly_installments(s,u,w,'2024-01',day=date(2024,2,1)))
        assert overdue['totales'][0]['vencido']=='70.00' and overdue['items'][0]['vencida']
        def february():
            return call(lambda s,u,w: monthly_installments(s,u,w,'2024-02',day=date(2024,2,1),incluir_anteriores=True))
        carried = february()
        assert carried['pendientes_anteriores'] == [{'moneda':'ARS','pendiente':'70.00'}]
        assert [row['id'] for row in carried['items']] == [q1, q2]
        assert carried['items'][0]['estado'] == 'parcial' and carried['items'][0]['vencimiento'] == '2024-01-31'
        assert carried['totales'][0]['total'] == carried['totales'][0]['pendiente'] == '100.00'
        assert carried['totales'][0]['pagado'] == '0.00' and 'pagos_por_cuenta' not in carried
        unpaid_month = call(lambda s,u,w:monthly_installments(s,u,w,'2024-02'))['items'][0]
        assert unpaid_month['cuenta_prevista'] == 'Banco'
        assert unpaid_month['vencimiento']=='2024-02-29' and 'ultimo_pago' not in unpaid_month
        assert call(lambda s,u,w:monthly_installments(s,u,w,'2023-12'))=={'mes':'2023-12','items':[],'totales':[],'next_offset':None}
        assert call(lambda s,u,w:monthly_installments(s,u,w,'2024-01'),reader)==call(lambda s,u,w:monthly_installments(s,u,w,'2024-01'))
        denied(lambda:call(lambda s,u,w:monthly_installments(s,u,w,'2024-01'),other),403)
        today=call(lambda s,u,w:due_overview(s,u,w,date(2024,1,31)))
        assert today['grupos']['hoy']['items'][0]['id']==q1
        assert today['grupos']['hoy']['totales']==[{'moneda':'ARS','pendiente':'70.00'}]
        assert today['grupos']['vencidas']['cantidad']==0
        assert today['resumen_mes']==[{'moneda':'ARS','pagado':'30.00','pendiente':'70.00'}]
        overview = call(lambda s,u,w:today_overview(s,u,w,date(2026,11,17)))
        assert overview['saldos']['totales'][0] == {
            'moneda': 'ARS', 'ingresos': '1000.00', 'gastos': '30.00',
            'transferencias_entrada': '0.00', 'transferencias_salida': '0.00',
            'saldo': '770.00', 'saldo_inicial': '-200.00', 'activos': '970.00',
            'saldos_negativos': '200.00',
        }
        assert overview['presupuesto']=={'limites':{'diario':None,'semanal':None},
            'gastos':[]}
        tomorrow=call(lambda s,u,w:due_overview(s,u,w,date(2024,2,1)))
        assert tomorrow['grupos']['vencidas']['items'][0]['id']==q1
        denied(lambda:pay(q1,payment(id=original.id,importe='31')),409)
        denied(lambda:pay(q2,original),409)
        denied(lambda:pay(q1,payment(importe='70.01')),409)
        denied(lambda:pay(q1,original,editor),409)
        general=ExpenseInput(id=uuid4(),fecha='2026-11-17',descripcion='General',moneda='ARS',importe='1')
        call(lambda s,u,w:create_expense(s,u,w,bank,general))
        denied(lambda:pay(q1,payment(id=general.id,importe='1')),409)
        assert balance()=='969.00'
        def compete(_):
            try:return pay(q1,payment(importe='60'))
            except HTTPException as e:assert e.status_code==409;return None
        with ThreadPoolExecutor(max_workers=2) as pool:results=list(pool.map(compete,range(2)))
        assert sum(r is not None for r in results)==1 and balance()=='909.00'
        assert february()['pendientes_anteriores'] == [{'moneda':'ARS','pendiente':'10.00'}]
        pay(q1,payment(importe='10'))
        assert 'pendientes_anteriores' not in february() and [row['id'] for row in february()['items']] == [q2]
        assert balance()=='899.00'
        assert cuotas(debt['id'])['items'][0]['estado']=='pagada'
        remaining=next(r for r in listed() if r['id']==debt['id'])
        assert remaining['cuotas_pagadas']==1 and remaining['pendiente']=='200.00'
        # La transaccion revierte gasto y enlace aunque el fallo ocurra despues del pago.
        try:
            with runtime_transaction(runtime,usuario_id=owner,espacio_id=owner) as s:
                pay_installment(s,owner,owner,q2,payment(importe='20'))
                raise RuntimeError('rollback de prueba')
        except RuntimeError:pass
        assert balance()=='899.00' and cuotas(debt['id'])['items'][1]['pagado']=='0.00'
        pay(q2,payment(importe='100'));pay(q3,payment(fecha='2026-09-20',importe='100'))
        finished=next(r for r in listed() if r['id']==debt['id'])
        assert finished['cuotas_pagadas']==3 and finished['pendiente']=='0.00' and finished['proximo_vencimiento'] is None
        assert balance()=='699.00'
        def trend(session, user, space):
            return commitment_payment_trend(session, user, space, debt['id'], date(2026, 11, 30))
        report = call(trend, reader)
        assert len(report['items']) == 12 and report['items'][0] == {'mes': '2025-12', 'total': '0.00'}
        assert report['items'][-3:] == [
            {'mes': '2026-09', 'total': '100.00'},
            {'mes': '2026-10', 'total': '0.00'},
            {'mes': '2026-11', 'total': '200.00'},
        ]
        denied(lambda: call(trend, other), 403)
        denied(lambda: call(lambda s,u,w: commitment_payment_trend(s,u,w,outside['id'])), 404)
        settled=call(lambda s,u,w:monthly_installments(s,u,w,'2024-01'))
        assert settled['totales'][0]['cuotas_pagadas']==1 and settled['totales'][0]['vencido']=='0.00'
        assert settled['totales'][0]['pendiente']=='0.00'
        # Un pago no se puede alterar desde Gastos ni por UPDATE runtime.
        source=call(lambda s,u,w:s.execute(text('SELECT * FROM public.gastos WHERE id=:id'),{'id':original.id}).mappings().one())
        edit_original=ExpenseInput(id=original.id,fecha=source['fecha'].isoformat(),descripcion=source['descripcion'],moneda='ARS',importe='30.00')
        changed=ExpenseInput(**(edit_original.model_dump(mode='json')|{'importe':'31.00'}))
        denied(lambda:call(lambda s,u,w:edit_expense(s,u,w,bank,original.id,ExpenseEdit(original=edit_original,nuevo=changed))),409)
        assert call(lambda s,u,w:s.execute(text('UPDATE public.gastos SET importe=31 WHERE id=:id'),{'id':original.id}).rowcount)==0
        assert balance()=='699.00'
        # El resumen no se limita a la primera pagina de pagos ni de cuotas.
        micro=create(body(nombre='Muchos pagos',total_cuotas=1))
        microq=cuotas(micro['id'])['items'][0]['id']
        for _ in range(101):pay(microq,payment(importe='0.10'))
        first=call(lambda s,u,w:list_payments(s,u,w,microq));following=call(lambda s,u,w:list_payments(s,u,w,microq,first['next_offset']))
        assert len(first['items'])==100 and len(following['items'])==1
        assert len({r['id'] for r in first['items']+following['items']})==101
        assert cuotas(micro['id'])['items'][0]['pagado']=='10.10' and balance()=='688.90'
        long=create(body(nombre='Calendario largo',total_cuotas=101),editor)
        first=cuotas(long['id']);following=cuotas(long['id'],first['next_offset'])
        assert len(first['items'])==100 and len(following['items'])==1 and following['items'][0]['numero']==101
        assert len(listed())==3
        assert call(lambda s,u,w:list_commitments(s,u,w),reader)==call(lambda s,u,w:list_commitments(s,u,w))
        denied(lambda:call(lambda s,u,w:list_payments(s,u,w,q1),other),403)
        with runtime.begin() as c:
            for table in ['compromisos','cuotas','pagos_cuota']:assert c.execute(text(f'SELECT count(*) FROM public.{table}')).scalar_one()==0
        sql_denied(lambda:call(lambda s,u,w:s.execute(text('DELETE FROM public.pagos_cuota'))),'42501')
        # Ambas FK del pago preservan el espacio, incluso como migrator.
        with migrator.begin() as c:
            foreign_expense=uuid4()
            c.execute(text("""INSERT INTO public.gastos(id,espacio_id,cuenta_id,usuario_id,fecha,descripcion,moneda,importe)
                VALUES (:id,:s,:a,:u,'2026-11-17','Otro','ARS',1)"""),{'id':foreign_expense,'s':other,'a':foreign,'u':other})
        for expense_id,quota_id in [(foreign_expense,q1),(general.id,foreign_quota)]:
            try:
                with migrator.begin() as c:c.execute(text('INSERT INTO public.pagos_cuota(id,espacio_id,cuota_id) VALUES (:id,:s,:q)'),{'id':expense_id,'s':owner,'q':quota_id})
            except DBAPIError as e:assert e.orig.sqlstate=='23503'
            else:raise AssertionError('Pago cruzado aceptado')
        # Totales completos por moneda aunque la pagina tenga solo 100 cuotas.
        batch=[]
        for index in range(101):
            batch.append(create(body(nombre='Mensual '+str(index),moneda='USD' if index%2 else 'ARS',
                importe='0.10',total_cuotas=1,primer_vencimiento='2040-12-31')))
        paged=call(lambda s,u,w:monthly_installments(s,u,w,'2040-12'))
        next_page=call(lambda s,u,w:monthly_installments(s,u,w,'2040-12',paged['next_offset']))
        assert len(paged['items'])==100 and len(next_page['items'])==1
        assert len({r['id'] for r in paged['items']+next_page['items']})==101
        assert paged['totales']==next_page['totales']
        assert [(t['moneda'],t['cuotas'],t['total']) for t in paged['totales']]==[('ARS',51,'5.10'),('USD',50,'5.00')]
        empty_page=call(lambda s,u,w:monthly_installments(s,u,w,'2040-12',200))
        assert not empty_page['items'] and empty_page['totales']==paged['totales']
        assert all(r['espacio_id']==str(owner) for r in paged['items'])
        overview_day=date(2040,12,31)
        week_end=overview_day+timedelta(days=6-overview_day.weekday())
        for name,due in [('Domingo',week_end),('Próxima semana',week_end+timedelta(days=1))]:
            create(body(nombre=name,importe='25.00',total_cuotas=1,primer_vencimiento=due.isoformat()))
        omit=create(body(nombre='No corresponde',importe='99.00',total_cuotas=1,primer_vencimiento=overview_day.isoformat()))
        omit_id=UUID(cuotas(omit['id'])['items'][0]['id'])
        call(lambda s,u,w:skip_installment(s,u,w,omit_id,1))
        read=lambda s,u,w:due_overview(s,u,w,overview_day)
        result=call(read)
        assert call(read,reader)==result
        denied(lambda:call(read,other),403)
        assert result['fin_semana']==week_end.isoformat()
        assert result['grupos']['hoy']['cantidad']==101 and len(result['grupos']['hoy']['items'])==20
        assert result['grupos']['hoy']['totales']==[{'moneda':'ARS','pendiente':'5.10'},{'moneda':'USD','pendiente':'5.00'}]
        assert [q['nombre'] for q in result['grupos']['semana']['items']]==['Domingo']
        assert create(payload)['cuotas_pagadas']==3
        with migrator.begin() as c:c.execute(text('DELETE FROM public.miembros_espacio WHERE usuario_id=:u AND espacio_id=:s'),{'u':editor,'s':owner})
        denied(lambda:create(body(),editor),403)
        print('OK: planes finitos, calendario anclado, pagos parciales, reintentos y sobrepago concurrente, rollback atomico, gastos inmutables, >100 pagos/cuotas y RLS.',flush=True)
        loan = body(nombre='Préstamo', importe='3000', sistema_amortizacion='aleman', tna='12',
                    primer_vencimiento='2028-01-31')
        debt = create(loan)
        assert debt['total']=='3060.00' and debt['sistema_amortizacion']=='aleman' and debt['tna']=='12'
        assert create(loan)==debt
        denied(lambda:create(body(id=loan.id, nombre='Préstamo', importe='3000', sistema_amortizacion='aleman',
                                  tna='13', primer_vencimiento='2028-01-31')),409)
        rows = cuotas(debt['id'])['items']
        assert [r['vencimiento'] for r in rows]==['2028-01-31','2028-02-29','2028-03-31']
        assert [(r['capital'],r['interes'],r['importe'],r['saldo_capital']) for r in rows]==[
            ('1000.00','30.00','1030.00','2000.00'),
            ('1000.00','20.00','1020.00','1000.00'),
            ('1000.00','10.00','1010.00','0.00'),
        ]
        first = rows[0]
        denied(lambda:call(lambda s,u,w:skip_installment(s,u,w,first['id'],first['version'])),409)
        previous_balance = Decimal(balance())
        pay(first['id'],payment(importe='30'))
        assert Decimal(balance())==previous_balance-Decimal('30')
        updated=cuotas(debt['id'])['items'][0]
        assert updated['estado']=='parcial' and updated['saldo_capital']==first['saldo_capital']
        denied(lambda:cuotas(debt['id'],who=other,space=other),404)

        fixed = create(body(nombre='Cuota puntual', primer_vencimiento='2031-01-10'))
        to_correct = cuotas(fixed['id'])['items'][0]
        before_correction = balance()

        def correct(importe, version=to_correct['version'], who=owner, quota=to_correct['id']):
            return call(lambda s, u, w: correct_installment_amount(
                s, u, w, UUID(quota), InstallmentAmountInput(importe=importe, version=version),
            ), who)

        denied(lambda: correct('75', who=reader), 403)
        denied(lambda: correct('75', quota=first['id'], version=first['version']), 409)
        changed_amount = correct('75')
        assert changed_amount['version'] == to_correct['version'] + 1
        assert changed_amount['importe'] == '75.00' and correct('75') == changed_amount
        denied(lambda: correct('80'), 409)
        assert balance() == before_correction
        assert listed(fixed['id'])[0]['proxima_cuota'] == {'importe': '75.00', 'estimada': False}
        # La primera página está ordenada por UUID y puede excluir este compromiso.
        [revision] = listed(UUID(fixed['id']))
        assert (revision['importe'], revision['total'], revision['pendiente'], revision['cuotas_ajustadas']) == (
            '100.00', '275.00', '275.00', 1,
        )
        assert [row['importe'] for row in cuotas(fixed['id'])['items']] == ['75.00', '100.00', '100.00']
        denied(lambda: pay(to_correct['id'], payment(importe='100')), 409)
        pay(to_correct['id'], payment(importe='30'))
        partial_balance = balance()
        denied(lambda: correct('29.99', version=changed_amount['version']), 409)
        revised = correct('65', version=changed_amount['version'])
        partial = cuotas(fixed['id'])['items'][0]
        assert (partial['importe'], partial['pagado'], partial['pendiente'], partial['estado']) == (
            '65.00', '30.00', '35.00', 'parcial',
        )
        assert balance() == partial_balance
        assert [row['importe'] for row in cuotas(fixed['id'])['items'][1:]] == ['100.00', '100.00']
        denied(lambda: pay(to_correct['id'], payment(importe='35.01')), 409)
        pay(to_correct['id'], payment(importe='35'))
        denied(lambda: correct('80', version=revised['version']), 409)
        assert Decimal(before_correction) - Decimal(balance()) == Decimal('65.00')
        assert listed(fixed['id'])[0]['proxima_cuota'] == {'importe': '100.00', 'estimada': False}

        invalid=body(importe='0.01', sistema_amortizacion='frances', tna='12')
        denied(lambda:create(invalid),422)
        assert listed(invalid.id) == []
        summary_user, summary_account = uuid4(), uuid4()
        with runtime_transaction(runtime, usuario_id=summary_user) as session:
            session.execute(text('SELECT public.crear_espacio_personal()'))
        call(lambda s,u,w:create_account(s,u,w,AccountInput(id=summary_account,nombre='Resumen')),
             summary_user,summary_user)

        def seed_summary(session, actor, workspace):
            for _ in range(101):
                create_commitment(session,actor,workspace,body(cuenta_id=summary_account,total_cuotas=1))
            return create_commitment(session,actor,workspace,body(
                cuenta_id=summary_account,moneda='USD',importe='40',total_cuotas=1,primer_vencimiento='2024-02-15'))

        usd = call(seed_summary,summary_user,summary_user)
        usd_quota = cuotas(usd['id'],who=summary_user,space=summary_user)['items'][0]['id']
        pay(usd_quota,payment(cuenta_id=summary_account,importe='10'),summary_user,summary_user)
        expected = [{'moneda':'ARS','pendiente':'10100.00'},{'moneda':'USD','pendiente':'30.00'}]
        scheduled = []
        for offset, size, next_offset in ((0,100,100),(100,2,None),(200,0,None)):
            page = call(lambda s,u,w:list_commitments(s,u,w,offset),summary_user,summary_user)
            assert len(page['items'])==size and page['next_offset']==next_offset
            assert page['totales']==expected
            scheduled.extend(page['items'])
        assert [row['proximo_vencimiento'] for row in scheduled] == ['2024-01-31'] * 101 + ['2024-02-15']
        assert scheduled[-1]['id'] == usd['id']
        other_totals = call(lambda s,u,w:list_commitments(s,u,w),other,other)['totales']
        assert other_totals==[{'moneda':'ARS','pendiente':'300.00'}]
    finally:
        with migrator.begin() as c:
            for table in ['pagos_cuota','cuotas','compromisos','gastos','ingresos','cuentas']:
                for user in users:c.execute(text(f'DELETE FROM public.{table} WHERE espacio_id=:u'),{'u':user})
            for user in users:c.execute(text('DELETE FROM public.miembros_espacio WHERE usuario_id=:u OR espacio_id=:u'),{'u':user})
            for user in users:
                c.execute(text('DELETE FROM public.espacios WHERE id=:u'),{'u':user})
                c.execute(text('DELETE FROM public.perfiles WHERE usuario_id=:u'),{'u':user})
        runtime.dispose();migrator.dispose()
