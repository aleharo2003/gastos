import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { UsdOffers } from './usd-offers';

describe('Ofertas de compra de USD', () => {
  it('muestra el mejor precio vigente de la ronda y pide confirmación para vender por menos', async () => {
    const selected = {
      id: 'selected', ronda: 'round', contraparte: 'Ana', tasa: '1200.0100',
      fecha: '2026-12-04', referencia: null, fecha_referencia: null, estado: 'vigente',
    } as const;
    const accountRequest = vi.fn(async (method: string) =>
      method === 'GET' ? { items: [], next_offset: null } : {});
    TestBed.configureTestingModule({
      imports: [UsdOffers],
      providers: [{ provide: AuthSession, useValue: { accountRequest } }],
    });
    const fixture = TestBed.createComponent(UsdOffers);
    fixture.componentRef.setInput('space', 's');
    fixture.componentRef.setInput('accounts', [
      { id: 'usd', nombre: 'Dólares', moneda: 'USD' },
      { id: 'ars', nombre: 'Pesos', moneda: 'ARS' },
    ]);
    const component = fixture.componentInstance;
    component.items.set([
      selected,
      { ...selected, id: 'some', contraparte: 'Luz', tasa: '1200.0101' },
      { ...selected, id: 'best', contraparte: 'Dani', tasa: '1200.0110' },
      { ...selected, id: 'other', ronda: 'other', tasa: '1300' },
      { ...selected, id: 'rejected', estado: 'rechazada', tasa: '1400' },
    ]);
    component.source = 'usd';
    component.destination = 'ars';
    component.date = '2026-12-04';
    component.usd = '50';
    component.select(selected);
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent)
      .toContain('Dani ofrece 1200.0110 ARS por USD en esta ronda.');

    await component.accept();
    expect(accountRequest).not.toHaveBeenCalled();
    component.confirmBetter = true;
    await component.accept();
    expect(accountRequest).toHaveBeenCalledWith('POST', '/api/spaces/s/usd-offers', expect.objectContaining({
      oferta_id: selected.id, usd: '50.00', confirmar_mejor: true,
    }));
  });
});
