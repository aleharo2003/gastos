import { HttpErrorResponse } from '@angular/common/http';
import {
  afterNextRender, Component, computed, DestroyRef, effect, ElementRef, inject, input, OnInit, output, signal, untracked, viewChild,
} from '@angular/core';
import { FormsModule } from '@angular/forms';
import type { AccountOption } from './account-currency';
import { AuthSession } from './auth-session';
import { CategoryCatalog } from './category-catalog';
import { categoryLook } from './category-look';
import { ExpensePersonPicker } from './expense-people';
import { ExpenseVoiceEntry, type VoiceExpense } from './expense-voice-entry';
import { type Expenses, normalizeAmount, showAmount } from './expenses';
import { installmentLocalDate as today, watchInstallmentDay } from './installment-date';
import { cents, displayRateUnits, formatUsdRate, money } from './money-reference';

export type EntryKind = 'gasto' | 'ingreso' | 'transferencia';
export type EntryDraft = {
  kind: EntryKind; account: string; currency: string; amount: string; date: string; people: string[];
};
type Panel = 'cuenta' | 'fecha' | 'personas' | 'voz';
type Tile = { id: string; label: string; background: string; ink: string; icon: string };
type Pending = { path: string; key: string; body: Record<string, unknown> };

const symbols: Record<string, string> = { ARS: '$', USD: 'US$', EUR: '€' };
const currencyNames: Record<string, string> = { ARS: 'pesos', USD: 'dólares', EUR: 'euros' };
const visibleTiles = 8;

@Component({
  selector: 'app-quick-entry',
  imports: [FormsModule, ExpensePersonPicker, ExpenseVoiceEntry],
  templateUrl: './quick-entry.html',
  styleUrl: './quick-entry.css',
  host: { '(document:keydown)': 'typeKey($event)' },
})
export class QuickEntry implements OnInit {
  readonly space = input.required<string>();
  readonly accounts = input.required<readonly AccountOption[]>();
  /** Expenses keeps its own history, duplicate protection and undo, so this screen saves through it. */
  readonly expenses = input.required<Expenses>();
  readonly rate = input('');
  readonly amountsHidden = input(false);
  readonly recorded = output<EntryKind>();
  readonly closed = output<void>();
  readonly detailed = output<EntryDraft>();

  readonly kinds: readonly { id: EntryKind; label: string }[] = [
    { id: 'gasto', label: 'Gasto' }, { id: 'ingreso', label: 'Ingreso' }, { id: 'transferencia', label: 'Transferencia' },
  ];
  readonly keys = ['1', '2', '3', '4', '5', '6', '7', '8', '9', ',', '0', 'borrar'];
  readonly kind = signal<EntryKind>('gasto');
  readonly digits = signal('');
  readonly currency = signal('ARS');
  readonly account = signal('');
  readonly date = signal('');
  readonly people = signal<string[]>([]);
  readonly peopleNames = signal('');
  readonly panel = signal<Panel | null>(null);
  readonly allTiles = signal(false);
  readonly error = signal('');
  readonly message = signal('');
  readonly posting = signal(false);
  readonly undo = signal<{ kind: EntryKind; id: string } | null>(null);
  private readonly localDay = signal(today());
  readonly todayTotals = signal<readonly { moneda: string; dia: string }[]>([]);
  readonly voiceSupported = typeof window !== 'undefined' &&
    ('SpeechRecognition' in window || 'webkitSpeechRecognition' in window);

  private readonly dialog = viewChild.required<ElementRef<HTMLDialogElement>>('dialog');
  private readonly picker = viewChild(ExpensePersonPicker);
  private readonly auth = inject(AuthSession);
  private readonly catalog = inject(CategoryCatalog);
  private readonly destroy = inject(DestroyRef);
  private pending?: Pending;
  private undoExpiry?: ReturnType<typeof setTimeout>;
  private totalsRequest = 0;
  /** Fixed while the screen is open, so buttons do not move under the finger after each save. */
  private readonly recent = signal<{ account: string; ids: string[] }>({ account: '', ids: [] });

  readonly saving = computed(() => this.posting() || this.expenses().saving());
  readonly amount = computed(() => normalizeAmount(this.digits().replace(/,$/, '')));
  readonly symbol = computed(() => symbols[this.currency()]);
  readonly shownAmount = computed(() => {
    const [whole, fraction] = (this.digits() || '0').split(',');
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
    return fraction === undefined ? grouped : `${grouped},${fraction}`;
  });
  readonly currencies = computed(() =>
    ['ARS', 'USD', ...(this.accounts().some(row => row.moneda === 'EUR') ? ['EUR'] : [])]);
  readonly nextCurrency = computed(() => {
    const options = this.currencies();
    return options[(options.indexOf(this.currency()) + 1) % options.length];
  });
  readonly currencyLabel = computed(() =>
    `Moneda: ${currencyNames[this.currency()]}. Cambiar a ${currencyNames[this.nextCurrency()]}`);
  readonly accountName = computed(() =>
    this.accounts().find(row => row.id === this.account())?.nombre ?? 'Elegí una');
  readonly dateName = computed(() => {
    const value = this.date();
    const day = this.localDay();
    if (!value || value === day) return 'Hoy';
    return value === this.yesterday(day) ? 'Ayer' : value.split('-').reverse().slice(0, 2).join('/');
  });
  readonly allOptions = computed<Tile[]>(() => {
    const kind = this.kind();
    if (kind === 'transferencia') {
      return this.accounts()
        .filter(row => row.id !== this.account() && this.accepts(row, this.currency()))
        .map(row => ({ id: row.id, label: row.nombre, ...categoryLook('cuenta') }));
    }
    const rows = this.catalog.categories(this.space(), kind).filter(row => row.activa);
    if (kind === 'ingreso') {
      return rows.length
        ? rows.map(row => ({ id: row.id, label: row.nombre, ...categoryLook('ingreso', row.id, row.color) }))
        : [{ id: '', label: 'Ingreso', ...categoryLook('ingreso') }];
    }
    const recent = this.recent().ids;
    const position = (id: string) => recent.includes(id) ? recent.indexOf(id) : recent.length;
    return rows.map(row => ({ id: row.id, label: row.nombre, ...categoryLook('gasto', row.id, row.color) }))
      .sort((left, right) => position(left.id) - position(right.id));
  });
  readonly tiles = computed(() => {
    const options = this.allOptions();
    return this.allTiles() || options.length <= visibleTiles ? options : options.slice(0, visibleTiles - 1);
  });
  readonly help = computed(() => {
    if (!this.account()) return 'Elegí primero la cuenta.';
    if (this.kind() !== 'transferencia') return 'Tocá la categoría y se guarda.';
    return this.tiles().length ? 'Tocá la cuenta de destino y se guarda.'
      : `No hay otra cuenta en ${currencyNames[this.currency()]}. Para cambiar pesos por dólares usá la sección Dólares.`;
  });
  readonly status = computed(() => {
    const amount = this.amount();
    if (amount && this.currency() === 'USD') {
      const rate = displayRateUnits(this.rate());
      if (rate === null) return '';
      return `Son $ ${money((cents(amount) * rate + 5000n) / 10000n)}, a $ ${formatUsdRate(this.rate())} por dólar`;
    }
    if (amount || this.digits()) return '';
    if (this.message()) return this.message();
    if (this.kind() !== 'gasto' || this.amountsHidden()) return '';
    const total = this.todayTotals().find(row => row.moneda === this.currency());
    return total ? `Hoy llevás ${this.symbol()} ${showAmount(total.dia)}` : '';
  });
  readonly canUndo = computed(() => {
    const target = this.undo();
    if (!target || this.digits()) return false;
    return target.kind !== 'gasto' || this.expenses().undoable()?.id === target.id;
  });
  readonly voiceAccounts = computed(() => [...this.accounts()]);
  readonly voiceCategories = computed(() => this.catalog.expenseOptions(this.space(), true));

  constructor() {
    afterNextRender(() => {
      const dialog = this.dialog().nativeElement;
      if (typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    });
    effect(() => {
      const account = this.account();
      const ids = this.expenses().recentCategories(account);
      const current = untracked(this.recent);
      if (current.account !== account || (!current.ids.length && !untracked(this.digits))) this.recent.set({ account, ids });
    });
    const dayClock = watchInstallmentDay(day => {
      this.localDay.set(day);
      this.todayTotals.set([]);
      void this.loadToday();
      return true;
    });
    this.destroy.onDestroy(() => {
      dayClock.stop();
      clearTimeout(this.undoExpiry);
      this.totalsRequest++;
    });
  }

  ngOnInit(): void {
    const saved = this.remembered('ARS');
    const start = this.accounts().find(row => row.id === saved) ?? (this.accounts().length === 1 ? this.accounts()[0] : undefined);
    this.account.set(start?.id ?? '');
    this.currency.set(start?.moneda ?? 'ARS');
    void this.loadToday();
  }

  /** Mirrors the database rule: cash takes pesos and dollars, except in transfers. */
  private accepts(account: AccountOption, currency: string): boolean {
    if (!account.moneda || account.moneda === currency) return true;
    return this.kind() !== 'transferencia' && account.tipo === 'efectivo' && account.moneda !== 'EUR' && currency !== 'EUR';
  }

  private storageKey(currency: string): string {
    const base = `piggo.quick-expense.${this.auth.userId ?? ''}.${this.space()}`;
    return currency === 'ARS' ? base : `${base}.${currency}`;
  }

  private remembered(currency: string): string {
    try { return localStorage.getItem(this.storageKey(currency)) ?? ''; } catch { return ''; }
  }

  private accountFor(currency: string): string {
    const usable = this.accounts().filter(row => this.accepts(row, currency));
    const saved = this.remembered(currency);
    if (usable.some(row => row.id === saved)) return saved;
    const exact = usable.filter(row => row.moneda === currency);
    if (exact.length === 1) return exact[0].id;
    if (usable.some(row => row.id === this.account())) return this.account();
    return usable.length === 1 ? usable[0].id : '';
  }

  yesterday(day = today()): string {
    const date = new Date(day + 'T12:00:00Z');
    date.setUTCDate(date.getUTCDate() - 1);
    return date.toISOString().slice(0, 10);
  }

  selectKind(kind: EntryKind): void {
    if (this.saving()) return;
    this.kind.set(kind);
    this.panel.set(null);
    this.allTiles.set(false);
    this.error.set('');
    if (!this.undo()) this.message.set('');
    const current = this.accounts().find(row => row.id === this.account());
    if (current && !this.accepts(current, this.currency())) this.account.set(this.accountFor(this.currency()));
  }

  changeCurrency(): void {
    if (this.saving()) return;
    const currency = this.nextCurrency();
    const account = this.accountFor(currency);
    if (!this.accounts().some(row => this.accepts(row, currency))) {
      this.error.set(`No tenés una cuenta en ${currencyNames[currency]}. Podés crearla en Cuentas.`);
      return;
    }
    this.error.set('');
    this.currency.set(currency);
    this.account.set(account);
  }

  selectAccount(account: AccountOption): void {
    this.account.set(account.id);
    if (!this.accepts(account, this.currency())) this.currency.set(account.moneda!);
    try { localStorage.setItem(this.storageKey(this.currency()), account.id); } catch {}
    this.error.set('');
    this.panel.set(null);
  }

  selectDate(value: string): void {
    this.date.set(value);
    if (value) this.panel.set(null);
  }

  togglePanel(panel: Panel): void {
    if (this.panel() === 'personas') this.keepPeopleNames();
    this.panel.update(current => current === panel ? null : panel);
  }

  closePanel(): void {
    this.keepPeopleNames();
    this.panel.set(null);
  }

  private keepPeopleNames(): void {
    const picker = this.picker();
    if (!picker) return;
    const names = picker.people().filter(row => this.people().includes(row.id)).map(row => row.nombre);
    this.peopleNames.set(names.join(', ') || (this.people().length ? `${this.people().length} personas` : ''));
  }

  press(key: string): void {
    if (this.saving()) return;
    this.error.set('');
    this.digits.update(value => {
      if (key === 'borrar') return value.slice(0, -1);
      const next = key === ',' ? (value.includes(',') ? value : (value || '0') + ',')
        : value === '0' ? key : value + key;
      return /^\d{1,12}(?:,\d{0,2})?$/.test(next) ? next : value;
    });
  }

  typeKey(event: KeyboardEvent): void {
    if (this.panel() || event.ctrlKey || event.metaKey || event.altKey) return;
    const key = event.key === 'Backspace' ? 'borrar' : event.key === '.' ? ',' : event.key;
    if (!this.keys.includes(key)) return;
    event.preventDefault();
    this.press(key);
  }

  async choose(tile: Tile): Promise<void> {
    const amount = this.amount();
    if (this.saving()) return;
    if (!this.account()) { this.error.set('Elegí la cuenta.'); return; }
    if (!amount) { this.error.set('Marcá el importe y después tocá la categoría.'); return; }
    if (this.kind() === 'gasto') {
      await this.saveExpense(this.account(), tile.id, tile.label, this.currency(), amount, this.people(), this.date());
      return;
    }
    const base = `/api/spaces/${encodeURIComponent(this.space())}`;
    const values = { descripcion: tile.label, moneda: this.currency(), importe: amount };
    if (this.kind() === 'ingreso') {
      await this.post(`${base}/accounts/${encodeURIComponent(this.account())}/incomes`,
        { ...values, ...(tile.id ? { categoria: tile.id } : {}) }, tile.label);
    } else {
      await this.post(`${base}/transfers`, {
        ...values, descripcion: `${this.accountName()} a ${tile.label}`.slice(0, 160),
        origen_id: this.account(), destino_id: tile.id,
      }, tile.label);
    }
  }

  async saveVoice(draft: VoiceExpense): Promise<void> {
    const amount = normalizeAmount(draft.amount);
    if (!amount || !draft.account || !draft.category || !draft.description.trim()) {
      this.error.set('Revisá el importe, la cuenta, la categoría y la descripción antes de guardar.');
      return;
    }
    await this.saveExpense(draft.account, draft.category, draft.description.trim(), draft.currency, amount, [], '');
  }

  private async saveExpense(account: string, category: string, description: string, currency: string,
    amount: string, people: string[], date: string): Promise<void> {
    this.error.set('');
    this.message.set('');
    this.undo.set(null);
    await this.expenses().saveEntry({ account, category, description, currency, amount, people, date },
      id => this.finish('gasto', id, currency, amount, description));
    if (!this.destroy.destroyed && this.expenses().error()) this.error.set(this.expenses().error());
  }

  private async post(path: string, values: Record<string, unknown>, label: string): Promise<void> {
    const kind = this.kind();
    const date = this.date();
    const key = JSON.stringify([path, date, values]);
    // An unconfirmed request is retried with the same id and day, so the API never records it twice.
    if (this.pending?.key !== key) {
      this.pending = { path, key, body: { id: crypto.randomUUID(), fecha: date || today(), ...values } };
    }
    const { body } = this.pending;
    this.posting.set(true);
    this.error.set('');
    this.message.set('');
    this.undo.set(null);
    try {
      await this.auth.accountRequest('POST', path, body);
      if (this.destroy.destroyed) return;
      this.pending = undefined;
      this.finish(kind, String(body['id']), String(body['moneda']), String(body['importe']), label);
    } catch (error) {
      if (this.destroy.destroyed) return;
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      this.error.set(status === 403 ? 'No tenés permiso para cargar en este espacio.'
        : status === 422 ? 'Revisá la moneda de la cuenta y los datos.'
        : 'No pudimos confirmar el guardado. Volvé a tocar lo mismo: no se va a duplicar.');
    } finally {
      if (!this.destroy.destroyed) this.posting.set(false);
    }
  }

  private finish(kind: EntryKind, id: string, currency: string, amount: string, label: string): void {
    if (this.destroy.destroyed) return;
    this.message.set(`Guardado: ${label}, ${symbols[currency]} ${showAmount(amount)}`);
    this.digits.set('');
    this.date.set('');
    this.people.set([]);
    this.peopleNames.set('');
    this.panel.set(null);
    this.allTiles.set(false);
    this.undo.set({ kind, id });
    clearTimeout(this.undoExpiry);
    this.undoExpiry = setTimeout(() => this.undo.set(null), 12_000);
    this.recorded.emit(kind);
    if (kind === 'gasto') void this.loadToday();
  }

  async undoLast(): Promise<void> {
    const target = this.undo();
    if (!target || this.saving()) return;
    this.error.set('');
    if (target.kind === 'gasto') {
      await this.expenses().undoSave();
      if (this.destroy.destroyed) return;
      if (this.expenses().error()) { this.error.set(this.expenses().error()); return; }
    } else {
      this.posting.set(true);
      try {
        await this.auth.accountRequest('POST',
          `/api/spaces/${encodeURIComponent(this.space())}/movements/${target.kind}/${encodeURIComponent(target.id)}/void`);
      } catch {
        if (!this.destroy.destroyed) this.error.set('No pudimos deshacerlo. Volvé a intentar.');
        return;
      } finally {
        if (!this.destroy.destroyed) this.posting.set(false);
      }
      if (this.destroy.destroyed) return;
    }
    clearTimeout(this.undoExpiry);
    this.undo.set(null);
    this.message.set('Listo, no quedó guardado.');
    this.recorded.emit(target.kind);
    if (target.kind === 'gasto') void this.loadToday();
  }

  openDetails(): void {
    if (this.saving()) return;
    this.detailed.emit({
      kind: this.kind(), account: this.account(), currency: this.currency(), amount: this.amount() ?? '',
      date: this.date(), people: this.people(),
    });
  }

  close(event?: Event): void {
    event?.preventDefault();
    if (this.saving()) return;
    if (this.panel()) { this.closePanel(); return; }
    this.closed.emit();
  }

  private async loadToday(): Promise<void> {
    const request = ++this.totalsRequest;
    try {
      const summary = await this.auth.accountRequest<{ fecha: string; totales: { moneda: string; dia: string }[] }>('GET',
        `/api/spaces/${encodeURIComponent(this.space())}/expense-summary`);
      if (this.destroy.destroyed || request !== this.totalsRequest) return;
      // Una respuesta iniciada ayer no puede rotularse como el total de hoy.
      this.todayTotals.set(summary?.fecha === this.localDay() && summary.fecha === today() &&
        Array.isArray(summary.totales) ? summary.totales : []);
    } catch { /* The total is only informative; the entry works without it. */ }
  }
}
