import { ChangeDetectorRef, Component, computed, DestroyRef, EventEmitter, Output, inject, Input, OnInit, signal, ViewChildren, QueryList } from '@angular/core';
import { accountCurrency, type AccountOption } from './account-currency';
import { CategoryCatalog } from './category-catalog';
import { ExpenseTrend, type ExpenseReport } from './expense-trend';
import { FormsModule } from '@angular/forms';
import { MoneyInput } from './money-input';
import { ExpensePersonPicker } from './expense-people';
import { ExpenseVoiceEntry, type VoiceExpense } from './expense-voice-entry';
import { HttpErrorResponse } from '@angular/common/http';
import { AnomalyCancelled, confirmAnomaly } from './confirm-anomaly';
import type { SavedQuote } from './payment-quote';
import { AuthSession } from './auth-session';
import { ExpenseTotals } from './expense-totals';
import { installmentLocalDate as today, watchInstallmentDay, watchLocalMonth } from './installment-date';
import { Receipts } from './receipts';
import { SimilarExpenses } from './similar-expenses';
import { cents } from './money-reference';
import { progress } from './planning-math';

type ExpenseDetails = { nota?: string | null; fecha_devengamiento?: string | null; fecha_vencimiento?: string | null };
type Expense = ExpenseDetails & SavedQuote & { id: string; espacio_id: string; cuenta_id: string; fecha: string; descripcion: string; moneda: string; importe: string; categoria?: string | null; categorias_adicionales?: string[]; personas?: string[]; coincidencia_aproximada?: boolean; cuenta_nombre?: string; pago_cuota?: boolean };
type ExpenseKind = 'gasto' | 'deuda' | 'todos';
type ExpenseOrder = 'carga' | 'fecha';
const defaultExpenseKind = 'gasto';
const defaultExpenseFilters = 'tipo=' + defaultExpenseKind;
type FilterTotal = { moneda: string; total: string };
type CategoryTotal = FilterTotal & { categoria: string | null };
type CategoryReport = { desde: string; hasta: string; items: CategoryTotal[] };
type CategorySuggestion = {categoria:string|null;coincidencias:number;total:number};
type Payload = Pick<Expense, 'id' | 'fecha' | 'descripcion' | 'moneda' | 'importe' | 'categoria' | 'categorias_adicionales' | 'personas'> & ExpenseDetails;
export type ExpenseEntry = {
  account: string; category: string; description: string; currency: string; amount: string; people: string[]; date: string;
};
type PendingPayload = Omit<Payload, 'fecha'>;
const expenseDetailFields = ['nota', 'fecha_devengamiento', 'fecha_vencimiento'] as const;
export function normalizeAmount(value: string): string | null {
  const text = value.trim().replace(',', '.');
  if (!/^(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(text) || !/[1-9]/.test(text)) return null;
  const [whole, fraction = ''] = text.split('.');
  return whole + '.' + fraction.padEnd(2, '0');
}
export function showAmount(value: string): string {
  const [whole, fraction] = value.split('.');
  return whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.') + ',' + fraction;
}
@Component({ selector: 'app-expenses', imports: [ExpenseTrend, FormsModule, Receipts, SimilarExpenses, ExpenseTotals, MoneyInput, ExpensePersonPicker, ExpenseVoiceEntry], templateUrl: './expenses.html', styleUrl: './expenses.css' })
export class Expenses implements OnInit {
  @Input({ required: true }) space = '';
  @Input({ required: true }) account: AccountOption = { id: '', nombre: '' };
  @Input() accounts: AccountOption[] = [];
  @Input() active = true;
  @Output() summaryChanged=new EventEmitter<void>();
  @Output() trendDetail = new EventEmitter<ExpenseReport>();
  @Output() quickSaved = new EventEmitter<void>();
  @Output() quickClosed = new EventEmitter<void>();
  private readonly changes = inject(ChangeDetectorRef);
  readonly quickOpen = signal(false);
  quickAmount = '';
  quickPeople: string[] = [];
  selectedPeople: string[] = [];
  private quickPreferredId = '';
  private quickRecentCategories: string[] = [];
  private pendingQuick?: { path: string; body: Payload; date: string };
  private historyVersion = 0;

  private get quickPreferenceKey(): string {
    return `piggo.quick-expense.${this.auth.userId ?? ''}.${this.space}`;
  }

  get quickAccountId(): string {
    return this.account.id || (this.accounts.some(row => row.id === this.quickPreferredId)
      ? this.quickPreferredId : this.accounts.length === 1 ? this.accounts[0].id : '');
  }

  get quickCategories() {
    const options = this.catalog.expenseOptions(this.space, true);
    const recent = new Map(this.quickRecentCategories.map((id, position) => [id, position]));
    return options.sort((left, right) =>
      (recent.get(left.id) ?? recent.size) - (recent.get(right.id) ?? recent.size));
  }

  recentCategories(account: string): string[] {
    const categories = this.recentPage()
      .flatMap(item => item.cuenta_id === account && item.categoria ? [item.categoria] : []);
    return [...new Set(categories)].slice(0, 4);
  }

  private updateQuickCategories(): void {
    this.quickRecentCategories = this.recentCategories(this.quickAccountId);
  }

  get quickCurrency(): string {
    return (this.account.id ? this.account.moneda : accountCurrency(this.accounts, this.quickAccountId)) ?? 'ARS';
  }

  get fixedCurrency(): string | null {
    const currency = this.editing
      ? accountCurrency(this.accounts, this.editAccount) ?? (this.account.id === this.editAccount ? this.account.moneda : null)
      : this.account.id ? this.account.moneda : accountCurrency(this.accounts, this.createAccount);
    if (this.editing && this.editAccount !== this.editSourceAccount) return this.editing.moneda;
    return (this.editing && this.editingQuote) || (currency ? this.editing?.moneda ?? currency : null);
  }

  get movementCurrency(): string {
    return this.fixedCurrency ?? this.currency;
  }

  setQuickAccount(id: string): void {
    this.quickPreferredId = id;
    this.updateQuickCategories();
    try { localStorage.setItem(this.quickPreferenceKey, id); } catch {}
  }

  openQuickEntry(): void {
    if (this.saving() || this.editing) return;
    if (!this.quickOpen()) {
      try { this.quickPreferredId = localStorage.getItem(this.quickPreferenceKey) ?? ''; } catch {}
      this.error.set('');
      this.updateQuickCategories();
      this.quickOpen.set(true);
    }
  }

  closeQuickEntry(): void {
    if (this.saving() || !this.quickOpen()) return;
    this.quickOpen.set(false);
    this.quickClosed.emit();
  }

  async saveQuick(category: { id: string; label: string }): Promise<void> {
    if (!this.quickOpen() || this.editing || this.saving()) return;
    this.notice.set('');
    const account = this.quickAccountId;
    const amount = normalizeAmount(this.quickAmount);
    if (!account || !amount) {
      this.error.set(account ? 'Ingresá un importe mayor que cero, con hasta dos decimales.' : 'Elegí la cuenta habitual del gasto.');
      return;
    }
    await this.submitQuickExpense(account, category.id, category.label, this.quickCurrency, amount, this.quickPeople);
  }

  get voiceAccounts(): readonly AccountOption[] {
    return this.account.id && !this.accounts.some(account => account.id === this.account.id)
      ? [this.account, ...this.accounts] : this.accounts;
  }

  async saveVoiceExpense(draft: VoiceExpense): Promise<void> {
    if (!this.quickOpen() || this.editing || this.saving()) return;
    const amount = normalizeAmount(draft.amount);
    const description = draft.description.trim();
    if (!amount || !description || [...description].length > 160 ||
        !this.voiceAccounts.some(account => account.id === draft.account) ||
        !this.quickCategories.some(category => category.id === draft.category) ||
        !['ARS', 'USD', 'EUR'].includes(draft.currency)) {
      this.error.set('Revisá el importe, la cuenta, la categoría y la descripción antes de guardar.');
      return;
    }
    await this.submitQuickExpense(draft.account, draft.category, description, draft.currency, amount, []);
  }

  /** Saves from the mobile entry with the same retry protection and undo as the quick form. */
  async saveEntry(entry: ExpenseEntry, saved: (id: string) => void): Promise<void> {
    if (this.editing || this.saving()) return;
    await this.submitQuickExpense(entry.account, entry.category, entry.description, entry.currency,
      entry.amount, entry.people, entry.date, saved);
  }

  /** Folds the full form behind the mobile entry, unless it holds a draft. */
  foldEntry(): void {
    if (this.hasPendingWork()) return;
    this.editorOpen = false;
    this.changes.markForCheck();
  }

  /** Moves what was typed in the mobile entry to the full form, unless there is already a draft in it. */
  continueEntry(entry: Pick<ExpenseEntry, 'account' | 'currency' | 'amount' | 'people' | 'date'>): void {
    if (!this.hasPendingWork()) {
      this.createAccount = entry.account;
      this.currency = entry.currency;
      this.amount = entry.amount;
      this.selectedPeople = [...entry.people];
      if (entry.date) this.date = entry.date;
    }
    this.openEntry();
    this.changes.markForCheck();
  }

  private async submitQuickExpense(account: string, category: string, description: string, currency: string,
    amount: string, people: string[], date = '', onSaved?: (id: string) => void): Promise<void> {
    this.error.set('');
    this.notice.set('');
    const path = this.accountPath(account);
    const previous = this.pendingQuick;
    if (previous?.path !== path || previous.body.importe !== amount || previous.body.categoria !== category ||
        previous.body.moneda !== currency || previous.body.descripcion !== description || previous.date !== date ||
        (previous.body.personas ?? []).join(',') !== people.join(',')) {
      this.pendingQuick = { path, date, body: { id: crypto.randomUUID(), fecha: date || today(), descripcion: description,
        moneda: currency, importe: amount, categoria: category, ...(people.length ? { personas: people } : {}) } };
    }
    await this.savePaid(path, this.pendingQuick!.body, null, true, onSaved);
  }
  createAccount = '';
  editAccount = '';
  editSourceAccount = '';
  private savedAccount = '';
  readonly summaryRevision = signal(0);
  readonly items = signal<Expense[]>([]);
  private readonly recentPage = signal<Expense[]>([]);
  readonly showMoreRecent = signal(false);
  readonly recentExpenses = computed(() => {
    const distinct = new Map<string, Expense>();
    for (const item of this.recentPage()) {
      const key = JSON.stringify([item.descripcion.trim().toLocaleLowerCase('es-AR'),
        item.cuenta_id, item.moneda, item.categoria ?? '']);
      if (!distinct.has(key)) distinct.set(key, item);
    }
    return [...distinct.values()];
  });
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly notice = signal('');
  readonly next = signal<number | null>(null);
  private readonly catalog = inject(CategoryCatalog);
  get categories() { return this.catalog.expenseOptions(this.space); }
  get selectableCategories() {
    return this.catalog.expenseOptions(this.space, true, this.editing?.categoria ?? '');
  }
  category = '';
  additionalCategories: string[] = [];

  get additionalCategoryOptions() {
    return this.catalog.expenseOptions(this.space, true).filter(
      item => item.id !== this.category && !this.additionalCategories.includes(item.id),
    );
  }

  selectPrimaryCategory(category: string): void {
    this.category = category;
    if (this.additionalCategories.includes(category)) this.removeAdditionalCategory(category);
    this.clearSuggestion();
  }

  addAdditionalCategory(select: HTMLSelectElement): void {
    const category = select.value;
    select.value = '';
    if (this.additionalCategories.length >= 10 || !this.additionalCategoryOptions.some(item => item.id === category)) return;
    this.additionalCategories = [...this.additionalCategories, category];
  }

  removeAdditionalCategory(category: string): void {
    this.additionalCategories = this.additionalCategories.filter(item => item !== category);
  }
  note = '';
  incurredDate = '';
  dueDate = '';
  unpaid = false;
  private pendingExpense?: { path: string; body: PendingPayload };
  private clearDetails(): void {
    this.additionalCategories = [];
    this.selectedPeople = [];
    this.note = '';
    this.incurredDate = '';
    this.dueDate = '';
    this.unpaid = false;
    this.pendingExpense = undefined;
  }
  readonly suggestion = signal<CategorySuggestion|null>(null);
  readonly suggesting = signal(false);
  readonly suggestionNote = signal('');
  private suggestionVersion = 0;
  clearSuggestion() {
    this.suggestionVersion++; this.suggestion.set(null); this.suggesting.set(false); this.suggestionNote.set('');
  }
  async requestSuggestion() {
    this.clearSuggestion();
    const description=this.description.trim();
    if(!(this.account.id || this.createAccount) || this.editing || this.category || this.saving() || [...description].length<4 || [...description].length>160)return;
    const version=this.suggestionVersion;
    this.suggesting.set(true);
    const current=()=>this.alive && version===this.suggestionVersion && !this.editing && !this.category && !this.saving() && this.description.trim()===description;
    try {
      const result=await this.auth.accountRequest<CategorySuggestion>('GET',`${this.writePath}/category-suggestion?${new URLSearchParams({descripcion:description})}`);
      if(!current())return;
    if(result.categoria && this.selectableCategories.some(c=>c.id===result.categoria))this.suggestion.set(result);
      else this.suggestionNote.set('Todavía no hay antecedentes suficientes y consistentes en esta cuenta. Podés elegir la categoría.');
    } catch {
      if(current())this.suggestionNote.set('No pudimos buscar una sugerencia. Podés elegir la categoría y guardar igual.');
    } finally {if(this.alive && version===this.suggestionVersion)this.suggesting.set(false);}
  }
  applySuggestion() {
    const value=this.suggestion();
    if(!value?.categoria || this.category || this.editing || this.saving())return;
    this.category=value.categoria; this.clearSuggestion();
  }
  reportMonth = '';
  readonly categoryReport = signal<CategoryReport | null>(null);
  readonly reportLoading = signal(false);
  readonly reportError = signal(false);
  readonly reportAmountsHidden = signal(false);
  private reportOpen = false;
  private reportRequest = 0;
  private readonly reportPrivacyListener = (event: Event) => {
    this.reportAmountsHidden.set((event as CustomEvent).detail === true);
  };
  readonly reportGroups = computed(() => {
    const groups = new Map<string, CategoryTotal[]>();
    for (const row of this.categoryReport()?.items ?? []) {
      const group = groups.get(row.moneda) ?? [];
      group.push(row);
      groups.set(row.moneda, group);
    }
    return [...groups].map(([currency, rows]) => {
      const total = rows.reduce((sum, row) => sum + cents(row.total), 0n);
      return { currency, rows: rows.map(row => ({
        ...row, percent: total > 0n ? progress(cents(row.total), total).text : '0,0%',
      })) };
    });
  });

  toggleCategoryReport(open: boolean): void {
    this.reportOpen = open;
    if (open) void this.loadCategoryReport();
  }

  selectReportMonth(event: Event): void {
    const field = event.target as HTMLInputElement;
    if (!field.validity.valid) return;
    this.reportMonth = field.value;
    void this.loadCategoryReport();
  }

  async loadCategoryReport(): Promise<void> {
    const version = ++this.reportRequest;
    this.categoryReport.set(null);
    this.reportLoading.set(true);
    this.reportError.set(false);
    const params = new URLSearchParams();
    if (this.account.id) params.set('account', this.account.id);
    if (this.reportMonth) params.set('mes', this.reportMonth);
    try {
      const result = await this.auth.accountRequest<CategoryReport>(
        'GET', `/api/spaces/${encodeURIComponent(this.space)}/expense-category-summary${params.size ? '?' + params : ''}`,
      );
      if (!Array.isArray(result?.items)) throw new Error('Reporte inválido');
      if (this.alive && version === this.reportRequest) this.categoryReport.set(result);
    } catch {
      if (this.alive && version === this.reportRequest) this.reportError.set(true);
    } finally {
      if (this.alive && version === this.reportRequest) this.reportLoading.set(false);
    }
  }

  async viewCategoryExpenses(row: CategoryTotal): Promise<void> {
    const report = this.categoryReport();
    if (!report) return;
    await this.viewReportedExpenses({
      desde: report.desde, hasta: report.hasta,
      categoria: row.categoria ?? 'sin_categoria', moneda: row.moneda,
    });
  }

  async viewReportedExpenses(filters: { desde: string; hasta: string; categoria: string; moneda: string }): Promise<void> {
    if (this.loading() || this.saving()) return;
    this.filterFrom = filters.desde;
    this.filterTo = filters.hasta;
    this.filterCategory = filters.categoria;
    this.filterCurrency = filters.moneda;
    this.filterText = '';
    this.filterPrimaryOnly = true;
    this.expenseKind.set(defaultExpenseKind);
    await this.applyFilters();
    if (this.alive) document.getElementById('expense-results')?.focus();
  }

  filterApproximate = true;
  filterPrimaryOnly = false;
  filterFrom = ''; filterTo = ''; filterCategory = ''; filterCurrency = ''; filterText = '';
  readonly expenseKind = signal<ExpenseKind>(defaultExpenseKind);
  readonly expenseOrder = signal<ExpenseOrder>('carga');
  readonly appliedFilters = signal(defaultExpenseFilters);
  readonly hasActiveFilters = computed(() => {
    const params = new URLSearchParams(this.appliedFilters());
    params.delete('tipo');
    return params.size > 0;
  });
  readonly appliedKind = computed(() => new URLSearchParams(this.appliedFilters()).get('tipo'));
  readonly filteredTotalLabel = computed(() => {
    const kind = this.appliedKind();
    if (kind === 'gasto') return 'Total de gastos sin deudas';
    if (kind === 'deuda') return 'Total pagado en deudas';
    return 'Total de gastos y pagos de deudas';
  });
  readonly filteredTotals = signal<FilterTotal[] | null>(null);
  categoryName(id?:string|null) { return this.catalog.label(this.space, 'gasto', id); }
  receiptOutsideList() { return !!this.receiptExpense() && !this.items().some(r=>r.id===this.receiptExpense()); }
  async applyFilters(clear = false) {
    if(this.loading() || this.saving())return;
    if(clear){this.filterPrimaryOnly=false;this.filterApproximate=true;this.filterFrom='';this.filterTo='';this.filterCategory='';this.filterCurrency='';this.filterText='';this.expenseKind.set(defaultExpenseKind);}
    if(this.filterFrom && this.filterTo && this.filterFrom>this.filterTo){this.error.set('La fecha Desde no puede ser posterior a Hasta.');return;}
    const params=new URLSearchParams();
    for(const [key,value] of Object.entries({desde:this.filterFrom,hasta:this.filterTo,categoria:this.filterCategory,moneda:this.filterCurrency,texto:this.filterText.trim(),tipo:this.expenseKind()})) {
      if(value)params.set(key,value);
    }
    if (this.filterCategory && this.filterCategory !== 'sin_categoria' && this.filterPrimaryOnly) params.set('solo_principal', 'true');
    if(this.filterText.trim())params.set('aproximada',String(this.filterApproximate));
    this.appliedFilters.set(params.toString()); this.next.set(null); this.items.set([]);
    await this.load();
  }
  async changeHistory(kind: ExpenseKind, order: ExpenseOrder): Promise<void> {
    if (this.loading() || this.saving()) return;
    this.expenseKind.set(kind);
    this.expenseOrder.set(order);
    const params = new URLSearchParams(this.appliedFilters());
    params.set('tipo', kind);
    this.appliedFilters.set(params.toString());
    this.items.set([]);
    this.next.set(null);
    await this.load();
  }

  private readonly paidDate = signal(today());
  private automaticDate = true;
  get date(): string { return this.paidDate(); }
  set date(value: string) {
    this.automaticDate = false;
    this.paidDate.set(value);
  }
  private resetAutomaticDate(): void {
    this.automaticDate = true;
    this.paidDate.set(today());
  }
  private refreshAutomaticDate(): boolean {
    // Una respuesta ambigua debe reintentarse con el día y el ID originales.
    if (!this.automaticDate || this.editing || this.pending || this.saving()) return false;
    const day = today();
    if (day === this.date) return false;
    this.paidDate.set(day);
    if (!this.quickOpen() && !this.unpaid && (this.description || this.amount)) {
      this.notice.set('Cambió el día en Argentina. Revisá la fecha del gasto.');
    }
    return true;
  }
  description = ''; currency = 'ARS'; amount = '';
  readonly showAmount = showAmount;
  readonly normalizeAmount = normalizeAmount;
  private readonly auth = inject(AuthSession);
  private alive = true;
  private pending?: Payload;
  readonly similarExpense=signal<string|null>(null);
  similarPath(id:string){return `${this.itemPath(id)}/${id}/similar`;}
  toggleSimilar(id:string){if(!this.loading() && !this.saving())this.similarExpense.set(this.similarExpense()===id?null:id);}
  readonly receiptExpense=signal<string|null>(null);
  readonly lastSaved=signal<string|null>(null);
  receiptPath(id:string){return `${this.itemPath(id)}/${id}/receipts`;}
  openReceipts(id:string|null){
    this.receiptExpense.set(id);
    if (!id) return;
    const details = document.getElementById('expense-details-' + id);
    if (details instanceof HTMLDetailsElement) details.open = true;
    setTimeout(() => {
      if (this.alive) document.getElementById('receipts-' + id)?.scrollIntoView?.({ block: 'nearest' });
    });
  }
  @ViewChildren(Receipts) receiptPanels!: QueryList<Receipts>;
  editorOpen = true;
  toggleEntry(open: boolean): void {
    this.editorOpen = open;
    if (open) this.refreshAutomaticDate();
  }
  openEntry(): void {
    this.toggleEntry(true);
    setTimeout(() => {
      if (this.alive) document.getElementById('expense-description')?.focus();
    });
  }
  hasPendingWork(): boolean {
    return this.saving() || !!(this.quickAmount || this.editing || this.description || this.amount || this.category || this.additionalCategories.length ||
      this.note || this.incurredDate || this.dueDate || this.unpaid)
      || !!this.receiptPanels?.some(panel => panel.busy() || !!panel.selected());
  }
  editing: Payload | null = null;
  private editingQuote: string | null = null;
  repeatExpense(item: Expense): void {
    if (this.saving() || this.loading() || item.espacio_id !== this.space
        || (this.account.id && item.cuenta_id !== this.account.id)) return;
    if (this.hasPendingWork() && !window.confirm('¿Descartar el formulario actual y cargar este gasto como nuevo?')) return;

    this.clearSuggestion();
    this.pending = undefined;
    this.editorOpen = true;
    this.editing = null;
    this.createAccount = item.cuenta_id;
    this.resetAutomaticDate();
    this.description = item.descripcion;
    this.clearDetails();
    this.currency = item.moneda;
    this.amount = this.movementCurrency === item.moneda ? item.importe : '';
    this.category = this.selectableCategories.some(row => row.id === item.categoria) ? item.categoria ?? '' : '';
    // Las personas son etiquetas del espacio, no participantes de un pago.
    // Copiar las listas permite editarlas sin modificar el gasto original.
    this.selectedPeople = [...(item.personas ?? [])];
    const available = new Set(this.additionalCategoryOptions.map(option => option.id));
    const previousCategories = item.categorias_adicionales ?? [];
    this.additionalCategories = this.category ? previousCategories.filter(id => available.has(id)) : [];
    const omittedCategories = (!!item.categoria && !this.category) ||
      this.additionalCategories.length !== previousCategories.length;
    this.error.set('');
    const message = this.amount ? 'Revisá el importe y guardá para registrar el nuevo gasto.'
      : 'Ingresá el importe en la moneda de la cuenta antes de guardar.';
    const copiedLabels = this.selectedPeople.length || this.additionalCategories.length;
    this.notice.set(message + (copiedLabels
      ? ' Revisá también las personas y categorías adicionales copiadas.'
      : '') + (omittedCategories
      ? ' No se copiaron las categorías que ya no están disponibles o necesitan una categoría principal activa.'
      : ''));
  }

  edit(item: Expense): void {
    if (this.saving() || this.loading()) return;
    if ((this.editing || this.description || this.amount || this.additionalCategories.length || this.note || this.incurredDate || this.dueDate || this.unpaid) &&
        !window.confirm('¿Descartar el formulario actual y editar este gasto?')) return;
    this.clearSuggestion();
    this.clearDetails();
    this.editorOpen = true;
    this.similarExpense.set(null);
    this.editSourceAccount = item.cuenta_id;
    this.editAccount = item.cuenta_id;
    this.editingQuote = item.tasa_pago ? item.moneda : null;
    this.editing = {id:item.id,fecha:item.fecha,descripcion:item.descripcion,moneda:item.moneda,importe:item.importe,categoria:item.categoria ?? null, ...(item.categorias_adicionales?.length ? { categorias_adicionales: item.categorias_adicionales } : {})};
    this.additionalCategories = item.categorias_adicionales ?? [];
    this.selectedPeople = item.personas ?? [];
    if (item.personas?.length) this.editing.personas = item.personas;
    this.note = item.nota ?? '';
    this.incurredDate = item.fecha_devengamiento ?? '';
    this.dueDate = item.fecha_vencimiento ?? '';
    for (const key of expenseDetailFields) {
      if (item[key] != null) this.editing[key] = item[key];
    }
    this.category=item.categoria ?? ''; this.date=item.fecha; this.description=item.descripcion; this.currency=item.moneda; this.amount=item.importe;
    this.pending=undefined; this.error.set(''); this.notice.set('Editando el gasto seleccionado.');
    setTimeout(() => { if (this.alive) document.getElementById('expense-date')?.focus(); });
  }
  cancelEdit(): void {
    if (this.saving() || !window.confirm('¿Descartar los cambios de este gasto?')) return;
    this.clearSuggestion();
    this.editing=null; this.category=''; this.resetAutomaticDate(); this.description=''; this.amount=''; this.clearDetails(); this.error.set(''); this.notice.set('Edición cancelada.');
  }

  async confirmVoid(item: Expense): Promise<void> {
    if (this.saving() || this.loading() || this.editing || item.pago_cuota) return;
    if (window.confirm(`¿Anular el gasto «${item.descripcion}»? El saldo se actualizará y podrás consultarlo en Movimientos.`)) {
      await this.voidExpense(item.cuenta_id, item.id);
    }
  }

  readonly undoable = signal<{ account: string; id: string } | null>(null);
  private undoExpiry?: ReturnType<typeof setTimeout>;

  async undoSave(): Promise<void> {
    const target = this.undoable();
    if (!target || this.saving() || this.editing) return;
    await this.voidExpense(target.account, target.id);
  }

  private offerUndo(item: Expense): void {
    clearTimeout(this.undoExpiry);
    this.undoable.set({ account: item.cuenta_id, id: item.id });
    this.undoExpiry = setTimeout(() => this.undoable.set(null), 12_000);
  }

  private async voidExpense(accountId: string, expenseId: string): Promise<void> {
    this.saving.set(true);
    this.error.set('');
    this.notice.set('');
    let canceled = false;
    try {
      await this.auth.accountRequest('POST', `${this.accountPath(accountId)}/${expenseId}/void`);
      if (!this.alive) return;
      canceled = true;
      // A list requested before the cancellation may still include the expense.
      this.historyVersion++;
      this.loading.set(false);
      this.items.update(rows => rows.filter(row => row.id !== expenseId));
      this.recentPage.update(rows => rows.filter(row => row.id !== expenseId));
      if (this.undoable()?.id === expenseId) {
        clearTimeout(this.undoExpiry);
        this.undoable.set(null);
      }
      if (this.lastSaved() === expenseId) this.lastSaved.set(null);
      if (this.receiptExpense() === expenseId) this.receiptExpense.set(null);
      this.notice.set('Gasto anulado.');
    } catch (error) {
      if (error instanceof AnomalyCancelled) return;
      if (this.alive) this.error.set(error instanceof HttpErrorResponse && error.status === 409
        ? 'Este gasto corresponde a un pago de cuota.'
        : 'No pudimos confirmar la anulación. Volvé a intentar.');
    } finally {
      if (this.alive) this.saving.set(false);
    }
    if (canceled && this.alive) {
      await this.load();
      if (this.reportOpen) void this.loadCategoryReport();
    }
  }
  constructor() {
    try { this.reportAmountsHidden.set(localStorage.getItem('gastos.totals.hidden') === 'true'); } catch {}
    window.addEventListener('gastos-privacy', this.reportPrivacyListener);
    const reportClock = watchLocalMonth(() => {
      if (this.reportOpen && !this.reportMonth) void this.loadCategoryReport();
    });
    const dateClock = watchInstallmentDay(() => {
      if (this.saving()) return false;
      this.refreshAutomaticDate();
      return true;
    });
    inject(DestroyRef).onDestroy(() => {
      reportClock.stop();
      dateClock.stop();
      this.alive = false;
      clearTimeout(this.undoExpiry);
      window.removeEventListener('gastos-privacy', this.reportPrivacyListener);
    });
  }
  ngOnInit() { void this.load(); }
  private accountPath(id:string) { return `/api/spaces/${encodeURIComponent(this.space)}/accounts/${encodeURIComponent(id)}/expenses`; }
  private get path() { return this.account.id ? this.accountPath(this.account.id) : `/api/spaces/${encodeURIComponent(this.space)}/expenses`; }
  private get writePath() { return this.accountPath(this.editing ? this.editSourceAccount : this.account.id || this.createAccount); }
  private itemPath(id:string) { return this.accountPath(this.items().find(row=>row.id===id)?.cuenta_id ?? (this.lastSaved()===id ? this.savedAccount : this.account.id)); }
  accountName(id:string) { return this.accounts.find(row=>row.id===id)?.nombre ?? this.recentPage().find(row => row.cuenta_id === id)?.cuenta_nombre ?? this.items().find(row=>row.cuenta_id===id)?.cuenta_nombre ?? (this.account.id===id ? this.account.nombre : 'Cuenta'); }
  repeatedAccountOption(): { id: string; nombre: string } | undefined {
    if (!this.createAccount || this.accounts.some(row => row.id === this.createAccount)) return;
    const item = this.recentPage().find(row => row.cuenta_id === this.createAccount);
    return item && { id: item.cuenta_id, nombre: item.cuenta_nombre ?? this.accountName(item.cuenta_id) };
  }
  get editAccountOptions(): readonly AccountOption[] {
    const currency = this.editing?.moneda;
    return this.accounts.filter(account => account.id === this.editSourceAccount || !account.moneda ||
      account.moneda === currency || (account.tipo === 'efectivo' && account.moneda !== 'EUR' &&
        (currency === 'ARS' || currency === 'USD')));
  }

  changeCreateAccount() { this.clearSuggestion(); this.pending=undefined; }

  async load(more = false): Promise<void> {
    if (this.loading() || this.saving()) return;
    const offset = more ? this.next() : 0;
    if (offset === null) return;
    if (!more) {
      this.similarExpense.set(null);
      this.filteredTotals.set(null);
    }
    if(!more){this.summaryRevision.update(n=>n+1); this.summaryChanged.emit();}
    const version = ++this.historyVersion;
    this.loading.set(true); this.error.set('');
    try {
      const page = await this.auth.accountRequest<{items: Expense[]; next_offset: number|null; totales?: FilterTotal[]}>('GET', `${this.path}?offset=${offset}&${this.appliedFilters()}&orden=${this.expenseOrder()}`);
      if (!this.alive || version !== this.historyVersion) return;
      if (!more) this.filteredTotals.set(page.totales ?? null);
      if (!more && !this.hasActiveFilters() && this.expenseOrder() === 'carga' && this.expenseKind() === 'gasto') {
        this.recentPage.set(page.items);
      }
      const rows = more ? [...this.items(), ...page.items] : page.items;
      this.items.set([...new Map(rows.map(row => [row.id, row])).values()]);
      this.next.set(page.next_offset);
    } catch { if (this.alive && version === this.historyVersion && !this.saving()) this.error.set('No pudimos cargar los gastos. Volvé a intentar.'); }
    finally { if (this.alive && version === this.historyVersion) this.loading.set(false); }
  }
  async save(): Promise<void> {
    if (this.saving() || this.loading()) return;
    if (!(this.editing ? this.editAccount : this.account.id || this.createAccount)) { this.error.set('Elegí la cuenta del gasto.'); return; }
    const amount = normalizeAmount(this.amount), description = this.description.trim();
    this.error.set(''); this.notice.set('');
    if (!amount) { this.error.set('Ingresá un importe mayor que cero y con hasta dos decimales.'); return; }
    if (!description || [...description].length > 160 || !['ARS','USD','EUR'].includes(this.movementCurrency)) return;
    const note = this.note.trim() || null;
    if (note && [...note].length > 500) { this.error.set('La nota admite hasta 500 caracteres.'); return; }
    if (this.additionalCategories.length && !this.category) {
      this.error.set('Elegí la categoría principal del gasto.');
      return;
    }
    const categories = this.additionalCategories.length
      ? { categorias_adicionales: this.additionalCategories } : {};
    const people = this.selectedPeople.length ? { personas: this.selectedPeople } : {};
    const details = { nota: note, fecha_devengamiento: this.incurredDate || null, fecha_vencimiento: this.dueDate || null };
    if (this.unpaid && !this.editing) {
      if (!this.dueDate) {
        this.error.set('Ingresá el vencimiento del gasto pendiente.');
        return;
      }
      await this.savePending({ descripcion: description, moneda: this.movementCurrency, importe: amount,
        categoria: this.category || null, ...categories, ...people, ...details });
      return;
    }
    // Si el reloj todavía no actualizó el formulario, mostrar el nuevo día
    // antes de enviar el gasto permite confirmar una fecha distinta.
    if (this.refreshAutomaticDate()) {
      this.notice.set('Cambió el día en Argentina. Revisá la fecha y volvé a guardar.');
      return;
    }
    if (!this.date) return;
    const values: Omit<Payload, 'id'> = {fecha: this.date, descripcion: description, moneda: this.movementCurrency, importe: amount, categoria: this.category || null, ...categories, ...people};
    const original = this.editing ? { ...this.editing } : null;
    if (original) {
      if (original.personas?.length || this.selectedPeople.length) {
        original.personas ??= [];
        values.personas = this.selectedPeople;
      }
      const previous = original.categorias_adicionales ?? [];
      if (previous.length || this.additionalCategories.length) {
        original.categorias_adicionales = previous;
        values.categorias_adicionales = this.additionalCategories;
      }
    }
    for (const key of expenseDetailFields) {
      if (original) {
        if ((original[key] ?? null) !== details[key]) {
          original[key] ??= null;
          values[key] = details[key];
        }
      } else if (details[key] || this.pending?.[key]) {
        values[key] = details[key];
      }
    }
    if (this.pending?.personas && !values.personas) values.personas = this.selectedPeople;
    if (this.pending?.categorias_adicionales && !values.categorias_adicionales) {
      values.categorias_adicionales = this.additionalCategories;
    }
    if (!this.pending || Object.entries(values).some(([key,value]) => this.pending![key as keyof Payload] !== value)) this.pending = { id: crypto.randomUUID(), ...values };
    await this.savePaid(this.writePath, this.pending, original);
  }

  private async savePaid(path: string, payload: Payload, original: Payload | null, quick = false,
    onSaved?: (id: string) => void): Promise<void> {
    this.clearSuggestion();
    this.saving.set(true);
    let saved = false;
    let refreshHistory = false;
    try {
      const editing = this.editing;
      const moving = !!original && this.editSourceAccount !== this.editAccount;
      const row = original
        ? await this.auth.accountRequest<Expense>('PATCH', `${path}/${original.id}`, {
          original,
          nuevo: { ...payload, id: original.id },
          ...(moving ? { cuenta_destino_id: this.editAccount } : {}),
        })
        : await confirmAnomaly(confirmation => this.auth.accountRequest<Expense>('POST', path, { ...payload, ...confirmation }));
      if (!this.alive) return;
      if (quick && this.loading()) {
        this.historyVersion++;
        this.loading.set(false);
        refreshHistory = true;
      }
      const update = (items: Expense[]) => editing
        ? moving && this.account.id && row.cuenta_id !== this.account.id
          ? items.filter(item => item.id !== row.id)
          : items.map(item => item.id === row.id ? row : item)
        : [row, ...items.filter(item => item.id !== row.id)];
      const matchesAccount = !this.account.id || row.cuenta_id === this.account.id;
      if ((!quick || matchesAccount) && this.expenseKind() !== 'deuda' && !this.hasActiveFilters()) this.items.update(items => {
        const rows = update(items);
        return this.expenseOrder() === 'fecha'
          ? rows.sort((a, b) => b.fecha.localeCompare(a.fecha) || b.id.localeCompare(a.id))
          : rows;
      });
      if (!quick || matchesAccount) this.recentPage.update(update);
      if (quick) {
        this.pendingQuick = undefined;
        this.quickAmount = '';
        this.quickPeople = [];
        this.quickOpen.set(false);
      } else {
        this.pending = undefined; this.description = ''; this.amount = '';
        this.clearDetails();
        this.editing = null; this.category = ''; this.resetAutomaticDate();
      }
      this.notice.set(moving ? 'Gasto movido a ' + this.accountName(row.cuenta_id) + '.' : editing ? 'Cambios guardados.' : 'Gasto guardado.');
      saved = true;
      refreshHistory ||= moving;
      this.similarExpense.set(null);
      this.lastSaved.set(row.id); this.savedAccount=row.cuenta_id;
      if (!editing) this.offerUndo(row);
      this.summaryRevision.update(n=>n+1); this.summaryChanged.emit();
      if(this.hasActiveFilters() || this.expenseKind() === 'deuda'){this.notice.set('Guardado. La lista respeta los filtros; el gasto puede quedar fuera de los resultados.');}
      if (onSaved) onSaved(row.id);
      else if (quick) this.quickSaved.emit();
    } catch (error) {
      if (error instanceof AnomalyCancelled) return;
      if (this.alive) this.error.set(error instanceof HttpErrorResponse && error.status === 409 && this.editing
        ? 'El gasto cambió en otra sesión, la cuenta está archivada o el movimiento es un pago de cuota. Revisá la cuenta o actualizá la lista antes de reintentar.'
        : error instanceof HttpErrorResponse && error.status === 403
        ? 'No tenés permiso para registrar gastos en este espacio.'
        : error instanceof HttpErrorResponse && error.status === 422
        ? 'Revisá la moneda de la cuenta y los datos del gasto.'
        : 'No pudimos confirmar el guardado. Reintentá sin cambiar los datos para evitar duplicar esta solicitud.');
    } finally { if (this.alive) this.saving.set(false); }
    if (saved && this.alive && this.reportOpen) void this.loadCategoryReport();
    if(saved && this.alive && this.hasActiveFilters()) {
      this.items.set([]); this.next.set(null); await this.load();
    } else if (this.alive && (refreshHistory || (saved && this.filteredTotals() !== null))) {
      await this.load();
    }
  }

  private async savePending(values: Omit<PendingPayload, 'id'>): Promise<void> {
    const path = this.writePath + '/pending';
    const previous = this.pendingExpense;
    if (previous?.body.personas && !values.personas) values.personas = this.selectedPeople;
    if (previous?.body.categorias_adicionales && !values.categorias_adicionales) {
      values.categorias_adicionales = this.additionalCategories;
    }
    if (previous?.path !== path || Object.entries(values).some(([key, value]) => previous.body[key as keyof PendingPayload] !== value)) {
      this.pendingExpense = { path, body: { id: crypto.randomUUID(), ...values } };
    }
    this.clearSuggestion();
    this.saving.set(true);
    try {
      const payload = this.pendingExpense!.body;
      await confirmAnomaly(confirmation => this.auth.accountRequest('POST', path, { ...payload, ...confirmation }));
      if (!this.alive) return;
      this.description = ''; this.amount = ''; this.category = ''; this.resetAutomaticDate();
      this.clearDetails();
      this.notice.set('Gasto pendiente guardado. Podés pagarlo desde Hoy.');
      this.summaryChanged.emit();
    } catch (error) {
      if (error instanceof AnomalyCancelled) return;
      if (this.alive) this.error.set(error instanceof HttpErrorResponse && error.status === 409
        ? 'La cuenta está archivada o el gasto cambió. Revisá la cuenta antes de reintentar.'
        : error instanceof HttpErrorResponse && error.status === 422
        ? 'Revisá la moneda de la cuenta y los datos del gasto pendiente.'
        : 'No pudimos confirmar el gasto pendiente. Reintentá con los mismos datos para evitar duplicados.');
    } finally {
      if (this.alive) this.saving.set(false);
    }
  }
}
