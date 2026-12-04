import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthSession } from './auth-session';
import { DueOverview } from './due-overview';

describe('Pagos desde Hoy', () => {
  const installment = {
    id: 'quota', nombre: 'Casa', numero: 1, vencimiento: '2026-11-17',
    moneda: 'ARS', pendiente: '100.00', estimado: false,
  };

  function overview(balance: string) {
    const empty = { cantidad: 0, totales: [], items: [] };
    return {
      fecha: '2026-11-17', fin_semana: '2026-11-22',
      grupos: {
        hoy: { cantidad: 1, totales: [{ moneda: 'ARS', pendiente: balance }],
          items: [{ ...installment, pendiente: balance }] },
        semana: empty, vencidas: empty,
      },
      resumen_mes: [],
      saldos: [{ moneda: 'ARS', saldo: '-35.50' }],
      presupuesto: {
        limites: { diario: { moneda: 'ARS', importe: '100.00' }, semanal: null },
        gastos: [{ moneda: 'USD', dia: '1.00', semana: '1.00', mes: '1.00' }],
      },
    };
  }

  async function setup() {
    localStorage.removeItem('gastos.totals.hidden');
    const request = vi.fn().mockResolvedValue(overview('100.00'));
    TestBed.configureTestingModule({
      imports: [DueOverview],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(DueOverview);
    fixture.componentRef.setInput('space', 'shared');
    fixture.componentRef.setInput('accounts', [{ id: 'bank', nombre: 'Banco' }]);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    return { fixture, component: fixture.componentInstance, request };
  }

  it('señala las cuotas pendientes de ajuste y bloquea el pago', async () => {
    const { fixture, component, request } = await setup();
    const data = overview('100.00');
    const pending = { ...installment, pendiente_ajuste: true };
    data.grupos.hoy.items = [pending];
    request.mockResolvedValueOnce(data);
    await component.load();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Pendiente de ajuste');
    expect(fixture.nativeElement.querySelector('li button')).toBeNull();
    component.startPayment(pending);
    expect(component.selected()).toBeNull();
  });

  it('lleva el foco al formulario de pago y vuelve al vencimiento al cancelar', async () => {
    const { fixture } = await setup();
    const trigger: HTMLButtonElement = fixture.nativeElement.querySelector('[aria-label="Registrar pago de Casa, cuota 1"]');
    trigger.focus();
    trigger.click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(fixture.nativeElement.querySelector('#due-payment-title'));

    const form = fixture.nativeElement.querySelector('form[aria-labelledby="due-payment-title"]');
    form.querySelector('.payment-actions button[type="button"]').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(document.activeElement).toBe(trigger);
  });

  it('permite abrir los estimados desde Hoy sin ofrecer pagarlos', async () => {
    const { fixture, component, request } = await setup();
    const data = overview('100.00');
    data.grupos.hoy.items = [{ ...installment, estimado: true }];
    request.mockResolvedValueOnce(data);
    await component.load();
    fixture.detectChanges();

    const review = vi.fn();
    component.reviewEstimates.subscribe(review);
    fixture.nativeElement.querySelector('[aria-label="Revisar estimado de Casa"]').click();
    expect(review).toHaveBeenCalledTimes(1);
    expect(fixture.nativeElement.querySelector('[aria-label^="Registrar pago de Casa"]')).toBeNull();
    expect(component.selected()).toBeNull();
  });

  it('registra un pago parcial y refresca el panel', async () => {
    const { fixture, component, request } = await setup();
    const changed = vi.fn();
    component.paymentSaved.subscribe(changed);
    fixture.nativeElement.querySelector('li button').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('#due-pay-amount').value).toBe('100.00');
    component.paymentAmount = '25,50';
    request.mockResolvedValueOnce({ id: 'payment' }).mockResolvedValueOnce(overview('74.50'));
    await component.pay();
    expect(request.mock.calls[1]).toEqual(['POST', '/api/spaces/shared/installments/quota/payments',
      expect.objectContaining({ cuenta_id: 'bank', importe: '25.50' })]);
    expect(component.overview()?.grupos.hoy.totales[0].pendiente).toBe('74.50');
    expect(component.selected()).toBeNull();
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('valida la cotización manual de un pago en USD antes de enviarlo', async () => {
    const { component, request } = await setup();
    component.startPayment({ ...installment, moneda: 'USD' });
    component.paymentQuote = { fuente: 'manual', tasa: '0' };
    await component.pay();
    expect(component.paymentError()).toContain('cotización manual mayor que cero');
    expect(request.mock.calls.some(([method]) => method === 'POST')).toBe(false);

    component.paymentQuote = { fuente: 'manual', tasa: '1530.2750' };
    request.mockResolvedValueOnce({ id: 'payment' }).mockResolvedValueOnce(overview('0.00'));
    await component.pay();
    expect(request).toHaveBeenCalledWith('POST', '/api/spaces/shared/installments/quota/payments',
      expect.objectContaining({ cotizacion_pago: { fuente: 'manual', tasa: '1530.2750' } }));
  });

  it('paga un gasto pendiente por su importe completo en la cuenta registrada', async () => {
    const { fixture, component, request } = await setup();
    const pending = { ...installment, id: 'invoice', nombre: 'Luz', numero: null, cuenta_id: 'bank' };
    const data = overview('100.00');
    request.mockResolvedValueOnce({ ...data, grupos: { ...data.grupos,
      hoy: { ...data.grupos.hoy, items: [pending] },
    } });
    await component.load();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('[aria-label="Registrar pago de Luz"]').click();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#due-pay-amount')).toBeNull();
    component.paymentDate = '2026-11-18';
    request.mockResolvedValueOnce({ id: pending.id }).mockResolvedValueOnce(data);
    await component.pay();
    expect(request).toHaveBeenCalledWith('POST', '/api/spaces/shared/accounts/bank/expenses/invoice/pay-pending',
      { fecha: '2026-11-18' });
    expect(component.selected()).toBeNull();
  });

  it('reintenta el mismo pago si se pierde la respuesta', async () => {
    const { fixture, component, request } = await setup();
    component.startPayment(installment);
    request.mockRejectedValueOnce(new HttpErrorResponse({ status: 502 }));
    await component.pay();
    expect(component.uncertain()).toBe(true);
    component.cancelPayment();
    fixture.componentRef.setInput('active', false);
    fixture.detectChanges();
    expect(component.selected()).toEqual(installment);
    request.mockResolvedValueOnce({ id: 'payment' }).mockResolvedValueOnce(overview('10.00'));
    await component.pay();
    expect(request.mock.calls[2]).toEqual(request.mock.calls[1]);
    expect(component.uncertain()).toBe(false);
  });

  it('bloquea estimados y montos superiores al pendiente', async () => {
    const { component, request } = await setup();
    component.startPayment({ ...installment, estimado: true });
    expect(component.selected()).toBeNull();
    component.startPayment(installment);
    component.paymentAmount = '101';
    await component.pay();
    expect(request).toHaveBeenCalledTimes(1);
    expect(component.paymentError()).toContain('no supere el saldo');
  });
  it('muestra los gastos de cada período en su moneda y oculta los importes', async () => {
    const { fixture, component, request } = await setup();
    const data = overview('100.00');
    data.presupuesto.gastos = [
      { moneda: 'ARS', dia: '12.00', semana: '50.00', mes: '150.00' },
      { moneda: 'USD', dia: '0.00', semana: '5.00', mes: '10.00' },
    ];
    request.mockResolvedValueOnce(data);
    await component.load();
    fixture.detectChanges();

    const panels: NodeListOf<HTMLElement> = fixture.nativeElement.querySelectorAll('.spending-period');
    expect(panels).toHaveLength(3);
    expect([...panels[0].querySelectorAll('dd')].map(value => value.textContent)).toEqual(['12,00', '0,00']);
    expect([...panels[1].querySelectorAll('dd')].map(value => value.textContent)).toEqual(['50,00', '5,00']);
    expect([...panels[2].querySelectorAll('dd')].map(value => value.textContent)).toEqual(['150,00', '10,00']);

    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    fixture.detectChanges();
    expect([...panels[2].querySelectorAll('dd')].map(value => value.textContent)).toEqual(['••••', '••••']);
  });

  it('consolida activos, saldos negativos y cuotas pendientes', async () => {
    const { fixture, component, request } = await setup();
    request.mockResolvedValue({
      ...overview('100.00'),
      saldos: [{ moneda: 'ARS', saldo: '-35.50', activos: '50.00', saldos_negativos: '85.50' },
        { moneda: 'USD', saldo: '1.00', activos: '1.00', saldos_negativos: '0.00' }],
      deudas: [{ moneda: 'ARS', pendiente: '100.00' }],
    });
    await component.load();
    expect(component.netWorth()).toMatchObject({ pending: true });
    fixture.detectChanges();
    const breakdown = fixture.nativeElement.querySelector('[aria-label="Activos y pasivos por moneda"]');
    expect(breakdown.textContent).toContain('Activos 50,00 · Pasivos 185,50');
    expect(breakdown.textContent).toContain('Activos 1,00 · Pasivos 0,00');
    component.rate.set('100');
    expect(component.netWorth()).toMatchObject({
      currency: 'ARS', assets: 15000n, liabilities: 18550n, net: -3550n, estimated: true,
    });
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('ARS −35,50');
    component.netCurrency.set('USD');
    expect(component.netWorth()).toMatchObject({ currency: 'USD', net: -36n });
    component.hidden.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Importes ocultos.');
    expect(fixture.nativeElement.querySelector('#net-worth-currency')).toBeNull();
  });

  it('muestra el disponible y avisa al acercarse o superar el presupuesto en Hoy', async () => {
    const { fixture, component, request } = await setup();
    const panel: HTMLElement = fixture.nativeElement.querySelector('.budget-panel');
    const updateSpending = async (amount: string) => {
      const data = overview('100.00');
      data.presupuesto.gastos = [{ moneda: 'ARS', dia: amount, semana: amount, mes: amount }];
      request.mockResolvedValueOnce(data);
      await component.load();
      fixture.detectChanges();
    };

    await updateSpending('79.00');
    expect(panel.querySelector('.budget-balance b')?.textContent).toContain('ARS 21,00');
    expect(panel.querySelector('progress')?.value).toBe(79);
    expect(panel.querySelector('progress')?.classList.contains('near-limit')).toBe(false);

    await updateSpending('80.00');
    expect(panel.textContent).toContain('Estás cerca del límite');
    expect(panel.querySelector('progress')?.classList.contains('near-limit')).toBe(true);

    await updateSpending('100.00');
    expect(panel.textContent).toContain('Límite alcanzado');
    expect(panel.textContent).not.toContain('Estás cerca del límite');
    expect(panel.querySelector('.budget-balance b')?.textContent).toContain('ARS 0,00');

    await updateSpending('125.00');
    expect(panel.textContent).toContain('Excedido por');
    expect(panel.querySelector('.budget-balance b')?.textContent).toContain('ARS 25,00');
    expect(panel.querySelector('progress')?.value).toBe(100);
    expect(panel.querySelector('progress')?.getAttribute('aria-valuetext')).toBe('125,0% consumido');
    expect(panel.querySelector('progress')?.classList.contains('over-limit')).toBe(true);

    component.hidden.set(true);
    fixture.detectChanges();
    expect(panel.querySelector('progress')).toBeNull();
    expect(panel.textContent).not.toContain('Límite superado');
    expect(panel.textContent).not.toContain('125,00');
  });

  it('muestra las fechas del presupuesto semanal cuando la semana cruza de mes y año', async () => {
    const { fixture, component, request } = await setup();
    const data = overview('100.00');
    data.fecha = '2026-12-31';
    data.fin_semana = '2027-01-03';
    request.mockResolvedValueOnce({
      ...data,
      presupuesto: {
        limites: { diario: null, semanal: { moneda: 'USD', importe: '200.00' } },
        gastos: [{ moneda: 'USD', dia: '10.00', semana: '50.00', mes: '10.00' }],
      },
    });
    await component.load();
    fixture.detectChanges();

    const panel: HTMLElement = fixture.nativeElement.querySelector('.budget-panel');
    expect(panel.textContent).toContain('28/12/2026 al 03/01/2027');
    expect(panel.querySelector('progress')?.value).toBe(25);
  });

  it('muestra saldos, usa la referencia del espacio y respeta la privacidad', async () => {
    const { fixture, component } = await setup();
    expect(fixture.nativeElement.textContent).toContain('-35,50');
    expect(component.budgetUsage('diario')?.spent).toBeNull();
    window.dispatchEvent(new CustomEvent('gastos-reference', { detail: { space: 'other', rate: '150' } }));
    expect(component.budgetUsage('diario')?.spent).toBeNull();
    window.dispatchEvent(new CustomEvent('gastos-reference', { detail: { space: 'shared', rate: '150' } }));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('ARS 150,00 de 100,00');
    expect(fixture.nativeElement.textContent).toContain('Límite superado');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).not.toContain('-35,50');
    expect(fixture.nativeElement.textContent).not.toContain('150,00');
    expect(fixture.nativeElement.textContent).not.toContain('Límite superado');
  });
});
