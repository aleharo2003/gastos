import { Component, DestroyRef, DOCUMENT, inject, signal } from '@angular/core';

interface InstallPrompt extends Event {
  prompt(): Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const visitCountKey = 'piggo.install.visits';

@Component({
  selector: 'app-install-piggo',
  templateUrl: './install-piggo.html',
  styleUrl: './install-piggo.css',
})
export class InstallPiggo {
  protected readonly canInstall = signal(false);
  protected readonly iosSafari = signal(false);
  protected readonly suggestSafari = signal(false);
  protected readonly showInstructions = signal(false);
  protected readonly showBrowserHelp = signal(false);
  private deferredPrompt: InstallPrompt | null = null;
  private installed = false;

  constructor() {
    const browser = inject(DOCUMENT).defaultView;
    const destroyRef = inject(DestroyRef);
    if (!browser) return;

    const navigator = browser.navigator as Navigator & { standalone?: boolean };
    if (browser.isSecureContext && navigator.serviceWorker) {
      void navigator.serviceWorker.register('piggo-sw.js').catch(() => undefined);
    }
    if (navigator.standalone || browser.matchMedia?.('(display-mode: standalone)').matches) return;

    const agent = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/i.test(agent)
      || (/Macintosh/i.test(agent) && navigator.maxTouchPoints > 1);
    const safari = /Safari/i.test(agent) && !/CriOS|FxiOS|EdgiOS|OPiOS/i.test(agent);
    this.iosSafari.set(ios && safari);
    this.suggestSafari.set(ios && !safari);
    const returning = this.recordVisit(browser);
    const androidChrome = /Android/i.test(agent) && /Chrome\//i.test(agent)
      && !/EdgA|OPR|SamsungBrowser|; wv\)/i.test(agent);
    this.showBrowserHelp.set(returning && androidChrome);

    const onPrompt = (event: Event) => {
      event.preventDefault();
      if (!returning || this.installed) return;
      this.showBrowserHelp.set(false);
      this.suggestSafari.set(false);
      this.deferredPrompt = event as InstallPrompt;
      this.canInstall.set(true);
    };
    const onInstalled = () => {
      this.installed = true;
      this.iosSafari.set(false);
      this.suggestSafari.set(false);
      this.clearPrompt();
      this.showBrowserHelp.set(false);
    };
    browser.addEventListener('beforeinstallprompt', onPrompt);
    browser.addEventListener('appinstalled', onInstalled);
    destroyRef.onDestroy(() => {
      browser.removeEventListener('beforeinstallprompt', onPrompt);
      browser.removeEventListener('appinstalled', onInstalled);
    });
  }

  protected async install(): Promise<void> {
    const prompt = this.deferredPrompt;
    if (!prompt) return;
    this.clearPrompt();
    try {
      const choice = await prompt.prompt();
      if (choice.outcome === 'accepted') return;
    } catch {
      // The browser can withdraw an offer when eligibility changes.
    }
    if (!this.installed && !this.canInstall()) this.showBrowserHelp.set(true);
  }

  private clearPrompt(): void {
    this.deferredPrompt = null;
    this.canInstall.set(false);
  }

  private recordVisit(browser: Window): boolean {
    try {
      const returning = Number(browser.localStorage.getItem(visitCountKey)) >= 1;
      browser.localStorage.setItem(visitCountKey, returning ? '2' : '1');
      return returning;
    } catch {
      return true;
    }
  }
}
