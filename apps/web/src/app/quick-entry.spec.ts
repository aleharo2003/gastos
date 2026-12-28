import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthSession } from './auth-session';
import { CategoryCatalog } from './category-catalog';
import { Expenses } from './expenses';
import { QuickEntry } from './quick-entry';
import { installmentLocalDate as today } from './installment-date';

const accounts = [
  { id: 'cash', nombre: 'Efectivo', tipo: 'efectivo', moneda: 'ARS' as const },
  { id: 'bank', nombre: 'Banco', tipo: 'banco', moneda: 'ARS' as const },
  { id: 'dollars', nombre: 'Dólares', tipo: 'banco', moneda: 'USD' as const },
];

describe('Carga en el celular', () => {
  const request = vi.fn();

  async function setup(rows: object[] = accounts, preferred = 'cash') {
    localStorage.clear();
    if (preferred) localStorage.setItem('piggo.quick-expense..space', preferred);
    request.mockReset().mockImplementation(async (method: string, path: string, body?: object) => {
      if (method === 'POST') return { ...body, espacio_id: 'space', cuenta_id: path.split('/')[5] };
      if (path.endsWith('/categories')) return { items: [
        { id: 'alimentos', tipo: 'gasto', nombre: 'Alimentos', activa: true, color: null },
        { id: 'sueldo', tipo: 'ingreso', nombre: 'Sueldo', activa: true, color: null },
      ] };
      if (path.endsWith('/expense-summary')) return { fecha: today(), totales: [{ moneda: 'ARS', dia: '1500.00', mes: '1500.00' }] };
      return { items: [], next_offset: null };
    });
    TestBed.configureTestingModule({ providers: [{ provide: AuthSession, useValue: { accountRequest: request, verified: signal(true) } }] });
    await TestBed.inject(CategoryCatalog).refresh('space');
    const expenses = TestBed.createComponent(Expenses);
    expenses.componentRef.setInput('space', 'space');
    expenses.componentRef.setInput('account', { id: '', nombre: 'Todas las cuentas' });
    expenses.componentRef.setInput('accounts', rows);
    expenses.detectChanges();
    const fixture = TestBed.createComponent(QuickEntry);
    fixture.componentRef.setInput('space', 'space');
    fixture.componentRef.setInput('accounts', rows);
    fixture.componentRef.setInput('expenses', expenses.componentInstance);
    fixture.componentRef.setInput('rate', '1480.0000');
    const refresh = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    await refresh();
    const screen: HTMLElement = fixture.nativeElement;
    const button = (name: string) => Array.from(screen.querySelectorAll('button')).find(row =>
      (row.getAttribute('aria-label') ?? row.textContent!.trim()) === name ||
      row.querySelector('.name')?.textContent === name)!;
    const tap = async (...names: string[]) => { for (const name of names) {
      button(name).click();
      await new Promise(resolve => setTimeout(resolve));
      await refresh();
    } };
    const posts = () => request.mock.calls.filter(([method]) => method === 'POST');
    return { fixture, component: fixture.componentInstance, expenses: expenses.componentInstance, screen, button, tap, posts, refresh };
  }
  afterEach(() => { vi.useRealTimers(); localStorage.clear(); });

  it('guarda un gasto al tocar la categoría y queda lista para el siguiente', async () => {
    const { screen, button, tap, posts, component } = await setup();
    const recorded = vi.fn();
    component.recorded.subscribe(recorded);
    expect(screen.textContent).toContain('Hoy llevás $ 1.500,00');
    expect(button('Alimentos').disabled).toBe(true);
    await tap('1', '2', '5', '0', '0', 'Coma', '5');
    expect(screen.querySelector('output')!.textContent).toBe('12.500,5');
    await tap('Alimentos');
    expect(posts()).toHaveLength(1);
    expect(posts()[0][1]).toBe('/api/spaces/space/accounts/cash/expenses');
    expect(posts()[0][2]).toMatchObject({ importe: '12500.50', moneda: 'ARS', categoria: 'alimentos', descripcion: 'Alimentos' });
    expect(recorded).toHaveBeenCalledExactlyOnceWith('gasto');
    expect(screen.querySelector('[role=status]')!.textContent).toContain('Guardado: Alimentos, $ 12.500,50');
    expect(screen.querySelector('output')!.textContent).toBe('0');
    await tap('Deshacer');
    expect(posts()[1][1]).toBe(`/api/spaces/space/accounts/cash/expenses/${posts()[0][2].id}/void`);
    expect(screen.textContent).toContain('no quedó guardado');
    expect(button('Deshacer')).toBeUndefined();
  });

  it('actualiza la etiqueta de una fecha explícita y el total diario al volver en Año Nuevo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T02:59:58Z'));
    const { fixture, component, screen, refresh, tap, posts } = await setup();
    component.selectDate('2026-12-30');
    await refresh();
    expect(component.dateName()).toBe('Ayer');
    expect(screen.textContent).toContain('Hoy llevás $ 1.500,00');

    // Retener la respuesta de enero para observar el estado durante la recarga.
    const previous = request.getMockImplementation()!;
    let resolveSummary!: (value: object) => void;
    const pendingSummary = new Promise<object>(resolve => { resolveSummary = resolve; });
    request.mockImplementation((method: string, path: string, body?: object) =>
      method === 'GET' && path.endsWith('/expense-summary') ? pendingSummary : previous(method, path, body));
    vi.setSystemTime(new Date('2027-01-01T03:00:02Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    fixture.detectChanges();
    expect(component.dateName()).toBe('30/12');
    expect(component.date()).toBe('2026-12-30');
    expect(screen.textContent).not.toContain('Hoy llevás $ 1.500,00');
    resolveSummary({ fecha: '2027-01-01', totales: [{ moneda: 'ARS', dia: '4.00' }] });
    await refresh();
    expect(screen.textContent).toContain('Hoy llevás $ 4,00');
    request.mockImplementation(previous);
    await tap('9', 'Alimentos');
    expect(posts()[0][2].fecha).toBe('2026-12-30');
    await tap('8', 'Alimentos');
    expect(posts()[1][2].fecha).toBe('2027-01-01');
  });

  it('descarta un resumen del día anterior que llega tarde o con fecha incorrecta', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T02:59:58Z'));
    const { fixture, component, screen, refresh } = await setup();
    const previous = request.getMockImplementation()!;
    let resolveOld!: (value: object) => void;
    const old = new Promise<object>(resolve => { resolveOld = resolve; });
    request.mockImplementation((method: string, path: string, body?: object) =>
      method === 'GET' && path.endsWith('/expense-summary') ? old : previous(method, path, body));
    vi.setSystemTime(new Date('2026-12-31T03:00:02Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    fixture.detectChanges();
    expect(component.todayTotals()).toEqual([]);

    request.mockImplementation((method: string, path: string, body?: object) =>
      method === 'GET' && path.endsWith('/expense-summary')
        ? Promise.resolve({ fecha: '2027-01-01', totales: [{ moneda: 'ARS', dia: '4.00' }] })
        : previous(method, path, body));
    vi.setSystemTime(new Date('2027-01-01T03:00:02Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
    fixture.detectChanges();
    expect(screen.textContent).toContain('Hoy llevás $ 4,00');
    resolveOld({ fecha: '2026-12-31', totales: [{ moneda: 'ARS', dia: '1500.00' }] });
    await refresh();
    expect(screen.textContent).toContain('Hoy llevás $ 4,00');
    expect(screen.textContent).not.toContain('Hoy llevás $ 1.500,00');

    // Even the latest request must match the server's summary date.
    vi.setSystemTime(new Date('2027-01-02T03:00:02Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    await refresh();
    expect(screen.textContent).not.toContain('Hoy llevás');
    expect(component.todayTotals()).toEqual([]);
  });

  it('permite deshacer el último gasto tras cambiar de tipo sin guardar otro', async () => {
    const { tap, button, posts, component, screen } = await setup();
    await tap('9', 'Alimentos', 'Ingreso');
    expect(screen.textContent).toContain('Guardado: Alimentos, $ 9,00');
    expect(button('Deshacer')).toBeDefined();
    expect(component.undo()?.id).toBe(posts()[0][2].id);
    await tap('Deshacer');
    expect(posts()[1][1]).toBe(`/api/spaces/space/accounts/cash/expenses/${posts()[0][2].id}/void`);
  });

  it('no duplica un gasto ni un ingreso cuando se repite tras una falla', async () => {
    const { tap, posts, screen } = await setup();
    for (const [kind, tile] of [['Gasto', 'Alimentos'], ['Ingreso', 'Sueldo']]) {
      const before = posts().length;
      if (kind === 'Ingreso') await tap(kind);
      await tap('9');
      request.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
      await tap(tile);
      expect(screen.querySelector('[role=alert]')!.textContent).toContain('No pudimos confirmar');
      expect(screen.querySelector('output')!.textContent).toBe('9');
      await tap(tile);
      const [first, second] = posts().slice(before);
      expect(second[2]).toEqual(first[2]);
    }
  });

  it('conserva fecha e id de un reintento ambiguo pasado el cambio de día', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2027-01-01T02:59:58Z'));
    const { tap, posts } = await setup();
    for (const [kind, tile, before, after, expected] of [
      ['Gasto', 'Alimentos', '2027-01-01T02:59:58Z', '2027-01-01T03:00:02Z', '2026-12-31'],
      ['Ingreso', 'Sueldo', '2027-01-02T02:59:58Z', '2027-01-02T03:00:02Z', '2027-01-01'],
    ]) {
      vi.setSystemTime(new Date(before));
      document.dispatchEvent(new Event('visibilitychange'));
      await tap(kind, '9');
      request.mockRejectedValueOnce(new HttpErrorResponse({ status: 503 }));
      const index = posts().length;
      await tap(tile);
      vi.setSystemTime(new Date(after));
      document.dispatchEvent(new Event('visibilitychange'));
      await tap(tile);
      expect(posts()[index][2].fecha).toBe(expected);
      expect(posts()[index + 1][2]).toEqual(posts()[index][2]);
    }
  });

  it('una fecha distinta tras una falla genera otra solicitud', async () => {
    const { tap, posts, component } = await setup();
    await tap('9');
    component.date.set('2026-12-01');
    request.mockRejectedValueOnce(new Error());
    await tap('Alimentos');
    component.date.set('');
    await tap('Alimentos');
    expect(posts()[0][2].fecha).toBe('2026-12-01');
    expect(posts()[1][2].fecha).not.toBe('2026-12-01');
    expect(posts()[1][2].id).not.toBe(posts()[0][2].id);
  });

  it('pasa a la cuenta en dólares y muestra el equivalente en pesos', async () => {
    const { tap, posts, screen, component } = await setup();
    await tap('Moneda: pesos. Cambiar a dólares', '1', '0');
    expect(component.account()).toBe('dollars');
    expect(screen.textContent).toContain('Son $ 14.800,00, a $ 1.480 por dólar');
    await tap('Alimentos');
    expect(posts()[0][1]).toContain('/accounts/dollars/expenses');
    expect(posts()[0][2]).toMatchObject({ moneda: 'USD', importe: '10.00' });
  });

  it('usa el efectivo en pesos para dólares solo en gastos e ingresos', async () => {
    const { tap, component, screen } = await setup(accounts.slice(0, 2));
    await tap('Moneda: pesos. Cambiar a dólares');
    expect([component.account(), component.currency()]).toEqual(['cash', 'USD']);
    await tap('Transferencia');
    expect(component.account()).toBe('');
    expect(screen.textContent).toContain('Elegí primero la cuenta.');
  });

  it('avisa cuando ninguna cuenta admite dólares y conserva los pesos', async () => {
    const { tap, component, screen } = await setup([accounts[1]], 'bank');
    await tap('Moneda: pesos. Cambiar a dólares');
    expect(component.currency()).toBe('ARS');
    expect(screen.querySelector('[role=alert]')!.textContent).toContain('No tenés una cuenta en dólares');
  });

  it('transfiere entre cuentas de la misma moneda y permite deshacer', async () => {
    const { tap, posts, screen } = await setup();
    await tap('Transferencia', '5');
    expect(Array.from(screen.querySelectorAll('.tile .name')).map(row => row.textContent)).toEqual(['Banco']);
    await tap('Banco');
    expect(posts()[0][1]).toBe('/api/spaces/space/transfers');
    expect(posts()[0][2]).toMatchObject({ origen_id: 'cash', destino_id: 'bank', moneda: 'ARS', importe: '5.00' });
    await tap('Deshacer');
    expect(posts()[1][1]).toBe(`/api/spaces/space/movements/transferencia/${posts()[0][2].id}/void`);
  });

  it('pide elegir la cuenta cuando hay varias y ninguna es la habitual', async () => {
    const { tap, button, screen } = await setup(accounts, '');
    await tap('7');
    expect(screen.textContent).toContain('Elegí primero la cuenta.');
    expect(button('Alimentos').disabled).toBe(true);
  });

  it('acepta el teclado físico y limita el importe a dos decimales', async () => {
    const { screen, refresh } = await setup();
    for (const key of ['0', '4', '.', '5', '6', '7', 'x', 'Backspace']) document.dispatchEvent(new KeyboardEvent('keydown', { key }));
    await refresh();
    expect(screen.querySelector('output')!.textContent).toBe('4,5');
  });

  it('entrega lo cargado al formulario completo', async () => {
    const { tap, component, expenses } = await setup();
    component.detailed.subscribe(draft => expenses.continueEntry(draft));
    await tap('8', '0', 'Más datos: abrir el formulario completo');
    expect([expenses.amount, expenses.createAccount, expenses.editorOpen]).toEqual(['80.00', 'cash', true]);
  });
});
