import { Component, DestroyRef, Input, OnChanges, SimpleChanges, computed, inject, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthSession } from './auth-session';
import { CategoryCatalog } from './category-catalog';
import { watchLocalMonth } from './installment-date';
import { cents, money } from './money-reference';

export type ExpenseReport = { desde: string; hasta: string; categoria: string; moneda: string; categorias?: string[] };

export type TrendFilters = { space: string; currency: string; from: string; to: string; categories: string[] };

type Trend = { meses: string[]; items: { mes: string; moneda: string; categoria: string | null; total: string }[] };

@Component({
  selector: 'app-expense-trend',
  imports: [FormsModule],
  templateUrl: './expense-trend.html',
  styleUrl: './expense-trend.css',
})
export class ExpenseTrend implements OnChanges {
  @Input({ required: true }) space = '';
  @Input() account = '';
  @Input() revision = 0;
  @Input() showStatistics = false;
  @Input() restoredFilters: TrendFilters | null = null;
  readonly filtersChanged = output<TrendFilters>();
  readonly openExpenses = output<ExpenseReport>();
  readonly data = signal<Trend | null>(null);
  readonly failed = signal(false);
  readonly loading = signal(false);
  readonly currency = signal('ARS');
  readonly selectedCategories = signal<string[]>([]);
  readonly from = signal('');
  readonly to = signal('');
  readonly months = computed(() => this.data()?.meses ?? []);
  readonly end = computed(() => this.to() || this.months().at(-1) || '');
  readonly start = computed(() => {
    const start = this.from() || this.months().at(-6) || '';
    return start > this.end() ? this.end() : start;
  });
  private readonly catalog = inject(CategoryCatalog);
  get categories() { return this.catalog.expenseOptions(this.space); }
  readonly money = money;
  readonly chart = computed(() => {
    const data = this.data();
    if (!data) return [];
    const categories = this.selectedCategories();
    const totals = new Map<string, bigint>();
    const byCategory = new Map<string, bigint>();
    for (const item of data.items) {
      const category = item.categoria ?? 'sin_categoria';
      if (item.moneda !== this.currency() || (categories.length && !categories.includes(category))) continue;
      const amount = cents(item.total);
      totals.set(item.mes, (totals.get(item.mes) ?? 0n) + amount);
      const key = item.mes + ':' + category;
      byCategory.set(key, (byCategory.get(key) ?? 0n) + amount);
    }
    const start = this.start();
    const end = this.end();
    const rows = data.meses.filter(month => month >= start && month <= end)
      .map(month => ({ month, amount: totals.get(month) ?? 0n }));
    const max = rows.reduce((highest, row) => row.amount > highest ? row.amount : highest, 0n);
    const width = (amount: bigint) => max ? Number(amount * 1000n / max) / 10 : 0;
    const labels = new Map(this.categories.map(item => [item.id, item.label]));
    labels.set('sin_categoria', 'Sin categoría');
    return rows.map(row => ({
      ...row,
      width: width(row.amount),
      breakdown: categories.length < 2 ? [] : categories.map(id => {
        const amount = byCategory.get(row.month + ':' + id) ?? 0n;
        return { id, label: labels.get(id) ?? id, amount, width: width(amount) };
      }),
    }));
  });
  readonly statistics = computed(() => {
    const rows = this.chart();
    const total = rows.reduce((sum, row) => sum + row.amount, 0n);
    if (!total || !rows.length) return null;
    const count = BigInt(rows.length);
    const peak = rows.reduce((highest, row) => row.amount >= highest.amount ? row : highest);
    return { total, average: (total + count / 2n) / count, peak };
  });
  private readonly monthFormatter = new Intl.DateTimeFormat('es-AR', {
    month: 'long', year: 'numeric', timeZone: 'UTC',
  });

  monthName(month: string): string {
    return this.monthFormatter.format(new Date(month + '-01T00:00:00Z'));
  }

  private version = 0;
  private readonly auth = inject(AuthSession);

  constructor() {
    const clock = watchLocalMonth(() => { void this.load(); });
    inject(DestroyRef).onDestroy(() => {
      clock.stop();
      this.version++;
    });
  }
  ngOnChanges(changes: SimpleChanges): void {
    if (changes['space'] || changes['account']) this.data.set(null);
    if (changes['space']) {
      const filters = this.restoredFilters?.space === this.space ? this.restoredFilters : null;
      this.selectedCategories.set(filters?.categories ?? []);
      this.from.set(filters?.from ?? '');
      this.to.set(filters?.to ?? '');
      if (filters) this.currency.set(filters.currency);
    }
    if (changes['space'] || changes['account'] || changes['revision']) void this.load();
  }

  toggleCategory(category: string, selected: boolean): void {
    this.selectedCategories.update(items => selected ? [...new Set([...items, category])] : items.filter(item => item !== category));
    this.emitFilters();
  }

  clearCategories(): void {
    this.selectedCategories.set([]);
    this.emitFilters();
  }

  setCurrency(currency: string): void {
    this.currency.set(currency);
    this.emitFilters();
  }

  private emitFilters(): void {
    this.filtersChanged.emit({ space: this.space, currency: this.currency(), from: this.from(), to: this.to(),
      categories: this.selectedCategories() });
  }

  viewMonth(month: string, category?: string): void {
    const categories = category === undefined ? this.selectedCategories() : [category];
    const end = new Date(month + '-01T00:00:00Z');
    end.setUTCMonth(end.getUTCMonth() + 1, 0);
    this.openExpenses.emit({
      desde: month + '-01',
      hasta: end.toISOString().slice(0, 10),
      categoria: categories.length === 1 ? categories[0] : '',
      ...(categories.length > 1 ? { categorias: [...categories] } : {}),
      moneda: this.currency(),
    });
  }

  setStart(month: string): void {
    if (month > this.end()) this.to.set(month);
    this.from.set(month);
    this.emitFilters();
  }

  setEnd(month: string): void {
    if (month < this.start()) this.from.set(month);
    this.to.set(month);
    this.emitFilters();
  }

  async load(): Promise<void> {
    const version = ++this.version;
    this.loading.set(true);
    this.failed.set(false);
    try {
      const query = this.account ? '?account=' + encodeURIComponent(this.account) : '';
      const result = await this.auth.accountRequest<Trend>(
        'GET', `/api/spaces/${encodeURIComponent(this.space)}/expense-trend${query}`,
      );
      if (this.version === version) {
        if (!result.meses.includes(this.from())) this.from.set('');
        if (!result.meses.includes(this.to())) this.to.set('');
        this.data.set(result);
      }
    } catch {
      if (this.version === version) this.failed.set(true);
    } finally {
      if (this.version === version) this.loading.set(false);
    }
  }
}
