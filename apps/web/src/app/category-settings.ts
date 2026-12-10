import { HttpErrorResponse } from '@angular/common/http';
import { Component, ElementRef, OnInit, inject, input, signal, viewChild } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { AuthSession } from './auth-session';
import { CategoryCatalog, CategoryKind, MovementCategory, categoryPath } from './category-catalog';

@Component({
  selector: 'app-category-settings',
  imports: [FormsModule],
  templateUrl: './category-settings.html',
  styleUrl: './category-settings.css',
})
export class CategorySettings implements OnInit {
  readonly space = input.required<string>();
  readonly busy = signal(false);
  readonly ready = signal(false);
  readonly error = signal('');
  readonly listError = signal('');
  readonly notice = signal('');
  readonly duplicate = signal<MovementCategory | null>(null);
  private readonly auth = inject(AuthSession);
  private readonly catalog = inject(CategoryCatalog);
  private pending?: { id: string; kind: CategoryKind; name: string; color: string };
  private readonly nameInput = viewChild<ElementRef<HTMLInputElement>>('categoryName');
  kind: CategoryKind = 'gasto';
  query = '';
  name = '';
  color = '#64748b';
  editing: MovementCategory | null = null;

  ngOnInit(): void { void this.load(); }

  rows(): readonly MovementCategory[] {
    return this.catalog.categories(this.space(), this.kind);
  }

  setKind(kind: CategoryKind): void {
    if (kind === this.kind || this.busy()) return;
    this.kind = kind;
    this.query = '';
    this.reset();
  }

  filteredRows(): readonly MovementCategory[] {
    const normalize = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').toLocaleLowerCase('es');
    const query = normalize(this.query.trim());
    return this.rows().filter(row => normalize(row.nombre).includes(query));
  }

  async load(): Promise<void> {
    if (this.busy()) return;
    this.busy.set(true);
    try { await this.refreshList(); }
    finally { this.busy.set(false); }
  }

  private async refreshList(): Promise<void> {
    this.listError.set('');
    try {
      await this.catalog.refresh(this.space());
      this.ready.set(true);
    } catch {
      this.listError.set('No pudimos actualizar la lista de categorías.');
    }
  }

  reset(): void {
    this.name = '';
    this.color = '#64748b';
    this.editing = null;
    this.pending = undefined;
    this.duplicate.set(null);
    this.error.set('');
    this.notice.set('');
  }

  edit(row: MovementCategory): void {
    this.reset();
    this.editing = row;
    this.name = row.nombre;
    this.color = row.color ?? '#64748b';
    this.nameInput()?.nativeElement.focus();
  }

  async save(): Promise<void> {
    const name = this.name.trim();
    if (!name || this.busy()) return;
    const current = this.editing;
    if (current) {
      await this.change(current, name, this.color, current.activa);
      return;
    }
    if (!this.pending || this.pending.kind !== this.kind || this.pending.name !== name || this.pending.color !== this.color) {
      this.pending = { id: crypto.randomUUID(), kind: this.kind, name, color: this.color };
    }
    await this.write('POST', categoryPath(this.space()),
      { id: this.pending.id, tipo: this.kind, nombre: name, color: this.color }, name);
  }

  async toggle(row: MovementCategory): Promise<void> {
    if (!this.busy()) await this.change(row, row.nombre, row.color, !row.activa);
  }

  private async change(row: MovementCategory, name: string, color: string | null, active: boolean): Promise<void> {
    const url = categoryPath(this.space()) + '/' + row.tipo + '/' + encodeURIComponent(row.id);
    await this.write('PATCH', url, { nombre: name, color, activa: active }, name);
  }

  private async write(method: 'POST' | 'PATCH', url: string, body: unknown, name: string): Promise<void> {
    this.busy.set(true);
    this.error.set('');
    this.notice.set('');
    this.duplicate.set(null);
    try {
      await this.auth.accountRequest<MovementCategory>(method, url, body);
      this.reset();
      this.notice.set('Categoría guardada.');
      await this.refreshList();
    } catch (error) {
      if (error instanceof HttpErrorResponse && error.status === 409) {
        // El conflicto puede venir de un cambio guardado desde otra sesión.
        await this.catalog.refresh(this.space()).catch(() => {});
        const normalized = (value: string) => value.toLocaleLowerCase('es').replace(/\s+/g, '');
        this.duplicate.set(this.rows().find(row => row.id !== this.editing?.id && normalized(row.nombre) === normalized(name)) ?? null);
        this.error.set('Ya existe una categoría con ese nombre.');
      } else {
        this.error.set(error instanceof HttpErrorResponse && error.status === 403
          ? 'No tenés permiso para editar las categorías.'
          : 'No pudimos actualizar las categorías. Volvé a intentar.');
      }
    } finally {
      this.busy.set(false);
    }
  }
}
