import { Component,DestroyRef,EventEmitter,inject,Input,OnChanges,Output,signal,SimpleChanges,ViewChild } from '@angular/core';
import { AdjustmentIndices } from './adjustment-indices';
import { CommitmentPaymentTrend } from './commitment-payment-trend';
import { FormsModule } from '@angular/forms';
import { MoneyInput } from './money-input';
import { HttpErrorResponse } from '@angular/common/http';
import { watchInstallmentDay } from './installment-date';
import { accountCurrency, compatibleAccounts, type AccountOption } from './account-currency';
import { estimatedArs, manualPaymentRateError, PaymentQuoteEditor, type PaymentQuote } from './payment-quote';
import { UsdReference } from './usd-reference';
import { UsdReferenceEditor } from './usd-reference-editor';
import { AuthSession } from './auth-session';
import { installmentLocalDate as today, prepareInstallmentPayment, submitInstallmentPayment, type InstallmentPayment, type Payment } from './installment-payment';
import { Receipts } from './receipts';
import { normalizeAmount,showAmount } from './expenses';
import { cents, money, displayRateUnits, formatUsdRate, reference } from './money-reference';
export type { Payment } from './installment-payment';
type LoanSystem = 'frances' | 'aleman';
export type Commitment={sistema_amortizacion?:LoanSystem;tna?:string;indice_ajuste?:string;cuotas_no_aplican?:number;variable?:boolean;pausado?:boolean;version?:number;id:string;espacio_id:string;cuenta_id:string;nombre:string;moneda:string;importe:string;categoria:string|null;
  primer_vencimiento:string;total_cuotas:number|null;cuotas_pagadas:number;total:string;pagado:string;pendiente:string;proximo_vencimiento:string|null;proxima_cuota?:{importe:string;estimada:boolean}};
export type Installment={capital?:string;interes?:string;saldo_capital?:string;pendiente_ajuste?:boolean;estimado?:boolean;version?:number;id:string;espacio_id:string;compromiso_id:string;numero:number;vencimiento:string;importe:string;pagado:string;pendiente:string;estado:string;vencida:boolean};
type OutstandingTotal={moneda:string;pendiente:string};
export type MonthlyItem=Installment & {nombre:string;moneda:string;cuenta_id:string;categoria?:string|null;
  cuenta_prevista?: string; ultimo_pago?: { fecha: string; cuenta: string }};
export type MonthlyTotal={no_aplican?:number;borradores?:number;estimado?:string;moneda:string;cuotas:number;cuotas_pagadas:number;total:string;pagado:string;pendiente:string;vencido:string};
type MonthlyAccountPayment = { moneda: string; cuenta_id: string | null; cuenta: string; importe: string };
export type MonthlyPage={mes:string;items:MonthlyItem[];totales:MonthlyTotal[];pendientes_anteriores?:OutstandingTotal[];pagos_por_cuenta?:MonthlyAccountPayment[];next_offset:number|null};
type Create={sistema_amortizacion?:LoanSystem;tna?:string;indice_ajuste?:string;variable:boolean;id:string;cuenta_id:string;nombre:string;moneda:string;importe:string;categoria:string|null;primer_vencimiento:string;total_cuotas:number|null};
export type InstallmentReminder = { month: string } & ({ action: 'importe' | 'ajuste' } | { action: 'pago'; quota: string });
@Component({selector:'app-commitments',imports:[FormsModule,MoneyInput, PaymentQuoteEditor,Receipts,AdjustmentIndices,CommitmentPaymentTrend,UsdReferenceEditor],templateUrl:'./commitments.html',styleUrl:'./commitments.css'})
export class Commitments implements OnChanges{
  @Input({required:true}) space='';
  @Input() active = true;
  @Input() referenceRate = '';
  @Input() referenceDate = '';
  @Input() referenceFromSale = false;
  readonly referenceLoading = signal(false);
  readonly referenceError = signal(false);
  @Input() reminder: InstallmentReminder | null = null;
  protected readonly indicesOpen = signal(false);
  @Input() accounts: AccountOption[] = [];
  @Input() moreAccounts=false;
  @Input() accountsLoading=false;
  @Output() loadAccounts=new EventEmitter<void>();
  @Output() draftsChanged=new EventEmitter<number>();
  @Output() changed=new EventEmitter<void>();
  @Output() openExpense=new EventEmitter<void>();
  @ViewChild(Receipts) receiptPanel?:Receipts;
  readonly items=signal<Commitment[]>([]);
  readonly outstanding=signal<OutstandingTotal[]|null>(null);
  readonly next=signal<number|null>(null);
  readonly installments=signal<Installment[]>([]);
  readonly nextInstallment=signal<number|null>(null);
  readonly payments=signal<Payment[]>([]);
  readonly nextPayment=signal<number|null>(null);
  readonly selected=signal<Commitment|null>(null);
  readonly quota=signal<Installment|null>(null);
  readonly receiptPayment=signal<Payment|null>(null);
  readonly lastPayment=signal<Payment|null>(null);
  month=today().slice(0,7);
  readonly appliedMonth=signal('');
  readonly monthItems=signal<MonthlyItem[]>([]);
  readonly monthTotals=signal<MonthlyTotal[]>([]);
  readonly previousBalances = signal<OutstandingTotal[]>([]);
  readonly monthAccountPayments = signal<MonthlyAccountPayment[]>([]);
  readonly monthNext=signal<number|null>(null);
  readonly monthLoading=signal(false);
  readonly monthError=signal('');
  private monthVersion=0;
  readonly loading=signal(false);readonly detailLoading=signal(false);readonly historyLoading=signal(false);
  readonly saving=signal(false);readonly paying=signal(false);readonly error=signal('');readonly notice=signal('');
  readonly hidden=signal(false);
  readonly createOpen = signal(false);
  name='';account='';currency='ARS';amount='';category='';first=today();count=10;indefinite=false;variable=false;indexed=false;indexName='';loanSystem:LoanSystem|''='';loanRate='';
  payAccount='';payDate=today();payAmount='';payDirty=false;installmentOffset=0;
  readonly correcting = signal<Installment | null>(null);
  correctedAmount = '';
  readonly showAmount=showAmount;
  readonly categories=[['alimentos','Alimentos'],['transporte','Transporte'],['vivienda','Vivienda'],['servicios','Servicios'],['salud','Salud'],['educacion','Educación'],['ocio','Ocio'],['impuestos','Impuestos'],['auto','Auto'],['bancario','Bancario'],['ropa','Ropa'],['otros','Otros']];
  private readonly auth=inject(AuthSession);private alive=true;private context=0;private detailVersion=0;private historyVersion=0;
  readonly drafts=signal<MonthlyItem[]>([]);
  readonly draftMonth = signal('');
  readonly draftCount=signal(0);readonly draftLoading=signal(false);readonly draftError=signal('');
  readonly draftNext=signal<number|null>(null);draftOffset=0;draftDirty=false;
  draftValues:Record<string,{amount:string;selected:boolean;version:number}>={};
  private draftVersion=0;
  private pending?:Create;private payPending?:InstallmentPayment;
  private readonly privacyListener=(event:Event)=>this.hidden.set((event as CustomEvent).detail===true);
  private readonly dayWatch: ReturnType<typeof watchInstallmentDay>;
  protected localMonth = today().slice(0, 7);

  constructor(){
    try{this.hidden.set(localStorage.getItem('gastos.totals.hidden')==='true');}catch{}
    window.addEventListener('gastos-privacy',this.privacyListener);
    this.dayWatch = watchInstallmentDay(day => {
      if (!this.space || !this.active || this.saving() || this.paying() || this.monthLoading() || this.detailLoading()) return false;
      const currentMonth = day.slice(0, 7);
      const applied = this.appliedMonth() || this.month;
      let monthToLoad = applied;
      if (currentMonth !== this.localMonth) {
        if (applied === this.localMonth && this.month === this.localMonth && !this.draftMonth()) {
          this.month = currentMonth;
          monthToLoad = currentMonth;
        }
        this.localMonth = currentMonth;
        if (!this.draftMonth() && !this.draftDirty && !this.draftLoading()) void this.loadDrafts(0);
      }
      void this.loadMonth(false, monthToLoad);
      void this.loadInstallments();
      return true;
    });
    inject(DestroyRef).onDestroy(()=>{this.dayWatch.stop();this.alive=false;this.context++;this.detailVersion++;this.historyVersion++;window.removeEventListener('gastos-privacy',this.privacyListener);});
  }
  ngOnChanges(changes:SimpleChanges){if(changes['space']){
    this.localMonth = today().slice(0, 7);
    this.referenceLoading.set(false);
    this.referenceError.set(false);
    this.draftMonth.set(this.reminder?.action === 'importe' ? this.reminder.month : '');
    this.draftVersion++;this.drafts.set([]);this.draftCount.set(0);this.draftsChanged.emit(0);this.draftNext.set(null);this.draftOffset=0;this.draftValues={};this.draftDirty=false;this.draftLoading.set(false);this.draftError.set('');
    this.context++;this.detailVersion++;this.historyVersion++;this.monthVersion++;this.monthLoading.set(false);this.monthItems.set([]);this.monthTotals.set([]);this.previousBalances.set([]);this.monthAccountPayments.set([]);this.monthNext.set(null);this.appliedMonth.set('');this.monthError.set('');this.month=this.reminder?.month ?? this.localMonth;this.loading.set(false);this.saving.set(false);this.paying.set(false);
    this.detailLoading.set(false);this.historyLoading.set(false);this.items.set([]);this.outstanding.set(null);this.selected.set(null);this.quota.set(null);
    this.cancelAmountCorrection();
    this.createOpen.set(false);
    this.installments.set([]);this.payments.set([]);this.next.set(null);this.nextInstallment.set(null);this.nextPayment.set(null);
    this.receiptPayment.set(null);this.lastPayment.set(null);this.clear();this.payAmount='';this.payPending=undefined;this.payDirty=false;void this.load();void this.loadMonth();void this.loadDrafts();
    if (this.reminder?.action === 'importe') this.reviewDrafts();
    if (this.reminder?.action === 'pago') void this.openReminderPayment(this.reminder.quota);
  } else if (changes['active'] && this.active) {
    this.dayWatch.check();
    if (!this.hidden()) void this.refreshDebtQuote();
  }}
  private get path(){return `/api/spaces/${encodeURIComponent(this.space)}`;}
  total(){if(this.indefinite||this.indexed||this.loanSystem)return null;const amount=normalizeAmount(this.amount);return amount&&Number.isInteger(this.count)&&this.count>=1&&this.count<=600?money(cents(amount)*BigInt(this.count)):null;}
  accountName(id:string){return this.accounts.find(row=>row.id===id)?.nombre??id;}
  clear(){if(this.saving())return;this.pending=undefined;this.name='';this.amount='';this.category='';this.account='';this.currency='ARS';this.first=today();this.count=10;this.indefinite=false;this.variable=false;this.indexed=false;this.indexName='';this.loanSystem='';this.loanRate='';}
  private receiptBusy(){return !!(this.receiptPanel?.busy()||this.receiptPanel?.selected());}
  private canLeave(){
    if (this.correcting()) {
      this.error.set('Guardá o cancelá la corrección de la cuota antes de cambiar.');
      return false;
    }
    if(this.paying()||this.receiptBusy()||this.payDirty){this.error.set('Terminá o cancelá el pago y los comprobantes pendientes antes de cambiar.');return false;}
    return true;
  }
  cancelPayment(){if(this.paying()||this.receiptBusy())return;this.payPending=undefined;this.payDirty=false;this.payAmount='';this.quota.set(null);this.payments.set([]);this.historyVersion++;this.historyLoading.set(false);this.receiptPayment.set(null);this.nextPayment.set(null);}
  receiptPath(p:Payment){return this.path+'/accounts/'+encodeURIComponent(p.cuenta_id)+'/expenses/'+encodeURIComponent(p.id)+'/receipts';}
  receipts(p:Payment){if(this.paying()||this.receiptBusy()){this.error.set('Terminá el comprobante pendiente antes de abrir otro.');return;}this.receiptPayment.set(p);}
  async loadDrafts(offset=this.draftOffset){
    if(this.saving()||this.paying())return;
    if(this.draftDirty){this.draftError.set('Confirmá o descartá los cambios antes de actualizar o cambiar de página.');return;}
    const context=this.context,version=++this.draftVersion;
    const month = this.draftMonth();
    this.draftLoading.set(true);this.draftError.set('');
    try{
      const page=await this.auth.accountRequest<{borradores:number;borradores_total?:number;items:MonthlyItem[];next_offset:number|null}>(
        'GET',this.path+'/installment-drafts?offset='+offset+(month?'&month='+encodeURIComponent(month):''));
      if(!this.alive||context!==this.context||version!==this.draftVersion)return;
      if(!Number.isInteger(page.borradores)||!Array.isArray(page.items))throw new Error();
      this.drafts.set(page.items);this.draftCount.set(page.borradores);this.draftsChanged.emit(page.borradores_total??page.borradores);
      this.draftOffset=offset;this.draftNext.set(page.next_offset);
      this.draftValues=Object.fromEntries(page.items.map(row=>[row.id,{amount:month?'':row.importe,selected:true,version:row.version??1}]));
    }catch{if(this.alive&&context===this.context&&version===this.draftVersion)this.draftError.set('No pudimos cargar los montos estimados.');}
    finally{if(this.alive&&context===this.context&&version===this.draftVersion)this.draftLoading.set(false);}
  }
  canUseDraftEstimate(item: MonthlyItem): boolean {
    return !!normalizeAmount(item.importe);
  }
  useDraftEstimate(item: MonthlyItem): void {
    const value = this.draftValues[item.id];
    if (!this.draftMonth() || this.saving() || this.paying() || this.draftLoading()
      || !value || value.amount.trim() || !this.canUseDraftEstimate(item)) return;
    value.amount = item.importe;
    this.draftDirty = true;
  }
  async discardDrafts(){if(this.saving()||this.paying())return;this.draftDirty=false;await this.loadDrafts();}
  private selectedDrafts() {
    return this.drafts().filter(row => this.draftMonth()
      ? !!this.draftValues[row.id]?.amount.trim()
      : this.draftValues[row.id]?.selected);
  }

  get selectedDraftCount(): number {
    return this.selectedDrafts().length;
  }

  clearDraftSelection(): void {
    if (this.draftMonth() || this.saving() || this.paying() || this.draftLoading()) return;
    for (const row of this.selectedDrafts()) this.draftValues[row.id].selected = false;
    this.draftDirty = true;
  }

  async confirmDrafts(){
    if(this.saving()||this.paying()||this.draftLoading()||!this.canLeave())return;
    const month = this.draftMonth();
    const summaryMonth = this.appliedMonth() || this.month;
    const selected = this.selectedDrafts();
    if(!selected.length){this.draftError.set(month?'Ingresá al menos un importe o elegí «Dejar para después».':'Seleccioná al menos una cuota.');return;}
    const items=[];
    for(const row of selected){
      const value=this.draftValues[row.id],importe=normalizeAmount(value.amount);
      if(!importe){this.draftError.set('Revisá los importes: deben ser positivos, con hasta dos decimales.');return;}
      items.push({id:row.id,importe,version:value.version});
    }
    const context=this.context;this.saving.set(true);this.draftDirty=true;this.draftError.set('');let saved=false;
    try{
      await this.auth.accountRequest('POST',this.path+'/installment-confirmations',{items});
      if(!this.alive||context!==this.context)return;
      this.draftDirty=false;this.cancelPayment();this.notice.set(month
        ? 'Importes guardados. Los que dejaste vacíos siguen por confirmar.'
        : 'Montos confirmados. Ya podés registrar sus pagos; no se descontó dinero.');saved=true;
    }catch(error){
      if(this.alive&&context===this.context)this.draftError.set(error instanceof HttpErrorResponse&&error.status===409
        ?'El lote cambió en otra sesión. Tus importes se conservan. Descartá y actualizá para revisar el estado antes de confirmar.'
        :'No pudimos confirmar el lote. Podés reintentar con los mismos datos; no se duplicará la confirmación.');
    }finally{if(this.alive&&context===this.context)this.saving.set(false);}
    if(saved&&this.alive&&context===this.context){await this.load();await this.loadMonth(false, summaryMonth);await this.loadDrafts(0);await this.loadInstallments();this.changed.emit();}
  }

  async openInstallmentMonth(): Promise<void> {
    if (this.saving() || this.paying() || this.hidden() || !this.canLeave()) return;
    if (this.draftDirty) {
      this.monthError.set('Guardá o descartá los importes en edición antes de abrir otro mes.');
      return;
    }
    const month = this.month;
    if (!/^(?!0000)[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)) {
      this.monthError.set('Elegí un mes válido.');
      return;
    }
    const context = this.context;
    this.saving.set(true);
    this.monthError.set('');
    this.notice.set('');
    let result: { mes: string; creadas: number; estimadas?: number; hay_recurrentes?: boolean };
    try {
      result = await this.auth.accountRequest('POST', this.path + '/installment-months/open?month=' + encodeURIComponent(month));
    } catch (error) {
      if (this.alive && context === this.context) this.monthError.set(error instanceof HttpErrorResponse && error.status === 403
        ? 'Tu rol no permite abrir el mes.' : 'No pudimos confirmar la apertura. Podés reintentar.');
      return;
    } finally {
      if (this.alive && context === this.context) this.saving.set(false);
    }
    if (!this.alive || context !== this.context) return;
    if (result.creadas) {
      const breakdown = result.estimadas === undefined ? '' :
        ` ${result.creadas - result.estimadas} con importe definido y ${result.estimadas} por confirmar.`;
      this.notice.set(`Mes preparado con ${result.creadas} cuotas nuevas.${breakdown}`);
    } else if (result.hay_recurrentes === false) {
      this.notice.set('No hay gastos mensuales activos que comiencen en este mes o antes.');
    } else if (result.hay_recurrentes) {
      this.notice.set('Los gastos mensuales activos ya tienen sus cuotas para este mes.');
    } else {
      this.notice.set('No se generaron cuotas nuevas para este mes.');
    }
    await Promise.all([this.loadMonth(false, month), this.showMonthDrafts(month), this.load()]);
    if (this.alive && context === this.context) this.changed.emit();
  }

  monthDraftCount(): number {
    return this.monthTotals().reduce((count, total) => count + (total.borradores ?? 0), 0);
  }

  async reviewVisibleMonth(): Promise<void> {
    const month = this.appliedMonth();
    if (!month || this.hidden() || this.saving() || this.paying() || this.draftLoading() || !this.canLeave()) return;
    if (this.draftDirty) {
      this.monthError.set('Guardá o descartá los importes en edición antes de revisar otro mes.');
      return;
    }
    this.monthError.set('');
    await this.showMonthDrafts(month);
  }

  private async showMonthDrafts(month: string): Promise<void> {
    this.draftMonth.set(month);
    this.drafts.set([]);
    this.draftCount.set(0);
    this.draftOffset = 0;
    this.draftNext.set(null);
    this.focusSection('month-drafts-title');
    await this.loadDrafts(0);
  }

  closeMonthReview(): void {
    if (this.saving() || this.paying()) return;
    if (this.draftDirty && !window.confirm('¿Salir sin guardar los importes que escribiste?')) return;
    this.draftDirty = false;
    this.draftMonth.set('');
    this.drafts.set([]);
    this.draftCount.set(0);
    this.draftOffset = 0;
    this.draftNext.set(null);
    void this.loadDrafts(0);
    this.focusSection('open-month-action');
  }
  async loadMonth(more=false, requestedMonth=this.month){
    if(this.saving()||this.paying())return;
    const month=more?this.appliedMonth():requestedMonth;
    if(!/^[0-9]{4}-(0[1-9]|1[0-2])$/.test(month)||month.startsWith('0000')){this.monthError.set('Elegí un mes válido.');return;}
    const offset=more?this.monthNext():0;if(offset===null||(more&&this.monthLoading()))return;
    const version=++this.monthVersion,context=this.context;this.monthLoading.set(true);this.monthError.set('');
    try{
      const page=await this.auth.accountRequest<MonthlyPage>('GET',this.path+'/installments?month='+month+'&offset='+offset+'&incluir_anteriores=true');
      if(!this.alive||context!==this.context||version!==this.monthVersion)return;
      if(page.mes!==month||!Array.isArray(page.items)||!Array.isArray(page.totales))throw new Error('Resumen mensual inválido');
      this.appliedMonth.set(page.mes);this.monthTotals.set(page.totales);
      this.previousBalances.set(page.pendientes_anteriores ?? []);
      this.monthAccountPayments.set(page.pagos_por_cuenta ?? []);
      this.monthItems.set([...new Map((more?[...this.monthItems(),...page.items]:page.items).map(row=>[row.id,row])).values()]);
      this.monthNext.set(page.next_offset);
    }catch{if(this.alive&&context===this.context&&version===this.monthVersion)this.monthError.set('No pudimos cargar el resumen mensual. Los datos visibles conservan su mes indicado.');}
    finally{if(this.alive&&context===this.context&&version===this.monthVersion)this.monthLoading.set(false);}
  }

  showCreate(): void {
    this.createOpen.set(true);
    this.focusSection('new-commitment-title');
  }

  addMonthlyExpense(): void {
    if (!this.createOpen() && !this.name && !this.amount && !this.account && !this.pending) {
      this.indefinite = true;
    }
    this.showCreate();
  }

  closeCreate(): void {
    this.createOpen.set(false);
    this.focusSection('new-commitment-action');
  }

  reviewDrafts(): void {
    this.focusSection('month-drafts-title', true);
  }

  private focusSection(id: string, openDetails = false): void {
    setTimeout(() => {
      if (!this.alive || !this.active) return;
      const target = document.getElementById(id);
      if (openDetails) {
        const details = target?.closest('details');
        if (details) details.open = true;
      }
      target?.focus();
    });
  }

  moveMonth(delta: number): void {
    const [year, month] = (this.appliedMonth() || this.month).split('-').map(Number);
    const next = year * 12 + month - 1 + delta;
    if (!Number.isInteger(next) || next < 12 || next >= 120000) return;
    this.month = String(Math.floor(next / 12)).padStart(4, '0') + '-' + String(next % 12 + 1).padStart(2, '0');
    void this.loadMonth();
  }

  returnToCurrentMonth(): void {
    this.month = this.localMonth;
    void this.loadMonth();
  }

  private readonly monthLabel = new Intl.DateTimeFormat('es-AR', { month: 'long', year: 'numeric', timeZone: 'UTC' });

  monthTitle(month: string): string {
    return this.monthLabel.format(new Date(month + '-01T00:00:00Z'));
  }

  monthPayments(currency: string) {
    return this.monthAccountPayments().filter(payment => payment.moneda === currency);
  }

  paidPercent(total: MonthlyTotal): number {
    const amount = cents(total.total);
    return amount ? Number(cents(total.pagado) * 1000n / amount) / 10 : 0;
  }

  loanInterest(debt: Commitment): string {
    return money(cents(debt.total) - cents(debt.importe));
  }

  monthAmount(currency: string, value: string): string {
    return this.hidden() ? '••••' : currency + ' ' + showAmount(value);
  }

  debtQuoteLabel(): string {
    return formatUsdRate(this.referenceRate);
  }

  isPreviousDebtQuote(): boolean {
    return !!this.referenceDate && this.referenceDate < today();
  }

  usdDebtEquivalent(currency: string, amount: string): string | null {
    if (currency !== 'ARS' || this.hidden() || !this.referenceRate) return null;
    const rate = displayRateUnits(this.referenceRate);
    if (rate === null) return null;
    const usd = reference([{ moneda: 'ARS', mes: amount }], 'mes', 'USD', rate);
    return usd === null ? null : money(usd);
  }

  async refreshDebtQuote(): Promise<void> {
    if (this.referenceLoading()) return;
    const context = this.context;
    this.referenceError.set(false);
    this.referenceLoading.set(true);
    try {
      await this.usdReference.refresh(this.space);
    } catch {
      if (this.alive && context === this.context) this.referenceError.set(true);
    } finally {
      if (this.alive && context === this.context) this.referenceLoading.set(false);
    }
  }

  categoryLabel(key?: string | null): string {
    return this.categories.find(([id]) => id === key)?.[1] ?? '';
  }

  debtTone(item: Commitment) {
    if (!item.proximo_vencimiento) return null;
    return item.proximo_vencimiento < today() ? 'overdue' : 'pending';
  }

  monthStatus(item: Installment) {
    if (item.estado === 'no_aplica') return { label: 'No aplica', tone: 'neutral' };
    if (item.estado === 'pagada') return { label: 'Pagado', tone: 'paid' };
    if (item.pendiente_ajuste) return {
      label: item.vencida ? 'Pendiente de ajuste · Vencido' : 'Pendiente de ajuste',
      tone: item.vencida ? 'overdue' : 'pending',
    };
    if (item.estimado) return {
      label: item.vencida ? 'Por confirmar · Vencido' : 'Por confirmar',
      tone: item.vencida ? 'overdue' : 'pending',
    };
    if (item.vencida) return { label: item.estado === 'parcial' ? 'Pendiente vencido' : 'Vencido', tone: 'overdue' };
    return { label: 'Pendiente', tone: 'pending' };
  }
  async openMonthly(item:MonthlyItem){
    if(!this.canLeave()||this.detailLoading()||this.saving())return;
    const context=this.context;this.detailLoading.set(true);this.error.set('');
    let debt:Commitment|null=null;
    try{debt=await this.auth.accountRequest<Commitment>('GET',this.path+'/commitments/'+encodeURIComponent(item.compromiso_id));}
    catch{if(this.alive&&context===this.context)this.error.set('No pudimos abrir la deuda. Reintentá desde el resumen.');}
    finally{if(this.alive&&context===this.context)this.detailLoading.set(false);}
    if(!debt||!this.alive||context!==this.context||!this.canLeave())return;
    this.cancelPayment();this.selected.set(debt);this.installments.set([]);this.nextInstallment.set(null);this.lastPayment.set(null);
    await this.loadInstallments(Math.floor((item.numero-1)/100)*100);
    if (!this.alive || context !== this.context || this.selected()?.id !== debt.id) return;
    await this.selectQuota(this.installments().find(row=>row.id===item.id) ?? item);
    this.focusSection('commitments-payment-title');
  }

  private async openReminderPayment(id: string): Promise<void> {
    const context = this.context;
    this.detailLoading.set(true);
    let item: MonthlyItem;
    try {
      item = await this.auth.accountRequest<MonthlyItem>('GET', this.path + '/installments/' + encodeURIComponent(id));
    } catch {
      if (this.alive && context === this.context) this.error.set('No pudimos abrir la cuota del aviso. Podés buscarla en el mes indicado.');
      return;
    } finally {
      if (this.alive && context === this.context) this.detailLoading.set(false);
    }
    if (!this.alive || context !== this.context || !this.active) return;
    await this.openMonthly(item);
  }
  async load(more=false){
    if(this.loading()||this.saving()||this.paying())return;const offset=more?this.next():0;if(offset===null)return;
    const context=this.context;this.loading.set(true);this.error.set('');
    try{const page=await this.auth.accountRequest<{items:Commitment[];next_offset:number|null;totales?:OutstandingTotal[]}>('GET',this.path+'/commitments?offset='+offset);
      if(!this.alive||context!==this.context)return;
      this.items.set([...new Map((more?[...this.items(),...page.items]:page.items).map(row=>[row.id,row])).values()]);this.next.set(page.next_offset);
      this.outstanding.set(page.totales??null);
      const selected=this.selected();
      if(selected){
        const fresh=this.items().find(row=>row.id===selected.id)??await this.auth.accountRequest<Commitment>(
          'GET',this.path+'/commitments/'+encodeURIComponent(selected.id));
        if(this.alive&&context===this.context&&this.selected()?.id===selected.id)this.selected.set(fresh);
      }
    }catch{if(this.alive&&context===this.context)this.error.set('No pudimos cargar las deudas.');}
    finally{if(this.alive&&context===this.context)this.loading.set(false);}
  }
  async choose(item:Commitment){if(!this.canLeave()||this.detailLoading()||this.saving())return;this.cancelPayment();this.selected.set(item);this.installments.set([]);this.nextInstallment.set(null);this.lastPayment.set(null);await this.loadInstallments(0);}
  async loadInstallments(offset=this.installmentOffset){
    const selected=this.selected();if(!selected||this.detailLoading()||this.paying())return;
    if(offset!==this.installmentOffset&&!this.canLeave())return;
    const version=++this.detailVersion;this.detailLoading.set(true);this.error.set('');
    try{const page=await this.auth.accountRequest<{items:Installment[];next_offset:number|null}>('GET',this.path+'/commitments/'+encodeURIComponent(selected.id)+'/installments?offset='+offset);
      if(!this.alive||version!==this.detailVersion)return;
      this.installmentOffset=offset;this.installments.set(page.items);this.nextInstallment.set(page.next_offset);
      if(this.quota()){const current=page.items.find(row=>row.id===this.quota()!.id);if(current){
        if(this.quota()?.pendiente_ajuste&&!current.pendiente_ajuste&&!this.payDirty)this.payAmount=current.pendiente;
        this.quota.set(current);
      }else this.cancelPayment();}
    }catch{if(this.alive&&version===this.detailVersion)this.error.set('No pudimos cargar las cuotas.');}
    finally{if(this.alive&&version===this.detailVersion)this.detailLoading.set(false);}
  }
  private readonly usdReference = inject(UsdReference);
  paymentQuote?: PaymentQuote;

  estimatePayment(amount: string) { return estimatedArs(amount, this.usdReference.current(this.space)?.rate ?? ''); }

  async selectQuota(item:Installment){
    if(!this.canLeave()||this.saving())return;
    this.cancelPayment();this.quota.set(item);this.paymentQuote = undefined;
    const preferred = this.selected()?.cuenta_id;
    this.payAccount = this.paymentAccounts().find(account => account.id === preferred)?.id ?? '';
    this.payDate=today();this.payAmount=item.pendiente==='0.00'?'':item.pendiente;await this.loadPayments();
  }
  async loadPayments(more=false){
    const quota=this.quota();if(!quota||this.historyLoading()||this.paying())return;
    const offset=more?this.nextPayment():0;if(offset===null)return;
    const version=++this.historyVersion;this.historyLoading.set(true);
    try{const page=await this.auth.accountRequest<{items:Payment[];next_offset:number|null}>('GET',this.path+'/installments/'+encodeURIComponent(quota.id)+'/payments?offset='+offset);
      if(!this.alive||version!==this.historyVersion)return;
      this.payments.set([...new Map((more?[...this.payments(),...page.items]:page.items).map(row=>[row.id,row])).values()]);this.nextPayment.set(page.next_offset);
    }catch{if(this.alive&&version===this.historyVersion)this.error.set('No pudimos cargar el historial de pagos.');}
    finally{if(this.alive&&version===this.historyVersion)this.historyLoading.set(false);}
  }
  async ratesChanged(){
    this.changed.emit();
    await Promise.all([this.load(),this.loadMonth(),this.loadInstallments()]);
  }

  get fixedCurrency() { return accountCurrency(this.accounts, this.account); }
  get movementCurrency() { return this.fixedCurrency ?? this.currency; }

  paymentAccounts() {
    const currency = this.selected()?.moneda;
    return currency ? compatibleAccounts(this.accounts, currency) : this.accounts;
  }

  async save(){
    if(this.saving()||this.loading()||this.paying())return;
    const importe=normalizeAmount(this.amount),nombre=this.name.trim();
    if(!importe||!nombre||[...nombre].length>160||!this.accounts.some(a=>a.id===this.account)||(!this.indefinite&&(!Number.isInteger(this.count)||this.count<1||this.count>600))||!this.first){this.error.set('Revisá nombre, cuenta, importe positivo, primer vencimiento y cantidad de 1 a 600 cuotas.');return;}
    if (this.indefinite && this.first < today().slice(0, 7) + '-01') {
      this.error.set('Elegí un primer vencimiento de este mes o de un mes futuro para el gasto mensual.');
      return;
    }
    const index = !this.indefinite && this.indexed ? this.indexName.trim() : undefined;
    if (index !== undefined && (!index || [...index].length > 80 || /[\x00-\x1f\x7f]/.test(index))) {
      this.error.set('Ingresá un nombre de índice válido.');
      return;
    }
    const system = !this.indefinite && !this.indexed && this.loanSystem ? this.loanSystem : undefined;
    const rate = system ? this.loanRate.trim().replace(',', '.') : undefined;
    if (rate !== undefined && !/^[0-9]{1,18}(\.[0-9]{1,8})?$/.test(rate)) {
      this.error.set('Ingresá la TNA como porcentaje, por ejemplo 12,5.');
      return;
    }
    const value={...(system?{sistema_amortizacion:system,tna:rate}:{}),...(index===undefined?{}:{indice_ajuste:index}),variable:this.indefinite&&this.variable,cuenta_id:this.account,nombre,moneda:this.movementCurrency,importe,categoria:this.category||null,primer_vencimiento:this.first,total_cuotas:this.indefinite?null:this.count};
    if(!this.pending||this.pending.indice_ajuste!==index||this.pending.sistema_amortizacion!==system||Object.entries(value).some(([key,v])=>this.pending![key as keyof Create]!==v))this.pending={id:crypto.randomUUID(),...value};
    const context=this.context;this.saving.set(true);this.error.set('');this.notice.set('');let saved:Commitment|null=null;
    try{saved=await this.auth.accountRequest<Commitment>('POST',this.path+'/commitments',this.pending);}
    catch(error){if(this.alive&&context===this.context)this.error.set(error instanceof HttpErrorResponse&&error.status===403?'No tenés permiso para crear deudas.':system&&error instanceof HttpErrorResponse&&error.status===422?'No se pudo calcular el préstamo. Revisá el capital, la TNA, el plazo y el primer vencimiento.':'No pudimos confirmar el guardado. Reintentá con los mismos datos; no se duplicará el plan.');}
    finally{if(this.alive&&context===this.context)this.saving.set(false);}
    if(saved&&this.alive&&context===this.context){this.clear();this.closeCreate();this.notice.set(saved.total_cuotas===null?'Gasto mensual guardado. No se descontó dinero.':'Deuda guardada con su calendario. No se descontó dinero.');await this.load();await this.loadMonth();await this.loadDrafts();await this.choose(saved);if(saved.indice_ajuste||saved.sistema_amortizacion)this.changed.emit();}
  }
  async pause(item:Commitment){
    if(!this.canLeave()||this.saving()||this.loading()||this.detailLoading()||item.total_cuotas!==null)return;
    const context=this.context;this.saving.set(true);this.error.set('');let saved=false;
    try{
      const row=await this.auth.accountRequest<Commitment>('PATCH',this.path+'/commitments/'+encodeURIComponent(item.id),
        {pausado:!item.pausado,version:item.version??1});
      if(!this.alive||context!==this.context)return;
      this.items.update(rows=>rows.map(current=>current.id===row.id?row:current));
      if(this.selected()?.id===row.id)this.selected.set(row);
      this.notice.set(row.pausado?'Gasto pausado. Sus cuotas existentes se conservan y se pueden pagar.':'Gasto reactivado. Se prepara la cuota del mes actual si corresponde.');
      saved=true;
    }catch(error){if(this.alive&&context===this.context)this.error.set(error instanceof HttpErrorResponse&&error.status===409?'El gasto cambió en otra sesión. Actualizá la lista antes de reintentar.':'No pudimos confirmar el cambio. Actualizá la lista para verificar su estado.');}
    finally{if(this.alive&&context===this.context)this.saving.set(false);}
    if (saved && this.alive && context === this.context) {
      await this.loadMonth();
      if (!this.alive || context !== this.context) return;
      if (!this.draftDirty) await this.loadDrafts(0);
      if (!this.alive || context !== this.context) return;
      if (this.selected()?.id === item.id) await this.loadInstallments();
      if (this.alive && context === this.context) this.changed.emit();
    }
  }
  async skipInstallment(item:Installment){
    if(this.saving()||this.paying()||this.detailLoading()||!this.canLeave()||
       this.draftDirty||item.capital!==undefined||item.pendiente_ajuste||item.pagado!=='0.00'||item.estado==='no_aplica')return;
    if(!window.confirm('¿Marcar esta cuota como «No aplica»? Se conservará en el historial y quedará cerrada para pagos.'))return;
    const context=this.context;
    this.saving.set(true);
    this.error.set('');
    let saved=false;
    try{
      await this.auth.accountRequest('POST',this.path+'/installments/'+encodeURIComponent(item.id)+'/skip',
        {version:item.version??1});
      if(!this.alive||context!==this.context)return;
      this.cancelPayment();
      this.notice.set('Cuota marcada como «No aplica».');
      saved=true;
    }catch(error){
      if(this.alive&&context===this.context){
        this.error.set(error instanceof HttpErrorResponse&&error.status===409
          ?'La cuota tiene pagos o cambió en otra sesión. Actualizá el listado.'
          :'No pudimos confirmar el cambio. Podés reintentar con la misma cuota.');
      }
    }finally{
      if(this.alive&&context===this.context)this.saving.set(false);
    }
    if(saved&&this.alive&&context===this.context){
      await Promise.all([this.load(),this.loadMonth(),this.loadDrafts(0),this.loadInstallments()]);
    }
  }

  canCorrectAmount(debt: Commitment, item: Installment): boolean {
    return !debt.variable && !debt.indice_ajuste && !debt.sistema_amortizacion && item.capital === undefined &&
      !item.estimado && !item.pendiente_ajuste && (item.estado === 'pendiente' || item.estado === 'parcial');
  }

  startAmountCorrection(item: Installment): void {
    const debt = this.selected();
    if (!debt || !this.canCorrectAmount(debt, item) || this.saving() || this.detailLoading() ||
        this.historyLoading() || this.draftDirty || this.hidden() || !this.canLeave()) return;
    this.error.set('');
    this.correctedAmount = item.importe;
    this.correcting.set(item);
  }

  cancelAmountCorrection(): void {
    if (this.saving()) return;
    this.correcting.set(null);
    this.correctedAmount = '';
  }

  async saveAmountCorrection(): Promise<void> {
    const item = this.correcting();
    if (!item || this.saving() || this.hidden()) return;
    const importe = normalizeAmount(this.correctedAmount);
    if (!importe) {
      this.error.set('Ingresá un importe mayor que cero, con hasta dos decimales.');
      return;
    }
    if (cents(importe) < cents(item.pagado)) {
      this.error.set('El nuevo importe debe ser igual o mayor a lo que ya pagaste.');
      return;
    }
    const context = this.context;
    this.error.set('');
    this.notice.set('');
    this.saving.set(true);
    try {
      await this.auth.accountRequest('POST', this.path + '/installments/' + encodeURIComponent(item.id) + '/amount',
        { importe, version: item.version ?? 1 });
    } catch (error) {
      if (this.alive && context === this.context) {
        this.error.set(error instanceof HttpErrorResponse && error.status === 409
          ? 'La cuota cambió, ya se pagó por completo o el nuevo importe es menor a lo pagado. Actualizá las cuotas para revisar.'
          : 'No pudimos confirmar la corrección. Podés reintentar con el mismo importe.');
      }
      return;
    } finally {
      if (this.alive && context === this.context) this.saving.set(false);
    }
    if (!this.alive || context !== this.context) return;
    this.cancelAmountCorrection();
    this.cancelPayment();
    this.notice.set('Importe de la cuota actualizado.');
    this.changed.emit();
    await Promise.all([this.load(), this.loadMonth(), this.loadInstallments()]);
  }
  async refreshPayments(): Promise<void> {
    await this.load();
    await this.loadInstallments();
    await this.loadPayments();
    await this.loadMonth();
  }
  async pay(){
    if (this.correcting()) return;
    const quota=this.quota();if(quota?.estado==='no_aplica')return;if(quota?.pendiente_ajuste){this.error.set('Esperá el ajuste del índice antes de pagar.');return;}if(quota?.estimado){this.error.set('Confirmá el monto estimado antes de registrar pagos.');return;}if(!quota||this.paying()||this.detailLoading()||this.saving()||this.receiptBusy())return;
    const quoteError = this.selected()?.moneda === 'USD' ? manualPaymentRateError(this.paymentQuote) : '';
    if (quoteError) {
      this.error.set(quoteError);
      return;
    }
    const pending=prepareInstallmentPayment(quota.id,{cuenta_id:this.payAccount,fecha:this.payDate,importe:this.payAmount,
      ...(this.selected()?.moneda === 'USD' && this.paymentQuote ? { cotizacion_pago: this.paymentQuote } : {})},
      quota.pendiente,this.paymentAccounts(),this.payPending);
    if(!pending){this.error.set('Elegí una cuenta y un importe positivo que no supere el saldo de la cuota.');return;}
    this.payPending=pending;
    const context=this.context;this.paying.set(true);this.payDirty=true;this.error.set('');this.notice.set('');let saved:Payment|null=null;
    try{saved=await submitInstallmentPayment(this.auth,this.space,pending);}
    catch(error){if(this.alive&&context===this.context)this.error.set(error instanceof HttpErrorResponse&&error.status===409
      ?'El saldo pendiente cambió o el identificador ya fue usado. Actualizá las cuotas para revisar el pago; tu formulario se conserva.'
      :error instanceof HttpErrorResponse&&error.status===403?'No tenés permiso para registrar pagos.'
      :'No pudimos confirmar el pago. Reintentá con los mismos datos; esta solicitud no se duplicará.');}
    finally{if(this.alive&&context===this.context)this.paying.set(false);}
    if(saved&&this.alive&&context===this.context){
      this.payPending=undefined;this.payDirty=false;this.payAmount='';this.lastPayment.set(saved);
      this.notice.set('Pago registrado. El gasto y el saldo de la deuda se actualizaron juntos.');this.changed.emit();
      await this.refreshPayments();
    }
  }
}
