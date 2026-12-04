import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthSession } from './auth-session';
import { BudgetAlerts } from './budget-alerts';

describe('Avisos de presupuesto', () => {
  it('conserva el aviso si falla la actualización y permite reintentar la consulta', async () => {
    const row = { id: 'one', periodo: 'semanal', desde: '2026-11-23', categoria: '', moneda: 'ARS', exceso: '25.00' };
    const accountRequest = vi.fn().mockResolvedValueOnce({ items: [row] })
      .mockRejectedValueOnce(new Error('sin conexión'))
      .mockResolvedValueOnce({ items: [] });
    TestBed.configureTestingModule({
      imports: [BudgetAlerts],
      providers: [{ provide: AuthSession, useValue: { accountRequest } }],
    });
    const fixture = TestBed.createComponent(BudgetAlerts);
    fixture.componentRef.setInput('space', 'shared');
    const load = vi.spyOn(fixture.componentInstance, 'load');
    fixture.detectChanges();
    await load.mock.results[0].value;
    await fixture.componentInstance.load();
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('ARS 25,00');
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('actualizar los avisos');
    const retry = Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button'))
      .find(button => button.textContent.trim() === 'Reintentar avisos')!;
    retry.click();
    await load.mock.results[2].value;
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
    expect(accountRequest.mock.calls).toEqual(Array.from({ length: 3 }, () => [
      'GET', '/api/spaces/shared/spending-plan/alerts',
    ]));
  });
});
