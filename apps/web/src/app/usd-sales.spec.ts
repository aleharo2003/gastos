import { HttpErrorResponse } from '@angular/common/http';
import { By } from '@angular/platform-browser';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { UsdOffers } from './usd-offers';
import { UsdSales } from './usd-sales';

describe('Análisis de contrapartes', () => {
  it.each(['venta', 'compra'] as const)('permite %s dentro de Efectivo en ARS', async operation => {
    const request = vi.fn().mockResolvedValue({ items: [], next_offset: null });
    TestBed.configureTestingModule({
      imports: [UsdSales],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(UsdSales);
    fixture.componentRef.setInput('space', 's');
    fixture.componentRef.setInput('accounts', [
      { id: 'cash', nombre: 'Efectivo', tipo: 'efectivo', moneda: 'ARS' },
      { id: 'bank', nombre: 'Banco', tipo: 'banco', moneda: 'ARS' },
      { id: 'dollars', nombre: 'Caja USD', tipo: 'banco', moneda: 'USD' },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();

    const component = fixture.componentInstance;
    component.selectOperation(operation);
    component.selectSource('cash');
    fixture.detectChanges();
    const destination: HTMLSelectElement = fixture.nativeElement.querySelector('#sale-destination');
    expect([...destination.options].find(option => option.value === 'cash')?.textContent).toContain('misma cuenta');
    if (operation === 'venta') expect(component.destinations.map(account => account.id)).toEqual(['cash', 'bank']);
    component.destination = 'cash';
    component.counterparty = 'Cambio';
    component.dollars = '2000';
    component.pesos = '3500000';
    await component.save();
    expect(request).toHaveBeenCalledWith('POST', '/api/spaces/s/usd-sales', expect.objectContaining({
      origen_id: 'cash', destino_id: 'cash', usd: '2000.00', ars: '3500000.00',
    }));
    expect(component.notice()).toContain('Se actualizaron los saldos de la cuenta.');
  });

  it('actualiza las ofertas registradas e ignora una consulta anterior que termina tarde', async () => {
    const report = { contrapartes: [], rondas: [] };
    const updated = { ...report, contrapartes: [
      { contraparte: 'Ana', operaciones: 0, comparadas: 0, ofertas: 1, diferencia: null },
    ] };
    let resolveStale!: (value: typeof report) => void;
    const stale = new Promise<typeof report>(resolve => { resolveStale = resolve; });
    const analysisRequest = vi.fn().mockReturnValueOnce(stale).mockResolvedValueOnce(updated);
    const request = vi.fn(async (_method: string, path: string) =>
      path.endsWith('/analysis') ? analysisRequest() : { items: [], next_offset: null });
    TestBed.configureTestingModule({
      imports: [UsdSales],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(UsdSales);
    fixture.componentRef.setInput('space', 's');
    fixture.detectChanges();

    const previousLoad = fixture.componentInstance.loadAnalysis();
    const offers = fixture.debugElement.query(By.directive(UsdOffers)).componentInstance as UsdOffers;
    offers.counterparty = 'Ana';
    offers.rate = '1200';
    await offers.add();
    expect(analysisRequest).toHaveBeenCalledTimes(2);
    expect(fixture.componentInstance.analysis()).toEqual(updated);
    resolveStale(report);
    await previousLoad;
    expect(fixture.componentInstance.analysis()).toEqual(updated);
  });
});

describe('Confirmación de un cambio atípico', () => {
  afterEach(() => vi.restoreAllMocks());

  it('identifica la compra y solo la reenvía con el mismo ID después de confirmarla', async () => {
    const write = vi.fn()
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 409, error: {
        codigo: 'cotizacion_atipica', tasa_referencia: '1600.0000',
      } }))
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 409, error: { codigo: 'cotizacion_atipica' } }))
      .mockResolvedValueOnce({});
    const request = vi.fn((method, _path, body) => method === 'POST'
      ? write(body)
      : Promise.resolve({ items: [], next_offset: null }));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValueOnce(false).mockReturnValueOnce(true);
    TestBed.configureTestingModule({
      imports: [UsdSales],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(UsdSales);
    fixture.componentRef.setInput('space', 's');
    fixture.componentRef.setInput('accounts', [
      { id: 'pesos', nombre: 'Pesos', moneda: 'ARS' }, { id: 'dolares', nombre: 'Dólares', moneda: 'USD' },
    ]);
    fixture.detectChanges();
    await fixture.whenStable();
    const component = fixture.componentInstance;
    component.selectOperation('compra');
    component.source = 'pesos';
    component.destination = 'dolares';
    component.counterparty = 'Banco';
    component.dollars = '100';
    component.pesos = '230000';

    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('form').textContent).toContain('2.300,0000 ARS por USD');
    component.dollars = '3';
    component.pesos = '5';
    expect(component.calculatedRate).toBe('1,6667');
    component.dollars = '0';
    expect(component.calculatedRate).toBeNull();
    component.dollars = '100';
    component.pesos = '230000';

    await component.save();
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('registrar la compra'));
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('Referencia usada: 1600,0000 ARS por USD'));
    expect(write).toHaveBeenCalledTimes(1);
    expect(component.dollars).toBe('100');

    await component.save();
    const initial = write.mock.calls[0][0];
    expect(initial).toMatchObject({ tipo: 'compra', origen_id: 'pesos', destino_id: 'dolares' });
    expect(write.mock.calls[2][0]).toEqual({ ...initial, confirmar_atipico: true });
    expect(component.notice()).toContain('Compra registrada');
  });
});
