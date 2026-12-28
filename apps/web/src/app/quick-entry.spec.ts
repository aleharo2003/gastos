import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthSession } from './auth-session';
import { CategoryCatalog } from './category-catalog';
import { Expenses } from './expenses';
import { QuickEntry } from './quick-entry';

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
      if (path.endsWith('/expense-summary')) return { totales: [{ moneda: 'ARS', dia: '1500.00', mes: '1500.00' }] };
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
