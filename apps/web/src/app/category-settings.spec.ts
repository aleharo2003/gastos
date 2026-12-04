import { HttpErrorResponse } from '@angular/common/http';
import { TestBed } from '@angular/core/testing';
import { describe, expect, it, vi } from 'vitest';
import { AuthSession } from './auth-session';
import { CategorySettings } from './category-settings';

describe('Administración de categorías', () => {
  it('confirma el guardado y permite reintentar solo la consulta del listado', async () => {
    const row = { id: 'new', tipo: 'gasto', nombre: 'Nafta', activa: true, color: '#64748b' };
    const accountRequest = vi.fn()
      .mockResolvedValueOnce({ items: [] })
      .mockResolvedValueOnce(row)
      .mockRejectedValueOnce(new Error('sin conexión'))
      .mockResolvedValueOnce({ items: [row] });
    TestBed.configureTestingModule({
      imports: [CategorySettings],
      providers: [{ provide: AuthSession, useValue: { accountRequest } }],
    });
    const fixture = TestBed.createComponent(CategorySettings);
    fixture.componentRef.setInput('space', 'shared');
    const component = fixture.componentInstance;
    const load = vi.spyOn(component, 'load');
    fixture.detectChanges();
    await load.mock.results[0].value;
    component.name = row.nombre;
    await component.save();
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role="status"]').textContent).toContain('Categoría guardada');
    expect(fixture.nativeElement.querySelector('[role="alert"]').textContent).toContain('actualizar la lista');

    const retry = Array.from<HTMLButtonElement>(fixture.nativeElement.querySelectorAll('button'))
      .find(button => button.textContent.trim() === 'Reintentar consulta')!;
    retry.click();
    await load.mock.results[1].value;
    expect(component.rows()).toEqual([row]);
    expect(accountRequest.mock.calls.filter(([method]) => method === 'POST')).toHaveLength(1);
  });

  it('ofrece abrir la categoría que se creó desde otra sesión', async () => {
    const existing = {
      id: '965f3431-4795-436f-ac9a-a760446ebe52',
      tipo: 'gasto', nombre: 'Comida de mascotas', color: '#64748b', activa: true,
    };
    const accountRequest = vi.fn()
      .mockResolvedValueOnce({ items: [] })
      .mockRejectedValueOnce(new HttpErrorResponse({ status: 409 }))
      .mockResolvedValueOnce({ items: [existing] });
    TestBed.configureTestingModule({
      imports: [CategorySettings],
      providers: [{ provide: AuthSession, useValue: { accountRequest } }],
    });
    const fixture = TestBed.createComponent(CategorySettings);
    fixture.componentRef.setInput('space', 'shared');
    const component = fixture.componentInstance;
    const initialLoad = vi.spyOn(component, 'load');
    fixture.detectChanges();
    await initialLoad.mock.results[0].value;
    component.name = 'comida de MASCOTAS';
    await component.save();
    fixture.detectChanges();

    expect(accountRequest).toHaveBeenCalledTimes(3);
    expect(accountRequest).toHaveBeenNthCalledWith(3, 'GET', '/api/spaces/shared/categories');
    expect(component.name).toBe('comida de MASCOTAS');
    const buttons: NodeListOf<HTMLButtonElement> = fixture.nativeElement.querySelectorAll('button');
    const open = Array.from(buttons).find(button => button.textContent?.trim() === 'Ver categoría existente');
    expect(open).toBeDefined();
    open?.click();
    expect(component.editing).toEqual(existing);
    expect(component.name).toBe(existing.nombre);
  });
});
