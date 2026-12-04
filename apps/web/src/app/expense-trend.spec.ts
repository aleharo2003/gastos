import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { ExpenseTrend } from './expense-trend';

describe('Detalle de la evolución mensual', () => {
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
