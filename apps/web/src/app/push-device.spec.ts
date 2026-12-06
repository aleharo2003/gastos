import { TestBed } from '@angular/core/testing';
import { vi } from 'vitest';
import { AuthSession } from './auth-session';
import { PushDevice } from './push-device';

describe('Dispositivo push', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  async function withBrowser(
    pushManager: object, permission: NotificationPermission,
    exercise: (notification: { permission: NotificationPermission }) => Promise<void>,
  ) {
    const workers = { getRegistration: vi.fn().mockResolvedValue({ active: {}, pushManager }) };
    const previous = Object.getOwnPropertyDescriptor(navigator, 'serviceWorker');
    Object.defineProperty(navigator, 'serviceWorker', { configurable: true, value: workers });
    const browser = document.defaultView!;
    const securityContext = Object.getOwnPropertyDescriptor(browser, 'isSecureContext');
    Object.defineProperty(browser, 'isSecureContext', { configurable: true, value: true });
    const notification = { permission };
    vi.stubGlobal('Notification', notification);
    vi.stubGlobal('PushManager', function PushManager() {});
    try {
      await exercise(notification);
    } finally {
      if (securityContext) Object.defineProperty(browser, 'isSecureContext', securityContext);
      else Reflect.deleteProperty(browser, 'isSecureContext');
      if (previous) Object.defineProperty(navigator, 'serviceWorker', previous);
      else Reflect.deleteProperty(navigator, 'serviceWorker');
    }
  }

  it.each([false, true])('permite recuperar y dar de baja el dispositivo con registro previo %s', async (active) => {
    const keys = { p256dh: 'B' + 'A'.repeat(86), auth: 'A'.repeat(22) };
    const endpoint = 'https://fcm.googleapis.com/fcm/send/test';
    const subscription = { toJSON: () => ({ endpoint, keys }), unsubscribe: vi.fn().mockResolvedValue(true) };
    const pushManager = {
      getSubscription: vi.fn().mockResolvedValue(null), subscribe: vi.fn().mockResolvedValue(subscription),
    };
    const state = { active, public_key: keys.p256dh };
    const request = vi.fn().mockResolvedValueOnce(state).mockResolvedValueOnce(state)
      .mockResolvedValueOnce({ active: true }).mockResolvedValueOnce({ active: false });
    await withBrowser(pushManager, 'denied', async notification => {
      TestBed.configureTestingModule({
        imports: [PushDevice], providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
      });
      const fixture = TestBed.createComponent(PushDevice);
      fixture.componentRef.setInput('space', 'space');
      fixture.detectChanges();
      const screen = fixture.nativeElement as HTMLElement;
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(screen.textContent).toContain('El navegador bloqueó las notificaciones');
      });
      expect(screen.textContent).not.toContain('Activar en este dispositivo');
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      notification.permission = 'granted';
      Array.from(screen.querySelectorAll('button'))
        .find(button => button.textContent.includes('Volver a comprobar'))!.click();

      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(screen.textContent).toContain(active ? 'Reactivar en este dispositivo' : 'Activar en este dispositivo');
        if (active) expect(screen.textContent).toContain('El navegador perdió la suscripción push');
      });
      expect(pushManager.subscribe).not.toHaveBeenCalled();
      screen.querySelector('button')!.click();
      expect(pushManager.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: expect.any(Uint8Array) });
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(screen.textContent).toContain('Dispositivo registrado');
      });
      const device = localStorage.getItem('piggo.push.device');
      expect(request).toHaveBeenNthCalledWith(3, 'POST', '/api/spaces/space/push-subscriptions',
        { device_id: device, subscription: { endpoint, keys } });
      screen.querySelector('button')!.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(subscription.unsubscribe).toHaveBeenCalledOnce();
      });
      expect(request).toHaveBeenNthCalledWith(4, 'POST', '/api/spaces/space/push-subscriptions',
        { device_id: device, subscription: null });
      expect(subscription.unsubscribe).toHaveBeenCalledOnce();
      expect(screen.textContent).toContain('Dispositivo desactivado');
    });
  });

  it.each([false, true])('conserva una suscripción vigente y renueva una clave anterior (%s)', async (changed) => {
    const publicKey = 'B' + 'A'.repeat(86);
    const currentKey = Uint8Array.from(atob(publicKey + '='), char => char.charCodeAt(0));
    const browserKey = currentKey.slice();
    if (changed) browserKey[64] = 1;
    const old = {
      options: { applicationServerKey: browserKey.buffer },
      unsubscribe: vi.fn().mockResolvedValue(true),
    };
    const data = {
      endpoint: 'https://fcm.googleapis.com/fcm/send/renewed',
      keys: { p256dh: publicKey, auth: 'A'.repeat(22) },
    };
    const push = {
      getSubscription: vi.fn().mockResolvedValue(old),
      subscribe: vi.fn().mockResolvedValue({ toJSON: () => data }),
    };
    const request = vi.fn().mockResolvedValueOnce({ active: true, public_key: publicKey })
      .mockResolvedValueOnce({ active: true });
    await withBrowser(push, 'granted', async () => {
      TestBed.configureTestingModule({
        imports: [PushDevice], providers: [{ provide: AuthSession, useValue: { accountRequest: request } }],
      });
      const fixture = TestBed.createComponent(PushDevice);
      fixture.componentRef.setInput('space', 'space');
      fixture.detectChanges();
      const screen = fixture.nativeElement as HTMLElement;
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(screen.textContent).toContain(changed ? 'Cambió la configuración push' : 'Dispositivo registrado');
      });
      const reactivate = [...screen.querySelectorAll('button')]
        .find(button => button.textContent?.includes('Reactivar en este dispositivo'));
      expect(old.unsubscribe).not.toHaveBeenCalled();
      expect(push.subscribe).not.toHaveBeenCalled();
      if (!changed) {
        expect(reactivate).toBeUndefined();
        expect(request).toHaveBeenCalledOnce();
        return;
      }
      expect(reactivate).toBeDefined();
      reactivate!.click();
      await vi.waitFor(() => {
        fixture.detectChanges();
        expect(screen.textContent).toContain('Dispositivo registrado');
      });
      expect(old.unsubscribe).toHaveBeenCalledBefore(push.subscribe);
      expect(push.subscribe).toHaveBeenCalledWith({ userVisibleOnly: true, applicationServerKey: currentKey });
      expect(request).toHaveBeenNthCalledWith(2, 'POST', '/api/spaces/space/push-subscriptions',
        { device_id: localStorage.getItem('piggo.push.device'), subscription: data });
    });
  });
});
