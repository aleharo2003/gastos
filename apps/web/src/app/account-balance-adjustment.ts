import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, computed, inject, input, OnInit, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { MoneyInput } from './money-input';
import { AuthSession } from './auth-session';
import { installmentLocalDate } from './installment-date';
import { cents, money } from './money-reference';

const currencies = ['ARS', 'USD', 'EUR'] as const;
type Currency = typeof currencies[number];
type Balance = { totales: { moneda: Currency; saldo: string }[] };
type Adjustment = {
  path: string;
  body: { id: string; fecha: string; descripcion: string; moneda: Currency; importe: string; ajuste_saldo: true };
};

function signedCents(value: string): bigint {
  return value.startsWith('-') ? -cents(value.slice(1)) : cents(value);
}

function targetCents(value: string): bigint | null {
  const normalized = value.trim().replace(',', '.');
  if (!/^-?(?:0|[1-9][0-9]{0,11})(?:\.[0-9]{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ''] = normalized.split('.');
  return signedCents(whole + '.' + fraction.padEnd(2, '0'));
}

@Component({
  selector: 'app-account-balance-adjustment',
  imports: [FormsModule, MoneyInput],
  templateUrl: './account-balance-adjustment.html',
  styleUrl: './account-balance-adjustment.css',
})
export class AccountBalanceAdjustment implements OnInit {
  readonly space = input.required<string>();
  readonly account = input.required<string>();
  readonly name = input.required<string>();
  readonly openingCurrency = input<Currency>();
  readonly dualCurrencyCash = input(false);
  readonly amountsHidden = input(false);
  readonly saved = output<void>();
  readonly closed = output<void>();
  readonly currencies = computed<readonly Currency[]>(() => {
    if (this.dualCurrencyCash()) return ['ARS', 'USD'];
    const opening = this.openingCurrency();
    return opening ? [opening] : currencies;
  });
  private readonly chosenCurrency = signal<Currency | null>(null);
  readonly currency = computed(() => this.chosenCurrency() ?? this.openingCurrency() ?? 'ARS');
  readonly balance = signal<Balance | null>(null);
  readonly target = signal('');
  readonly loading = signal(false);
  readonly saving = signal(false);
  readonly error = signal('');
  readonly pending = signal<Adjustment | null>(null);
  readonly current = computed(() => {
    const row = this.balance()?.totales.find(item => item.moneda === this.currency());
    return row ? signedCents(row.saldo) : null;
  });
  readonly difference = computed(() => {
    const current = this.current();
    const target = targetCents(this.target());
    return current === null || target === null ? null : target - current;
  });
  readonly direction = computed(() => {
    const delta = this.difference() ?? 0n;
    return delta === 0n ? null : delta > 0n ? 'ingreso' : 'gasto';
  });
  private readonly auth = inject(AuthSession);
  private alive = true;

  constructor() {
    inject(DestroyRef).onDestroy(() => { this.alive = false; });
  }

  private get spacePath(): string {
    return '/api/spaces/' + encodeURIComponent(this.space());
  }

  ngOnInit(): void {
    void this.load();
  }

  selectCurrency(currency: Currency): void {
    if (this.saving() || this.pending() || currency === this.currency() || !this.currencies().includes(currency)) return;
    this.chosenCurrency.set(currency);
    this.target.set('');
    this.error.set('');
  }

  async load(): Promise<void> {
    if (this.loading() || this.saving() || this.pending()) return;
    this.loading.set(true);
    this.error.set('');
    try {
      const data = await this.readBalance();
      if (this.alive) this.balance.set(data);
    } catch {
      if (this.alive) this.error.set('No pudimos consultar el saldo registrado.');
    } finally {
      if (this.alive) this.loading.set(false);
    }
  }

  private async readBalance(): Promise<Balance> {
    const data = await this.auth.accountRequest<Balance>(
      'GET', this.spacePath + '/account-balance?account=' + encodeURIComponent(this.account()),
    );
    if (!Array.isArray(data?.totales)) throw new Error('Saldo inválido');
    for (const row of data.totales) signedCents(row.saldo);
    return data;
  }

  amount(value: bigint): string {
    return value < 0n ? '−' + money(-value) : money(value);
  }

  async confirm(): Promise<void> {
    if (this.loading() || this.saving() || this.amountsHidden()) return;
    const delta = this.difference();
    if (!delta) return;
    const currency = this.currency();
    this.saving.set(true);
    this.error.set('');
    try {
      let request = this.pending();
      if (!request) {
        const before = this.current();
        const latest = await this.readBalance();
        if (!this.alive || this.amountsHidden()) return;
        this.balance.set(latest);
        if (this.current() !== before) {
          this.error.set('El saldo cambió. Revisá la diferencia antes de confirmar.');
          return;
        }
        const magnitude = delta > 0n ? delta : -delta;
        if (magnitude >= 100_000_000_000_000n) {
          this.error.set('La diferencia supera el importe máximo de un movimiento.');
          return;
        }
        const digits = magnitude.toString().padStart(3, '0');
        request = {
          path: this.spacePath + '/accounts/' + encodeURIComponent(this.account()) + (delta > 0n ? '/incomes' : '/expenses'),
          body: { id: crypto.randomUUID(), fecha: installmentLocalDate(), descripcion: 'Ajuste de saldo',
            moneda: currency, importe: digits.slice(0, -2) + '.' + digits.slice(-2), ajuste_saldo: true },
        };
        this.pending.set(request);
      }
      await this.auth.accountRequest('POST', request.path, request.body);
      if (this.alive) this.saved.emit();
    } catch (error) {
      if (!this.alive) return;
      if (error instanceof HttpErrorResponse && [400, 401, 403, 404, 409, 422].includes(error.status)) {
        this.pending.set(null);
        this.error.set('No se pudo registrar el ajuste. Revisá la cuenta y el saldo e intentá otra vez.');
      } else {
        this.error.set(this.pending()
          ? 'No pudimos confirmar el ajuste. Reintentá para verificar el mismo movimiento.'
          : 'No pudimos comprobar el saldo. Volvé a intentar.');
      }
    } finally {
      if (this.alive) this.saving.set(false);
    }
  }
}
