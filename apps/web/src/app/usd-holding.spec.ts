import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { UsdHolding } from './usd-holding';

describe('Valuación de la tenencia en dólares', () => {
  it('actualiza la valuación y conserva la última consulta si falla el reintento', async () => {
    const holding = {
      usd: '100.00', costo_promedio: '1000.0000', valor_ars: '140000.00',
      resultado_ars: '40000.00', resultado_pct: '40.00', fecha_referencia: '2026-12-02',
    };
    const request = vi.fn()
      .mockResolvedValueOnce(holding)
      .mockRejectedValueOnce(new Error('Servicio temporalmente no disponible'))
      .mockResolvedValueOnce({ ...holding, valor_ars: '145000.00', fecha_referencia: '2026-12-03' });
    TestBed.configureTestingModule({
      imports: [UsdHolding],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(UsdHolding);
    fixture.componentRef.setInput('space', 's');
    fixture.componentRef.setInput('account', 'usd');
    fixture.detectChanges();

    const click = async () => {
      fixture.nativeElement.querySelector('button').click();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    const content = () => fixture.nativeElement.textContent;
    expect(request).not.toHaveBeenCalled();
    await click();
    expect(content()).toContain('Actualizar valuación');
    expect(content()).toContain('140.000,00');

    await click();
    expect(content()).toContain('Se muestra la última valuación consultada');
    expect(content()).toContain('140.000,00');

    await click();
    expect(request).toHaveBeenCalledTimes(3);
    expect(request).toHaveBeenLastCalledWith('GET', '/api/spaces/s/usd-sales/holding?account=usd');
    expect(content()).toContain('145.000,00');
    expect(content()).toContain('2026-12-03');
    expect(fixture.nativeElement.querySelector('[role=alert]')).toBeNull();

    let rejectPrevious!: (error: Error) => void;
    request.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectPrevious = reject; }));
    const previous = fixture.componentInstance.load();
    fixture.componentRef.setInput('account', 'other');
    fixture.detectChanges();
    expect(content()).not.toContain('145.000,00');
    expect(fixture.componentInstance.busy()).toBe(false);
    request.mockResolvedValueOnce({ ...holding, valor_ars: '240000.00' });
    await click();
    rejectPrevious(new Error('consulta anterior'));
    await previous;
    fixture.detectChanges();
    expect(content()).toContain('240.000,00');
    expect(fixture.nativeElement.querySelector('[role=alert]')).toBeNull();
  });
});
