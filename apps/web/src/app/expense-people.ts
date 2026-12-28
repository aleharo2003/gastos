import { Component, DestroyRef, inject, input, model, OnInit, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { HttpErrorResponse } from '@angular/common/http';
import { AuthSession } from './auth-session';
import { installmentLocalDate } from './installment-date';
import { cents, money } from './money-reference';

type Person = { id: string; nombre: string };
type PersonTotal = { persona_id: string | null; moneda: string; total: string };
type PeopleReport = { personas: Person[]; totales?: PersonTotal[] };

@Component({
  selector: 'app-expense-person-picker',
  template: `
    <details #picker [open]="expanded()" (toggle)="picker.open && load()">
      <summary>Personas · {{ selected().length ? selected().length + ' seleccionadas' : 'General' }}</summary>
      <fieldset [disabled]="disabled()">
        <legend>¿Para quién fue el gasto?</legend>
        <label><input type="radio" [checked]="!selected().length" (change)="selected.set([])"> General</label>
        @for (person of people(); track person.id) {
          <label>
            <input type="checkbox" [checked]="selected().includes(person.id)"
              [disabled]="selected().length >= 25 && !selected().includes(person.id)"
              (change)="toggle(person.id)">
            {{ person.nombre }}
          </label>
        }
        @if (loading()) { <p role="status">Cargando personas…</p> }
        @else if (error()) { <button type="button" (click)="load()">Reintentar personas</button> }
        @else if (!people().length) { <p>Agregá personas en Configuración → Personas.</p> }
      </fieldset>
    </details>
  `,
  styles: [`fieldset { border: 0; margin: 0; padding: .25rem .75rem; min-width: 0; }
    legend { font-weight: 650; margin-block: .375rem; }
    label { display: flex; align-items: center; gap: .5rem; min-height: 44px; cursor: pointer; }
    input { inline-size: 1.15rem; block-size: 1.15rem; }
    p { margin-block: .5rem; }`],
})
export class ExpensePersonPicker {
  readonly space = input.required<string>();
  readonly disabled = input(false);
  readonly expanded = input(false);
  readonly selected = model<string[]>([]);
  readonly people = signal<Person[]>([]);
  readonly loading = signal(false);
  readonly error = signal(false);
  private readonly auth = inject(AuthSession);
  private readonly destroy = inject(DestroyRef);

  async load(): Promise<void> {
    if (this.loading()) return;
    this.loading.set(true);
    this.error.set(false);
    try {
      const report = await this.auth.accountRequest<PeopleReport>('GET',
        `/api/spaces/${encodeURIComponent(this.space())}/expense-people`);
      if (!this.destroy.destroyed) this.people.set(report.personas);
    } catch {
      if (!this.destroy.destroyed) this.error.set(true);
    } finally {
      if (!this.destroy.destroyed) this.loading.set(false);
    }
  }

  toggle(id: string): void {
    const current = this.selected();
    this.selected.set(current.includes(id) ? current.filter(value => value !== id) : [...current, id]);
  }
}

@Component({
  selector: 'app-expense-people',
  imports: [FormsModule],
  template: `
    @if (manage()) {
      <h3 id="people-settings-title">Personas</h3>
      <p>Asigná gastos individuales o compartidos a las personas de tu espacio.</p>
      @if (error()) {
        <p role="alert">{{ error() }}</p>
        @if (!report()) { <button type="button" (click)="load()">Volver a intentar</button> }
      }
      @if (loading()) { <p role="status">Cargando personas…</p> }
      @if (report(); as result) {
        <div class="people-settings-layout">
          <form (ngSubmit)="save()" aria-labelledby="person-editor-title">
            <h4 id="person-editor-title">{{ editingId ? 'Editar persona' : 'Nueva persona' }}</h4>
            <label for="expense-person-name">Nombre</label>
            <input #personName id="expense-person-name" name="name" [(ngModel)]="name" maxlength="80"
              required [disabled]="saving()" placeholder="Por ejemplo, Ale">
            <div class="person-actions">
              <button type="submit" [disabled]="saving() || !name.trim()">{{ saving() ? 'Guardando…' : 'Guardar persona' }}</button>
              @if (editingId) { <button type="button" (click)="reset()" [disabled]="saving()">Cancelar</button> }
            </div>
            @if (notice()) { <p role="status">{{ notice() }}</p> }
          </form>
          <div>
            <h4>Personas guardadas</h4>
            <ul class="person-totals">
              @for (person of result.personas; track person.id) {
                <li><strong>{{ person.nombre }}</strong>
                  <button type="button" (click)="edit(person); personName.focus()" [disabled]="saving()"
                    [attr.aria-label]="'Editar a ' + person.nombre">Editar</button>
                </li>
              } @empty { <li>Todavía no agregaste personas.</li> }
            </ul>
          </div>
        </div>
      }
    } @else {
    <h3>Gastos por persona</h3>
    <label for="expense-people-month">Mes</label>
    <input id="expense-people-month" type="month" [ngModel]="month"
      (ngModelChange)="month = $event; load()" [disabled]="saving()">
    @if (error()) { <p role="alert">{{ error() }}</p> }
    @if (loading()) { <p role="status">Cargando gastos por persona…</p> }
    @else if (report() && loadedMonth() === month) {
      @let result = report()!;
      @if (amountsHidden()) { <p>Importes ocultos.</p> }
      @else if (result.totales?.length) {
        <p>Los gastos compartidos se reparten en partes iguales.</p>
        <ul class="person-totals">
          @for (row of result.totales; track (row.persona_id ?? 'general') + row.moneda) {
            <li><span>{{ nameOf(row.persona_id) }}</span><strong>{{ row.moneda }} {{ showAmount(row.total) }}</strong></li>
          }
        </ul>
      } @else if (month) { <p>No hay gastos para este mes.</p> }
    }
    }
  `,
  styles: [`.people-settings-layout { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 17rem), 1fr)); gap: 1.25rem; }
    form { display: grid; gap: .5rem; align-self: start; padding: 1rem; background: var(--g-surface); border: 1px solid var(--g-border); border-radius: .75rem; }
    h4 { margin: 0 0 .5rem; }
    .person-actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    button, input { min-height: 2.5rem; }
    .person-totals { list-style: none; margin: .75rem 0; padding: 0; }
    .person-totals li { display: flex; justify-content: space-between; flex-wrap: wrap; gap: .5rem; padding: .5rem 0;
      border-block-end: 1px solid var(--g-border); }
    label { font-weight: 700; }
    input { padding-inline: .5rem; color: var(--g-ink); background: var(--g-surface); border: 1px solid var(--g-border); border-radius: .5rem; }
    button { padding-inline: .75rem; color: var(--g-accent); background: var(--g-surface); border: 1px solid var(--g-border); border-radius: .5rem; cursor: pointer; }`],
})
export class ExpensePeople implements OnInit {
  readonly space = input.required<string>();
  readonly amountsHidden = input(false);
  readonly manage = input(false);
  readonly notice = signal('');
  readonly report = signal<PeopleReport | null>(null);
  readonly loading = signal(false);
  readonly loadedMonth = signal<string | null>(null);
  readonly saving = signal(false);
  readonly error = signal('');
  month = installmentLocalDate().slice(0, 7);
  name = '';
  editingId: string | null = null;
  private draftId: string | null = null;
  private version = 0;
  private readonly auth = inject(AuthSession);
  private readonly destroy = inject(DestroyRef);

  private get path(): string { return `/api/spaces/${encodeURIComponent(this.space())}/expense-people`; }

  ngOnInit(): void { void this.load(); }

  showAmount(value: string): string { return money(cents(value)); }

  nameOf(id: string | null): string {
    return id === null ? 'General' : this.report()?.personas.find(person => person.id === id)?.nombre ?? 'Persona';
  }

  edit(person: Person): void {
    this.notice.set('');
    this.editingId = person.id;
    this.name = person.nombre;
    this.error.set('');
  }

  reset(): void { this.editingId = null; this.draftId = null; this.name = ''; }

  async load(): Promise<void> {
    const version = ++this.version;
    this.loading.set(true);
    this.error.set('');
    try {
      const month = this.manage() ? '' : this.month;
      const query = month ? '?mes=' + encodeURIComponent(month) : '';
      const data = await this.auth.accountRequest<PeopleReport>('GET', this.path + query);
      if (!this.destroy.destroyed && version === this.version) {
        this.report.set(data);
        this.loadedMonth.set(month);
      }
    } catch {
      if (!this.destroy.destroyed && version === this.version) this.error.set(this.manage() ? 'No pudimos cargar las personas.' : 'No pudimos cargar las personas y sus gastos.');
    } finally {
      if (!this.destroy.destroyed && version === this.version) this.loading.set(false);
    }
  }

  async save(): Promise<void> {
    const nombre = this.name.trim();
    if (!nombre || this.saving()) return;
    if (nombre.toLowerCase() === 'general') {
      this.error.set('General ya existe para los gastos sin asignar.');
      return;
    }
    this.saving.set(true);
    this.notice.set('');
    this.error.set('');
    try {
      const id = this.editingId ?? (this.draftId ??= crypto.randomUUID());
      await this.auth.accountRequest('POST', this.path, { id, nombre });
      if (this.destroy.destroyed) return;
      this.reset();
      this.notice.set('Persona guardada.');
      await this.load();
    } catch (error) {
      if (!this.destroy.destroyed) this.error.set(error instanceof HttpErrorResponse && error.status === 409
        ? 'El nombre ya está en uso o alcanzaste el límite de personas del espacio.'
        : 'No pudimos guardar la persona. Volvé a intentar.');
    } finally {
      if (!this.destroy.destroyed) this.saving.set(false);
    }
  }
}
