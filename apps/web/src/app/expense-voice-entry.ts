import { Component, DestroyRef, effect, inject, input, output, signal } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { FormsModule } from '@angular/forms';
import type { AccountOption } from './account-currency';
import { decodeExpenseDictation, voiceKey } from './expense-dictation';
import { MoneyInput } from './money-input';

type Recognition = {
  lang: string;
  onresult: ((event: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};

type RecognitionWindow = Window & {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

export type VoiceExpense = {
  account: string;
  category: string;
  currency: string;
  amount: string;
  description: string;
};

@Component({
  selector: 'app-expense-voice-entry',
  imports: [FormsModule, MoneyInput],
  template: `
    <div class="voice-entry">
      @if (supported) {
        <button type="button" class="secondary" (click)="listening() ? stop() : start()" [disabled]="saving()">
          <span aria-hidden="true">🎙</span> {{ listening() ? 'Cancelar dictado' : 'Dictar gasto' }}
        </button>
        @if (opened()) {
          <p class="voice-hint">Por ejemplo, «Gasté doce mil pesos, cuenta Efectivo, categoría Alimentos, descripción compra para la cena».</p>
        }
        <small>El navegador puede procesar el audio en línea. Piggo no guarda la grabación.</small>
      } @else {
        <p class="voice-hint">El dictado no está disponible en este navegador. Podés cargar el gasto a mano.</p>
      }
      @if (listening()) { <p role="status">Escuchando…</p> }
      @if (message()) { <p role="status">{{ message() }}</p> }
      @if (draft(); as value) {
        <form (ngSubmit)="confirm()" #voiceForm="ngForm">
          <h4>Revisá el gasto dictado</h4>
          <p>Fecha de hoy · Personas: General</p>
          <div class="voice-fields">
            <label>Importe
              <input type="text" name="voiceAmount" inputmode="decimal" appMoneyInput [(ngModel)]="value.amount"
                placeholder="0,00" required [disabled]="saving()">
            </label>
            <label>Moneda
              <select name="voiceCurrency" [(ngModel)]="value.currency" [disabled]="saving()">
                <option value="ARS">ARS</option><option value="USD">USD</option><option value="EUR">EUR</option>
              </select>
            </label>
            <label>Cuenta
              <select name="voiceAccount" [ngModel]="value.account" (ngModelChange)="selectAccount(value, $event)"
                required [disabled]="saving()">
                <option value="">Elegí una cuenta</option>
                @for (account of accounts(); track account.id) {
                  <option [value]="account.id">{{ account.nombre }}</option>
                }
              </select>
            </label>
            <label>Categoría
              <select name="voiceCategory" [(ngModel)]="value.category" required [disabled]="saving()">
                <option value="">Elegí una categoría</option>
                @for (category of categories(); track category.id) {
                  <option [value]="category.id">{{ category.label }}</option>
                }
              </select>
            </label>
            <label class="voice-description">Descripción
              <input type="text" name="voiceDescription" [(ngModel)]="value.description" maxlength="160" required [disabled]="saving()">
            </label>
          </div>
          @if (!compatible(value)) { <p role="alert">La cuenta no admite la moneda elegida.</p> }
          <div class="voice-actions">
            <button type="submit" [disabled]="voiceForm.invalid || !value.description.trim() || !compatible(value) || listening() || saving()">Confirmar gasto</button>
            <button type="button" class="secondary" (click)="discard()" [disabled]="saving()">Descartar dictado</button>
          </div>
        </form>
      }
    </div>
  `,
  styles: [`
    .voice-entry { margin-block: .7rem; }
    .voice-entry button { min-height: 44px; }
    .voice-hint { margin-block: .5rem; }
    form { margin-top: .75rem; padding: .9rem; border: 1px solid var(--g-border); border-radius: .75rem; background: var(--g-surface); }
    h4 { margin: 0; }
    .voice-fields { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 10rem), 1fr)); gap: .65rem; }
    .voice-fields label { display: grid; gap: .25rem; font-weight: 650; }
    input, select { inline-size: 100%; box-sizing: border-box; min-height: 44px; padding: .45rem; border: 1px solid var(--g-border); border-radius: .5rem; color: var(--g-ink); background: var(--g-surface); }
    .voice-description { grid-column: 1 / -1; }
    .voice-actions { display: flex; flex-wrap: wrap; gap: .5rem; margin-top: .75rem; }
  `],
})
export class ExpenseVoiceEntry {
  readonly accounts = input.required<readonly AccountOption[]>();
  readonly categories = input.required<readonly { id: string; label: string }[]>();
  readonly saving = input(false);
  readonly activeView = input(true, { alias: 'active' });
  readonly submitted = output<VoiceExpense>();
  readonly opened = signal(false);
  readonly listening = signal(false);
  readonly draft = signal<VoiceExpense | null>(null);
  readonly message = signal('');
  private readonly recognitionType = typeof window === 'undefined' ? undefined :
    (window as RecognitionWindow).SpeechRecognition ?? (window as RecognitionWindow).webkitSpeechRecognition;
  readonly supported = !!this.recognitionType;
  private active?: Recognition;

  constructor() {
    const document = inject(DOCUMENT);
    const visibilityChanged = () => {
      if (document.hidden) this.stop();
    };
    document.addEventListener('visibilitychange', visibilityChanged);
    effect(() => {
      if (!this.activeView()) this.stop();
    });
    inject(DestroyRef).onDestroy(() => {
      document.removeEventListener('visibilitychange', visibilityChanged);
      this.stop();
    });
  }

  start(): void {
    if (!this.recognitionType || this.active || this.saving() || !this.activeView()) return;
    this.opened.set(true);
    // Un nuevo dictado reemplaza el borrador anterior, incluso si no se reconoce voz.
    this.draft.set(null);
    this.message.set('');
    let recognition: Recognition;
    try { recognition = new this.recognitionType(); }
    catch {
      this.message.set('No se pudo abrir el micrófono. Podés cargar el gasto a mano.');
      return;
    }
    this.active = recognition;
    recognition.lang = 'es-AR';
    recognition.onresult = event => {
      if (this.active !== recognition) return;
      const spoken = event.results[0]?.[0]?.transcript;
      if (!spoken) return;
      const decoded = decodeExpenseDictation(spoken);
      const key = (name: string) => voiceKey(name).replace(/[^\p{L}\p{N}]/gu, '');
      const accounts = this.accounts().filter(account => key(account.nombre) === key(decoded.account));
      const categories = this.categories().filter(category => key(category.label) === key(decoded.category));
      const account = accounts.length === 1 ? accounts[0] : undefined;
      const category = categories.length === 1 ? categories[0] : undefined;
      this.draft.set({
        amount: decoded.amount, account: account?.id ?? '', category: category?.id ?? '',
        description: decoded.description, currency: decoded.currency || account?.moneda || 'ARS',
      });
      this.message.set(!decoded.amount || !account || !category || !decoded.description
        ? 'Completá los campos que quedaron vacíos y revisá el importe.' : '');
    };
    recognition.onerror = event => {
      if (this.active !== recognition) return;
      this.stop();
      this.message.set(['not-allowed', 'service-not-allowed'].includes(event.error)
        ? 'No se habilitó el micrófono. Podés revisar el permiso del navegador o cargar a mano.'
        : 'No pudimos reconocer el audio. Podés volver a dictar o cargar a mano.');
    };
    recognition.onend = () => {
      if (this.active !== recognition) return;
      this.active = undefined;
      this.listening.set(false);
      if (!this.draft() && !this.message()) this.message.set('No se detectó voz. Volvé a intentar.');
    };
    this.listening.set(true);
    try { recognition.start(); }
    catch {
      this.stop();
      this.draft.set(null);
      this.message.set('No se pudo abrir el micrófono. Podés cargar el gasto a mano.');
    }
  }

  stop(): void {
    const recognition = this.active;
    this.active = undefined;
    this.listening.set(false);
    if (recognition) {
      // Cancelar sólo descarta una sesión en curso; una captura finalizada sigue editable.
      this.draft.set(null);
      recognition.onresult = recognition.onerror = recognition.onend = null;
      try { recognition.abort(); } catch { /* The browser may have already stopped. */ }
    }
  }

  discard(): void {
    this.stop();
    this.draft.set(null);
    this.message.set('');
  }

  compatible(value: VoiceExpense): boolean {
    const account = this.accounts().find(item => item.id === value.account);
    if (!account || !account.moneda || account.moneda === value.currency) return true;
    return account.tipo === 'efectivo' && account.moneda !== 'EUR' && value.currency !== 'EUR';
  }

  selectAccount(value: VoiceExpense, id: string): void {
    value.account = id;
    const currency = this.accounts().find(item => item.id === id)?.moneda;
    if (currency && !this.compatible(value)) value.currency = currency;
  }

  confirm(): void {
    const value = this.draft();
    if (value && !this.saving() && !this.listening() && this.compatible(value)) this.submitted.emit({ ...value });
  }
}
