import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Commitments,type Commitment,type Installment,type InstallmentReminder } from './commitments';
import { AuthSession } from './auth-session';
describe('Deudas fijas',()=>{
  afterEach(()=>{localStorage.clear();vi.useRealTimers();vi.restoreAllMocks();});
  async function setup(reminder?: InstallmentReminder){
    const debt:Commitment={id:'debt',espacio_id:'s',cuenta_id:'bank',nombre:'Casa',moneda:'ARS',importe:'100.00',categoria:null,primer_vencimiento:'2026-11-30',total_cuotas:2,cuotas_pagadas:0,total:'200.00',pagado:'0.00',pendiente:'200.00',proximo_vencimiento:'2026-11-30'};
    const quota:Installment={id:'quota',espacio_id:'s',compromiso_id:'debt',numero:1,vencimiento:'2026-11-30',importe:'100.00',pagado:'0.00',pendiente:'100.00',estado:'pendiente',vencida:false};
    const request=vi.fn().mockImplementation(async(method,path,body)=>method==='POST'?path.includes('/payments')?{...body,espacio_id:'s',cuota_id:'quota',moneda:'ARS'}:debt:
      path.includes('/installment-drafts?')?{borradores:0,items:[],next_offset:null}:path.includes('/installments?month=')?{mes:new URL('https://local'+path).searchParams.get('month'),items:[],totales:[],next_offset:null}:
      path.endsWith('/installments/quota')?{...quota,nombre:'Casa',moneda:'ARS',cuenta_id:'bank'}:
      path.endsWith('/commitments/debt')?debt:path.includes('/installments?')?{items:[quota],next_offset:null}:path.includes('/payments?')?{items:[],next_offset:null}:{items:[debt],next_offset:null});
    TestBed.configureTestingModule({imports:[Commitments],providers:[{provide:AuthSession,useValue:{accountRequest:request}}]});
    const f=TestBed.createComponent(Commitments);f.componentRef.setInput('space','s');f.componentRef.setInput('accounts',[{id:'bank',nombre:'Banco'}]);
    if (reminder) f.componentRef.setInput('reminder', reminder);
    f.detectChanges();await f.whenStable();f.detectChanges();return {f,c:f.componentInstance,request,debt,quota};
  }
  it('muestra el equivalente USD de la próxima cuota en la tarjeta y en Pagos', async () => {
    const { f, c, debt, quota } = await setup();
    const corrected = { ...debt, proxima_cuota: { importe: '150.00', estimada: false } };
    f.componentRef.setInput('referenceRate', '1000');
    c.items.set([corrected]);
    c.selected.set(corrected);
    c.installments.set([{ ...quota, importe: '150.00' }]);
    c.quota.set({ ...quota, importe: '150.00' });
    f.detectChanges();
    for (const selector of ['.next-quota-amount', '.quota-payment-amount']) {
      const amount = f.nativeElement.querySelector(selector);
      expect(amount.textContent).toContain('ARS 150,00');
      expect(amount.textContent).toContain('≈ USD 0,15');
    }
    c.hidden.set(true);
    f.detectChanges();
    expect(f.nativeElement.querySelector('.next-quota-amount .debt-equivalent')).toBeNull();
    expect(f.nativeElement.querySelector('.quota-payment-amount .debt-equivalent')).toBeNull();
  });

  it.each([
    ['2026-11', '2026-12'],
    ['2026-10', '2026-10'],
  ])('al cambiar de mes mantiene el historial y actualiza el mes vigente: %s', async (selected, expected) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T02:59:59Z'));
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const { f, c, request } = await setup();
    c.month = selected;
    await c.loadMonth();
    request.mockClear();

    visibility.mockReturnValue(true);
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request).not.toHaveBeenCalled();

    visibility.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await f.whenStable();
    f.detectChanges();
    expect(c.appliedMonth()).toBe(expected);
    expect(c.month).toBe(expected);
    expect(request).toHaveBeenCalledWith('GET', '/api/spaces/s/installments?month=' + expected + '&offset=0&incluir_anteriores=true');
    expect(request).toHaveBeenCalledWith('GET', '/api/spaces/s/installment-drafts?offset=0');
    expect(request.mock.calls.every(([method]) => method === 'GET')).toBe(true);
  });

  it('regresa al mes actual desde el resumen histórico y permite reintentar si falla', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-03T15:00:00Z'));
    const { f, c, request } = await setup();
    c.month = '2026-10';
    await c.loadMonth();
    f.detectChanges();
    expect(c.appliedMonth()).toBe('2026-10');
    const back = () => Array.from((f.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('.month-nav button'))
      .find(button => button.textContent?.trim() === 'Volver a este mes');

    request.mockRejectedValueOnce(new Error('Fallo de red'));
    back()!.click();
    await f.whenStable();
    f.detectChanges();
    expect(c.appliedMonth()).toBe('2026-10');
    expect(c.monthError()).toBeTruthy();
    back()!.click();
    await f.whenStable();
    f.detectChanges();
    expect(c.appliedMonth()).toBe('2026-12');
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/s/installments?month=2026-12&offset=0&incluir_anteriores=true');
    expect(back()).toBeUndefined();
  });

  it('abre el formulario de la cuota del aviso sin enviar un pago', async () => {
    const {f, c, request} = await setup({ action: 'pago', quota: 'quota', month: '2026-11' });
    await vi.waitFor(() => expect(c.quota()?.id).toBe('quota'));
    f.detectChanges();
    await f.whenStable();
    expect(c.appliedMonth()).toBe('2026-11');
    expect(f.nativeElement.querySelector('#payment-amount').value).toBe('100,00');
    expect(request.mock.calls.every(([method]) => method === 'GET')).toBe(true);
  });
  it('muestra saldos globales y actualiza el detalle fuera de la página visible', async () => {
    const {f,c,request,debt}=await setup();
    await c.choose(debt);
    request.mockResolvedValueOnce({
      items:[],next_offset:null,totales:[{moneda:'ARS',pendiente:'1250.00'},{moneda:'USD',pendiente:'30.00'}],
    }).mockResolvedValueOnce({...debt,pagado:'30.00',pendiente:'170.00'});
    await c.load();
    f.detectChanges();
    expect(f.nativeElement.querySelector('[aria-label="Saldo pendiente por moneda"]').textContent).toContain('1.250,00');
    expect(f.nativeElement.textContent).toContain('Pendiente: 170,00');
    expect(request.mock.calls.at(-1)).toEqual(['GET','/api/spaces/s/commitments/debt']);
  });
  it.each([
    [false, 'No hay gastos mensuales activos que comiencen en este mes o antes.'],
    [true, 'Los gastos mensuales activos ya tienen sus cuotas para este mes.'],
  ])('explica la apertura sin cuotas nuevas con recurrencias activas: %s', async (hay_recurrentes, notice) => {
    const {f, c, request} = await setup();
    c.month = '2026-12';
    request.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('/installment-months/open')) return { mes: '2026-12', creadas: 0, hay_recurrentes };
      if (path.includes('/installment-drafts')) return { borradores: 0, items: [], next_offset: null };
      return { mes: '2026-12', items: [], totales: [], next_offset: null };
    });
    await c.openInstallmentMonth();
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain(notice);
    expect(f.nativeElement.querySelector('.draft-review').textContent).toContain('Los gastos mensuales de monto fijo aparecen en los vencimientos');
  });
  it('explica dónde quedan las cuotas fijas cuando el contador de estimados está en cero', async () => {
    const { f } = await setup();
    const review = f.nativeElement.querySelector('.draft-review');
    expect(review.textContent).toContain('Montos por confirmar · 0');
    expect(review.textContent).toContain('Las de importe fijo aparecen directamente en los vencimientos.');
    expect(review.textContent).toContain('seleccioná «Abrir mes»');
  });
  it('abre el alta de un gasto mensual desde el estado sin estimados', async () => {
    const { f, c, request } = await setup();
    request.mockClear();
    const button = Array.from<HTMLButtonElement>(f.nativeElement.querySelectorAll('.draft-review button'))
      .find(element => element.textContent.includes('Agregar un gasto mensual'))!;
    button.click();
    f.detectChanges();
    expect(c.indefinite).toBe(true);
    expect(f.nativeElement.querySelector('#new-commitment-title')).toBeTruthy();
    expect(request).not.toHaveBeenCalled();
  });

  it('revisa estimados del mes consultado sin generar cuotas', async () => {
    const { f, c, request, quota } = await setup();
    c.month = '2026-11';
    request.mockResolvedValueOnce({ mes: '2026-11', items: [], next_offset: null, totales: [
      { moneda: 'ARS', total: '0.00', cuotas: 1, cuotas_pagadas: 0, pagado: '0.00',
        pendiente: '0.00', vencido: '0.00', borradores: 1, estimado: '100.00' },
    ] });
    await c.loadMonth();
    c.month = '2026-12';
    f.detectChanges();
    const button = Array.from<HTMLButtonElement>(f.nativeElement.querySelectorAll('button'))
      .find(element => element.textContent.includes('Revisar estimados de este mes'))!;
    request.mockClear().mockImplementation(async (_method: string, path: string) => {
      if (path.includes('/installment-drafts?')) return {
        borradores: 1, items: [{ ...quota, nombre: 'Luz', estimado: true }], next_offset: null,
      };
      return path.includes('/installments?month=') ?
        { mes: '2026-11', items: [], totales: [], next_offset: null } : { items: [], next_offset: null };
    });
    button.click();
    await f.whenStable();
    expect(request.mock.calls).toEqual([['GET', '/api/spaces/s/installment-drafts?offset=0&month=2026-11']]);
    expect(c.draftMonth()).toBe('2026-11');
    c.draftValues[quota.id].amount = '120';
    await c.confirmDrafts();
    expect(request).toHaveBeenCalledWith('GET', '/api/spaces/s/installments?month=2026-11&offset=0&incluir_anteriores=true');
    expect(c.appliedMonth()).toBe('2026-11');
  });

  it('abre el mes y confirma solo los importes completados', async () => {
    const {f, c, request, quota} = await setup();
    c.month = '2026-12';
    const first = { ...quota, estimado: true, version: 1, nombre: 'Luz', moneda: 'ARS', cuenta_id: 'bank' };
    const second = { ...first, id: 'water', nombre: 'Agua' };
    let confirmed = false;
    request.mockImplementation(async (_method: string, path: string) => {
      if (path.includes('/installment-months/open')) return { mes: '2026-12', creadas: 3, estimadas: 2 };
      if (path.includes('/installment-confirmations')) {
        confirmed = true;
        return { confirmadas: [first.id] };
      }
      if (path.includes('/installment-drafts')) return {
        items: confirmed ? [second] : [first, second], borradores: confirmed ? 1 : 2, next_offset: null,
      };
      return { mes: '2026-12', items: [], totales: [], next_offset: null };
    });
    await c.openInstallmentMonth();
    f.detectChanges();
    expect(request).toHaveBeenCalledWith('POST', '/api/spaces/s/installment-months/open?month=2026-12');
    expect(request).toHaveBeenCalledWith('GET', '/api/spaces/s/installment-drafts?offset=0&month=2026-12');
    expect(c.notice()).toContain('1 con importe definido y 2 por confirmar.');
    expect(c.draftValues[first.id].amount).toBe('');
    expect(c.draftValues[second.id].amount).toBe('');
    const firstButton = f.nativeElement.querySelector('button[aria-label="Usar estimado de Luz"]');
    expect(firstButton).not.toBeNull();
    firstButton.click();
    expect(c.draftValues[first.id].amount).toBe(first.importe);
    expect(c.draftValues[second.id].amount).toBe('');
    expect(c.draftDirty).toBe(true);
    c.draftValues[first.id].amount = '135,20';
    c.useDraftEstimate(first);
    await c.confirmDrafts();
    expect(request).toHaveBeenCalledWith('POST', '/api/spaces/s/installment-confirmations',
      { items: [{ id: first.id, importe: '135.20', version: 1 }] });
    expect(c.draftCount()).toBe(1);
    expect(c.draftValues[second.id].amount).toBe('');
  });
  it('envía la corrección con la versión de la cuota y actualiza el resumen', async () => {
    const {f, c, request, debt, quota} = await setup();
    await c.choose(debt);
    await c.selectQuota({ ...quota, version: 3 });
    c.startAmountCorrection({ ...quota, version: 3 });
    f.detectChanges();
    expect(f.nativeElement.querySelector('#corrected-quota-amount')).not.toBeNull();
    c.correctedAmount = '0';
    const before = request.mock.calls.length;
    await c.saveAmountCorrection();
    expect(request).toHaveBeenCalledTimes(before);
    c.correctedAmount = '75,25';
    await c.saveAmountCorrection();
    expect(request).toHaveBeenCalledWith('POST', '/api/spaces/s/installments/quota/amount',
      { importe: '75.25', version: 3 });
    expect(c.correcting()).toBeNull();
  });
  it('calcula el total como centavos exactos y conserva UUID al reintentar el alta',async()=>{
    const {c,request}=await setup();c.name='Casa';c.account='bank';c.amount='250,10';c.count=10;
    expect(c.total()).toBe('2.501,00');request.mockRejectedValue(new Error());await c.save();await c.save();
    const writes=request.mock.calls.filter(row=>row[0]==='POST');expect(writes[0][2]).toEqual(writes[1][2]);expect(writes[0][2].importe).toBe('250.10');
  });
  it('envía capital y TNA del préstamo y muestra el desglose programado', async () => {
    const {f,c,request,debt,quota}=await setup();
    c.name='Préstamo';c.account='bank';c.amount='3000,00';c.count=3;
    c.loanSystem='aleman';c.loanRate='12,50';
    expect(c.total()).toBeNull();
    await c.save();
    const write=request.mock.calls.find(row=>row[0]==='POST');
    expect(write?.[2]).toMatchObject({sistema_amortizacion:'aleman',tna:'12.50',importe:'3000.00',total_cuotas:3});
    await c.choose({...debt,sistema_amortizacion:'aleman',tna:'12.5',importe:'3000.00',total:'3062.50'});
    const scheduled={...quota,capital:'1000.00',interes:'30.00',saldo_capital:'2000.00'};
    c.installments.set([scheduled]);
    await c.selectQuota(scheduled);
    f.detectChanges();
    const cost: HTMLElement = f.nativeElement.querySelector('[aria-label="Costo total del préstamo"]');
    expect(Array.from(cost.querySelectorAll('dd'), entry => entry.textContent)).toEqual([
      'ARS 3.000,00', 'ARS 62,50', 'ARS 3.062,50',
    ]);
    expect(f.nativeElement.textContent).toContain('Saldo de capital según el plan');
    expect(f.nativeElement.textContent).not.toContain('Marcar como «No aplica»');
    expect(f.nativeElement.querySelector('#payment-amount')).not.toBeNull();
  });
  it('envía el índice y la última cuota sin presentar un total fijo', async () => {
    const {c,request}=await setup();
    c.name='Terreno';c.account='bank';c.amount='100,50';c.count=3;c.indexed=true;c.indexName=' CAC ';
    expect(c.total()).toBeNull();
    request.mockRejectedValue(new Error());
    await c.save();await c.save();
    const writes=request.mock.calls.filter(row=>row[0]==='POST');
    expect(writes[0][2]).toEqual(writes[1][2]);
    expect(writes[0][2]).toMatchObject({indice_ajuste:'CAC',importe:'100.50',total_cuotas:3});
    c.indexed=false;await c.save();
    const fixed=request.mock.calls.filter(row=>row[0]==='POST')[2][2];
    expect(fixed.indice_ajuste).toBeUndefined();
    expect(fixed.id).not.toBe(writes[0][2].id);
  });
  it('muestra una cuota provisoria y habilita el pago con el valor recalculado', async () => {
    const {f,c,request,debt,quota}=await setup();
    await c.choose({...debt,indice_ajuste:'CAC'});
    await c.selectQuota({...quota,pendiente_ajuste:true});
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Importe provisorio');
    const goToIndex = Array.from<HTMLButtonElement>(f.nativeElement.querySelectorAll('button'))
      .find(button => button.textContent.trim() === 'Ir a índices de ajuste')!;
    request.mockResolvedValueOnce({ items: [], next_offset: null });
    goToIndex.click();
    f.detectChanges();
    await f.whenStable();
    const indexPanel: HTMLElement = f.nativeElement.querySelector('app-adjustment-indices');
    expect(indexPanel.closest('details')?.open).toBe(true);
    expect(document.activeElement).toBe(indexPanel.closest('details')?.querySelector('summary'));
    expect(f.nativeElement.querySelector('#payment-amount')).toBeNull();
    await c.pay();
    expect(request.mock.calls.some(row=>row[0]==='POST')).toBe(false);
    request.mockResolvedValueOnce({items:[{...quota,importe:'110.00',pendiente:'110.00'}],next_offset:null});
    await c.loadInstallments();
    f.detectChanges();
    expect(f.nativeElement.querySelector('#payment-amount')).not.toBeNull();
    expect(c.payAmount).toBe('110.00');
  });
  it('conserva el identificador de pago ante respuesta perdida',async()=>{
    const {c,request,debt,quota}=await setup();await c.choose(debt);await c.selectQuota(quota);c.payAmount='30,00';
    request.mockRejectedValue(new Error());await c.pay();await c.pay();
    const writes=request.mock.calls.filter(row=>row[0]==='POST');
    expect(writes).toHaveLength(2);expect(writes[0][2]).toEqual(writes[1][2]);expect(writes[0][2].importe).toBe('30.00');
    expect(c.payDirty).toBe(true);
  });
  it('rechaza pagos superiores al pendiente y actualiza el contenedor al guardar',async()=>{
    const {c,request,debt,quota}=await setup();await c.choose(debt);await c.selectQuota(quota);
    c.payAmount='101';await c.pay();expect(request.mock.calls.some(row=>row[0]==='POST')).toBe(false);
    const changed=vi.fn();c.changed.subscribe(changed);c.payAmount='30';await c.pay();
    expect(changed).toHaveBeenCalledOnce();expect(c.lastPayment()!.importe).toBe('30.00');
    expect(c.receiptPath(c.lastPayment()!)).toBe('/api/spaces/s/accounts/bank/expenses/'+c.lastPayment()!.id+'/receipts');
  });
  it('protege un pago en borrador al cambiar de cuota y oculta dinero',async()=>{
    const {f,c,debt,quota}=await setup();await c.choose(debt);await c.selectQuota(quota);c.payDirty=true;c.payAmount='30';
    await c.selectQuota({...quota,id:'other'});expect(c.quota()!.id).toBe('quota');expect(c.payAmount).toBe('30');
    window.dispatchEvent(new CustomEvent('gastos-privacy',{detail:true}));f.detectChanges();
    expect(f.nativeElement.textContent).not.toContain('200,00');expect(f.nativeElement.querySelector('#payment-amount')).toBeNull();
  });
  it('ignora el guardado al destruir la pantalla',async()=>{
    const {f,c,request}=await setup();let finish!:(v:unknown)=>void;request.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    c.name='Casa';c.account='bank';c.amount='10';const task=c.save();f.destroy();finish({});await task;
    expect(c.notice()).toBe('');
  });
  it('muestra la última cotización y los equivalentes en USD para cuotas en ARS', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-11T15:00:00Z'));
    const { f, c, request, quota } = await setup();
    expect(f.nativeElement.querySelector('.debt-quote').textContent).toContain('Cargá una cotización');
    expect(f.nativeElement.querySelector('app-usd-reference-editor')).not.toBeNull();

    request.mockResolvedValue({ mes: '2026-11', items: [
      { ...quota, nombre: 'Casa', moneda: 'ARS', importe: '1500.00', pagado: '300.00', pendiente: '1200.00' },
      { ...quota, id: 'dollars', nombre: 'Cuota USD', moneda: 'USD' },
      { ...quota, id: 'skipped', nombre: 'No aplica', moneda: 'ARS', estado: 'no_aplica' },
    ], totales: [
      { moneda: 'ARS', cuotas: 1, cuotas_pagadas: 0, total: '1500.00', pagado: '300.00', pendiente: '1200.00', vencido: '1200.00' },
    ], next_offset: null });
    await c.loadMonth(false, '2026-11');
    f.componentRef.setInput('referenceRate', '1500');
    f.componentRef.setInput('referenceDate', '2026-12-10');
    f.detectChanges();

    const quote = f.nativeElement.querySelector('.debt-quote');
    expect(quote.textContent).toContain('1 USD = ARS 1.500');
    expect(quote.querySelector('time').textContent).toBe('10/12/2026');
    expect(quote.textContent).toContain('Última disponible');
    const rows: NodeListOf<HTMLTableRowElement> = f.nativeElement.querySelectorAll('.month-ledger tbody tr');
    expect([...rows[0].querySelectorAll('.debt-equivalent')].map(el => el.textContent?.trim()))
      .toEqual(['≈ USD 1,00', '≈ USD 0,20', '≈ USD 0,80']);
    expect(rows[1].querySelector('.debt-equivalent')).toBeNull();
    expect(rows[2].querySelector('.debt-equivalent')).toBeNull();
    expect(f.nativeElement.querySelector('.stat-pending .debt-equivalent').textContent).toContain('USD 0,80');

    request.mockResolvedValueOnce({ cotizacion: { fecha: '2026-12-11', tasa: '1600.0000' } });
    await c.refreshDebtQuote();
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/s/usd-reference', undefined);
    f.componentRef.setInput('referenceRate', '1600');
    f.componentRef.setInput('referenceDate', '2026-12-11');
    f.detectChanges();
    expect(quote.textContent).not.toContain('Última disponible');
    expect(rows[0].querySelector('[data-label="Falta"]')?.textContent).toContain('USD 0,75');

    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    f.detectChanges();
    expect(f.nativeElement.querySelector('.debt-quote')).toBeNull();
    expect(f.nativeElement.querySelector('.debt-equivalent')).toBeNull();
  });

  it('muestra totales por moneda y oculta importes con privacidad',async()=>{
    const {f,c,request,quota}=await setup();
    request.mockResolvedValue({mes:'2026-11',items:[{...quota,nombre:'Casa',moneda:'ARS',cuenta_id:'bank'}],
      totales:[{moneda:'ARS',cuotas:1,cuotas_pagadas:0,total:'100.00',pagado:'30.00',pendiente:'70.00',vencido:'0.00'},
      {moneda:'USD',cuotas:2,cuotas_pagadas:1,total:'500.00',pagado:'250.00',pendiente:'250.00',vencido:'250.00'}],next_offset:null});
    c.month='2026-11';await c.loadMonth();f.detectChanges();
    const monthly=f.nativeElement.querySelector('.monthly');
    expect(monthly.textContent).toContain('70,00');expect(monthly.textContent).toContain('USD');expect(monthly.textContent).toContain('Vencido');
    window.dispatchEvent(new CustomEvent('gastos-privacy',{detail:true}));f.detectChanges();
    expect(monthly.textContent).not.toContain('70,00');expect(monthly.textContent).toContain('••••');
  });
  it('muestra el último pago y separa el alta de un gasto del alta de una deuda', async () => {
    const {f, c, request, quota} = await setup();
    const openExpense = vi.fn();
    c.openExpense.subscribe(openExpense);
    const installment = { ...quota, nombre: 'Casa', moneda: 'ARS', cuenta_id: 'bank',
      estado: 'parcial', pagado: '30.00', pendiente: '70.00',
      cuenta_prevista: 'Banco', ultimo_pago: { fecha: '2026-11-22', cuenta: 'Mercado Pago' } };
    request.mockResolvedValueOnce({
      mes: '2026-11',
      items: [installment],
      totales: [{ moneda: 'ARS', cuotas: 1, cuotas_pagadas: 0, total: '100.00', pagado: '30.00', pendiente: '70.00', vencido: '0.00' }],
      pagos_por_cuenta: [{ moneda: 'ARS', cuenta_id: 'wallet', cuenta: 'Mercado Pago', importe: '30.00' }],
      next_offset: null,
    });
    await c.loadMonth(false, '2026-11');
    f.detectChanges();
    const row = f.nativeElement.querySelector('.month-ledger tbody tr');
    expect(row.textContent).toContain('Pago parcial');
    expect(row.textContent).toContain('Mercado Pago');
    expect(row.textContent).toContain('22/11/2026');
    expect(row.textContent).toContain('Cuenta prevista');
    expect(row.textContent).toContain('Banco');
    const paymentSummary = f.nativeElement.querySelector('.month-account-payments');
    expect(paymentSummary.querySelector('h4').textContent).toBe('Pagado por cuenta');
    expect(paymentSummary.querySelector('dt').textContent).toBe('Mercado Pago');
    expect(paymentSummary.querySelector('dd').textContent).toBe(c.monthAmount('ARS', '30.00'));
    expect(row.querySelector('button').textContent).toContain('Registrar pago');
    const header = f.nativeElement.querySelector('.month-header-actions');
    header.querySelector('.secondary').click();
    expect(openExpense).toHaveBeenCalledOnce();
    header.querySelector('.primary').click();
    f.detectChanges();
    expect(f.nativeElement.querySelector('#debt-kind')).not.toBeNull();
  });
  it('descarta respuestas de meses anteriores y conserva el mes visible ante error',async()=>{
    const {c,request}=await setup();let finish!:(value:unknown)=>void;
    request.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    c.month='2026-10';const old=c.loadMonth();
    request.mockResolvedValueOnce({mes:'2026-12',items:[],totales:[],next_offset:null});
    c.month='2026-12';await c.loadMonth();
    finish({mes:'2026-10',items:[],totales:[],next_offset:null});await old;
    expect(c.appliedMonth()).toBe('2026-12');
    request.mockRejectedValueOnce(new Error());c.month='2027-01';await c.loadMonth();
    expect(c.appliedMonth()).toBe('2026-12');expect(c.monthError()).toBeTruthy();
  });
  it('abre cuotas fuera de la primera pagina del plan y protege el pago pendiente',async()=>{
    const {c,request,debt,quota}=await setup();const long={...debt,total_cuotas:101};
    const item={...quota,id:'last',numero:101,nombre:'Casa',moneda:'ARS',cuenta_id:'bank'};
    request.mockImplementation(async(_method,path)=>path.endsWith('/commitments/debt')?long:
      path.includes('/installments?offset=100')?{items:[item],next_offset:null}:{items:[],next_offset:null});
    c.items.set([]);await c.openMonthly(item);
    expect(c.selected()!.total_cuotas).toBe(101);expect(c.quota()!.id).toBe('last');expect(c.installmentOffset).toBe(100);
    c.payDirty=true;c.payAmount='30';const before=request.mock.calls.length;
    await c.openMonthly({...item,id:'different'});expect(request.mock.calls.length).toBe(before);expect(c.payAmount).toBe('30');
  });
  it('pagina el mes aplicado aunque el selector tenga un mes sin consultar',async()=>{
    const {c,request,quota}=await setup();c.appliedMonth.set('2026-11');c.month='2026-12';c.monthNext.set(100);
    request.mockResolvedValue({mes:'2026-11',items:[{...quota,nombre:'Casa',moneda:'ARS',cuenta_id:'bank'}],totales:[],next_offset:null});
    await c.loadMonth(true);
    expect(request.mock.calls.at(-1)![1]).toContain('month=2026-11&offset=100');
    expect(c.monthItems()).toHaveLength(1);
  });

  it('retira las cuotas del plan anterior si falla la apertura de otro',async()=>{
    const {c,request,debt,quota}=await setup();
    await c.choose(debt);expect(c.installments()[0].id).toBe(quota.id);
    request.mockRejectedValue(new Error());await c.choose({...debt,id:'other',nombre:'Otra deuda'});
    expect(c.selected()!.id).toBe('other');expect(c.installments()).toEqual([]);expect(c.quota()).toBeNull();
  });

  it('rechaza un mes anterior solo para los gastos sin fecha final', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
    const { c, request } = await setup();
    c.name = 'Alquiler';
    c.account = 'bank';
    c.amount = '100';
    c.first = '2026-11-30';
    c.indefinite = true;
    await c.save();
    expect(c.error()).toContain('primer vencimiento de este mes');
    expect(request.mock.calls.some(([method]) => method === 'POST')).toBe(false);

    c.indefinite = false;
    await c.save();
    expect(request.mock.calls.find(([method]) => method === 'POST')?.[2])
      .toMatchObject({ primer_vencimiento: '2026-11-30' });
  });

  it('colorea la fila mensual y la tarjeta de cuota según el saldo y el vencimiento', async () => {
    const { c, f, debt, quota } = await setup();
    const states = [
      { estado: 'pendiente', vencida: false, tone: 'pending' },
      { estado: 'parcial', vencida: false, tone: 'pending' },
      { estado: 'pendiente', vencida: true, tone: 'overdue' },
      { estado: 'parcial', vencida: true, tone: 'overdue' },
      { estado: 'pagada', vencida: false, tone: 'paid' },
      { estado: 'no_aplica', vencida: false, tone: 'neutral' },
    ];
    const rows = states.map(({ estado, vencida }, i) => ({
      ...quota, id: String(i), numero: i + 1, estado, vencida,
      nombre: 'Casa', moneda: 'ARS', cuenta_id: 'bank',
    }));
    c.selected.set(debt);
    c.monthItems.set(rows);
    c.installments.set(rows);
    f.detectChanges();

    for (const selector of ['.month-ledger tbody tr', '.quota-list .record-grid > li']) {
      const nodes = Array.from(f.nativeElement.querySelectorAll(selector)) as HTMLElement[];
      expect(nodes.map(node => node.dataset['tone'])).toEqual(states.map(state => state.tone));
    }
  });

  it('muestra el saldo anterior y permite pagar sobre la cuota original', async () => {
    const { c, f, quota, request } = await setup();
    const item = { ...quota, nombre: 'Casa', moneda: 'ARS', cuenta_id: 'bank', estado: 'parcial',
      vencida: true, pagado: '30.00', pendiente: '70.00' };
    request.mockResolvedValueOnce({ mes: '2026-12', items: [item], totales: [],
      pendientes_anteriores: [{ moneda: 'ARS', pendiente: '70.00' }], next_offset: null });
    c.month = '2026-12';
    await c.loadMonth();
    f.detectChanges();
    const summary = f.nativeElement.querySelector('[aria-labelledby="previous-balances-title"]');
    expect(summary.textContent).toContain('ARS 70,00');
    const row = f.nativeElement.querySelector('.month-ledger tbody tr');
    expect(row.textContent).toContain('De un mes anterior');
    expect(row.textContent).toContain('Pendiente vencido');
    expect(row.textContent).toContain('Pago parcial');
    const open = vi.spyOn(c, 'openMonthly').mockResolvedValue();
    row.querySelector('button').click();
    expect(open).toHaveBeenCalledWith(item);
  });

  it('identifica estimados vencidos y conserva el estado del importe', async () => {
    const { c, quota } = await setup();
    const draft = { ...quota, nombre: 'Luz', moneda: 'ARS', cuenta_id: 'bank', estimado: true };
    expect(c.monthStatus(draft)).toEqual({ label: 'Por confirmar', tone: 'pending' });
    expect(c.monthStatus({ ...draft, vencida: true })).toEqual({ label: 'Por confirmar · Vencido', tone: 'overdue' });
    expect(c.monthStatus({ ...draft, vencida: true, pendiente_ajuste: true })).toEqual({
      label: 'Pendiente de ajuste · Vencido', tone: 'overdue',
    });
  });

  it('crea un gasto indefinido sin inventar un total futuro',async()=>{
    const {c,request}=await setup();c.name='Monotributo';c.account='bank';c.amount='100';c.indefinite=true;
    expect(c.total()).toBeNull();request.mockRejectedValue(new Error());await c.save();
    expect(request.mock.calls.find(row=>row[0]==='POST')![2].total_cuotas).toBeNull();
  });
  it('pausa sin mover dinero y protege el pago en borrador',async()=>{
    const {c,request,debt}=await setup();const recurring={...debt,total_cuotas:null,pausado:false,version:1};
    c.items.set([recurring]);request.mockImplementation(async(method,_path,body)=>method==='PATCH'?{...recurring,...body,version:2}:{mes:c.month,items:[],totales:[],next_offset:null});
    await c.pause(recurring);
    expect(c.items()[0].pausado).toBe(true);expect(request.mock.calls.some(row=>row[0]==='POST')).toBe(false);
    c.payDirty=true;const before=request.mock.calls.length;await c.pause(c.items()[0]);expect(request.mock.calls.length).toBe(before);
  });

  it('muestra el estimado generado al reactivar un gasto mensual variable', async () => {
    const { c, request, debt, quota } = await setup();
    const recurring = { ...debt, total_cuotas: null, variable: true, pausado: true, version: 1 };
    const estimated = { ...quota, estimado: true, nombre: 'Luz', moneda: 'ARS', cuenta_id: 'bank' };
    const changed = vi.fn();
    c.changed.subscribe(changed);
    c.items.set([recurring]);
    request.mockImplementation(async (method, path, body) => {
      if (method === 'PATCH') return { ...recurring, ...body, version: 2 };
      if (path.includes('/installment-drafts')) return { items: [estimated], borradores: 1, next_offset: null };
      return { mes: c.month, items: [], totales: [], next_offset: null };
    });

    await c.pause(recurring);
    expect(c.drafts()).toEqual([estimated]);
    expect(c.draftCount()).toBe(1);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('permite completar el saldo de una cuota parcial antes de registrar el pago', async () => {
    const { f, c, debt, quota, request } = await setup();
    await c.choose(debt);
    await c.selectQuota({ ...quota, estado: 'parcial', pagado: '20.00', pendiente: '80.00' });
    c.payAmount = '25.00';
    f.detectChanges();

    const button = Array.from<HTMLButtonElement>(f.nativeElement.querySelectorAll('button'))
      .find(candidate => candidate.textContent.trim() === 'Usar saldo pendiente');
    expect(button).toBeDefined();
    button!.click();
    expect(c.payAmount).toBe('80.00');
    expect(c.payDirty).toBe(true);
    expect(request.mock.calls.some(([method]) => method === 'POST')).toBe(false);
  });

  it('crea variables como estimados y bloquea el pago hasta confirmar',async()=>{
    const {c,request,debt,quota}=await setup();c.name='Luz';c.account='bank';c.amount='100';c.indefinite=true;c.variable=true;
    request.mockRejectedValue(new Error());await c.save();
    expect(request.mock.calls.find(row=>row[0]==='POST')![2].variable).toBe(true);
    c.quota.set({...quota,estimado:true});const before=request.mock.calls.length;await c.pay();
    expect(request.mock.calls.length).toBe(before);expect(c.error()).toContain('Confirmá');
  });
  it('conserva el lote y sus versiones al reintentar tras respuesta perdida',async()=>{
    const {c,request,quota}=await setup();const draft={...quota,estimado:true,version:1,nombre:'Luz',moneda:'ARS',cuenta_id:'bank'};
    c.drafts.set([draft]);c.draftValues={[draft.id]:{amount:'123,45',selected:true,version:1}};
    request.mockRejectedValue(new Error());await c.confirmDrafts();await c.confirmDrafts();
    const writes=request.mock.calls.filter(row=>row[0]==='POST');expect(writes).toHaveLength(2);expect(writes[0][2]).toEqual(writes[1][2]);
    expect(writes[0][2].items[0]).toEqual({id:quota.id,importe:'123.45',version:1});
    expect(c.draftDirty).toBe(true);expect(c.draftValues[quota.id].amount).toBe('123,45');
  });
  it('avisa el total de borradores y protege ediciones al actualizar o paginar',async()=>{
    const {c,request,quota}=await setup();const count=vi.fn();c.draftsChanged.subscribe(count);
    request.mockResolvedValue({borradores:101,items:[{...quota,estimado:true,version:1,nombre:'Luz',moneda:'ARS',cuenta_id:'bank'}],next_offset:100});
    await c.loadDrafts();expect(count).toHaveBeenCalledWith(101);c.draftDirty=true;c.draftValues[quota.id].amount='200';
    const before=request.mock.calls.length;await c.loadDrafts(100);expect(request.mock.calls.length).toBe(before);
    expect(c.draftValues[quota.id].amount).toBe('200');
  });
  it('permite limpiar la selección del lote sin perder los importes', async () => {
    const { f, c, request, quota } = await setup();
    request.mockResolvedValueOnce({ borradores: 1,
      items: [{ ...quota, estimado: true, nombre: 'Luz', moneda: 'ARS', cuenta_id: 'bank' }], next_offset: null });
    await c.loadDrafts();
    f.detectChanges();
    const form: HTMLFormElement = f.nativeElement.querySelector('.draft-review form');
    expect(form.textContent).toContain('Cuotas seleccionadas en esta página: 1');
    form.querySelector<HTMLButtonElement>('button[type="button"]')!.click();
    f.detectChanges();
    expect(form.textContent).toContain('Cuotas seleccionadas en esta página: 0');
    expect(form.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
    expect(c.draftValues[quota.id].amount).toBe(quota.importe);
    expect(request.mock.calls.some(([method]) => method === 'POST')).toBe(false);
  });

  it('confirma sin registrar pagos y refresca el aviso',async()=>{
    const {c,request,quota}=await setup();c.drafts.set([{...quota,nombre:'Luz',moneda:'ARS',cuenta_id:'bank',estimado:true}]);
    c.draftValues={[quota.id]:{amount:'100.00',selected:true,version:1}};
    request.mockImplementation(async(method,path)=>method==='POST'?{confirmadas:[quota.id]}:path.includes('/installment-drafts?')?{borradores:0,items:[],next_offset:null}:path.includes('/installments?month=')?{mes:c.month,items:[],totales:[],next_offset:null}:{items:[],next_offset:null});
    await c.confirmDrafts();
    const writes=request.mock.calls.filter(row=>row[0]==='POST');expect(writes).toHaveLength(1);
    expect(writes[0][1]).toContain('/installment-confirmations');expect(c.draftCount()).toBe(0);expect(c.draftDirty).toBe(false);
  });

});
