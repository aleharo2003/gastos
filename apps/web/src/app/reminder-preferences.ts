import { Component, computed, DestroyRef, inject, Input, OnChanges, output, signal, SimpleChanges } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { PushDevice } from './push-device';
import { AuthSession } from './auth-session';

type Preferences = {
  canal: 'ninguno' | 'email' | 'push';
  dias_anticipacion: number;
  hora_local: string;
  vencimientos: boolean;
  vencidas: boolean;
  resumen_semanal: boolean;
  exceso_presupuesto?: boolean;
  dia_resumen_semanal?: number;
};

@Component({
  selector: 'app-reminder-preferences',
  imports: [FormsModule, PushDevice],
  templateUrl: './reminder-preferences.html',
  styleUrls: ['./planning.css', './reminder-preferences.css'],
})
export class ReminderPreferences implements OnChanges {
  @Input({ required: true }) space = '';
  @Input() active = false;
  readonly changed = output<void>();
  private readonly auth = inject(AuthSession);
  private readonly destroy = inject(DestroyRef);
  private generation = 0;

  protected readonly weekdays = ['Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado', 'Domingo'];
  private readonly saved = signal<Preferences | null>(null);
  protected readonly savedChannel = computed(() => this.saved()?.canal ?? null);
  protected draft: Preferences | null = null;
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly notice = signal('');

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['space']) {
      this.generation++;
      this.draft = null;
      this.saved.set(null);
      this.loading.set(false);
      this.saving.set(false);
      this.error.set('');
      this.notice.set('');
    }
    if (this.active && !this.hasChanges) void this.load();
  }

  private get path(): string {
    return '/api/spaces/' + encodeURIComponent(this.space) + '/reminder-preferences';
  }

  private current(generation: number): boolean {
    return !this.destroy.destroyed && this.generation === generation;
  }

  protected async load(): Promise<void> {
    if (!this.space || this.loading() || this.saving() || this.hasChanges) return;
    const generation = this.generation;
    this.loading.set(true);
    this.error.set('');
    try {
      const data = await this.auth.accountRequest<Preferences>('GET', this.path);
      if (this.current(generation) && !this.hasChanges) {
        this.draft = { ...data };
        this.saved.set(data);
      }
    } catch {
      if (this.current(generation)) this.error.set('No pudimos cargar tus preferencias.');
    } finally {
      if (this.current(generation)) this.loading.set(false);
    }
  }

  protected get hasChanges(): boolean {
    const saved = this.saved();
    return !!this.draft && !!saved && JSON.stringify(this.draft) !== JSON.stringify(saved);
  }

  protected discardChanges(): void {
    const saved = this.saved();
    if (!saved || this.saving()) return;
    this.draft = { ...saved };
    this.error.set('');
    this.notice.set('');
  }

  protected clearSavedNotice(): void {
    this.notice.set('');
  }

  protected async save(): Promise<void> {
    if (!this.draft || this.saving() || this.loading() || !this.hasChanges) return;
    const days = this.draft.dias_anticipacion;
    if (!Number.isInteger(days) || days < 0 || days > 30) {
      this.notice.set('');
      this.error.set('Ingresá un número entero de días de anticipación entre 0 y 30.');
      return;
    }
    const generation = this.generation;
    this.saving.set(true);
    this.notice.set('');
    this.error.set('');
    try {
      const data = await this.auth.accountRequest<Preferences>('POST', this.path, { ...this.draft });
      if (!this.current(generation)) return;
      this.draft = { ...data };
      this.saved.set(data);
      this.notice.set('Preferencias guardadas.');
      this.changed.emit();
    } catch {
      if (this.current(generation)) this.error.set('No pudimos guardar tus preferencias. Tus cambios siguen en el formulario.');
    } finally {
      if (this.current(generation)) this.saving.set(false);
    }
  }
}
