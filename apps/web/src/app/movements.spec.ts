import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthSession } from './auth-session';
import { Movements } from './movements';
import type { ExpenseReport } from './expense-trend';

describe('Paginación de Movimientos', () => {
  afterEach(() => vi.unstubAllGlobals());

  async function setup(accountRequest: ReturnType<typeof vi.fn>,
                       initialReport?: ExpenseReport) {
    const callbacks: Array<() => void> = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) {
        callbacks.push(() => callback([{ isIntersecting: true } as IntersectionObserverEntry], this as unknown as IntersectionObserver));
      }
      observe() {}
      disconnect() {}
    });
    TestBed.configureTestingModule({
      imports: [Movements],
      providers: [{ provide: AuthSession, useValue: { accountRequest } }],
    });
    const fixture = TestBed.createComponent(Movements);
    fixture.componentRef.setInput('space', 'test-space');
    if (initialReport) fixture.componentRef.setInput('initialReport', initialReport);
    const refresh = async () => {
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await refresh();
    return { fixture, component: fixture.componentInstance, callbacks, refresh };
  }

  const page = (from: number, count: number, next_cursor: string | null) => ({
    items: Array.from({ length: count }, (_, offset) => ({
      id: String(from + offset), fecha: '2026-11-25', tipo: 'ingreso',
      descripcion: 'Ingreso', moneda: 'ARS', importe: '1.00', origen: null, destino: 'Banco', categoria: 'sueldo',
    })),
    next_cursor, totales: [],
  });

  it('muestra las categorías adicionales en una única fila y conserva el filtro principal en informes', async () => {
    const row = { id: 'one', fecha: '2026-11-02', tipo: 'gasto', descripcion: 'Comida de prueba',
      moneda: 'ARS', importe: '1.00', origen: 'Banco', destino: null, categoria: 'alimentos',
      categorias_adicionales: ['salud', 'transporte'] };
    const request = vi.fn().mockImplementation(async (_method: string, path: string) =>
      path.includes('/movements') ? { items: [row], next_cursor: null, totales: [] } : { items: [] });
    const { fixture } = await setup(request, {
      desde: '2026-11-01', hasta: '2026-11-30', categoria: 'alimentos', moneda: 'ARS',
    });
    expect(request.mock.calls.some(([, path]) => path.includes('solo_principal=true'))).toBe(true);
    const rows = fixture.nativeElement.querySelectorAll('.movement-description');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('Alimentos');
    expect(rows[0].textContent).toContain('Salud');
    expect(rows[0].textContent).toContain('Transporte');
  });

  it('mantiene el conjunto de categorías principales en el detalle, más páginas y exportación', async () => {
    const rows = [{ id: 'ocio', fecha: '2026-11-02', tipo: 'gasto', descripcion: 'Ocio',
      moneda: 'ARS', importe: '9.00', origen: 'Banco', destino: null, categoria: 'ocio' },
      { id: 'salud', fecha: '2026-11-01', tipo: 'gasto', descripcion: 'Salud',
        moneda: 'ARS', importe: '6.00', origen: 'Banco', destino: null, categoria: 'salud' }];
    const totals = [{ moneda: 'ARS', ingresos: '0.00', gastos: '15.00', transferencias: '0.00' }];
    const request = vi.fn().mockImplementation(async (_method: string, path: string) =>
      new URL(path, 'https://piggo.example').searchParams.has('cursor')
        ? { items: [rows[1]], next_cursor: null, totales: totals }
        : { items: [rows[0]], next_cursor: 'next', totales: totals });
    const { fixture, component, refresh } = await setup(request, { desde: '2026-11-01', hasta: '2026-11-30',
      categoria: '', categorias: ['ocio', 'salud'], moneda: 'ARS' });
    const query = (index: number) => new URL(request.mock.calls[index][1], 'https://piggo.example').searchParams;
    expect(query(0).getAll('categorias_principales')).toEqual(['ocio', 'salud']);
    expect(query(0).get('informe_gastos')).toBe('true');
    expect(query(0).get('categoria')).toBeNull();
    expect(fixture.nativeElement.querySelector('select[name="categoria"]').selectedOptions[0].textContent)
      .toContain('Ocio, Salud');
    expect(fixture.nativeElement.querySelector('select[name="tipo"]')).toBeNull();
    expect(component.totals()[0].gastos).toBe('15.00');
    await component.load(true);
    expect(component.items()).toEqual(rows);
    expect(query(1).getAll('categorias_principales')).toEqual(['ocio', 'salud']);
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:report');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      await component.exportCsv();
      expect(click).toHaveBeenCalledOnce();
      expect(query(2).getAll('categorias_principales')).toEqual(['ocio', 'salud']);
      expect(query(3).getAll('categorias_principales')).toEqual(['ocio', 'salud']);
      expect(component.exportedRows()).toBe(2);
      component.filters.categoria = 'ocio';
      await component.load();
      expect(query(4).get('categoria')).toBe('ocio');
      expect(query(4).getAll('categorias_principales')).toEqual([]);
      component.reset();
      await refresh();
      expect(query(5).get('tipo')).toBe('gasto');
      expect(query(5).get('informe_gastos')).toBe('true');
    } finally {
      click.mockRestore(); create.mockRestore(); revoke.mockRestore();
    }
  });

  it('conserva categorías compatibles y descarta las incompatibles al cambiar el tipo', async () => {
    const request = vi.fn().mockResolvedValue(page(0, 0, null));
    const { fixture, component, refresh } = await setup(request);
    component.filters.categoria = 'ocio';
    component.filters.moneda = 'USD';
    await refresh();

    const type: HTMLSelectElement = fixture.nativeElement.querySelector('select[name="tipo"]');
    const category = (): HTMLSelectElement | null => fixture.nativeElement.querySelector('select[name="categoria"]');
    const choose = async (value: string) => {
      type.value = value;
      type.dispatchEvent(new Event('change'));
      await refresh();
    };

    await choose('gasto');
    expect(component.filters.categoria).toBe('ocio');
    expect(category()?.querySelector('option[value="ingreso:sin_categoria"]')).toBeNull();

    await choose('ingreso');
    expect(component.filters.categoria).toBe('');
    expect(category()?.querySelector('option[value="ocio"]')).toBeNull();
    expect(category()?.querySelector('option[value="ingreso:sin_categoria"]')).not.toBeNull();

    await choose('transferencia');
    expect(category()).toBeNull();
    await component.load();
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/test-space/movements?tipo=transferencia&moneda=USD');
  });

  it('advierte si se editan filtros y conserva el aviso cuando falla la nueva consulta', async () => {
    const request = vi.fn().mockResolvedValueOnce(page(0, 1, null))
      .mockRejectedValueOnce(new Error('sin conexión'))
      .mockResolvedValueOnce(page(0, 0, null));
    const { fixture, component, refresh } = await setup(request);
    const search: HTMLInputElement = fixture.nativeElement.querySelector('input[name="texto"]');
    search.value = ' Farmacia ';
    search.dispatchEvent(new Event('input', { bubbles: true }));
    const hasWarning = () => fixture.nativeElement.textContent.includes('Cambiaste los filtros');
    await refresh();
    expect(hasWarning()).toBe(true);

    await component.load();
    await refresh();
    expect(hasWarning()).toBe(true);
    expect(component.items()).toHaveLength(1);

    await component.load();
    await refresh();
    expect(hasWarning()).toBe(false);
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/test-space/movements?texto=Farmacia');
  });

  it('agrega más de cien movimientos al bajar, manteniendo el filtro de ingreso', async () => {
    const request = vi.fn()
      .mockResolvedValueOnce(page(0, 0, null))
      .mockResolvedValueOnce(page(0, 50, 'a'))
      .mockResolvedValueOnce(page(50, 50, 'b'))
      .mockResolvedValueOnce(page(100, 1, null));
    const { component, callbacks, refresh } = await setup(request);
    component.filters.categoria = 'ingreso:sueldo';
    await component.load();
    await refresh();
    callbacks.at(-1)!();
    await refresh();
    callbacks.at(-1)!();
    await refresh();
    expect(component.items()).toHaveLength(101);
    expect(component.next()).toBeNull();
    expect(request.mock.calls.slice(1).map(([, path]) => new URL(path, 'https://piggo.example').search))
      .toEqual(['?categoria_ingreso=sueldo', '?categoria_ingreso=sueldo&cursor=a', '?categoria_ingreso=sueldo&cursor=b']);
  });

  it('permite el reintento manual después de un error', async () => {
    const request = vi.fn().mockResolvedValueOnce(page(0, 50, 'a'))
      .mockRejectedValueOnce(new Error('Falló la conexión')).mockResolvedValueOnce(page(50, 1, null));
    const { fixture, component, callbacks, refresh } = await setup(request);
    callbacks.at(-1)!();
    await refresh();
    expect(component.error()).toBe('No pudimos cargar más movimientos.');
    expect(component.items()).toHaveLength(50);
    callbacks.at(-1)!();
    expect(request).toHaveBeenCalledTimes(2);
    const retry = [...fixture.nativeElement.querySelectorAll('button')].find(
      button => button.textContent?.trim() === 'Reintentar carga',
    );
    retry.click();
    await refresh();
    expect(request.mock.calls[2]).toEqual(request.mock.calls[1]);
    expect(component.items()).toHaveLength(51);
    expect(component.error()).toBe('');
  });

  it('repite la búsqueda que falló aunque se haya editado el borrador de filtros', async () => {
    const request = vi.fn().mockRejectedValueOnce(new Error('Sin conexión'))
      .mockResolvedValueOnce(page(0, 0, null))
      .mockRejectedValueOnce(new Error('Sin conexión'))
      .mockResolvedValueOnce(page(0, 1, null));
    const { component, refresh } = await setup(request);

    expect(component.canRetry()).toBe(true);
    component.retryLoad();
    await refresh();
    expect(request.mock.calls[1]).toEqual(request.mock.calls[0]);
    expect(component.canRetry()).toBe(false);

    component.filters.categoria = 'ingreso:sueldo';
    await component.load();
    component.filters.categoria = '';
    component.retryLoad();
    await refresh();

    expect(request.mock.calls[3]).toEqual(request.mock.calls[2]);
    expect(request.mock.calls[3][1]).toContain('categoria_ingreso=sueldo');
    expect(component.items()).toHaveLength(1);
  });

  it('muestra una compra de dólares con las dos monedas y respeta la privacidad', async () => {
    const purchase = { ...page(7, 1, null).items[0], tipo: 'cambio', descripcion: 'Casa de cambio',
      origen: 'Pesos', destino: 'Dólares', moneda: 'ARS', importe: '160000.00',
      moneda_destino: 'USD', importe_destino: '100.00' };
    const request = vi.fn().mockResolvedValue({ ...page(0, 0, null), items: [purchase] });
    const { fixture, component, refresh } = await setup(request);
    const row = fixture.nativeElement.querySelector('ul.movement-list li');
    expect(row.textContent).toContain('Compra de USD');
    expect(row.textContent).toContain('Pesos → Dólares');
    expect(row.querySelector(':scope > strong').textContent).toContain('ARS');
    expect(row.querySelector(':scope > strong').textContent).toContain('→ USD');
    expect(row.querySelector('button').textContent).toContain('Anular');
    fixture.componentRef.setInput('amountsHidden', true);
    await refresh();
    expect(row.querySelector(':scope > strong').textContent).toContain('ARS •••• → USD ••••');
    component.filters.tipo = 'cambio';
    await component.load();
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/test-space/movements?tipo=cambio');
  });

  it.each([
    [403, 'No tenés permiso para anular movimientos en este espacio.'],
    [404, 'El movimiento ya no está disponible. Actualizá la consulta para revisar su estado.'],
  ])('conserva el movimiento y explica el error %s al anular', async (status, message) => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    const transfer = { ...page(7, 1, null).items[0], tipo: 'transferencia' as const };
    const request = vi.fn()
      .mockResolvedValueOnce({ ...page(0, 0, null), items: [transfer] })
      .mockRejectedValueOnce(new HttpErrorResponse({ status }));
    const { component } = await setup(request);
    await component.confirmVoid(transfer);
    expect(component.voidError()).toBe(message);
    expect(component.voidNotice()).toBe('');
    expect(component.items()).toEqual([transfer]);
  });

  it('anula un cambio y lo muestra en el filtro de anulados', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValue(true));
    const purchase = { id: '7', fecha: '2026-11-25', tipo: 'cambio' as const, descripcion: 'Compra prueba',
      moneda: 'ARS', importe: '160000.00', origen: 'Pesos', destino: 'Dólares',
      moneda_destino: 'USD', importe_destino: '100.00' };
    const request = vi.fn()
      .mockResolvedValueOnce({ ...page(0, 0, null), items: [purchase] })
      .mockResolvedValueOnce({ id: purchase.id, anulado: true })
      .mockResolvedValueOnce(page(0, 0, null))
      .mockResolvedValueOnce({ ...page(0, 0, null), items: [{ ...purchase, anulado: true }] });
    const { fixture, component, refresh } = await setup(request);
    await component.confirmVoid(purchase);
    expect(request).toHaveBeenNthCalledWith(2, 'POST', '/api/spaces/test-space/movements/cambio/7/void');
    expect(component.items()).toEqual([]);
    expect(component.voidNotice()).toBe('Cambio anulado.');
    component.filters.anulados = 'true';
    await component.load();
    await refresh();
    const row = fixture.nativeElement.querySelector('ul.movement-list li');
    expect(row.textContent).toContain('Anulado');
    expect(row.querySelector('button')).toBeNull();
  });

  it('anula una transferencia y vuelve a cargar el filtro que se estaba mostrando', async () => {
    vi.stubGlobal('confirm', vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true));
    const transfer = { ...page(7, 1, null).items[0], tipo: 'transferencia' as const, origen: 'Banco', destino: 'Efectivo' };
    const request = vi.fn()
      .mockResolvedValueOnce({ ...page(0, 0, null), items: [transfer] })
      .mockResolvedValueOnce({ id: transfer.id, anulado: true })
      .mockResolvedValueOnce(page(0, 0, null));
    const { component } = await setup(request);
    component.filters.texto = 'borrador sin aplicar';

    await component.confirmVoid(transfer);
    expect(request).toHaveBeenCalledTimes(1);

    await component.confirmVoid(transfer);
    expect(request).toHaveBeenNthCalledWith(2, 'POST', '/api/spaces/test-space/movements/transferencia/7/void');
    expect(request).toHaveBeenNthCalledWith(3, 'GET', '/api/spaces/test-space/movements?');
    expect(component.items()).toEqual([]);
    expect(component.voidNotice()).toBe('Transferencia anulada.');
  });
});
