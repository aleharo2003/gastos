import { CategoryCatalog } from './category-catalog';
import { AccountBalanceAdjustment } from './account-balance-adjustment';
import { CategorySettings } from './category-settings';
import { SpaceExport } from './space-export';
import { ExpenseImport } from './expense-import';
import { ExpenseTrend, type TrendFilters } from './expense-trend';
import { TodayCategoryReport } from './today-category-report';
import { Movements } from './movements';
import { DueOverview } from './due-overview';
import { Commitments, type InstallmentReminder } from './commitments';
import { SavingsGoals, type GoalTransfer } from './savings-goals';
import { Transfers } from './transfers';
import { ExpensePeople } from './expense-people';
import { Incomes } from './incomes';
import { SavingsSummary } from './savings-summary';
import { ReminderPreferences } from './reminder-preferences';
import { BudgetAlerts } from './budget-alerts';
import { Planning } from './planning';
import { QuickEntry, type EntryDraft, type EntryKind } from './quick-entry';
import { Expenses, normalizeAmount, showAmount } from './expenses';
import { formatUsdRate, money, rateUnits, reference } from './money-reference';
import { ChangeDetectorRef, Component, computed, DestroyRef, effect, inject, Input, OnInit, signal, ViewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MoneyInput } from './money-input';
import { HttpErrorResponse } from '@angular/common/http';
import { DOCUMENT } from '@angular/common';
import { UsdHolding } from './usd-holding';
import { UsdSales } from './usd-sales';
import { watchInstallmentDay } from './installment-date';
import { UsdReference } from './usd-reference';
import { UsdReferenceEditor } from './usd-reference-editor';
import { AuthSession } from './auth-session';
import { Theme } from './theme';

const accountTypes = {
  efectivo: 'Efectivo', banco: 'Cuenta bancaria', billetera: 'Billetera virtual',
  tarjeta_credito: 'Tarjeta de crédito', inversion: 'Inversión',
} as const;
type AccountProfile = {
  tipo: keyof typeof accountTypes; moneda: 'ARS' | 'USD' | 'EUR'; saldo_inicial: string;
  dia_cierre?: number; dia_vencimiento?: number; fecha_vencimiento?: string; tasa_anual?: string;
};
type Account = { id: string; espacio_id: string; nombre: string } & Partial<AccountProfile>;
type NewAccount = { id: string; nombre: string } & AccountProfile;
type Page = { items: Account[]; next_offset: number | null };
type BalanceAmount = { moneda: string; saldo: string; ajustes?: string };
type AccountBalance = { totales: BalanceAmount[] };
type AccountBalances = AccountBalance & { saldos_por_cuenta: (BalanceAmount & { cuenta_id: string })[] };

@Component({
  selector: 'app-accounts', imports: [FormsModule, MoneyInput, AccountBalanceAdjustment, CategorySettings, SpaceExport, ExpenseImport, ExpensePeople, TodayCategoryReport, ExpenseTrend, Movements, Expenses, QuickEntry, Planning, Incomes, Transfers, SavingsGoals, SavingsSummary, Commitments, DueOverview, ReminderPreferences, BudgetAlerts, UsdSales, UsdHolding, UsdReferenceEditor],
  providers: [UsdReference],
  templateUrl: './accounts.html', styleUrls: ['./accounts.css', './account-overview.css'],
})
export class Accounts implements OnInit {
  @Input({ required: true }) space = '';
  readonly installmentReminder = signal<InstallmentReminder | null>(null);
  private readonly document = inject(DOCUMENT);
  readonly theme = inject(Theme);
  readonly settingsSection = signal<'categories' | 'people' | 'appearance' | 'notifications' | 'data'>('categories');

  goToOpeningBalance(): void {
    this.tab.set('accounts');
    const allAccounts = this.items();
    if (allAccounts.length === 1 && this.next() === null && !this.amountsHidden()) {
      this.adjustmentAccount.set(allAccounts[0].id);
    }
  }
  readonly guideDismissed = signal(false);
  readonly guideStarted = signal(false);
  readonly zeroOpeningBalance = signal(false);
  readonly firstExpense = signal<boolean | null>(null);
  private guideRequest = 0;
  readonly hasOpeningBalance = computed(() => this.zeroOpeningBalance() ||
    this.items().some(account => !!Number(account.saldo_inicial)) ||
    !!this.balances()?.saldos_por_cuenta.some(row => !!Number(row.ajustes)));
  private get guideKey() { return `piggo-primeros-pasos-${this.space}`; }

  dismissGuide(): void {
    this.guideDismissed.set(true);
    try { localStorage.setItem(this.guideKey + '-oculta', 'true'); } catch {}
  }

  restoreGuide(): void {
    this.guideStarted.set(true);
    this.guideDismissed.set(false);
    try {
      localStorage.removeItem(this.guideKey + '-oculta');
      localStorage.setItem(this.guideKey + '-iniciada', 'true');
    } catch {}
    this.tab.set('today');
  }

  confirmZeroOpeningBalance(): void {
    this.zeroOpeningBalance.set(true);
    try { localStorage.setItem(this.guideKey + '-saldo-cero', 'true'); } catch {}
  }

  private async checkFirstExpense(): Promise<void> {
    const request = ++this.guideRequest;
    try {
      const result = await this.auth.accountRequest<{ items: unknown[] }>(
        'GET', `/api/spaces/${encodeURIComponent(this.space)}/expenses?tipo=gasto`,
      );
      if (this.alive && request === this.guideRequest && Array.isArray(result?.items)) {
        const hasExpense = result.items.length > 0;
        this.firstExpense.set(hasExpense);
        if (!hasExpense && !this.guideStarted()) {
          this.guideStarted.set(true);
          try { localStorage.setItem(this.guideKey + '-iniciada', 'true'); } catch {}
        }
      }
    } catch { /* Existing history remains available from Gastos. */ }
  }

  showTodayDetail(id: string): void {
    const detail = this.document.getElementById(id);
    detail?.focus({ preventScroll: true });
    detail?.scrollIntoView?.({ block: 'nearest' });
  }
  private readonly changeDetector = inject(ChangeDetectorRef);
  readonly items = signal<Account[]>([]);
  readonly movementAccount = signal<Account | null>(null);
  readonly movementReport = signal<{ desde: string; hasta: string; categoria: string; moneda: string } | null>(null);

  openCategoryHistory(report: { desde: string; hasta: string; categoria: string; moneda: string }): void {
    this.movementAccount.set(null);
    this.movementReport.set(report);
    this.tab.set('movements');
  }

  openAccountHistory(account: Account | null = null): void {
    this.movementReport.set(null);
    this.movementAccount.set(account);
    this.tab.set('movements');
  }

  readonly selected = signal<Account[]>([{id:'',espacio_id:'',nombre:'Todas las cuentas'}]);
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly createError = signal('');
  private readonly createOpen = signal<boolean | null>(null);
  readonly accountFormOpen = computed(() => this.createOpen() ?? (this.tab() !== 'accounts' && !this.items().length));
  readonly formatAccountRate = formatUsdRate;

  toggleCreateAccount(open: boolean): void {
    if (this.saving()) return;
    this.createOpen.set(open);
    if (!open) this.createError.set('');
    this.focusAccountControl(open ? 'account-name' : 'new-account-action');
  }

  private focusAccountControl(id: string): void {
    this.changeDetector.detectChanges();
    this.document.getElementById(id)?.focus();
  }
  readonly notice = signal('');
  readonly next = signal<number | null>(null);
  readonly tab = signal<'today' | 'expenses' | 'incomes' | 'movements' | 'accounts' | 'plan' | 'savings' | 'debts' | 'usd' | 'statistics' | 'settings'>(
    this.smallScreen() ? 'expenses' : 'today',
  );
  readonly entryOpen = signal(false);

  private smallScreen(): boolean {
    return !!this.document.defaultView?.matchMedia?.('(max-width: 767px)').matches;
  }

  private openEntry(): void {
    // The long form stays folded behind the new screen, so its shortcut remains in view after closing it.
    this.expenses?.foldEntry();
    this.quickNotice.set(false);
    this.entryOpen.set(true);
  }

  closeEntry(): void {
    this.entryOpen.set(false);
    setTimeout(() => {
      if (this.alive) this.document.getElementById('quick-expense-action')?.focus();
    });
  }

  entryRecorded(kind: EntryKind): void {
    if (kind !== 'gasto') this.planRevision.update(this.incrementPlan);
    if (kind === 'ingreso') void this.incomes?.load();
    if (kind === 'transferencia') void this.transfers?.load();
    if (['accounts', 'today', 'incomes'].includes(this.tab())) void this.refreshDisplayedBalances();
  }

  continueInForm(draft: EntryDraft): void {
    this.entryOpen.set(false);
    if (draft.kind === 'gasto') {
      this.tab.set('expenses');
      this.expenses?.continueEntry(draft);
    } else if (draft.kind === 'ingreso') {
      this.incomes?.continueEntry(draft);
      this.openIncome();
    } else {
      this.tab.set('savings');
      this.transfers?.continueEntry(draft);
    }
  }
  readonly sectionMenuOpen = signal(false);
  readonly toggleMenu = (open: boolean) => !open;

  closeSectionMenu(trigger: HTMLButtonElement): void {
    if (!this.sectionMenuOpen()) return;
    this.sectionMenuOpen.set(false);
    trigger.focus();
  }

  readonly showInactive = signal(false);
  readonly inactiveAccounts = signal<Account[]>([]);
  readonly inactiveOffset = signal<number | null>(0);
  readonly inactiveLoading = signal(false);
  readonly inactiveRetry = signal<boolean | null>(null);
  readonly changingState = signal<string | null>(null);
  readonly expandedBalance = signal<string | null>(null);
  readonly balance = signal<AccountBalance | null>(null);
  readonly balanceError = signal(false);
  readonly amountsHidden = signal(false);
  readonly statisticsFilters = signal<TrendFilters | null>(null);
  readonly balances = signal<AccountBalances | null>(null);
  readonly todayBalanceTotals = computed(() => (this.balances()?.totales ?? [])
    .filter(row => row.moneda === 'ARS' || row.moneda === 'USD' || row.saldo !== '0.00'));
  readonly todayBalanceAccounts = computed(() => {
    const active = this.items();
    const activeIds = new Set(active.map(account => account.id));
    return [
      ...active.map(account => ({ account, inactive: false })),
      ...this.inactiveAccounts().filter(account => !activeIds.has(account.id))
        .map(account => ({ account, inactive: true })),
    ];
  });
  private readonly balancesByAccount = computed(() => {
    const balances = new Map<string, BalanceAmount[]>();
    for (const row of this.balances()?.saldos_por_cuenta ?? []) {
      const entries = balances.get(row.cuenta_id);
      if (entries) entries.push(row);
      else balances.set(row.cuenta_id, [row]);
    }
    return balances;
  });

  visibleAccountBalances(account: Account): BalanceAmount[] {
    return (this.balancesByAccount().get(account.id) ?? []).filter(
      row => !account.moneda || row.moneda === account.moneda || row.saldo !== '0.00',
    );
  }
  readonly balancesError = signal(false);
  readonly incomeAccountBalances = computed(() => {
    const labels = new Map<string, string>();
    if (this.tab() !== 'incomes') return labels;
    for (const account of this.items()) {
      const rows = this.visibleAccountBalances(account);
      const text = this.amountsHidden() ? 'Saldo oculto'
        : this.balancesError() ? 'Saldo no disponible'
        : !this.balances() ? 'Cargando saldo…'
        : rows.length ? rows.map(row => `${row.moneda} ${showAmount(row.saldo)}`).join(' / ')
        : 'Saldo no disponible';
      labels.set(account.id, text);
    }
    return labels;
  });
  readonly balanceCurrency = signal<'ARS' | 'USD'>('ARS');
  readonly referenceRate = signal('');
  readonly referenceDate = signal('');
  readonly consolidatedBalance = computed(() => {
    const balances = this.balances();
    if (!balances) return null;
    const currency = this.balanceCurrency();
    const rate = rateUnits(this.referenceRate());
    const positive = balances.totales.filter(row => !row.saldo.startsWith('-'))
      .map(row => ({ moneda: row.moneda, mes: row.saldo }));
    const negative = balances.totales.filter(row => row.saldo.startsWith('-'))
      .map(row => ({ moneda: row.moneda, mes: row.saldo.slice(1) }));
    const credit = reference(positive, 'mes', currency, rate);
    const debit = reference(negative, 'mes', currency, rate);
    if (credit === null || debit === null) return { value: null, estimated: false };
    return { value: credit - debit, estimated: [...positive, ...negative].some(row =>
      row.moneda !== currency && row.mes !== '0.00') };
  });

  @ViewChild(Commitments) commitments?: Commitments;
  @ViewChild(Expenses) expenses?: Expenses;
  private entryOffered = false;
  private quickReturnTab?: ReturnType<typeof this.tab>;
  readonly quickNotice = signal(false);

  openQuickExpense(): void {
    if (!this.expenses || this.expenses.editing || this.expenses.saving()) return;
    if (this.smallScreen()) { this.openEntry(); return; }
    if (this.tab() !== 'expenses' || !this.expenses.quickOpen()) this.quickReturnTab = this.tab();
    this.quickNotice.set(false);
    this.tab.set('expenses');
    this.expenses.openQuickEntry();
    this.changeDetector.detectChanges();
    this.document.getElementById('quick-expense-amount')?.focus();
  }

  finishQuickExpense(saved = true): void {
    const previous = this.quickReturnTab;
    this.quickReturnTab = undefined;
    if (previous && previous !== 'expenses') {
      this.tab.set(previous);
      this.quickNotice.set(saved);
    }
    setTimeout(() => {
      if (this.alive) this.document.getElementById('quick-expense-action')?.focus();
    });
  }

  async undoQuickExpense(): Promise<void> {
    await this.expenses?.undoSave();
    if (this.expenses?.error()) this.tab.set('expenses');
    else if (this.tab() === 'accounts' || this.tab() === 'today') void this.refreshDisplayedBalances();
  }
  @ViewChild(Incomes) incomes?: Incomes;
  openIncome(): void {
    this.tab.set('incomes');
    this.incomes?.openEntry();
  }
  incomeSaved(): void {
    this.planRevision.update(this.incrementPlan);
    if (this.tab() === 'incomes') void this.loadBalances();
  }
  @ViewChild(Transfers) transfers?: Transfers;
  async fundGoal(goal: GoalTransfer): Promise<void> {
    if (!this.items().some(row => row.id === goal.cuenta_id)) {
      try {
        const account = await this.auth.accountRequest<Account & { activa: boolean }>(
          'GET', `${this.path}/${encodeURIComponent(goal.cuenta_id)}`,
        );
        if (!this.alive) return;
        if (!account.activa) {
          this.transfers?.error.set('La cuenta de la meta está inactiva. Reactivala desde Cuentas para hacer un aporte.');
          return;
        }
        this.items.update(rows => rows.some(row => row.id === account.id) ? rows : [...rows, account]);
      } catch {
        if (this.alive) this.transfers?.error.set('No pudimos consultar la cuenta de la meta.');
        return;
      }
    }
    this.transfers?.prepareGoal(goal);
  }
  choose(id: string, destination: 'expenses' | 'incomes' = 'expenses'): void {
    const account = id === '' ? {id:'',espacio_id:this.space,nombre:'Todas las cuentas'} : this.items().find(row => row.id === id);
    if (!account) return;
    if (this.selected()[0]?.id !== id) {
      if (this.expenses?.hasPendingWork() || this.incomes?.hasPendingWork()) {
        this.error.set('Terminá o limpiá el formulario de ingresos, gastos y comprobantes antes de cambiar de cuenta.');
        return;
      }
      this.selected.set([account]);
    }
    this.error.set(''); this.tab.set(destination);
  }
  selectAccount(event: Event): void {
    const select = event.target as HTMLSelectElement;
    this.choose(select.value, this.tab() === 'incomes' ? 'incomes' : 'expenses');
    select.value = this.selected()[0]?.id ?? '';
  }
  reviewEstimatedAmounts(): void {
    this.tab.set('debts');
    this.commitments?.reviewDrafts();
  }

  duePaymentSaved(): void {
    this.planRevision.update(this.incrementPlan);
    void this.expenses?.load();
    void this.commitments?.refreshPayments();
    if (this.tab() === 'today') void this.loadBalances();
  }
  readonly draftCount=signal(0);
  readonly planRevision=signal(0);
  readonly incrementPlan=(value:number)=>value+1;
  readonly accountTypes = accountTypes;
  readonly accountTypeOptions = Object.entries(accountTypes);
  name = '';
  accountType: AccountProfile['tipo'] = 'efectivo';
  accountCurrency: AccountProfile['moneda'] = 'ARS';
  openingBalance = '';
  statementDay: number | null = null;
  cardDueDay: number | null = null;
  investmentDue = '';
  annualRate = '';
  readonly editingAccount = signal<Account | null>(null);
  readonly adjustmentAccount = signal<string | null>(null);
  readonly renameError = signal('');
  readonly renaming = signal(false);
  editedName = '';
  private readonly auth = inject(AuthSession);
  private readonly usdReference = inject(UsdReference);
  readonly displayedQuote = computed(() => {
    const sale = this.usdReference.lastSale();
    const fromSale = !!sale && sale.space === this.space;
    const rate = fromSale ? sale.rate : this.referenceRate();
    const date = fromSale ? sale.date : this.referenceDate();
    return { rate, date, fromSale, formatted: formatUsdRate(rate) };
  });

  exchangeHistoryChanged(): void {
    this.planRevision.update(this.incrementPlan);
    this.refreshReference();
    void this.refreshDisplayedBalances();
  }

  private refreshReference(): void {
    void this.usdReference.refresh(this.space).catch(() => {});
  }
  private alive = true;
  private pending?: NewAccount;
  private balanceRequest = 0;
  private balancesRequest = 0;
  private readonly rateListener = (event: Event) => {
    const detail = (event as CustomEvent).detail;
    if (detail?.space === this.space && typeof detail.rate === 'string') {
      this.referenceRate.set(detail.rate);
      this.referenceDate.set(typeof detail.date === 'string' ? detail.date : '');
    }
  };
  private readonly privacyListener = (event: Event) => {
    this.amountsHidden.set((event as CustomEvent).detail === true);
  };

  constructor() {
    try { this.amountsHidden.set(localStorage.getItem('gastos.totals.hidden') === 'true'); } catch {}
    const dayWatch = watchInstallmentDay(() => {
      this.refreshReference();
      if (this.tab() === 'today') void this.loadBalances();
      return true;
    });
    window.addEventListener('gastos-privacy', this.privacyListener);
    window.addEventListener('gastos-reference', this.rateListener);
    effect(() => {
      const tab = this.tab();
      if (tab === 'accounts' || tab === 'incomes' || tab === 'today') void this.loadBalances();
    });
    effect(() => {
      if (this.tab() !== 'accounts') this.closeBalance();
    });
    effect(() => {
      if (this.tab() !== 'today' || this.guideDismissed() || this.firstExpense() === true || !this.items().length) return;
      this.planRevision();
      void this.checkFirstExpense();
    });
    inject(DestroyRef).onDestroy(() => {
      dayWatch.stop();
      this.alive = false;
      window.removeEventListener('gastos-privacy', this.privacyListener);
      window.removeEventListener('gastos-reference', this.rateListener);
    });
  }

  toggleBalance(id: string): void {
    if (this.expandedBalance() === id) {
      this.closeBalance();
      return;
    }
    this.expandedBalance.set(id);
    void this.loadBalance(id);
  }

  async loadBalance(id: string): Promise<void> {
    const request = ++this.balanceRequest;
    this.balance.set(null);
    this.balanceError.set(false);
    try {
      const result = await this.auth.accountRequest<AccountBalance>(
        'GET', `/api/spaces/${encodeURIComponent(this.space)}/account-balance?account=${encodeURIComponent(id)}`,
      );
      if (!Array.isArray(result?.totales)) throw new Error('Saldo inválido');
      if (this.alive && request === this.balanceRequest) this.balance.set(result);
    } catch {
      if (this.alive && request === this.balanceRequest) this.balanceError.set(true);
    }
  }

  async refreshDisplayedBalances(): Promise<void> {
    const account = this.expandedBalance();
    await Promise.all([this.loadBalances(), account ? this.loadBalance(account) : Promise.resolve()]);
  }

  async loadBalances(): Promise<void> {
    const request = ++this.balancesRequest;
    this.balances.set(null);
    this.balancesError.set(false);
    try {
      const result = await this.auth.accountRequest<AccountBalances>(
        'GET', `/api/spaces/${encodeURIComponent(this.space)}/account-balance?por_cuenta=true${this.tab() === 'today' ? '&al_dia=true' : ''}`,
      );
      if (!Array.isArray(result?.totales) || !Array.isArray(result.saldos_por_cuenta)) throw new Error('Saldos inválidos');
      if (this.alive && request === this.balancesRequest) this.balances.set(result);
    } catch {
      if (this.alive && request === this.balancesRequest) this.balancesError.set(true);
    }
  }

  formattedConsolidatedBalance(value: bigint): string {
    return value < 0n ? '−' + money(-value) : money(value);
  }

  private closeBalance(): void {
    this.balanceRequest++;
    this.expandedBalance.set(null);
    this.balance.set(null);
    this.balanceError.set(false);
  }

  hasUsdBalance(result: AccountBalance): boolean {
    return result.totales.some(total => total.moneda === 'USD' && Number(total.saldo) > 0);
  }

  balanceAmount(value: string): string {
    return this.amountsHidden() ? '••••' : showAmount(value);
  }
  private readonly categoryCatalog = inject(CategoryCatalog);

  ngOnInit(): void {
    try {
      this.guideDismissed.set(localStorage.getItem(this.guideKey + '-oculta') === 'true');
      this.guideStarted.set(localStorage.getItem(this.guideKey + '-iniciada') === 'true');
      this.zeroOpeningBalance.set(localStorage.getItem(this.guideKey + '-saldo-cero') === 'true');
    } catch {}
    const query = new URLSearchParams(this.document.location?.search ?? '');
    const month = query.get('mes');
    const action = query.get('aviso');
    const quota = query.get('cuota');
    if (query.get('espacio') === this.space && month && /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/.test(month)) {
      if (action === 'pago' && quota && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(quota)) {
        this.installmentReminder.set({ month, action, quota });
      } else if (action === 'importe' || action === 'ajuste') {
        this.installmentReminder.set({ month, action });
      }
      if (this.installmentReminder()) this.tab.set('debts');
    }
    if (query.get('vista') === 'hoy') this.tab.set('today');
    this.categoryCatalog.ensure(this.space);
    const reference = this.usdReference.current(this.space);
    this.referenceRate.set(reference?.rate ?? '');
    this.referenceDate.set(reference?.date ?? '');
    this.refreshReference();
    void this.load();
  }
  private get path() { return `/api/spaces/${encodeURIComponent(this.space)}/accounts`; }

  async load(more = false): Promise<void> {
    if (this.loading() || this.saving()) return;
    const offset = more ? this.next() : 0;
    if (offset === null) return;
    this.loading.set(true); this.error.set('');
    try {
      const page = await this.auth.accountRequest<Page>('GET', `${this.path}?offset=${offset}`);
      if (!this.alive) return;
      const rows = more ? [...this.items(), ...page.items] : page.items;
      this.items.set([...new Map(rows.map(row => [row.id, row])).values()]);
      this.next.set(page.next_offset);
      const expanded = this.expandedBalance();
      if (!more && !this.entryOffered) {
        this.entryOffered = true;
        if (rows.length && this.tab() === 'expenses' && this.smallScreen()) this.openEntry();
      }
      if (!more && expanded) {
        if (rows.some(account => account.id === expanded)) void this.loadBalance(expanded);
        else this.closeBalance();
      }
    } catch {
      if (this.alive) this.error.set('No pudimos cargar tus cuentas. Volvé a intentar.');
    } finally { if (this.alive) this.loading.set(false); }
  }

  toggleInactive(): void {
    this.showInactive.update(show => !show);
    if (this.showInactive()) void this.loadInactive();
  }

  async loadInactive(more = false): Promise<void> {
    const offset = more ? this.inactiveOffset() : 0;
    if (offset === null || this.inactiveLoading()) return;
    this.inactiveLoading.set(true);
    this.inactiveRetry.set(null);
    try {
      const page = await this.auth.accountRequest<Page>('GET', `${this.path}?offset=${offset}&inactivas=true`);
      if (!this.alive) return;
      this.inactiveAccounts.update(rows => [...new Map((more ? [...rows, ...page.items] : page.items).map(row => [row.id, row])).values()]);
      this.inactiveOffset.set(page.next_offset);
    } catch {
      if (this.alive) this.inactiveRetry.set(more);
    } finally {
      if (this.alive) this.inactiveLoading.set(false);
    }
  }

  async setAccountActive(account: Account, active: boolean): Promise<void> {
    if (this.changingState() || this.loading() || this.inactiveLoading() || this.renaming()) return;
    if (!active && (this.expenses?.hasPendingWork() || this.incomes?.hasPendingWork())) {
      this.error.set('Terminá o limpiá los formularios abiertos antes de desactivar la cuenta.');
      return;
    }
    this.changingState.set(account.id);
    this.error.set('');
    this.notice.set('');
    try {
      const updated = await this.auth.accountRequest<Account & { activa: boolean }>(
        'PATCH', `${this.path}/${encodeURIComponent(account.id)}/status`, { activa: active },
      );
      if (!this.alive) return;
      if (updated.activa) {
        this.inactiveAccounts.update(rows => rows.filter(row => row.id !== account.id));
      } else {
        this.items.update(rows => rows.filter(row => row.id !== account.id));
        if (this.expandedBalance() === account.id) this.closeBalance();
        if (this.editingAccount()?.id === account.id) this.closeAccountEditor();
        if (this.selected()[0]?.id === account.id) {
          this.selected.set([{ id: '', espacio_id: this.space, nombre: 'Todas las cuentas' }]);
        }
      }
      this.notice.set(active ? 'Cuenta reactivada.' : 'Cuenta desactivada. Su historial se conserva.');
      await Promise.all([this.load(), this.showInactive() ? this.loadInactive() : Promise.resolve()]);
    } catch (error) {
      if (this.alive) this.error.set(error instanceof HttpErrorResponse && error.status === 403
        ? 'No tenés permiso para cambiar el estado de esta cuenta.'
        : 'No pudimos confirmar el cambio de estado. Podés reintentar.');
    } finally {
      if (this.alive) this.changingState.set(null);
    }
  }

  editAccount(account: Account): void {
    if (this.renaming()) return;
    this.editingAccount.set(account);
    this.editedName = account.nombre;
    this.renameError.set('');
    this.notice.set('');
  }

  closeAccountEditor(): void {
    if (this.renaming()) return;
    this.editingAccount.set(null);
    this.renameError.set('');
  }

  adjustmentSaved(): void {
    this.adjustmentAccount.set(null);
    this.notice.set('Ajuste registrado en Movimientos.');
    this.planRevision.update(this.incrementPlan);
    void this.refreshDisplayedBalances();
    void this.expenses?.load();
    void this.incomes?.load();
  }

  async renameAccount(): Promise<void> {
    const account = this.editingAccount();
    const nombre = this.editedName.trim();
    if (!account || this.renaming() || !nombre || [...nombre].length > 80 || nombre === account.nombre) return;
    this.renaming.set(true);
    this.renameError.set('');
    try {
      const updated = await this.auth.accountRequest<Account>('PATCH', `${this.path}/${encodeURIComponent(account.id)}`,
        { nombre, nombre_anterior: account.nombre });
      if (!this.alive) return;
      this.items.update(rows => rows.map(row => row.id === updated.id ? updated : row));
      if (this.selected()[0]?.id === updated.id) this.selected.set([updated]);
      this.editingAccount.set(null);
      this.notice.set('Nombre de la cuenta actualizado.');
    } catch (error) {
      if (!this.alive) return;
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      if (status === 409) {
        const latest = await this.auth.accountRequest<Account & { activa?: boolean }>(
          'GET', `${this.path}/${encodeURIComponent(account.id)}`,
        ).catch(() => null);
        if (!this.alive) return;
        if (latest?.id === account.id && latest.activa !== false) {
          this.items.update(rows => rows.map(row => row.id === latest.id ? latest : row));
          if (this.selected()[0]?.id === latest.id) this.selected.set([latest]);
          this.editingAccount.set(latest);
          this.renameError.set(`El nombre vigente es «${latest.nombre}». Revisá tu cambio antes de volver a guardarlo.`);
        } else {
          this.renameError.set('La cuenta cambió en otra sesión. Actualizá la lista para revisar su estado.');
        }
      } else if (status === 403) {
        this.renameError.set('No tenés permiso para editar esta cuenta.');
      } else {
        this.renameError.set('No pudimos confirmar el cambio. Podés reintentar.');
      }
    } finally {
      if (this.alive) this.renaming.set(false);
    }
  }

  async save(): Promise<void> {
    const name = this.name.trim();
    if (this.saving() || this.loading() || !name || [...name].length > 80) return;
    this.error.set(''); this.notice.set('');
    this.createError.set('');
    const profile = this.accountProfile();
    if (!profile) return;
    this.saving.set(true);
    let created = false;
    const values = { nombre: name, ...profile };
    if (!this.pending || Object.keys(this.pending).length !== Object.keys(values).length + 1
      || Object.entries(values).some(([key, value]) => this.pending?.[key as keyof NewAccount] !== value)) {
      this.pending = { id: crypto.randomUUID(), ...values };
    }
    try {
      const row = await this.auth.accountRequest<Account>('POST', this.path, this.pending);
      if (!this.alive) return;
      this.items.update(items => [...items.filter(item => item.id !== row.id), row]);
      this.pending = undefined;
      this.name = '';
      this.openingBalance = '';
      this.statementDay = null;
      this.cardDueDay = null;
      this.investmentDue = '';
      this.annualRate = '';
      this.createOpen.set(false);
      this.notice.set('Cuenta guardada.');
      created = true;
      this.planRevision.update(this.incrementPlan);
      if (this.tab() === 'accounts') {
        void this.loadBalances();
      }
    } catch (error) {
      if (this.alive) this.createError.set(error instanceof HttpErrorResponse && error.status === 403
        ? 'No tenés permiso para crear cuentas en este espacio.'
        : 'No pudimos confirmar el guardado. Reintentá con los mismos datos; no se duplicará esta solicitud.');
    } finally {
      if (this.alive) {
        this.saving.set(false);
        if (created) this.focusAccountControl('new-account-action');
      }
    }
  }
  private accountProfile(): AccountProfile | null {
    const rawAmount = this.openingBalance.trim();
    const amount = normalizeAmount(rawAmount.replace(/^-/, ''));
    const isZero = rawAmount === '' || /^-?0+(?:[.,]0{1,2})?$/.test(rawAmount);
    if (!isZero && !amount) {
      this.createError.set('Ingresá el saldo inicial con hasta dos decimales.');
      return null;
    }
    const profile: AccountProfile = {
      tipo: this.accountType, moneda: this.accountCurrency,
      saldo_inicial: isZero ? '0.00' : (rawAmount.startsWith('-') ? '-' : '') + amount,
    };
    if (profile.tipo === 'tarjeta_credito') {
      const validDay = (day: number | null): day is number => day !== null && Number.isInteger(day) && day >= 1 && day <= 31;
      if (!validDay(this.statementDay) || !validDay(this.cardDueDay)) {
        this.createError.set('Ingresá el día de cierre y el día de vencimiento, entre 1 y 31.');
        return null;
      }
      profile.dia_cierre = this.statementDay;
      profile.dia_vencimiento = this.cardDueDay;
    }
    if (profile.tipo === 'inversion') {
      const rate = this.annualRate.trim().replace(',', '.');
      if (isZero || rawAmount.startsWith('-') || !this.investmentDue || !/^(?:0|[1-9][0-9]{0,2})(?:\.[0-9]{1,4})?$/.test(rate)) {
        this.createError.set('Ingresá un capital positivo, una fecha y una tasa anual válida.');
        return null;
      }
      profile.fecha_vencimiento = this.investmentDue;
      profile.tasa_anual = rate;
    }
    return profile;
  }
}
