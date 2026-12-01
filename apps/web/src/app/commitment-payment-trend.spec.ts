import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { CommitmentPaymentTrend } from './commitment-payment-trend';

describe('Evolución de pagos por compromiso', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('renueva el gráfico y la variación al volver en el mes nuevo y respeta el modo privado', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-31T23:00:00Z'));
    const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const request = vi.fn()
      .mockResolvedValueOnce({ items: [
        { mes: '2026-11', total: '100.00' },
        { mes: '2026-12', total: '120.00' },
      ] })
      .mockResolvedValueOnce({ items: [
        { mes: '2026-11', total: '100.00' },
        { mes: '2026-12', total: '120.00' },
        { mes: '2027-01', total: '150.00' },
      ] });
    TestBed.configureTestingModule({
      imports: [CommitmentPaymentTrend],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(CommitmentPaymentTrend);
    fixture.componentRef.setInput('space', 's');
    fixture.componentRef.setInput('commitment', 'luz');
    fixture.componentRef.setInput('currency', 'ARS');
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('+20,00 %');

    visibility.mockReturnValue(true);
    vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenCalledTimes(1);

    visibility.mockReturnValue(false);
    document.dispatchEvent(new Event('visibilitychange'));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(request).toHaveBeenNthCalledWith(2, 'GET', '/api/spaces/s/commitments/luz/payment-trend');
    expect(fixture.nativeElement.textContent).toContain('2027-01');
    expect(fixture.nativeElement.textContent).toContain('+50,00 %');

    fixture.componentRef.setInput('hidden', true);
    fixture.detectChanges();
    vi.setSystemTime(new Date('2027-02-01T03:00:00Z'));
    document.dispatchEvent(new Event('visibilitychange'));
    expect(request).toHaveBeenCalledTimes(2);
    expect(fixture.nativeElement.textContent).toContain('Importes ocultos');
  });
});
