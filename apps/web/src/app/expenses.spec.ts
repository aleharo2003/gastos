import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { Expenses, normalizeAmount, showAmount } from './expenses';
import type { AccountOption } from './account-currency';
import { AuthSession } from './auth-session';
import { CategoryCatalog } from './category-catalog';
import { ExpensePersonPicker } from './expense-people';
import { By } from '@angular/platform-browser';
import { installmentLocalDate } from './installment-date';
describe('Gastos', () => {
  function setup(account: AccountOption = {id:'account',nombre:'Banco'}) {
    const request = vi.fn().mockResolvedValue({items:[],next_offset:null});
    TestBed.configureTestingModule({imports:[Expenses],providers:[{provide:AuthSession,useValue:{accountRequest:(...args:unknown[]) => String(args[1]).includes('expense-summary') ? Promise.resolve({fecha:'2026-11-11',mes:'2026-11',totales:[]}) : request(...args)}}]});
    const fixture=TestBed.createComponent(Expenses);
    fixture.componentRef.setInput('space','space');fixture.componentRef.setInput('account',account);fixture.detectChanges();
    return {fixture,request,component:fixture.componentInstance};
  }
  it('muestra el total según el tipo aplicado y vuelve a Solo gastos al limpiar', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    const kind: HTMLSelectElement = fixture.nativeElement.querySelector('#filter-kind');
    expect([...kind.options].map(option => option.value)).toEqual(['gasto', 'todos', 'deuda']);
    expect(kind.value).toBe('gasto');
    expect(request).toHaveBeenCalledWith('GET', '/api/spaces/space/accounts/account/expenses?offset=0&tipo=gasto&orden=carga');
    const cases = [
      ['gasto', '1200.50', '1.200,50', 'Total de gastos sin deudas'],
      ['todos', '3350.50', '3.350,50', 'Total de gastos y pagos de deudas'],
      ['deuda', '2150.00', '2.150,00', 'Total pagado en deudas'],
    ] as const;
    for (const [value, total, formatted, title] of cases) {
      request.mockResolvedValueOnce({ items: [], next_offset: null, totales: [{ moneda: 'ARS', total }] });
      kind.value = value;
      kind.dispatchEvent(new Event('change'));
      await fixture.whenStable();
      fixture.detectChanges();
      expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/space/accounts/account/expenses?offset=0&tipo=' + value + '&orden=carga');
      const summary = fixture.nativeElement.querySelector('.filtered-total');
      expect(summary.textContent).toContain(title);
      expect(summary.textContent).toContain('ARS ' + formatted);
    }
    await component.applyFilters(true);
    fixture.detectChanges();
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/space/accounts/account/expenses?offset=0&tipo=gasto&orden=carga');
    expect(fixture.nativeElement.querySelector('.filtered-total')).toBeNull();
  });
  it('aplica la fecha del gasto al pedir la primera página y las siguientes', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    request.mockResolvedValueOnce({ items: [], next_offset: 100 });
    const order: HTMLSelectElement = fixture.nativeElement.querySelector('#expense-order');
    order.value = 'fecha';
    order.dispatchEvent(new Event('change'));
    await fixture.whenStable();
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/space/accounts/account/expenses?offset=0&tipo=gasto&orden=fecha');
    await component.load(true);
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/space/accounts/account/expenses?offset=100&tipo=gasto&orden=fecha');
  });
  it('edita la cuenta desde el historial de la cuenta original sin cambiar la moneda', async () => {
    const { fixture, request, component } = setup({ id: 'account', nombre: 'Banco', moneda: 'ARS' });
    fixture.componentRef.setInput('accounts', [
      { id: 'account', nombre: 'Banco', moneda: 'ARS' },
      { id: 'cash', nombre: 'Efectivo', tipo: 'efectivo', moneda: 'USD' },
      { id: 'usd', nombre: 'Banco USD', tipo: 'banco', moneda: 'USD' },
    ]);
    await fixture.whenStable();
    const row = { id: 'one', espacio_id: 'space', cuenta_id: 'account', fecha: '2026-11-06',
      descripcion: 'Comida', moneda: 'ARS', importe: '12.00' };
    component.items.set([row]);
    component.edit(row);
    fixture.detectChanges();
    await fixture.whenStable();
    const select: HTMLSelectElement = fixture.nativeElement.querySelector('#edit-expense-account');
    expect(Array.from(select.options).map(option => option.value)).toEqual(['account', 'cash']);
    select.value = 'cash';
    select.dispatchEvent(new Event('change'));
    request.mockResolvedValueOnce({ ...row, cuenta_id: 'cash' });
    await component.save();
    expect(request).toHaveBeenCalledWith('PATCH', '/api/spaces/space/accounts/account/expenses/one',
      expect.objectContaining({ cuenta_destino_id: 'cash', nuevo: expect.objectContaining({ moneda: 'ARS' }) }));
    expect(component.items()).toEqual([]);
  });
  it.each([
    ['doce mil', '12000.00'],
    ['treinta con cinco', '30.05'],
    ['treinta con 5', '30.05'],
    ['treinta coma cinco', '30.50'],
    ['treinta coma 5', '30.50'],
    ['treinta coma cero cinco', '30.05'],
    ['treinta coma 05', '30.05'],
    ['treinta con 123', null],
  ])('revisa el dictado %s con importe %s antes de guardar', async (spoken, amount) => {
    class Recognition {
      onresult?: (event: { results: { transcript: string }[][] }) => void;
      onend?: () => void;
      start() {
        this.onresult?.({ results: [[{ transcript: `Gasté ${spoken} pesos, cuenta Banco, categoría Alimentos, descripción cena familiar` }]] });
        this.onend?.();
      }
      abort() {}
    }
    vi.stubGlobal('SpeechRecognition', Recognition);
    try {
      const { fixture, request, component } = setup({ id: 'account', nombre: 'Banco', moneda: 'ARS' });
      await fixture.whenStable();
      component.openQuickEntry();
      component.quickPeople = ['existing-person'];
      fixture.detectChanges();
      const entry: HTMLElement = fixture.nativeElement.querySelector('app-expense-voice-entry');
      entry.querySelector('button')!.click();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(request.mock.calls.every(([method]) => method === 'GET')).toBe(true);
      expect(entry.querySelector<HTMLInputElement>('[name="voiceDescription"]')?.value).toBe('cena familiar');
      if (amount === null) {
        fixture.detectChanges();
        expect(entry.querySelector<HTMLInputElement>('[name="voiceAmount"]')?.value).toBe('');
        expect(entry.querySelector<HTMLButtonElement>('button[type="submit"]')?.disabled).toBe(true);
        expect(request.mock.calls.every(([method]) => method === 'GET')).toBe(true);
        return;
      }
      const expectedDay = installmentLocalDate();
      request.mockResolvedValueOnce({ id: 'one', cuenta_id: 'account', fecha: expectedDay,
        descripcion: 'cena familiar', moneda: 'ARS', importe: amount });
      entry.querySelector<HTMLButtonElement>('button[type="submit"]')!.click();
      await fixture.whenStable();
      const post = request.mock.calls.find(([method]) => method === 'POST');
      expect(post?.[1]).toBe('/api/spaces/space/accounts/account/expenses');
      expect(post?.[2]).toMatchObject({ descripcion: 'cena familiar', moneda: 'ARS', importe: amount,
        categoria: 'alimentos', fecha: expectedDay });
      expect(post?.[2]).not.toHaveProperty('personas');
    } finally { vi.unstubAllGlobals(); }
  });

  it('normaliza sin float ni redondeo',()=>{
    expect(normalizeAmount('0,10')).toBe('0.10');expect(normalizeAmount('999999999999.99')).toBe('999999999999.99');
    expect(showAmount('1234.50')).toBe('1.234,50');
    for(const value of ['0','-1','1.001','1e2','NaN','1.234,56','1000000000000']) expect(normalizeAmount(value)).toBeNull();
  });
  it('marca el importe inválido junto al campo y retira el mensaje al corregirlo', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('#expense-amount');
    input.value = '0';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(input.getAttribute('aria-invalid')).toBe('true');
    expect(fixture.nativeElement.querySelector('#amount-error').textContent).toContain('mayor que cero');
    await component.save();
    expect(request.mock.calls.some(([method]) => method === 'POST')).toBe(false);

    input.value = '12,50';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(input.hasAttribute('aria-invalid')).toBe(false);
    expect(fixture.nativeElement.querySelector('#amount-error')).toBeNull();
  });

  it('conserva moneda, precision e ID al reintentar',async()=>{
    const {fixture,request,component}=setup();await fixture.whenStable();
    component.description='Comida';component.currency='USD';component.amount='0,10';
    request.mockRejectedValue(new Error());await component.save();
    const payload=request.mock.calls[1][2];expect(payload.importe).toBe('0.10');expect(payload.moneda).toBe('USD');
    request.mockResolvedValue({...payload,espacio_id:'space',cuenta_id:'account'});await component.save();
    expect(request.mock.calls[2][2].id).toBe(payload.id);expect(component.items().length).toBe(1);
  });
  it('actualiza la fecha automática visible al comenzar el año en Buenos Aires', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      vi.setSystemTime(new Date('2027-01-01T02:59:59Z'));
      const { fixture, request, component } = setup();
      await fixture.whenStable();
      const date = () => (fixture.nativeElement.querySelector('#expense-date') as HTMLInputElement).value;
      expect(date()).toBe('2026-12-31');
      vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
      document.dispatchEvent(new Event('visibilitychange'));
      await fixture.whenStable();
      fixture.detectChanges();
      await fixture.whenStable();
      expect(date()).toBe('2027-01-01');
      component.description = 'Compra'; component.amount = '30';
      request.mockImplementationOnce(async (_method, _path, payload) =>
        ({ ...payload, espacio_id: 'space', cuenta_id: 'account' }));
      await component.save();
      expect(request.mock.calls.find(([method]) => method === 'POST')?.[2].fecha).toBe('2027-01-01');
      fixture.destroy();
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('abre el formulario con el día vigente aunque todavía no haya pasado el reloj', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-01T02:59:59Z'));
      const { fixture, component } = setup();
      await fixture.whenStable();
      component.toggleEntry(false);
      vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
      component.openEntry();
      expect(component.date).toBe('2027-01-01');
      fixture.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('revisa el cambio de día antes de enviar si aún no se actualizó la fecha visible', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date('2027-01-01T02:59:59Z'));
      const { fixture, request, component } = setup();
      await fixture.whenStable();
      component.description = 'Compra'; component.amount = '30';
      vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
      await component.save();
      expect(request.mock.calls.some(([method]) => method === 'POST')).toBe(false);
      expect(component.date).toBe('2027-01-01');
      expect(component.notice()).toContain('Revisá');
      request.mockImplementationOnce(async (_method, _path, payload) =>
        ({ ...payload, espacio_id: 'space', cuenta_id: 'account' }));
      await component.save();
      expect(request.mock.calls.find(([method]) => method === 'POST')?.[2].fecha).toBe('2027-01-01');
      fixture.destroy();
    } finally { vi.useRealTimers(); }
  });

  it('conserva el día seleccionado y el de un gasto editado aunque coincidan con la fecha automática', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      vi.setSystemTime(new Date('2027-01-01T02:59:59Z'));
      const { fixture, request, component } = setup();
      await fixture.whenStable();
      const input: HTMLInputElement = fixture.nativeElement.querySelector('#expense-date');
      input.value = '2026-12-30';
      input.dispatchEvent(new Event('input'));
      input.value = '2026-12-31';
      input.dispatchEvent(new Event('input'));
      vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
      document.dispatchEvent(new Event('visibilitychange'));
      expect(component.date).toBe('2026-12-31');
      component.description = 'Compra'; component.amount = '30';
      request.mockImplementationOnce(async (_method, _path, payload) =>
        ({ ...payload, espacio_id: 'space', cuenta_id: 'account' }));
      await component.save();
      const saved = component.items()[0];
      expect(saved.fecha).toBe('2026-12-31');
      expect(component.date).toBe('2027-01-01');
      component.edit(saved);
      vi.setSystemTime(new Date('2027-01-02T03:00:00Z'));
      document.dispatchEvent(new Event('visibilitychange'));
      expect(component.date).toBe('2026-12-31');
      request.mockResolvedValueOnce(saved);
      await component.save();
      expect(request.mock.calls.find(([method]) => method === 'PATCH')?.[2].nuevo.fecha).toBe('2026-12-31');
      fixture.destroy();
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('reintenta con la misma fecha e ID tras una respuesta ambigua al cambiar el día', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      vi.setSystemTime(new Date('2027-01-01T02:59:59Z'));
      const { fixture, request, component } = setup();
      await fixture.whenStable();
      component.description = 'Compra'; component.amount = '30';
      request.mockRejectedValueOnce(new Error());
      await component.save();
      const posts = () => request.mock.calls.filter(([method]) => method === 'POST');
      const first = posts()[0][2];
      expect(first.fecha).toBe('2026-12-31');
      vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
      document.dispatchEvent(new Event('visibilitychange'));
      expect(component.date).toBe('2026-12-31');
      request.mockImplementationOnce(async (_method, _path, payload) =>
        ({ ...payload, espacio_id: 'space', cuenta_id: 'account' }));
      await component.save();
      expect(posts()[1][2]).toEqual(first);
      expect(component.date).toBe('2027-01-01');
      fixture.destroy();
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('marca un importe de carga rápida inválido antes de elegir una categoría', async () => {
    const { fixture, component } = setup();
    await fixture.whenStable();
    component.openQuickEntry();
    fixture.detectChanges();
    const input: HTMLInputElement = fixture.nativeElement.querySelector('#quick-expense-amount');
    const category: HTMLButtonElement = fixture.nativeElement.querySelector('.quick-expense-categories button');
    input.value = '0';
    input.dispatchEvent(new Event('input'));
    input.dispatchEvent(new Event('blur'));
    fixture.detectChanges();
    expect(category.disabled).toBe(true);
    expect(input.getAttribute('aria-invalid')).toBe('true');
    input.value = '24,50';
    input.dispatchEvent(new Event('input'));
    fixture.detectChanges();
    expect(category.disabled).toBe(false);
    expect(input.hasAttribute('aria-invalid')).toBe(false);
  });

  it('usa el día de Buenos Aires para un gasto rápido cerca del cambio de mes', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-01T02:30:00Z'));
    try {
      const { fixture, request, component } = setup();
      await fixture.whenStable();
      expect(component.date).toBe('2026-11-30');
      component.openQuickEntry();
      component.quickAmount = '30';
      request.mockImplementationOnce(async (_method, _path, payload) =>
        ({ ...payload, espacio_id: 'space', cuenta_id: 'account' }));
      await component.saveQuick({ id: 'alimentos', label: 'Alimentos' });
      expect(request.mock.calls.find(([method]) => method === 'POST')?.[2].fecha).toBe('2026-11-30');
    } finally {
      vi.useRealTimers();
    }
  });

  it('muestra la cuenta habitual seleccionada y registra el gasto rápido en esa cuenta', async () => {
    const preferenceKey = 'piggo.quick-expense..space';
    localStorage.setItem(preferenceKey, 'dollars');
    try {
      const { fixture, request, component } = setup({ id: '', nombre: 'Todas las cuentas' });
      fixture.componentRef.setInput('accounts', [
        { id: 'pesos', nombre: 'Pesos', moneda: 'ARS' },
        { id: 'dollars', nombre: 'Dólares', moneda: 'USD' },
      ]);
      component.openQuickEntry();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const screen = fixture.nativeElement as HTMLElement;
      const select = screen.querySelector<HTMLSelectElement>('#quick-expense-account')!;
      expect(select.selectedOptions[0]?.textContent).toBe('Dólares');
      expect(screen.querySelector('label[for="quick-expense-amount"]')?.textContent).toContain('USD');

      select.value = 'pesos';
      select.dispatchEvent(new Event('change'));
      component.closeQuickEntry();
      fixture.detectChanges();
      component.openQuickEntry();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      expect(screen.querySelector<HTMLSelectElement>('#quick-expense-account')?.selectedOptions[0]?.textContent).toBe('Pesos');

      component.quickAmount = '30';
      request.mockImplementationOnce(async (_method, _path, payload) =>
        ({ ...payload, espacio_id: 'space', cuenta_id: 'pesos' }));
      await component.saveQuick({ id: 'alimentos', label: 'Alimentos' });
      expect(request).toHaveBeenCalledWith('POST', '/api/spaces/space/accounts/pesos/expenses',
        expect.objectContaining({ moneda: 'ARS', importe: '30.00' }));
    } finally {
      localStorage.removeItem(preferenceKey);
    }
  });

  it('muestra la única cuenta disponible sin ofrecer una selección vacía', async () => {
    const { fixture, component } = setup({ id: '', nombre: 'Todas las cuentas' });
    fixture.componentRef.setInput('accounts', [{ id: 'bank', nombre: 'Banco', moneda: 'ARS' }]);
    component.openQuickEntry();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const select: HTMLSelectElement = fixture.nativeElement.querySelector('#quick-expense-account');
    expect(select.value).toBe('bank');
    expect(select.options[0].disabled).toBe(true);
  });

  it('guarda la carga rápida y conserva el ID al reintentar', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    component.description = 'Borrador detallado';
    component.openQuickEntry();
    component.quickAmount = '100,25';

    const category = { id: 'alimentos', label: 'Alimentos' };
    request.mockRejectedValueOnce(new Error());
    await component.saveQuick(category);
    const payload = request.mock.calls[1][2];
    expect(component.quickOpen()).toBe(true);
    expect(payload).toMatchObject({
      fecha: component.date, descripcion: 'Alimentos', importe: '100.25', moneda: 'ARS', categoria: 'alimentos',
    });

    request.mockResolvedValueOnce({ ...payload, espacio_id: 'space', cuenta_id: 'account' });
    await component.saveQuick(category);
    expect(request.mock.calls[2][2].id).toBe(payload.id);
    expect(component.quickOpen()).toBe(false);
    expect(component.description).toBe('Borrador detallado');
    expect(component.undoable()).toEqual({ id: payload.id, account: 'account' });
  });

  it('guarda la carga rápida durante la consulta de historial y descarta la respuesta anterior', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    let finishHistory!: (page: unknown) => void;
    const saved = { id: 'new', espacio_id: 'space', cuenta_id: 'account', fecha: component.date,
      descripcion: 'Alimentos', moneda: 'ARS', importe: '30.00', categoria: 'alimentos' };
    request.mockImplementationOnce(() => new Promise(resolve => finishHistory = resolve))
      .mockResolvedValueOnce(saved).mockResolvedValueOnce({ items: [saved], next_offset: null });
    const history = component.load();
    component.openQuickEntry();
    component.quickAmount = '30';
    await component.saveQuick({ id: 'alimentos', label: 'Alimentos' });
    finishHistory({ items: [], next_offset: null });
    await history;
    expect(component.items().map(item => item.id)).toEqual(['new']);
    expect(component.loading()).toBe(false);
    expect(component.undoable()?.id).toBe('new');
  });

  it('permite deshacer un gasto rápido mientras carga el historial y descarta la respuesta anterior', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    const saved = {
      id: 'quick', espacio_id: 'space', cuenta_id: 'account', fecha: component.date,
      descripcion: 'Alimentos', moneda: 'ARS', importe: '30.00', categoria: 'alimentos',
    };
    request.mockResolvedValueOnce(saved);
    component.openQuickEntry();
    component.quickAmount = '30';
    await component.saveQuick({ id: 'alimentos', label: 'Alimentos' });

    let finishHistory!: (page: unknown) => void;
    request.mockImplementationOnce(() => new Promise(resolve => finishHistory = resolve))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce({ items: [], next_offset: null });
    const history = component.load();
    fixture.detectChanges();
    const undo = Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button'))
      .find(button => button.textContent.trim() === 'Deshacer registro')!;
    expect(component.loading()).toBe(true);
    expect(undo.disabled).toBe(false);
    undo.click();
    await fixture.whenStable();
    finishHistory({ items: [saved], next_offset: null });
    await history;

    expect(request).toHaveBeenCalledWith('POST', '/api/spaces/space/accounts/account/expenses/quick/void');
    expect(component.items()).toEqual([]);
    expect(component.undoable()).toBeNull();
    expect(component.notice()).toBe('Gasto anulado.');
    expect(component.loading()).toBe(false);
  });

  it('prioriza las últimas categorías de la cuenta sin quitar las demás opciones', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    const saved = { espacio_id: 'space', fecha: '2026-12-04', importe: '50.00', moneda: 'ARS' };
    request.mockResolvedValueOnce({
      items: [
        { ...saved, id: 'elsewhere', descripcion: 'Remera', cuenta_id: 'another', categoria: 'ropa' },
        { ...saved, id: 'last', descripcion: 'Cine', cuenta_id: 'account', categoria: 'ocio' },
        { ...saved, id: 'repeat', descripcion: 'Salida', cuenta_id: 'account', categoria: 'ocio' },
        { ...saved, id: 'previous', descripcion: 'Farmacia', cuenta_id: 'account', categoria: 'salud' },
      ],
      next_offset: null,
    });
    await component.load();
    component.openQuickEntry();
    fixture.detectChanges();
    const labels = Array.from<HTMLElement>(fixture.nativeElement.querySelectorAll('.quick-expense-categories button'))
      .map(button => button.textContent.trim());
    expect(labels.slice(0, 3)).toEqual(['Ocio', 'Salud', 'Alimentos']);
    expect(labels).toContain('Ropa');
  });

  it('fija la moneda de la cuenta tanto en el gasto detallado como en el rápido', async () => {
    const { fixture, request, component } = setup({ id: 'account', nombre: 'Dólares', moneda: 'USD' });
    await fixture.whenStable();
    fixture.detectChanges();
    const select: HTMLSelectElement = fixture.nativeElement.querySelector('#expense-currency');
    expect(fixture.nativeElement.querySelector('label[for="expense-amount"]').textContent).toContain('Importe en USD');
    expect(fixture.nativeElement.textContent).toContain('La moneda del gasto corresponde a la cuenta elegida.');
    expect(select.value).toBe('USD');
    expect(select.disabled).toBe(true);
    component.description = 'Compra';
    component.amount = '15,20';
    request.mockImplementation(async (_method, _path, payload) => ({ ...payload, espacio_id: 'space', cuenta_id: 'account' }));
    await component.save();

    component.openQuickEntry();
    component.quickAmount = '10,10';
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('label[for="quick-expense-amount"]').textContent).toContain('USD');
    await component.saveQuick({ id: 'alimentos', label: 'Alimentos' });
    expect(request.mock.calls.filter(([method]) => method === 'POST').map(([, , payload]) => payload.moneda))
      .toEqual(['USD', 'USD']);
  });

  it('repite como gasto nuevo con fecha actual y espera la confirmación de guardado', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    const previous = {
      id: 'original', espacio_id: 'space', cuenta_id: 'account', fecha: '2020-01-01',
      descripcion: 'Café', moneda: 'USD', importe: '2.50', categoria: 'alimentos',
    };
    const today = component.date;
    request.mockClear().mockResolvedValue({ items: [previous, { ...previous, id: 'duplicate' }], next_offset: null });
    await component.load();
    expect(component.recentExpenses()).toEqual([previous]);
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.recent-actions button').click();
    expect(request).toHaveBeenCalledTimes(1);
    expect(component.editing).toBeNull();
    expect(component.date).toBe(today);
    expect(component.currency).toBe('USD');
    expect(component.category).toBe('alimentos');

    request.mockImplementation(async (_method, _path, payload) => ({ ...previous, ...payload }));
    await component.save();
    expect(request.mock.calls[1]).toEqual([
      'POST', '/api/spaces/space/accounts/account/expenses',
      { id: expect.not.stringMatching(/^original$/), fecha: today, descripcion: 'Café',
        moneda: 'USD', importe: '2.50', categoria: 'alimentos' },
    ]);
  });
  it.each([false, true])('repite etiquetas editables sin copiar datos del registro original (quitar persona: %s)', async (removePerson) => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    const previous = {
      id: 'original', espacio_id: 'space', cuenta_id: 'account', fecha: '2020-01-01',
      descripcion: 'Salida compartida', moneda: 'ARS', importe: '200.50', categoria: 'ocio',
      categorias_adicionales: ['ropa', 'archivada'], personas: ['persona-a', 'persona-b'],
      nota: 'Nota anterior', fecha_devengamiento: '2019-12-31', fecha_vencimiento: '2020-01-02',
    };
    request.mockResolvedValueOnce({ items: [
      { id: 'ocio', tipo: 'gasto', nombre: 'Ocio', activa: true, color: null },
      { id: 'ropa', tipo: 'gasto', nombre: 'Ropa', activa: true, color: null },
      { id: 'archivada', tipo: 'gasto', nombre: 'Archivada', activa: false, color: null },
    ] });
    await TestBed.inject(CategoryCatalog).refresh('space');
    request.mockClear().mockResolvedValueOnce({ items: [previous], next_offset: null });
    await component.load();
    fixture.detectChanges();
    fixture.nativeElement.querySelector('.recent-actions button').click();
    fixture.detectChanges();
    await fixture.whenStable();
    expect(component.selectedPeople).toEqual(['persona-a', 'persona-b']);
    expect(component.additionalCategories).toEqual(['ropa']);
    expect(component.notice()).toContain('No se copiaron');
    expect(component.date).toBe(installmentLocalDate());
    expect(component.editing).toBeNull();
    expect(component.note).toBe('');
    expect(component.incurredDate).toBe('');
    expect(component.dueDate).toBe('');
    expect(component.unpaid).toBe(false);
    expect(request.mock.calls.every(([method]) => method === 'GET')).toBe(true);
    const picker = fixture.debugElement.query(By.directive(ExpensePersonPicker)).componentInstance as ExpensePersonPicker;
    expect(picker.selected()).toEqual(['persona-a', 'persona-b']);
    if (removePerson) {
      request.mockResolvedValueOnce({ personas: [
        { id: 'persona-a', nombre: 'Persona A' }, { id: 'persona-b', nombre: 'Persona B' },
      ] });
      await picker.load();
      fixture.detectChanges();
      const checkbox: HTMLInputElement = fixture.nativeElement.querySelector('app-expense-person-picker input[type="checkbox"]');
      checkbox.click();
      await fixture.whenStable();
      expect(component.selectedPeople).toEqual(['persona-b']);
    }
    request.mockImplementationOnce(async (_method, _path, payload) =>
      ({ ...payload, espacio_id: 'space', cuenta_id: 'account' }));
    await component.save();
    const post = request.mock.calls.find(([method]) => method === 'POST')?.[2];
    expect(post).toEqual({
      id: expect.not.stringMatching(/^original$/), fecha: installmentLocalDate(),
      descripcion: 'Salida compartida', moneda: 'ARS', importe: '200.50', categoria: 'ocio',
      categorias_adicionales: ['ropa'], personas: removePerson ? ['persona-b'] : ['persona-a', 'persona-b'],
    });
    expect(previous.personas).toEqual(['persona-a', 'persona-b']);
    expect(previous.categorias_adicionales).toEqual(['ropa', 'archivada']);
  });

  it('advierte si la categoría principal del gasto repetido ya no está disponible', async () => {
    const { fixture, component } = setup();
    await fixture.whenStable();
    component.repeatExpense({
      id: 'original', espacio_id: 'space', cuenta_id: 'account', fecha: '2020-01-01',
      descripcion: 'Compra', moneda: 'ARS', importe: '20.00', categoria: 'no-disponible',
      categorias_adicionales: ['ropa'],
    });
    expect(component.category).toBe('');
    expect(component.additionalCategories).toEqual([]);
    expect(component.selectedPeople).toEqual([]);
    expect(component.notice()).toContain('No se copiaron');
  });
  it('abre el detalle cuando se pide adjuntar un comprobante al gasto guardado', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    component.description = 'Supermercado';
    component.amount = '12.50';
    request.mockImplementation(async (method, _path, payload) => method === 'POST'
      ? { ...payload, espacio_id: 'space', cuenta_id: 'account' }
      : { items: [], next_offset: null });
    await component.save();
    fixture.detectChanges();
    const details: HTMLDetailsElement = fixture.nativeElement.querySelector('.expense-details');
    expect(details.open).toBe(false);
    expect(details.querySelector('summary')?.textContent).toContain('ARS 12,50');

    component.openReceipts(component.lastSaved());
    fixture.detectChanges();
    expect(details.open).toBe(true);
    expect(details.querySelector('app-receipts')).not.toBeNull();
    fixture.destroy();
  });
  it('muestra porcentajes por moneda y abre el historial filtrado del reporte', async () => {
    const { fixture, request, component } = setup();
    await fixture.whenStable();
    request.mockResolvedValueOnce({
      desde: '2026-11-01', hasta: '2026-11-30', items: [
        { moneda: 'ARS', categoria: 'alimentos', total: '30.00' },
        { moneda: 'ARS', categoria: null, total: '10.00' },
        { moneda: 'USD', categoria: 'ocio', total: '1.00' },
      ],
    });
    await component.loadCategoryReport();
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/space/expense-category-summary?account=account');
    expect(component.reportGroups().map(group => group.rows.map(row => row.percent)))
      .toEqual([['75,0%', '25,0%'], ['100,0%']]);
    fixture.detectChanges();
    const panel: HTMLElement = fixture.nativeElement.querySelector('.category-report');
    expect(panel.textContent).toContain('75,0%');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: true }));
    fixture.detectChanges();
    expect(panel.textContent).not.toContain('75,0%');
    window.dispatchEvent(new CustomEvent('gastos-privacy', { detail: false }));

    component.filterText = 'otro filtro';
    await component.viewCategoryExpenses(component.reportGroups()[0].rows[1]);
    expect(request).toHaveBeenLastCalledWith(
      'GET', '/api/spaces/space/accounts/account/expenses?offset=0&desde=2026-11-01&hasta=2026-11-30&categoria=sin_categoria&moneda=ARS&tipo=gasto&orden=carga',
    );
  });
  it('renueva el reporte actual al cambiar de mes y conserva un mes histórico', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    try {
      vi.setSystemTime(new Date('2026-12-31T23:00:00Z'));
      const { fixture, request, component } = setup();
      await fixture.whenStable();
      const endpoint = '/api/spaces/space/expense-category-summary?account=account';
      const reportCalls = () => request.mock.calls.filter(([, path]) => String(path).startsWith(endpoint));
      request.mockResolvedValue({ desde: '2026-12-01', hasta: '2026-12-31', items: [] });
      component.toggleCategoryReport(true);
      await Promise.resolve();
      expect(reportCalls()).toHaveLength(1);

      request.mockResolvedValue({
        desde: '2027-01-01', hasta: '2027-01-31', items: [
          { moneda: 'ARS', categoria: 'ocio', total: '30.00' },
        ],
      });
      vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
      document.dispatchEvent(new Event('visibilitychange'));
      await Promise.resolve();
      expect(reportCalls()).toEqual([['GET', endpoint], ['GET', endpoint]]);
      expect(component.reportGroups()[0].rows[0].total).toBe('30.00');

      component.reportMonth = '2026-12';
      vi.setSystemTime(new Date('2027-02-01T03:00:00Z'));
      document.dispatchEvent(new Event('visibilitychange'));
      expect(reportCalls()).toHaveLength(2);
      expect(component.reportMonth).toBe('2026-12');
      fixture.destroy();
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it('no actualiza otra cuenta tras destruir el formulario',async()=>{
    const {fixture,request,component}=setup();await fixture.whenStable();
    let finish!: (value:unknown)=>void;request.mockImplementation(()=>new Promise(resolve=>{finish=resolve;}));
    component.description='Comida';component.amount='10';const pending=component.save();fixture.destroy();
    finish({id:'one',fecha:'2026-11-06',importe:'10.00',moneda:'ARS'});await pending;expect(component.items()).toEqual([]);
  });
});
