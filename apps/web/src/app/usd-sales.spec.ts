import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { UsdSales } from './usd-sales';

describe('Confirmación de un cambio atípico', () => {
  afterEach(() => vi.restoreAllMocks());

  it('identifica la compra y solo la reenvía con el mismo ID después de confirmarla', async () => {
    const write = vi.fn()
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 409, error: { codigo: 'cotizacion_atipica' } }))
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

    await component.save();
    expect(confirm).toHaveBeenLastCalledWith(expect.stringContaining('registrar la compra'));
    expect(write).toHaveBeenCalledTimes(1);
    expect(component.dollars).toBe('100');

    await component.save();
    const initial = write.mock.calls[0][0];
    expect(initial).toMatchObject({ tipo: 'compra', origen_id: 'pesos', destino_id: 'dolares' });
    expect(write.mock.calls[2][0]).toEqual({ ...initial, confirmar_atipico: true });
    expect(component.notice()).toContain('Compra registrada');
  });
});
