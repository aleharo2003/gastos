import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { vi } from 'vitest';
import { Planning } from './planning';
import { AuthSession } from './auth-session';
import { CategoryCatalog } from './category-catalog';
describe('Plan compartido y límites globales',()=>{
  afterEach(()=>{localStorage.clear();vi.useRealTimers();vi.restoreAllMocks();});
  async function setup(){
    const value={version:1,datos:{limites:{diario:null,semanal:{moneda:'USD',importe:'200.00'}},conceptos:[]}};
    const summary={fecha:'2026-11-12',mes:'2026-11',semana_desde:'2026-11-09',semana_hasta:'2026-11-15',totales:[{moneda:'USD',dia:'10.00',semana:'250.00',mes:'500.00'}]};
    const request=vi.fn().mockImplementation(async(method,path,body)=>path.includes('expense-summary')?summary:path.includes('expense-category-summary')?{desde:'2026-11-01',hasta:'2026-11-30',items:[]}:method==='POST'?{version:2,datos:body.datos}:structuredClone(value));
    TestBed.configureTestingModule({imports:[Planning],providers:[{provide:AuthSession,useValue:{accountRequest:request}}]});
    const f=TestBed.createComponent(Planning);f.componentRef.setInput('space','s');f.componentRef.setInput('compact',false);f.detectChanges();await f.whenStable();f.detectChanges();
    return {f,c:f.componentInstance,request,value};
  }
  it('usa todas las cuentas y alerta sin bloquear nuevas cargas',async()=>{
    const {f,c,request}=await setup();
    expect(request).toHaveBeenCalledWith('GET','/api/spaces/s/expense-summary');
    expect(c.limit('semanal')!.spent).toBe(25000n);
    expect(f.nativeElement.textContent).toContain('Superaste el límite por');
    expect(f.nativeElement.textContent).toContain('125,0%');
    expect(f.nativeElement.querySelector('.limit-balance strong')?.textContent).toContain('USD 50,00');
    expect(f.nativeElement.textContent).not.toContain('Tope semanal estimado en pesos');
    c.rate.set('1500');
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Tope semanal estimado en pesos · ARS 300.000,00');
    c.rate.set('1600');
    f.detectChanges();
    expect(f.nativeElement.textContent).toContain('Tope semanal estimado en pesos · ARS 320.000,00');
  });
  it('compara meses cerrados con su propio presupuesto y muestra gastos si falta el historial', async () => {
    const {f, c, request} = await setup();
    const plan = c.saved()!;
    c.saved.set({ ...plan, datos: { ...plan.datos, limites_categoria: [
      { categoria: 'ocio', moneda: 'ARS', importe: '100.00' },
    ] } });
    request.mockImplementation(async (_method, path: string) => {
      const month = new URL(path, 'https://example.test').searchParams.get('mes');
      if (path.includes('/category-limits')) {
        return { mes: month, limites_categoria: month === '2020-05'
          ? [{ categoria: 'alimentos', moneda: 'ARS', importe: '90.00' }] : null };
      }
      return { desde: month + '-01', hasta: month + '-31', items: [
        { categoria: 'ocio', moneda: 'ARS', total: '42.00' },
      ] };
    });
    c.selectCategoryMonth('2020-05');
    await f.whenStable();
    f.detectChanges();
    expect(c.categoryUsage()).toEqual([expect.objectContaining({ categoria: 'alimentos', spent: 0n, difference: 9000n })]);
    expect(c.categoryComparison()?.unbudgeted.map(row => row.category)).toEqual(['ocio']);
    c.selectCategoryMonth('2020-03');
    await f.whenStable();
    f.detectChanges();
    const report = f.nativeElement.querySelector('.category-limits').textContent;
    expect(c.categoryComparison()?.totals).toEqual([['ARS', 4200n]]);
    expect(report).toContain('No hay un presupuesto guardado');
    expect(report).toContain('Gastos por categoría');
    expect(report).not.toContain('Gastos sin presupuesto');
    const open = vi.fn();
    c.openCategory.subscribe(open);
    f.nativeElement.querySelector('.category-limits button[aria-label="Ver movimientos de Ocio"]').click();
    expect(open).toHaveBeenCalledWith({ desde: '2020-03-01', hasta: '2020-03-31', categoria: 'ocio', moneda: '' });
  });
  it('actualiza el mes vigente al volver a la pestaña y conserva un mes histórico y el borrador', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-30T23:00:00Z'));
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const { f, c, request } = await setup();
    c.weekly = '240';
    c.dirty = true;
    const categoryRequests = () => request.mock.calls.filter(([, path]) => path.includes('expense-category-summary'));

    request.mockImplementation(async (_method, path: string) => {
      if (path.includes('/category-limits')) return { mes: '2026-11', limites_categoria: [] };
      if (path.includes('expense-summary')) {
        return { fecha: '2026-12-01', semana_desde: '2026-11-30', semana_hasta: '2026-12-06', totales: [] };
      }
      return path.includes('?mes=')
        ? { desde: '2026-11-01', hasta: '2026-11-30', items: [] }
        : { desde: '2026-12-01', hasta: '2026-12-31', items: [] };
    });
    visibility.mockReturnValue(true);
    vi.setSystemTime(new Date('2026-12-01T03:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(categoryRequests()).toHaveLength(1);

    visibility.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await f.whenStable();
    expect(categoryRequests()).toHaveLength(2);
    expect(c.categoryComparison()?.month).toBe('2026-12');
    expect(c.summary()?.fecha).toBe('2026-12-01');

    c.selectCategoryMonth('2026-11');
    await f.whenStable();
    vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    await f.whenStable();
    expect(categoryRequests()).toHaveLength(3);
    expect(c.categoryComparison()?.month).toBe('2026-11');
    expect(c.weekly).toBe('240');
    expect(c.dirty).toBe(true);
  });
  it('guarda solo configuración versionada, normaliza el importe y conserva borrador ante conflicto',async()=>{
    const {c,request}=await setup();c.weekly='220,50';c.dirty=true;
    await c.save();expect(request.mock.calls.filter(call=>call[0]==='POST')[0]).toEqual(['POST','/api/spaces/s/spending-plan',{version:1,datos:{limites:{diario:null,semanal:{moneda:'USD',importe:'220.50'}},conceptos:[]}}]);
    c.weekly='230';c.dirty=true;request.mockRejectedValue(new HttpErrorResponse({status:409}));await c.save();
    expect(c.weekly).toBe('230');expect(c.dirty).toBe(true);expect(c.error()).toContain('Otra sesión');
  });
  it('guarda y quita el límite mensual global y calcula el consumo del mes', async () => {
    const { f, c, request } = await setup();
    c.monthly = '600,0';
    c.monthlyCurrency = 'USD';
    await c.save();
    const posts = () => request.mock.calls.filter(([method]) => method === 'POST');
    expect(posts()[0][2].datos.limites.mensual).toEqual({ moneda: 'USD', importe: '600.00' });
    expect(c.limit('mensual')).toMatchObject({ spent: 50000n, difference: 10000n });
    f.detectChanges();
    expect(f.nativeElement.querySelector('time[datetime="2026-11"]').textContent).toContain('11/2026');

    c.monthly = '';
    await c.save();
    expect(posts()[1][2].datos.limites.mensual).toBeNull();
  });
  it('el ojo oculta montos y gráficos del presupuesto',async()=>{
    const {f}=await setup();window.dispatchEvent(new CustomEvent('gastos-privacy',{detail:true}));f.detectChanges();
    expect(f.nativeElement.textContent).not.toContain('125,0%');expect(f.nativeElement.textContent).not.toContain('200,00');expect(f.nativeElement.querySelector('form')).toBeNull();
  });
  it('conserva el borrador al cerrar y abrir el editor', async () => {
    const { f, c } = await setup();
    const editor: HTMLDetailsElement = f.nativeElement.querySelector('.budget-editor');
    const input = editor.querySelector<HTMLInputElement>('#weekly-limit')!;
    expect(editor.open).toBe(false);
    editor.open = true;
    input.value = '240';
    input.dispatchEvent(new Event('input'));
    editor.open = false;
    f.detectChanges();
    editor.open = true;
    f.detectChanges();
    expect(c.weekly).toBe('240');
    expect(c.dirty).toBe(true);
    expect(input.value).toBe('240');
  });
  it('guarda, calcula y quita un límite mensual por categoría personalizada', async () => {
    const { f, c, request } = await setup();
    const category = '12345678-1234-1234-1234-123456789abc';
    const archived = '12345678-1234-1234-1234-123456789abd';
    request.mockResolvedValueOnce({ items: [
      { id: category, tipo: 'gasto', nombre: 'Mascotas', activa: true, color: null },
      { id: archived, tipo: 'gasto', nombre: 'Otra categoría', activa: false, color: null },
    ] });
    await TestBed.inject(CategoryCatalog).refresh('s');
    expect(c.availableCategories()).toEqual([{ id: category, label: 'Mascotas' }]);

    const report = { desde: '2026-11-01', hasta: '2026-11-30', items: [
      { categoria: category, moneda: 'ARS', total: '75.00' },
      { categoria: category, moneda: 'USD', total: '0.10' },
      { categoria: 'ocio', moneda: 'ARS', total: '500.00' },
    ] };
    request.mockImplementation(async (method, url, payload) =>
      method === 'POST' ? { version: 2, datos: payload.datos } : report);
    c.categoryToAdd = category;
    c.addCategoryLimit();
    c.draft.limites_categoria![0].importe = '100,0';
    await c.save();
    await f.whenStable();

    const writes = () => request.mock.calls.filter(call => call[0] === 'POST');
    expect(writes()[0][2].datos.limites_categoria).toEqual([
      { categoria: category, moneda: 'ARS', importe: '100.00' },
    ]);
    expect(c.categoryUsage()[0].spent).toBeNull();
    c.rate.set('100');
    f.detectChanges();
    expect(c.categoryUsage()[0].spent).toBe(8500n);
    expect(f.nativeElement.querySelector('.category-limits').textContent).toContain('15,00');
    expect(f.nativeElement.querySelector('.category-limits').textContent).toContain('Estás cerca del límite');

    c.removeCategoryLimit(category);
    await c.save();
    expect(writes()[1][2].datos.limites_categoria).toEqual([]);
    expect(c.categoryUsage()).toEqual([]);
  });
  it('incluye gastos sin límite en el total y muestra el presupuesto sin consumo', async () => {
    const { f, c, value } = await setup();
    c.saved.set({
      ...value,
      datos: { ...c.saved()!.datos, limites_categoria: [{ categoria: 'alimentos', moneda: 'ARS', importe: '100.00' }] },
    });
    c.categorySpending.set({ desde: '2026-11-01', hasta: '2026-11-30', items: [
      { categoria: 'ocio', moneda: 'ARS', total: '42.00' },
      { categoria: null, moneda: 'ARS', total: '8.00' },
      { categoria: 'ocio', moneda: 'USD', total: '2.00' },
    ] });
    expect(c.categoryUsage()[0]).toMatchObject({ spent: 0n, difference: 10000n });
    expect(c.categoryComparison()?.totals).toEqual([['ARS', 5000n], ['USD', 200n]]);
    f.detectChanges();
    const comparison = f.nativeElement.querySelector('.category-limits').textContent;
    expect(comparison).toContain('Gastos sin presupuesto');
    expect(comparison).toContain('Sin categoría');
    expect(comparison).toContain('ARS 50,00');
    expect(comparison).toContain('ARS 100,00');
  });

  it('no descarta cambios al recargar sin confirmación',async()=>{
    const {c,request}=await setup();c.dirty=true;c.weekly='321';const calls=request.mock.calls.length;
    vi.spyOn(window,'confirm').mockReturnValue(false);await c.load();expect(request.mock.calls.length).toBe(calls);expect(c.weekly).toBe('321');
  });
});
