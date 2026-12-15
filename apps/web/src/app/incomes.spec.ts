import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Incomes } from './incomes';
import { AuthSession } from './auth-session';
import { CategoryCatalog } from './category-catalog';
describe('Ingresos por cuenta',()=>{
  afterEach(()=>{localStorage.clear();});
  async function setup(account='bank'){
    const request=vi.fn().mockImplementation(async(method,path,body)=>path.includes('account-balance')
      ?{totales:[{moneda:'ARS',ingresos:'100.10',gastos:'200.00',saldo:'-99.90'}]}
      :method==='POST'?{...body,espacio_id:'s',cuenta_id:'bank'}:{items:[],next_offset:null});
    TestBed.configureTestingModule({imports:[Incomes],providers:[{provide:AuthSession,useValue:{accountRequest:request}}]});
    const f=TestBed.createComponent(Incomes);
    f.componentRef.setInput('space','s');f.componentRef.setInput('account',{id:account,nombre:account?'Banco':'Todas las cuentas'});
    f.componentRef.setInput('accounts',[{id:'bank',nombre:'Banco'}]);f.detectChanges();await f.whenStable();f.detectChanges();
    return {f,c:f.componentInstance,request};
  }
  it('conserva destino, decimales e identificador al reintentar',async()=>{
    const {c,request}=await setup();c.description='Sueldo';c.amount='100,10';
    request.mockRejectedValue(new Error());await c.save();await c.save();
    const writes=request.mock.calls.filter(row=>row[0]==='POST');
    expect(writes).toHaveLength(2);expect(writes[0][1]).toBe('/api/spaces/s/accounts/bank/incomes');
    expect(writes[0][2]).toEqual(writes[1][2]);expect(writes[0][2].importe).toBe('100.10');
    expect(c.description).toBe('Sueldo');expect(c.hasPendingWork()).toBe(true);
  });
  it('exige cuenta desde la vista global y actualiza saldo tras guardar',async()=>{
    const {c,request}=await setup('');c.description='Regalo';c.amount='10';
    await c.save();expect(request.mock.calls.some(row=>row[0]==='POST')).toBe(false);
    c.createAccount='bank';await c.save();
    expect(request.mock.calls.filter(row=>row[0]==='POST')).toHaveLength(1);
    expect(c.description).toBe('');expect(c.notice()).toContain('registrado');
    expect(request.mock.calls.filter(row=>String(row[1]).includes('account-balance')).length).toBeGreaterThan(1);
  });
  it('mantiene la confirmación de guardado si falla la consulta posterior', async () => {
    const { f, c, request } = await setup();
    c.description = 'Sueldo';
    c.amount = '100';
    request.mockResolvedValueOnce({ id: 'income' })
      .mockRejectedValueOnce(new Error('falló la consulta'));
    await c.save();
    f.detectChanges();

    const form: HTMLElement = f.nativeElement.querySelector('form');
    expect(form.querySelector('[role="alert"]')).toBeNull();
    expect(f.nativeElement.querySelector('[role="status"]').textContent).toContain('Ingreso registrado');
    const retry: HTMLButtonElement = Array.from<HTMLButtonElement>(f.nativeElement.querySelectorAll('button'))
      .find(button => button.textContent.includes('Reintentar consulta'))!;
    retry.click();
    await f.whenStable();
    expect(c.listError()).toBe('');
    expect(request.mock.calls.filter(([method]) => method === 'POST')).toHaveLength(1);
  });

  it('muestra saldo negativo y respeta el ojo de privacidad',async()=>{
    const {f}=await setup();expect(f.nativeElement.textContent).toContain('-99,90');
    window.dispatchEvent(new CustomEvent('gastos-privacy',{detail:true}));f.detectChanges();
    expect(f.nativeElement.textContent).not.toContain('-99,90');
    expect(f.nativeElement.textContent).not.toContain('100,10');
  });
  it('conserva el ingreso en USD y muestra su equivalente estimado con fecha', async () => {
    const { f, c, request } = await setup();
    request.mockResolvedValueOnce({ items: [
      { id: 'income', fecha: '2026-12-01', descripcion: 'Honorarios', moneda: 'USD', importe: '100.05' },
    ], next_offset: null });
    await c.load();
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Sin cotización para estimar en ARS');
    f.componentRef.setInput('referenceRate', '1250');
    f.componentRef.setInput('referenceDate', '2026-12-03');
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('USD 100,05');
    expect(f.nativeElement.textContent).toContain('ARS 125.062,50 estimados');
    expect(f.nativeElement.querySelector('.record-grid time[datetime="2026-12-01"]').textContent).toBe('01/12/2026');
    expect(f.nativeElement.querySelector('.record-grid time[datetime="2026-12-03"]').textContent).toBe('03/12/2026');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    f.detectChanges();
    expect(f.nativeElement.textContent).not.toContain('125.062,50');
  });
  it('estima el total de ingresos en USD desde el saldo completo y respeta privacidad', async () => {
    const { f, c, request } = await setup();
    request.mockResolvedValueOnce({ totales: [
      { moneda: 'USD', ingresos: '1000.00', gastos: '100.00', saldo: '900.00' },
    ] });
    await c.loadBalance();
    f.componentRef.setInput('referenceRate', '1250');
    f.componentRef.setInput('referenceDate', '2026-12-04');
    f.detectChanges();
    const balance = f.nativeElement.querySelector('.income-balance');
    expect(balance.textContent).toContain('ARS 1.250.000,00 estimados');
    expect(balance.querySelector('time').dateTime).toBe('2026-12-04');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    f.detectChanges();
    expect(balance.textContent).not.toContain('1.250.000,00');
  });

  it('permite elegir solo categorías activas y conserva la selección en el ingreso', async () => {
    const { f, c, request } = await setup();
    request.mockResolvedValueOnce({ items: [
      { id: 'sueldo', tipo: 'ingreso', nombre: 'Sueldo', activa: true, color: null },
      { id: 'regalo', tipo: 'ingreso', nombre: 'Regalo', activa: false, color: null },
    ] });
    await TestBed.inject(CategoryCatalog).refresh('s');
    f.detectChanges();
    const select = f.nativeElement.querySelector('#income-category') as HTMLSelectElement;
    expect(Array.from(select.options, option => option.value)).toEqual(['', 'sueldo']);
    c.description = 'Pago mensual';
    c.amount = '250';
    select.value = 'sueldo';
    select.dispatchEvent(new Event('change'));
    await c.save();
    const write = request.mock.calls.find(row => row[0] === 'POST');
    expect(write?.[2]).toMatchObject({ categoria: 'sueldo' });
    expect(c.category).toBe('');
  });
  it('no deja que una respuesta vieja reemplace el saldo actualizado',async()=>{
    const {c,request}=await setup();
    let finish!:(value:unknown)=>void;request.mockImplementationOnce(()=>new Promise(resolve=>{finish=resolve;}));
    const first=c.loadBalance();
    request.mockResolvedValue({totales:[{moneda:'ARS',ingresos:'5.00',gastos:'0.00',saldo:'5.00'}]});
    await c.loadBalance();finish({totales:[]});await first;
    expect(c.balance()!.totales[0].saldo).toBe('5.00');
  });
  it('descarta respuestas de guardado al destruir la pantalla',async()=>{
    const {f,c,request}=await setup();let finish!:(value:unknown)=>void;
    request.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    c.description='Sueldo';c.amount='1';const pending=c.save();f.destroy();finish({});await pending;
    expect(c.notice()).toBe('');
  });
});
