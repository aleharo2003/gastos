import { DOCUMENT } from '@angular/common';
import { HttpErrorResponse } from '@angular/common/http';
import { Component, DestroyRef, inject, input, OnChanges, signal } from '@angular/core';
import { AuthSession } from './auth-session';

@Component({
  selector: 'app-space-export',
  template: `
    <section class="workspace-panel" aria-labelledby="space-export-title">
      <h3 id="space-export-title">Exportar mis datos</h3>
      <p>Descargá un ZIP con tus cuentas, movimientos, categorías y otros datos del espacio en archivos CSV. De los comprobantes se exporta la información del archivo.</p>
      <button type="button" class="secondary" (click)="download()" [disabled]="loading()">
        Descargar ZIP de datos
      </button>
      @if (loading()) {
        <p role="status">Preparando el archivo.</p>
        <button type="button" class="secondary" (click)="cancel()">Cancelar descarga</button>
      }
      @if (cancelled()) { <p role="status">Descarga cancelada.</p> }
      @if (success()) { <p role="status">Descarga iniciada.</p> }
      @if (error()) { <p class="error" role="alert">{{ error() }}</p> }
    </section>
  `,
})
export class SpaceExport implements OnChanges {
  readonly space = input.required<string>();
  readonly loading = signal(false);
  readonly success = signal(false);
  readonly cancelled = signal(false);
  readonly error = signal('');
  private readonly auth = inject(AuthSession);
  private readonly document = inject(DOCUMENT);
  private request?: AbortController;

  constructor() {
    inject(DestroyRef).onDestroy(() => this.abortDownload());
  }

  ngOnChanges(): void {
    this.abortDownload();
    this.loading.set(false);
    this.success.set(false);
    this.cancelled.set(false);
    this.error.set('');
  }

  cancel(): void {
    if (!this.request) return;
    this.abortDownload();
    this.loading.set(false);
    this.cancelled.set(true);
  }

  private abortDownload(): void {
    const request = this.request;
    this.request = undefined;
    request?.abort();
  }

  async download(): Promise<void> {
    if (this.loading()) return;
    const space = this.space();
    const request = new AbortController();
    this.request = request;
    this.loading.set(true);
    this.success.set(false);
    this.cancelled.set(false);
    this.error.set('');
    try {
      const archive = await this.auth.downloadSpaceExport(space, request.signal);
      if (this.request !== request || this.space() !== space) return;
      if (archive.type !== 'application/zip' || archive.size < 22) throw new Error('Archivo inválido');
      const url = URL.createObjectURL(archive);
      const link = this.document.createElement('a');
      try {
        link.href = url;
        link.download = 'piggo-datos.zip';
        this.document.body.appendChild(link);
        link.click();
        this.success.set(true);
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 1_000);
      }
    } catch (error) {
      if (this.request !== request || this.space() !== space) return;
      const status = error instanceof HttpErrorResponse ? error.status : 0;
      if (status === 403) this.error.set('Solo el titular del espacio puede descargar los datos.');
      else if (status === 413) this.error.set('Los datos superan el tamaño permitido para esta descarga.');
      else this.error.set('No pudimos descargar los datos. Volvé a intentar.');
    } finally {
      if (this.request === request) {
        this.request = undefined;
        this.loading.set(false);
      }
    }
  }
}
