import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Accounts } from './accounts';
import { AuthSession } from './auth-session';
import { installmentLocalDate } from './installment-date';

describe('Cuentas', () => {
  function setup(balance = vi.fn().mockResolvedValue({ totales: [], saldos_por_cuenta: [] }),
    quote?: () => Promise<unknown>) {
    const request = vi.fn().mockResolvedValue({ items: [], next_offset: null });
    TestBed.configureTestingModule({ imports:[Accounts], providers:[{provide:AuthSession,useValue:{accountRequest:(...args:unknown[]) => quote && String(args[1]).endsWith('/usd-reference') ? quote() : String(args[1]).endsWith('/due-overview') ? Promise.resolve({fecha:'2026-11-17',fin_semana:'2026-11-22',grupos:{hoy:{cantidad:0,totales:[],items:[]},semana:{cantidad:0,totales:[],items:[]},vencidas:{cantidad:0,totales:[],items:[]}},resumen_mes:[],saldos:[],presupuesto:{limites:{diario:null,semanal:null},gastos:[]}}) : String(args[1]).includes('/installment-drafts?') ? Promise.resolve({borradores:0,items:[],next_offset:null}) : String(args[1]).includes('/installments?month=') ? Promise.resolve({mes:new URL('https://local'+String(args[1])).searchParams.get('month'),totales:[],items:[],next_offset:null}) : String(args[1]).includes('account-balance') ? balance(...args) : (String(args[1]).includes('/incomes') || String(args[1]).includes('/transfers') || String(args[1]).includes('/savings-goals') || String(args[1]).includes('/commitments')) ? Promise.resolve({items:[],next_offset:null}) : String(args[1]).includes('spending-plan') ? Promise.resolve({version:0,datos:{limites:{diario:null,semanal:null},conceptos:[]}}) : String(args[1]).includes('expense-summary') ? Promise.resolve({fecha:'2026-11-11',mes:'2026-11',totales:[]}) : String(args[1]).includes('/expenses') ? Promise.resolve({items:[],next_offset:null}) : request(...args)}}] });
    const fixture = TestBed.createComponent(Accounts);
    fixture.componentRef.setInput('space','space-1'); fixture.detectChanges();
    return { fixture, request, component:fixture.componentInstance };
  }
  it('agrupa categorías, personas y apariencia en Configuración', async () => {
    const { fixture, component, request } = setup();
    await fixture.whenStable();
    request.mockImplementation(async (_method, path) => String(path).endsWith('/expense-people')
      ? { personas: [{ id: 'person-1', nombre: 'Persona de prueba' }] }
      : { items: [], next_offset: null });
    component.tab.set('statistics');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(fixture.nativeElement.querySelector('#expense-person-name')).toBeNull();

    component.tab.set('settings');
    component.settingsSection.set('people');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#expense-person-name')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#people-settings-title').textContent).toContain('Personas');
    expect(fixture.nativeElement.querySelector('.people-settings-layout').textContent).toContain('Persona de prueba');

    component.settingsSection.set('appearance');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#theme-choice')).not.toBeNull();
    expect(fixture.nativeElement.querySelector('#expense-person-name')).toBeNull();
  });

  it('ofrece una guía de inicio en Hoy con acciones independientes del resumen', async () => {
    const { fixture, component } = setup();
    component.tab.set('today');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.today-guide').textContent).toContain('Creá tu primera cuenta');
    expect(fixture.nativeElement.querySelectorAll('.today-summary-grid > section')).toHaveLength(4);
    component.dismissGuide();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.today-guide')).toBeNull();
    component.restoreGuide();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.today-guide')).not.toBeNull();
    localStorage.removeItem('piggo-primeros-pasos-space-1-oculta');
    localStorage.removeItem('piggo-primeros-pasos-space-1-iniciada');
  });

  it('presenta los saldos por moneda y abre y cierra el alta desde la acción principal', async () => {
    const balances = vi.fn().mockResolvedValue({
      totales: [{ moneda: 'ARS', saldo: '-802000.00' }, { moneda: 'USD', saldo: '2700.00' }]
        .map(row => ({ ...row, ingresos: '0.00', gastos: '0.00' })),
      saldos_por_cuenta: [],
    });
    const { fixture, component } = setup(balances);
    component.tab.set('accounts');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const root: HTMLElement = fixture.nativeElement;
    expect(root.querySelector('.currency-totals')?.textContent).toContain('-802.000,00');
    expect(root.querySelector('.currency-totals')?.textContent).toContain('2.700,00');
    const action = root.querySelector<HTMLButtonElement>('#new-account-action')!;
    const form = root.querySelector<HTMLElement>('#new-account-panel')!;
    expect(form.hidden).toBe(true);
    action.click();
    expect(form.hidden).toBe(false);
    expect(action.getAttribute('aria-expanded')).toBe('true');
    form.querySelector<HTMLButtonElement>('button[type="button"]')?.click();
    expect(form.hidden).toBe(true);
    expect(action.getAttribute('aria-expanded')).toBe('false');
  });

  it('muestra la última venta en los dos inicios y en Deudas y actualiza al recibir una cotización', async () => {
    const previous = { fecha: installmentLocalDate(), tasa: '1705.0000' };
    const sale = { fecha: previous.fecha, tasa: '1715.0000' };
    const quote = vi.fn().mockResolvedValue({ cotizacion: previous, ultima_venta: sale });
    const { fixture, component } = setup(undefined, quote);
    await fixture.whenStable();
    for (const tab of ['today', 'expenses', 'debts'] as const) {
      component.tab.set(tab);
      fixture.detectChanges();
      const panel = fixture.nativeElement.querySelector(tab === 'debts' ? '.debt-quote' : '[aria-labelledby="home-dollar-title"]');
      expect(panel.textContent).toContain('1 USD = ARS 1.715');
      expect(panel.textContent).toContain('Última venta');
      expect(panel.querySelector('time').dateTime).toBe(sale.fecha);
      if (tab === 'today') expect(panel.textContent).toContain('Actualizar cotización manualmente');
    }
    quote.mockResolvedValue({ cotizacion: { fecha: '2025-01-03', tasa: '1300.0000' } });
    component.exchangeHistoryChanged();
    await fixture.whenStable();
    fixture.detectChanges();
    const panel = fixture.nativeElement.querySelector('.debt-quote');
    expect(panel.textContent).toContain('1 USD = ARS 1.300');
    expect(panel.textContent).not.toContain('Última venta');
  });

  it('muestra pesos y dólares en Hoy, abre el detalle por cuenta y oculta los importes', async () => {
    const balance = vi.fn().mockResolvedValue({
      totales: [{ moneda: 'ARS', saldo: '1250.00' }, { moneda: 'USD', saldo: '35.50' }, { moneda: 'EUR', saldo: '0.00' }]
        .map(row => ({ ...row, ingresos: '0.00', gastos: '0.00' })),
      saldos_por_cuenta: [
        { cuenta_id: 'cash', moneda: 'ARS', saldo: '1500.00' },
        { cuenta_id: 'cash', moneda: 'USD', saldo: '35.50' },
        { cuenta_id: 'bank', moneda: 'ARS', saldo: '-250.00' },
      ],
    });
    const { fixture, component, request } = setup(balance);
    component.tab.set('today');
    fixture.detectChanges();
    await fixture.whenStable();
    component.items.set([{ id: 'cash', espacio_id: 'space-1', nombre: 'Efectivo', moneda: 'ARS' }]);
    fixture.detectChanges();
    request.mockImplementation(async (_method, path) => ({
      items: String(path).includes('inactivas=true')
        ? [{ id: 'bank', espacio_id: 'space-1', nombre: 'Banco', moneda: 'ARS' }]
        : [],
      next_offset: null,
    }));
    expect(balance.mock.calls.filter(([, path]) => String(path).includes('por_cuenta='))).toEqual([
      ['GET', '/api/spaces/space-1/account-balance?por_cuenta=true&al_dia=true'],
    ]);
    const panel: HTMLElement = fixture.nativeElement.querySelector('.today-balances');
    expect(panel.querySelector('.today-balance-totals')?.textContent).toContain('ARS 1.250,00');
    expect(panel.querySelector('.today-balance-totals')?.textContent).toContain('USD 35,50');
    expect(panel.querySelector('.today-account-balances')).toBeNull();

    const details = panel.querySelector('details')!;
    details.open = true;
    details.dispatchEvent(new Event('toggle'));
    await fixture.whenStable();
    fixture.detectChanges();
    const rows = panel.querySelectorAll('.today-account-balances li');
    expect(rows[0].textContent).toContain('Efectivo');
    expect(rows[0].textContent).toContain('35,50');
    expect(rows[1].textContent).toContain('Banco');
    expect(rows[1].textContent).toContain('-250,00');

    component.amountsHidden.set(true);
    fixture.detectChanges();
    expect(panel.textContent).toContain('Importes ocultos');
    expect(panel.textContent).not.toContain('35,50');
    expect(panel.querySelector('.today-account-balances')).toBeNull();
  });

  it('muestra los saldos al elegir destino en Ingresos y los actualiza al guardar', async () => {
    let saved = false;
    const balance = vi.fn().mockImplementation(async () => ({
      totales: [],
      saldos_por_cuenta: [
        { cuenta_id: 'one', moneda: 'ARS', saldo: saved ? '50.00' : '-50.00' },
        { cuenta_id: 'two', moneda: 'USD', saldo: '0.00' },
      ],
    }));
    const { fixture, component } = setup(balance);
    await fixture.whenStable();
    component.items.set([
      { id: 'one', espacio_id: 'space-1', nombre: 'Banco', moneda: 'ARS' },
      { id: 'two', espacio_id: 'space-1', nombre: 'Efectivo', moneda: 'USD' },
    ]);
    component.openIncome();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const picker: HTMLSelectElement = fixture.nativeElement.querySelector('#income-account');
    expect(picker.options[1].textContent).toContain('Banco · ARS -50,00');
    expect(picker.options[2].textContent).toContain('Efectivo · USD 0,00');
    picker.value = 'one';
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.income-destination-balance').textContent).toContain('ARS -50,00');
    saved = true;
    component.incomeSaved();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(picker.options[1].textContent).toContain('ARS 50,00');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    fixture.detectChanges();
    expect(picker.options[1].textContent).toContain('Saldo oculto');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: false }));
    const filter: HTMLSelectElement = fixture.nativeElement.querySelector('#active-account');
    filter.value = 'two';
    filter.dispatchEvent(new Event('change'));
    expect(component.tab()).toBe('incomes');
    expect(component.selected()[0]?.id).toBe('two');
  });

  it('muestra estado vacio y permite crear cuenta', async () => {
    const {fixture, request, component} = setup(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Todavía no tenés cuentas');
    request.mockResolvedValue({id:'one',espacio_id:'space-1',nombre:'Efectivo'});
    component.name='Efectivo'; await component.save(); fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Efectivo');
    expect(component.name).toBe('');
  });
  it('consolida los saldos del espacio con la referencia y oculta el total', async () => {
    const balance = vi.fn().mockResolvedValue({ totales: [
      { moneda: 'ARS', ingresos: '0.00', gastos: '50.00', saldo: '-50.00' },
      { moneda: 'USD', ingresos: '1.00', gastos: '0.00', saldo: '1.00' },
      { moneda: 'EUR', ingresos: '0.00', gastos: '0.00', saldo: '0.00' },
    ], saldos_por_cuenta: [] });
    const { fixture, component } = setup(balance);
    await fixture.whenStable();
    component.tab.set('accounts');
    fixture.detectChanges();
    await fixture.whenStable();
    expect(balance).toHaveBeenCalledWith('GET', '/api/spaces/space-1/account-balance?por_cuenta=true');
    expect(component.consolidatedBalance()?.value).toBeNull();

    window.dispatchEvent(new CustomEvent('gastos-reference', {
      detail: { space: 'space-1', rate: '100', date: '2026-11-28' },
    }));
    expect(component.consolidatedBalance()).toEqual({ value: 5000n, estimated: true });
    fixture.detectChanges();
    const quoteDate: HTMLTimeElement = fixture.nativeElement.querySelector('time[datetime="2026-11-28"]');
    expect(quoteDate.textContent).toBe('28/11/2026');
    component.balanceCurrency.set('USD');
    expect(component.consolidatedBalance()?.value).toBe(50n);
    component.amountsHidden.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('#account-total-currency')).toBeNull();
  });

  it('muestra los saldos junto a cada cuenta sin abrir el detalle', async () => {
    const balance = vi.fn().mockResolvedValue({ totales: [], saldos_por_cuenta: [
      { cuenta_id: 'one', moneda: 'ARS', saldo: '-50.00' },
      { cuenta_id: 'two', moneda: 'USD', saldo: '0.00' },
      { cuenta_id: 'three', moneda: 'EUR', saldo: '15.00' },
    ] });
    const { fixture, component } = setup(balance);
    await fixture.whenStable();
    component.items.set([
      { id: 'one', espacio_id: 'space-1', nombre: 'Banco', moneda: 'ARS' },
      { id: 'two', espacio_id: 'space-1', nombre: 'Dólares', moneda: 'USD' },
      { id: 'three', espacio_id: 'space-1', nombre: 'Euros', moneda: 'EUR' },
      { id: 'four', espacio_id: 'space-1', nombre: 'Sin saldo disponible' },
    ]);
    component.tab.set('accounts');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const cards = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.account-grid .account-card'));
    expect(cards[0].textContent).toMatch(/Saldo ARS\s*[-−]50,00/);
    expect(cards[1].textContent).toMatch(/Saldo USD\s*0,00/);
    expect(cards[2].textContent).toMatch(/Saldo EUR\s*15,00/);
    expect(cards[3].textContent).toContain('Saldo no disponible');
    expect(component.expandedBalance()).toBeNull();
  });

  it.each([
    ['efectivo', 'ARS', ['ARS', 'USD']],
    ['efectivo', 'USD', ['ARS', 'USD']],
    ['efectivo', 'EUR', []],
    ['banco', 'ARS', []],
  ] as const)('ajusta saldo de %s en %s con las monedas esperadas', async (tipo, moneda, options) => {
    const balance = vi.fn().mockResolvedValue({ totales: [
      { moneda: 'ARS', saldo: '70000.00' }, { moneda: 'USD', saldo: '20.00' }, { moneda: 'EUR', saldo: '0.00' },
    ].map(row => ({ ...row, ingresos: '0.00', gastos: '0.00' })), saldos_por_cuenta: [] });
    const { fixture, component } = setup(balance);
    await fixture.whenStable();
    component.items.set([{ id: 'cash', espacio_id: 'space-1', nombre: 'Caja', tipo, moneda,
      saldo_inicial: '100000.00' }]);
    component.tab.set('accounts');
    fixture.detectChanges();
    fixture.nativeElement.querySelector('button[aria-label="Ajustar saldo de Caja"]').click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const form: HTMLFormElement = fixture.nativeElement.querySelector('form[aria-label="Ajuste de saldo de Caja"]');
    const picker: HTMLSelectElement | null = form.querySelector('select[name="adjustmentCurrency"]');
    expect(picker ? Array.from(picker.options, option => option.value) : []).toEqual(options);
    if (!picker) return;
    expect(picker.value).toBe(moneda);
    const other = moneda === 'ARS' ? 'USD' : 'ARS';
    await vi.waitFor(() => {
      fixture.detectChanges();
      expect(form.textContent).toContain(moneda === 'ARS' ? 'ARS 70.000,00' : 'USD 20,00');
    });
    const target = form.querySelector<HTMLInputElement>('input')!;
    target.value = '17';
    target.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertText', data: '17' }));
    fixture.detectChanges();
    await fixture.whenStable();
    expect(form.textContent).toContain('Diferencia');
    picker.value = other;
    picker.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(target.value).toBe('');
    expect(form.textContent).toContain(other === 'USD' ? 'USD 20,00' : 'ARS 70.000,00');
    component.amountsHidden.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('form[aria-label="Ajuste de saldo de Caja"]')).toBeNull();
  });

  it('consulta solo el saldo de la cuenta abierta y respeta la privacidad', async () => {
    const balance = vi.fn().mockImplementation(async (_method, path: string) => ({
      totales: path.endsWith('?account=one') ? [
        { moneda: 'ARS', ingresos: '1250.50', gastos: '0.00', saldo: '1250.50' },
        { moneda: 'USD', ingresos: '20.00', gastos: '0.00', saldo: '20.00' },
      ] : [],
    }));
    const { fixture, component, request } = setup(balance);
    await fixture.whenStable();
    request.mockResolvedValue({ items: [
      { id: 'one', espacio_id: 'space-1', nombre: 'Banco' },
      { id: 'two', espacio_id: 'space-1', nombre: 'Efectivo' },
    ], next_offset: null });
    await component.load();
    component.tab.set('accounts');
    fixture.detectChanges();
    await fixture.whenStable();
    balance.mockClear();

    fixture.nativeElement.querySelector('button[aria-label="Ver detalle del saldo de Banco"]').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(balance.mock.calls).toEqual([['GET', '/api/spaces/space-1/account-balance?account=one']]);
    const panel: HTMLElement = fixture.nativeElement.querySelector('#account-balance-one');
    expect(panel.textContent).toContain('1.250,50');
    expect(panel.textContent).toContain('20,00');
    expect(fixture.nativeElement.querySelector('#account-balance-two').hidden).toBe(true);

    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    fixture.detectChanges();
    expect(panel.textContent).toContain('••••');
    expect(panel.textContent).not.toContain('1.250,50');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: false }));
  });
  it('actualiza el consolidado y el saldo de la cuenta abierta desde el mismo botón', async () => {
    const balance = vi.fn().mockResolvedValue({ totales: [], saldos_por_cuenta: [] });
    const { fixture, component, request } = setup(balance);
    await fixture.whenStable();
    request.mockResolvedValue({ items: [{ id: 'one', nombre: 'Banco' }], next_offset: null });
    await component.load();
    component.tab.set('accounts');
    fixture.detectChanges();
    await fixture.whenStable();
    component.toggleBalance('one');
    await fixture.whenStable();
    fixture.detectChanges();
    balance.mockClear();

    const refresh = Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button'))
      .find(button => button.textContent.trim() === 'Actualizar saldos')!;
    refresh.click();
    await fixture.whenStable();
    expect(balance.mock.calls).toEqual([
      ['GET', '/api/spaces/space-1/account-balance?por_cuenta=true'],
      ['GET', '/api/spaces/space-1/account-balance?account=one'],
    ]);
    expect(component.expandedBalance()).toBe('one');
  });

  it('actualiza el nombre conservando el ID y los datos de la cuenta seleccionada', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    const current = { id: 'one', espacio_id: 'space-1', nombre: 'Efectivo' };
    component.items.set([current]);
    component.selected.set([current]);
    component.editAccount(current);
    component.editedName = ' Caja ';
    const updated = { ...current, nombre: 'Caja' };
    request.mockResolvedValueOnce(updated);
    await component.renameAccount();

    expect(request).toHaveBeenCalledWith('PATCH', '/api/spaces/space-1/accounts/one',
      { nombre: 'Caja', nombre_anterior: 'Efectivo' });
    expect(component.items()).toEqual([updated]);
    expect(component.selected()).toEqual([updated]);
    expect(component.editingAccount()).toBeNull();
  });

  it('reintenta la página de cuentas inactivas sin descartar las ya cargadas', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    component.tab.set('accounts');
    request.mockResolvedValueOnce({ items: [{ id: 'old', nombre: 'Cuenta anterior' }], next_offset: 50 });
    component.toggleInactive();
    await fixture.whenStable();
    request.mockRejectedValueOnce(new Error('sin conexión'));
    await component.loadInactive(true);
    fixture.detectChanges();

    const section: HTMLElement = fixture.nativeElement.querySelector('section[aria-labelledby="inactive-accounts-title"]');
    expect(section.textContent).toContain('Cuenta anterior');
    expect(section.querySelector('[role="alert"]')?.textContent).toContain('No pudimos cargar');
    expect(component.error()).toBe('');

    request.mockResolvedValueOnce({ items: [{ id: 'next', nombre: 'Otra cuenta' }], next_offset: null });
    Array.from(section.querySelectorAll('button')).find(button => button.textContent.includes('Reintentar cuentas'))!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/space-1/accounts?offset=50&inactivas=true');
    expect(section.textContent).toContain('Cuenta anterior');
    expect(section.textContent).toContain('Otra cuenta');
    expect(section.querySelector('[role="alert"]')).toBeNull();
  });

  it('muestra la validación del capital dentro del formulario de alta', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    component.name = 'Plazo fijo';
    component.accountType = 'inversion';
    component.openingBalance = '-10';
    component.investmentDue = '2027-01-31';
    component.annualRate = '4';
    await component.save();
    fixture.detectChanges();

    expect(fixture.nativeElement.querySelector('.account-create [role="alert"]').textContent)
      .toContain('capital positivo');
    expect(component.openingBalance).toBe('-10');
    expect(request.mock.calls.some(([method]) => method === 'POST')).toBe(false);
  });

  it('conserva el nombre editado y actualiza el nombre vigente tras un conflicto', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    const original = { id: 'one', espacio_id: 'space-1', nombre: 'Banco' };
    component.items.set([original]);
    component.editAccount(original);
    component.editedName = 'Banco personal';
    request.mockRejectedValueOnce(new HttpErrorResponse({ status: 409 }))
      .mockResolvedValueOnce({ ...original, nombre: 'Mi banco', activa: true });

    await component.renameAccount();
    expect(component.editedName).toBe('Banco personal');
    expect(component.renameError()).toContain('El nombre vigente es «Mi banco»');
    expect(component.items()[0].nombre).toBe('Mi banco');

    request.mockResolvedValueOnce({ ...original, nombre: 'Banco personal' });
    await component.renameAccount();
    expect(request).toHaveBeenLastCalledWith('PATCH', '/api/spaces/space-1/accounts/one',
      { nombre: 'Banco personal', nombre_anterior: 'Mi banco' });
  });

  it('crea una inversión con moneda, capital y datos de vencimiento', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    component.name = 'Plazo fijo';
    component.accountType = 'inversion';
    component.accountCurrency = 'USD';
    component.openingBalance = '250,75';
    component.investmentDue = '2027-01-31';
    component.annualRate = '4,25';
    request.mockImplementation(async (_method, _path, body) => ({ ...body, espacio_id: 'space-1' }));
    await component.save();
    const [, , payload] = request.mock.calls.find(([method]) => method === 'POST')!;
    expect(payload).toEqual({
      id: expect.any(String), nombre: 'Plazo fijo', tipo: 'inversion', moneda: 'USD',
      saldo_inicial: '250.75', fecha_vencimiento: '2027-01-31', tasa_anual: '4.25',
    });
    expect(component.items()[0].saldo_inicial).toBe('250.75');
  });

  it('conserva ID ante respuesta perdida y evita doble envio', async () => {
    const {fixture,request,component}=setup(); await fixture.whenStable();
    request.mockRejectedValue(new Error()); component.name='Banco';
    await component.save();
    const first=request.mock.calls.find(([method]) => method === 'POST')?.[2].id;
    expect(first).toBeDefined();
    request.mockResolvedValue({id:first,espacio_id:'space-1',nombre:'Banco'});
    await component.save();
    expect(request.mock.calls.filter(([method]) => method === 'POST').map(([, , body]) => body.id))
      .toEqual([first, first]);
    expect(component.items().length).toBe(1);
  });
  it('ignora una respuesta despues de destruir la pantalla', async () => {
    const {fixture,request,component}=setup(); await fixture.whenStable();
    let finish!: (value:unknown)=>void;
    request.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    component.name='Banco'; const pending=component.save();
    fixture.destroy(); finish({id:'one',espacio_id:'space-1',nombre:'Banco'}); await pending;
    expect(component.items()).toEqual([]);
  });
});
