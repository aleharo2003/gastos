import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthSession } from './auth-session';
import { ReminderPreferences } from './reminder-preferences';

describe('Preferencias de recordatorios', () => {
  it('consulta al abrir la pestaña y permite desactivar conservando los ajustes', async () => {
    const settings = {
      canal: 'email', dias_anticipacion: 5, hora_local: '18:45',
      vencimientos: true, vencidas: true, resumen_semanal: true,
    };
    const saved = { ...settings, canal: 'ninguno', dia_resumen_semanal: 7 };
    const request = vi.fn().mockResolvedValueOnce(settings).mockResolvedValueOnce(saved);
    TestBed.configureTestingModule({
      imports: [ReminderPreferences],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(ReminderPreferences);
    fixture.componentRef.setInput('space', 'shared');
    fixture.detectChanges();
    expect(request).not.toHaveBeenCalled();
    fixture.componentRef.setInput('active', true);
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();

    await fixture.whenStable();
    fixture.detectChanges();
    const screen = fixture.nativeElement as HTMLElement;
    const weekday = screen.querySelector<HTMLSelectElement>('#weekly-summary-day')!;
    expect(weekday.selectedOptions[0].textContent).toBe('Lunes');
    weekday.selectedIndex = 6;
    weekday.dispatchEvent(new Event('change', { bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    const channel = screen.querySelector<HTMLSelectElement>('#reminder-channel')!;
    expect(channel.value).toBe('email');
    channel.value = 'ninguno';
    channel.dispatchEvent(new Event('change', { bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(screen.textContent).toContain('Guardá las preferencias para aplicar el cambio de canal.');
    expect(screen.textContent).not.toContain('El envío por correo o push está desactivado.');
    expect(screen.querySelector('#weekly-summary-day')).toBeNull();
    screen.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();

    expect(request.mock.calls).toEqual([
      ['GET', '/api/spaces/shared/reminder-preferences'],
      ['POST', '/api/spaces/shared/reminder-preferences', saved],
    ]);
    expect(screen.textContent).toContain('Preferencias guardadas.');
    expect(screen.querySelector<HTMLInputElement>('#reminder-time')!.value).toBe('18:45');
    expect(screen.textContent).toContain('El envío por correo o push está desactivado.');
    channel.value = 'email';
    channel.dispatchEvent(new Event('change', { bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(screen.querySelector<HTMLSelectElement>('#weekly-summary-day')!.selectedOptions[0].textContent).toBe('Domingo');

    const days = screen.querySelector<HTMLInputElement>('#reminder-days')!;
    days.value = '10';
    days.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(screen.textContent).not.toContain('Preferencias guardadas.');
    screen.querySelector<HTMLButtonElement>('button.secondary')!.click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(days.value).toBe('5');
    expect(channel.value).toBe('ninguno');
    expect(screen.querySelector('#weekly-summary-day')).toBeNull();
    expect(screen.querySelector('button[type=submit]')?.hasAttribute('disabled')).toBe(true);
    expect(request).toHaveBeenCalledTimes(2);
  });
  it('actualiza al volver a Avisos y conserva un formulario editado', async () => {
    const base = { canal: 'ninguno', dias_anticipacion: 5, hora_local: '18:45',
      vencimientos: true, vencidas: false, resumen_semanal: false };
    const request = vi.fn().mockResolvedValueOnce(base)
      .mockResolvedValueOnce({ ...base, dias_anticipacion: 8 });
    TestBed.configureTestingModule({
      imports: [ReminderPreferences],
      providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
    });
    const fixture = TestBed.createComponent(ReminderPreferences);
    fixture.componentRef.setInput('space', 'shared');
    const activate = async (active: boolean) => {
      fixture.componentRef.setInput('active', active);
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await activate(true);
    await activate(false);
    await activate(true);
    const days = fixture.nativeElement.querySelector('#reminder-days') as HTMLInputElement;
    expect(days.value).toBe('8');
    days.value = '12';
    days.dispatchEvent(new Event('input', { bubbles: true }));
    await fixture.whenStable();
    await activate(false);
    await activate(true);
    expect(days.value).toBe('12');
    expect(request).toHaveBeenCalledTimes(2);
  });

});
