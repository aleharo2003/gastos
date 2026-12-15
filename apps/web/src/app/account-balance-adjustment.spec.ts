import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AccountBalanceAdjustment } from './account-balance-adjustment';
import { AuthSession } from './auth-session';

describe('Ajustar saldo', () => {
  const balance = (saldo: string) => ({ totales: [{ moneda: 'ARS', saldo }] });

  async function setup(dualCurrencyCash = false) {
    const request = vi.fn().mockResolvedValue({ totales: [...balance('100.00').totales, { moneda: 'USD', saldo: '20.00' }] });
    TestBed.configureTestingModule({
      imports: [AccountBalanceAdjustment],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(AccountBalanceAdjustment);
    fixture.componentRef.setInput('space', 's');
    fixture.componentRef.setInput('account', 'bank');
    fixture.componentRef.setInput('name', 'Banco');
    fixture.componentRef.setInput('openingCurrency', 'ARS');
    fixture.componentRef.setInput('dualCurrencyCash', dualCurrencyCash);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { component: fixture.componentInstance, request };
  }

  it.each([
    ['75,50', '/expenses', '24.50'],
    ['125', '/incomes', '25.00'],
    ['0', '/expenses', '100.00'],
    ['-10', '/expenses', '110.00'],
  ])('registra solo la diferencia al ajustar a %s', async (target, endpoint, importe) => {
    const { component, request } = await setup();
    const saved = vi.fn();
    component.saved.subscribe(saved);
    component.target.set(target);
    await component.confirm();
    expect(request).toHaveBeenLastCalledWith('POST', '/api/spaces/s/accounts/bank' + endpoint,
      expect.objectContaining({ descripcion: 'Ajuste de saldo', ajuste_saldo: true, moneda: 'ARS', importe }));
    expect(saved).toHaveBeenCalledOnce();
  });

  it.each([
    ['17', '/expenses', '3.00'],
    ['22,25', '/incomes', '2.25'],
  ])('corrige solo el saldo USD al guardar %s', async (target, endpoint, importe) => {
    const { component, request } = await setup(true);
    component.selectCurrency('USD');
    component.target.set(target);
    await component.confirm();
    expect(request).toHaveBeenLastCalledWith('POST', '/api/spaces/s/accounts/bank' + endpoint,
      expect.objectContaining({ descripcion: 'Ajuste de saldo', ajuste_saldo: true, moneda: 'USD', importe }));
  });

  it('pide confirmar otra vez si un movimiento cambió el saldo', async () => {
    const { component, request } = await setup();
    component.target.set('90');
    request.mockResolvedValueOnce(balance('95.00'));
    await component.confirm();
    expect(component.error()).toContain('El saldo cambió');
    expect(component.difference()).toBe(-500n);
    expect(request.mock.calls.every(([method]) => method === 'GET')).toBe(true);
  });

  it('conserva identificador e importe si no se confirma el primer envío', async () => {
    const { component, request } = await setup();
    component.target.set('90');
    request.mockResolvedValueOnce(balance('100.00')).mockRejectedValueOnce(new Error('sin conexión'));
    await component.confirm();
    expect(component.pending()).not.toBeNull();
    await component.confirm();
    const writes = request.mock.calls.filter(([method]) => method === 'POST');
    expect(writes).toHaveLength(2);
    expect(writes[0]).toEqual(writes[1]);
  });
});
