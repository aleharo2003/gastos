import { Injectable, signal } from '@angular/core';
const themes = [
  { id: 'system', label: 'Dispositivo' },
  { id: 'light', label: 'Claro' },
  { id: 'dark', label: 'Oscuro' },
  { id: 'ocean', label: 'Océano' },
  { id: 'forest', label: 'Bosque' },
  { id: 'christmas', label: 'Navidad' },
  { id: 'cobalt', label: 'Cobalto' },
  { id: 'piglet', label: 'Chanchito' },
  { id: 'jungle', label: 'Selva' },
] as const;

export type ThemeMode = typeof themes[number]['id'];

export function validTheme(value: unknown): ThemeMode {
  return themes.find(theme => theme.id === value)?.id ?? 'system';
}
@Injectable({providedIn: 'root'})
export class Theme {
  readonly options = themes;
  readonly mode = signal<ThemeMode>('system');
  constructor() {
    let saved: unknown = 'system';
    try { saved = localStorage.getItem('gastos.theme'); } catch { /* Storage may be disabled. */ }
    this.apply(validTheme(saved));
  }
  set(value: string): void {
    const mode = validTheme(value);
    this.apply(mode);
    try { localStorage.setItem('gastos.theme', mode); } catch { /* Keep the in-memory choice. */ }
  }
  private apply(mode: ThemeMode): void {
    this.mode.set(mode);
    document.documentElement.dataset['theme'] = mode;
  }
}
