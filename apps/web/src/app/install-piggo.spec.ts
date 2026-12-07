import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InstallPiggo } from './install-piggo';

describe('InstallPiggo', () => {
  const visitKey = 'piggo.install.visits';

  beforeEach(() => localStorage.removeItem(visitKey));
  afterEach(() => {
    localStorage.removeItem(visitKey);
    vi.restoreAllMocks();
  });

  it('waits for a return visit and a click before showing the native install prompt', async () => {
    const prompt = vi.fn().mockResolvedValue({ outcome: 'accepted' });
    const offer = () => Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt });
    const firstVisit = TestBed.createComponent(InstallPiggo);
    const firstOffer = offer();
    window.dispatchEvent(firstOffer);
    expect(firstOffer.defaultPrevented).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    firstVisit.detectChanges();
    expect(firstVisit.nativeElement.querySelector('button')).toBeNull();
    expect(localStorage.getItem(visitKey)).toBe('1');
    firstVisit.destroy();

    const secondVisit = TestBed.createComponent(InstallPiggo);
    const event = offer();
    window.dispatchEvent(event);
    secondVisit.detectChanges();
    expect(event.defaultPrevented).toBe(true);
    expect(prompt).not.toHaveBeenCalled();
    secondVisit.nativeElement.querySelector('button').click();
    await secondVisit.whenStable();
    expect(prompt).toHaveBeenCalledOnce();
    expect(secondVisit.nativeElement.querySelector('button')).toBeNull();
  });

  it('keeps installation instructions after dismissing the prompt and hides them after installation', async () => {
    localStorage.setItem(visitKey, '1');
    const fixture = TestBed.createComponent(InstallPiggo);
    const prompt = vi.fn().mockResolvedValue({ outcome: 'dismissed' });
    window.dispatchEvent(Object.assign(new Event('beforeinstallprompt', { cancelable: true }), { prompt }));
    fixture.detectChanges();
    fixture.nativeElement.querySelector('button').click();
    await fixture.whenStable();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('menú del navegador');
    expect(prompt).toHaveBeenCalledOnce();

    window.dispatchEvent(new Event('appinstalled'));
    fixture.detectChanges();
    expect(fixture.nativeElement.querySelector('section')).toBeNull();
  });

  it('shows Android Chrome manual instructions on a return visit without a native offer', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (Linux; Android 13) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36');
    const firstVisit = TestBed.createComponent(InstallPiggo);
    firstVisit.detectChanges();
    expect(firstVisit.nativeElement.querySelector('section')).toBeNull();
    firstVisit.destroy();

    const returning = TestBed.createComponent(InstallPiggo);
    returning.detectChanges();
    expect(returning.nativeElement.textContent).toContain('Agregar a la pantalla principal');
    expect(returning.nativeElement.querySelector('button')).toBeNull();

    window.dispatchEvent(new Event('appinstalled'));
    returning.detectChanges();
    expect(returning.nativeElement.querySelector('section')).toBeNull();
  });

  it('ofrece continuar en Safari si se abrió Piggo desde el navegador integrado de iOS', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get')
      .mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148');
    const fixture = TestBed.createComponent(InstallPiggo);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('abrí esta página en Safari');
    expect(fixture.nativeElement.querySelector('button')).toBeNull();
  });

  it('expands and collapses illustrated, text-equivalent Safari installation steps', () => {
    vi.spyOn(window.navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone) Version/17.0 Safari/604.1');
    const fixture = TestBed.createComponent(InstallPiggo);
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('button');
    const help = fixture.nativeElement.querySelector('#install-piggo-ios');
    expect(help.hidden).toBe(true);
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(help.hidden).toBe(false);
    const steps = Array.from(help.querySelectorAll('ol li')) as HTMLLIElement[];
    expect(steps).toHaveLength(3);
    expect(steps[0].querySelector('svg[aria-hidden="true"] path')).not.toBeNull();
    expect(steps[0].textContent).toContain('Compartir');
    expect(steps[0].textContent).toContain('menú de página');
    expect(steps[1].querySelector('svg[aria-hidden="true"] rect')).not.toBeNull();
    expect(steps[1].textContent).toContain('Agregar a Inicio');
    expect(steps[1].textContent).toContain('Abrir como app web');
    expect(steps[2].querySelector('img[alt=""]')?.getAttribute('src')).toBe('brand/piggo/icon-192.png');
    expect(help.textContent).toContain('notificaciones push');
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(help.hidden).toBe(true);
  });
});
