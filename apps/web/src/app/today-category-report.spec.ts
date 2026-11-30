import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { TodayCategoryReport } from './today-category-report';

describe('Desglose mensual de Hoy', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('actualiza los gastos y el filtro de Movimientos al volver en el mes nuevo', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T02:59:59Z'));
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const december = { desde: '2026-12-01', hasta: '2026-12-31',
      items: [{ moneda: 'ARS', categoria: 'ocio', total: '80.00' }] };
    const january = { desde: '2027-01-01', hasta: '2027-01-31',
      items: [{ moneda: 'ARS', categoria: 'ocio', total: '20.00' }] };
    const request = vi.fn().mockResolvedValueOnce(december).mockResolvedValueOnce(january);
    TestBed.configureTestingModule({
      imports: [TodayCategoryReport],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(TodayCategoryReport);
    fixture.componentRef.setInput('space', 's');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('80,00');
    vi.setSystemTime(new Date('2026-12-31T03:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue(true);
    vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenNthCalledWith(2, 'GET', '/api/spaces/s/expense-category-summary');
    await fixture.whenStable();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('20,00');
    const open = vi.fn();
    fixture.componentInstance.openCategory.subscribe(open);
    fixture.nativeElement.querySelector('.category-row').click();
    expect(open).toHaveBeenCalledWith({
      desde: '2027-01-01', hasta: '2027-01-31', categoria: 'ocio', moneda: 'ARS',
    });

    fixture.destroy();
    vi.setSystemTime(new Date('2027-02-01T03:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenCalledTimes(2);
  });
});
