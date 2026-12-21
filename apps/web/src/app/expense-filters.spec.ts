import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Expenses } from './expenses';
import { AuthSession } from './auth-session';

describe('Filtros y categorías',()=>{
  const row={id:'expense',espacio_id:'space',cuenta_id:'account',fecha:'2026-11-06',descripcion:'Cerveza',moneda:'ARS',importe:'10.00',categoria:'alimentos'};
  async function setup(){
    const request=vi.fn().mockResolvedValue({items:[row],next_offset:100});
    TestBed.configureTestingModule({imports:[Expenses],providers:[{provide:AuthSession,useValue:{accountRequest:(...args:unknown[]) => String(args[1]).includes('expense-summary') ? Promise.resolve({fecha:'2026-11-11',mes:'2026-11',totales:[]}) : request(...args)}}]});
    const fixture=TestBed.createComponent(Expenses);
    fixture.componentRef.setInput('space','space');fixture.componentRef.setInput('account',{id:'account',nombre:'Banco'});
    fixture.detectChanges();await fixture.whenStable();
    return {fixture,request,c:fixture.componentInstance};
  }
  it('muestra los totales completos por moneda al filtrar, incluso al cargar otra página', async () => {
    const {fixture, request, c} = await setup();
    c.filterFrom = '2026-11-01';
    c.filterTo = '2026-11-30';
    request.mockResolvedValueOnce({items: [row], next_offset: 100, totales: [
      {moneda: 'ARS', total: '1500.25'}, {moneda: 'USD', total: '30.00'},
    ]});
    await c.applyFilters();
    fixture.detectChanges();
    const panel = () => fixture.nativeElement.querySelector('.filtered-total');
    expect(panel().textContent).toContain('ARS 1.500,25');
    expect(panel().textContent).toContain('USD 30,00');
    request.mockResolvedValueOnce({items: [{...row, id: 'otro'}], next_offset: null});
    await c.load(true);
    fixture.detectChanges();
    expect(panel().textContent).toContain('ARS 1.500,25');
    c.reportAmountsHidden.set(true);
    fixture.detectChanges();
    expect(panel().textContent).not.toContain('1.500,25');
    c.reportAmountsHidden.set(false);
    request.mockResolvedValueOnce({items: [], next_offset: null, totales: []});
    await c.applyFilters();
    fixture.detectChanges();
    expect(panel().textContent).toContain('0,00');
    await c.applyFilters(true);
    fixture.detectChanges();
    expect(panel()).toBeNull();
  });
  it('mantiene filtros aplicados al paginar aunque cambie el borrador',async()=>{
    const {request,c}=await setup();c.filterText='10% & cerveza';c.filterFrom='2026-11-01';c.filterCategory='alimentos';
    await c.applyFilters();c.filterText='otro';await c.load(true);
    const url=new URL(request.mock.calls.at(-1)![1],'https://local.test');
    expect(url.searchParams.get('texto')).toBe('10% & cerveza');expect(url.searchParams.get('offset')).toBe('100');
    expect(url.searchParams.get('categoria')).toBe('alimentos');
    await c.applyFilters(true);expect(request.mock.calls.at(-1)![1]).toMatch(/\?offset=0&tipo=gasto&orden=carga$/);
  });
  it('conserva modo aplicado al paginar y permite buscar solo el texto',async()=>{
    const {request,c}=await setup();c.filterText='serbesa';await c.applyFilters();
    expect(new URL(request.mock.calls.at(-1)![1],'https://local.test').searchParams.get('aproximada')).toBe('true');
    c.filterApproximate=false;await c.load(true);
    expect(new URL(request.mock.calls.at(-1)![1],'https://local.test').searchParams.get('aproximada')).toBe('true');
    await c.applyFilters();
    expect(new URL(request.mock.calls.at(-1)![1],'https://local.test').searchParams.get('aproximada')).toBe('false');
    await c.applyFilters(true);expect(c.filterApproximate).toBe(true);expect(request.mock.calls.at(-1)![1]).toMatch(/\?offset=0&tipo=gasto&orden=carga$/);
  });
  it('abrir y cerrar similares conserva filtros y formulario',async()=>{
    const {request,c}=await setup();c.filterText='cerveza';await c.applyFilters();c.description='Borrador sin guardar';c.amount='15';
    const filters=c.appliedFilters();const calls=request.mock.calls.length;
    c.toggleSimilar('expense');expect(c.similarExpense()).toBe('expense');c.toggleSimilar('expense');
    expect(c.similarExpense()).toBeNull();expect(c.appliedFilters()).toBe(filters);expect(c.description).toBe('Borrador sin guardar');expect(c.amount).toBe('15');expect(request.mock.calls.length).toBe(calls);
  });
  it('rechaza rango invertido sin perder la lista',async()=>{
    const {request,c}=await setup();c.filterFrom='2026-12-01';c.filterTo='2026-11-01';await c.applyFilters();
    expect(request).toHaveBeenCalledTimes(1);expect(c.items()).toHaveLength(1);expect(c.error()).toContain('Desde');
  });
  it('envia categoria al editar y recarga resultados filtrados sin perder acceso al comprobante',async()=>{
    const {request,c}=await setup();c.filterCategory='alimentos';await c.applyFilters();c.edit(row);c.category='ocio';
    request.mockResolvedValueOnce({...row,categoria:'ocio'}).mockResolvedValueOnce({items:[],next_offset:null});
    await c.save();
    const payload=request.mock.calls.find(call=>call[0]==='PATCH')![2];
    expect(payload.original.categoria).toBe('alimentos');expect(payload.nuevo.categoria).toBe('ocio');
    expect(c.items()).toEqual([]);expect(c.lastSaved()).toBe(row.id);c.openReceipts(row.id);expect(c.receiptOutsideList()).toBe(true);
  });
});
