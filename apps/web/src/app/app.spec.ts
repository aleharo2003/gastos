import { TestBed } from '@angular/core/testing';
import { signal } from '@angular/core';
import { vi } from 'vitest';
import { App } from './app';
import { AuthSession } from './auth-session';

describe('Login web', () => {
  function setup() {
    const auth = {
      ready: signal(true), available: signal(true), busy: signal(false),
      checking: signal(false), signedIn: signal(false), verified: signal(false),
      email: signal(''), message: signal(''), personalSpace: signal(''), creatingSpace: signal(false), createPersonalSpace: vi.fn(),
      register: vi.fn().mockResolvedValue('check-email'), confirmRegistration: vi.fn().mockResolvedValue(true),
      resetPassword: vi.fn().mockResolvedValue('updated'), endPasswordRecovery: vi.fn(),
      requestPasswordReset: vi.fn().mockResolvedValue(undefined),
      initialize: vi.fn().mockResolvedValue(undefined),
      login: vi.fn().mockResolvedValue(undefined), logout: vi.fn(), verify: vi.fn(),
    };
    TestBed.configureTestingModule({ imports: [App], providers: [{ provide: AuthSession, useValue: auth }] });
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    return { fixture, auth };
  }
  it('muestra la apertura automática y permite reintentar cuando falla', () => {
    const { fixture, auth } = setup();
    auth.signedIn.set(true);
    auth.verified.set(true);
    auth.creatingSpace.set(true);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Preparando tu espacio personal');
    expect(fixture.nativeElement.textContent).not.toContain('Volver a intentar');

    auth.creatingSpace.set(false);
    auth.message.set('No pudimos preparar tu espacio. Volvé a intentarlo.');
    fixture.detectChanges();
    const retry = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('button')).find(
      button => button.textContent.trim() === 'Volver a intentar',
    );
    expect(retry).toBeDefined();
    retry?.click();
    expect(auth.createPersonalSpace).toHaveBeenCalledOnce();
  });

  it('abre el selector nativo al hacer clic en fechas editables', () => {
    const { fixture } = setup();
    for (const [type, readonly, expected] of [
      ['date', false, 1], ['month', false, 1], ['date', true, 0], ['text', false, 0],
    ] as const) {
      const field = document.createElement('input');
      field.type = type;
      field.readOnly = readonly;
      const picker = vi.fn();
      Object.defineProperty(field, 'showPicker', { value: picker });
      fixture.nativeElement.appendChild(field);
      field.click();
      expect(picker).toHaveBeenCalledTimes(expected);
      field.remove();
    }
  });

  it('bloquea letras, signos y notación científica en campos de números enteros', () => {
    const { fixture } = setup();
    const field = document.createElement('input');
    field.type = 'number';
    fixture.nativeElement.appendChild(field);
    for (const [data, expected] of [['e', true], ['-', true], ['.', true], ['9', false]] as const) {
      const event = new InputEvent('beforeinput', { data, inputType: 'insertText', cancelable: true, bubbles: true });
      field.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(expected);
    }
    const paste = new Event('paste', { cancelable: true, bubbles: true });
    Object.defineProperty(paste, 'clipboardData', { value: { getData: () => 'Luz' } });
    field.dispatchEvent(paste);
    expect(paste.defaultPrevented).toBe(true);
    field.remove();
  });

  it('deshabilita el ingreso sin credenciales', async () => {
    const { fixture } = setup(); await fixture.whenStable(); fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('button').disabled).toBe(true);
  });
  it('envia credenciales y limpia la contraseña del formulario', async () => {
    const { fixture, auth } = setup(); await fixture.whenStable();
    for (const [id, value] of [['email', 'test@example.com'], ['password', 'example-password']]) {
      const input = fixture.nativeElement.querySelector('#' + id);
      input.value = value; input.dispatchEvent(new Event('input'));
    }
    await fixture.whenStable(); fixture.detectChanges();
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable(); fixture.detectChanges();
    expect(auth.login).toHaveBeenCalledWith('test@example.com', 'example-password');
    expect(fixture.nativeElement.querySelector('#password').value).toBe('');
  });
  it('deshabilita el registro con menos de ocho caracteres', async () => {
    const { fixture, auth } = setup();
    [...fixture.nativeElement.querySelectorAll('button')].find(button => button.textContent.trim() === 'Crear cuenta').click();
    fixture.detectChanges();
    await fixture.whenStable();
    fixture.detectChanges();
    const fill = async (field: string, value: string) => {
      const input = fixture.nativeElement.querySelector('#register-' + field);
      input.value = value;
      input.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      fixture.detectChanges();
    };
    await fill('email', 'test@example.com');
    await fill('password', 'short');
    const submit = fixture.nativeElement.querySelector('button[type=submit]');
    expect(submit.disabled).toBe(true);
    await fill('password', 'example-password');
    expect(submit.disabled).toBe(false);
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(auth.register).toHaveBeenCalledWith('test@example.com', 'example-password', expect.stringContaining('?registro=1'));
    expect(fixture.nativeElement.textContent).toContain('Si recibís un correo de Piggo');
  });

  it('quita el token de confirmación del URL y espera a que se pulse el botón', async () => {
    window.history.replaceState(null, '', '/?registro=1#token_hash=sample-signup');
    const { fixture, auth } = setup();
    expect(window.location.search + window.location.hash).toBe('');
    expect(auth.confirmRegistration).not.toHaveBeenCalled();
    fixture.nativeElement.querySelector('button').click();
    await fixture.whenStable();
    expect(auth.confirmRegistration).toHaveBeenCalledWith('sample-signup');
  });
  it('muestra la misma confirmación de recuperación para cualquier dirección', async () => {
    const { fixture, auth } = setup();
    await fixture.whenStable();
    const screen = fixture.nativeElement as HTMLElement;
    async function requestLink(address: string) {
      const forgot = [...screen.querySelectorAll('button')].find(
        button => button.textContent?.trim() === 'Olvidé mi contraseña',
      )!;
      forgot.click();
      fixture.detectChanges();
      await fixture.whenStable();
      fixture.detectChanges();
      const email = screen.querySelector<HTMLInputElement>('#recovery-email')!;
      email.value = address;
      email.dispatchEvent(new Event('input'));
      await fixture.whenStable();
      fixture.detectChanges();
      const submit = screen.querySelector<HTMLButtonElement>('button[type=submit]')!;
      expect(submit.disabled).toBe(false);
      submit.form!.dispatchEvent(new Event('submit', { cancelable: true }));
      await fixture.whenStable();
      fixture.detectChanges();
      expect(screen.querySelector('[role=alert]')).toBeNull();
      return screen.querySelector('[role=status]')?.textContent?.trim();
    }
    const knownNotice = await requestLink('registered@example.test');
    const unknownNotice = await requestLink('unknown@example.test');
    expect(knownNotice).toBe('Si el email tiene una cuenta, vas a recibir un enlace para cambiar la contraseña.');
    expect(unknownNotice).toBe(knownNotice);
    const redirect = new URL('/?recuperar=1', window.location.origin).href;
    expect(auth.requestPasswordReset).toHaveBeenNthCalledWith(1, 'registered@example.test', redirect);
    expect(auth.requestPasswordReset).toHaveBeenNthCalledWith(2, 'unknown@example.test', redirect);
  });

  it('abre un enlace de recuperación, limpia la URL y permite elegir contraseña', async () => {
    window.history.replaceState(null, '', '/?recuperar=1#token_hash=sample-hash');
    const { fixture, auth } = setup();
    await fixture.whenStable();
    expect(window.location.search).toBe('');
    expect(window.location.hash).toBe('');
    expect(fixture.nativeElement.querySelector('h1').textContent).toContain('contraseña nueva');
    for (const id of ['new-password', 'repeat-password']) {
      const input = fixture.nativeElement.querySelector('#' + id);
      input.value = 'new-test-password';
      input.dispatchEvent(new Event('input'));
    }
    await fixture.whenStable();
    fixture.nativeElement.querySelector('form').dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(auth.resetPassword).toHaveBeenCalledWith('sample-hash', 'new-test-password');
    expect(fixture.nativeElement.textContent).toContain('Contraseña actualizada');
  });

  it.each([
    ['same-password', 'Elegí una contraseña distinta de la anterior.'],
    ['weak-password', 'Elegí una contraseña más fuerte.'],
  ])('muestra qué corregir si la recuperación devuelve %s', async (result, message) => {
    window.history.replaceState(null, '', '/?recuperar=1#token_hash=sample-hash');
    const { fixture, auth } = setup();
    auth.resetPassword.mockResolvedValueOnce(result);
    await fixture.whenStable();
    const screen = fixture.nativeElement as HTMLElement;
    for (const id of ['new-password', 'repeat-password']) {
      const input = screen.querySelector<HTMLInputElement>('#' + id)!;
      input.value = 'rejected-password';
      input.dispatchEvent(new Event('input'));
    }
    await fixture.whenStable();
    screen.querySelector('form')!.dispatchEvent(new Event('submit', { cancelable: true }));
    await fixture.whenStable();
    fixture.detectChanges();
    expect(screen.querySelector('[role=alert]')?.textContent).toContain(message);
    expect(screen.querySelector('#new-password')).not.toBeNull();
    expect(auth.endPasswordRecovery).not.toHaveBeenCalled();
  });

  it('muestra la identidad verificada y permite salir', () => {
    const { fixture, auth } = setup();
    auth.signedIn.set(true); auth.verified.set(true); auth.email.set('test@example.com');
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Tu sesión está verificada');
    fixture.nativeElement.querySelector('button.secondary').click();
    expect(auth.logout).toHaveBeenCalled();
  });
  it('muestra el error con una accion para reintentar', () => {
    const { fixture, auth } = setup();
    auth.signedIn.set(true); auth.message.set('No pudimos conectar');
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('[role=alert]').textContent).toContain('No pudimos conectar');
    fixture.nativeElement.querySelector('button').click();
    expect(auth.verify).toHaveBeenCalled();
  });
});
