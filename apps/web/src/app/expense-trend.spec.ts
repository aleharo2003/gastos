import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { ExpenseTrend } from './expense-trend';

describe('Detalle de la evolución mensual', () => {
  it('calcula total, promedio y pico con los filtros y los meses sin gastos', async () => {
    const request = vi.fn().mockResolvedValue({
      meses: ['2026-09', '2026-10', '2026-11'],
      items: [
        { mes: '2026-09', moneda: 'ARS', categoria: 'ocio', total: '20.00' },
        { mes: '2026-11', moneda: 'ARS', categoria: 'ocio', total: '40.00' },
        { mes: '2026-11', moneda: 'ARS', categoria: 'transporte', total: '10.01' },
        { mes: '2026-11', moneda: 'USD', categoria: 'ocio', total: '900.00' },
      ],
    });
    TestBed.configureTestingModule({
      imports: [ExpenseTrend],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(ExpenseTrend);
    fixture.componentRef.setInput('space', 's');
    fixture.componentRef.setInput('showStatistics', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const summary: HTMLElement = fixture.nativeElement.querySelector('.trend-statistics');
    expect(summary.textContent).toContain('ARS 70,01');
    expect(summary.textContent).toContain('ARS 23,34');
    expect(summary.textContent).toContain('ARS 50,01');
    expect(summary.textContent).toContain('noviembre');
    fixture.componentInstance.setStart('2026-10');
    fixture.componentInstance.toggleCategory('ocio', true);
    fixture.detectChanges();
    expect(summary.textContent).toContain('ARS 40,00');
    expect(summary.textContent).toContain('ARS 20,00');
    fixture.componentInstance.currency.set('EUR');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.trend-statistics')).toBeNull();
    expect(fixture.nativeElement.textContent).toContain('No hay gastos para los filtros elegidos.');
  });

  it('abre febrero bisiesto por moneda y por categoría cuando se filtra el gráfico', async () => {
    const request = vi.fn().mockResolvedValue({
      meses: ['2024-02'],
      items: [
        { mes: '2024-02', moneda: 'USD', categoria: 'ocio', total: '23.50' },
        { mes: '2024-02', moneda: 'USD', categoria: null, total: '10.00' },
      ],
    });
    TestBed.configureTestingModule({
      imports: [ExpenseTrend],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(ExpenseTrend);
    fixture.componentRef.setInput('space', 's');
    fixture.componentRef.setInput('account', 'a');
    const component = fixture.componentInstance;
    const open = vi.fn();
    component.openExpenses.subscribe(open);
    component.currency.set('USD');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    const clickAmount = () => fixture.nativeElement.querySelector('.trend-chart button').click();
    const month = { desde: '2024-02-01', hasta: '2024-02-29', moneda: 'USD' };
    expect(request).toHaveBeenCalledWith('GET', '/api/spaces/s/expense-trend?account=a');
    clickAmount();
    expect(open).toHaveBeenLastCalledWith({ ...month, categoria: '' });

    component.toggleCategory('ocio', true);
    fixture.detectChanges();
    clickAmount();
    expect(open).toHaveBeenLastCalledWith({ ...month, categoria: 'ocio' });

    component.toggleCategory('sin_categoria', true);
    fixture.detectChanges();
    clickAmount();
    expect(open).toHaveBeenLastCalledWith({ ...month, categoria: '', categorias: ['ocio', 'sin_categoria'] });
    expect(component.chart()[0].amount).toBe(3350n);
    component.clearCategories();
    component.toggleCategory('sin_categoria', true);
    component.toggleCategory('ocio', true);
    fixture.detectChanges();
    clickAmount();
    expect(open).toHaveBeenLastCalledWith({ ...month, categoria: '', categorias: ['sin_categoria', 'ocio'] });
    expect(component.chart()[0].amount).toBe(3350n);
    component.clearCategories();
    component.toggleCategory('ocio', true);
    component.toggleCategory('sin_categoria', true);
    fixture.detectChanges();
    const uncategorized = fixture.nativeElement.querySelector('button[aria-label^="Ver gastos de Sin categoría"]');
    uncategorized.click();
    expect(open).toHaveBeenLastCalledWith({ ...month, categoria: 'sin_categoria' });

    request.mockRejectedValueOnce(new Error('sin conexión'));
    await component.load();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('Se muestra la última consulta.');
    expect(fixture.nativeElement.querySelector('.trend-chart')?.textContent).toContain('33,50');
    expect(component.selectedCategories()).toEqual(['ocio', 'sin_categoria']);

    request.mockRejectedValueOnce(new Error('otra cuenta sin conexión'));
    fixture.componentRef.setInput('account', 'other');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('.trend-chart')).toBeNull();
    expect(fixture.nativeElement.querySelector('[role="alert"]')?.textContent).toContain('No pudimos cargar');
  });
});
