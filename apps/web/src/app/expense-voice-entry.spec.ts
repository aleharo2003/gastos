import { TestBed } from '@angular/core/testing';
import { ExpenseVoiceEntry } from './expense-voice-entry';

type Result = { results: { transcript: string }[][] };
class FakeRecognition {
  static sessions: FakeRecognition[] = [];
  static failStart = false;
  lang = '';
  onresult: ((event: Result) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  constructor() { FakeRecognition.sessions.push(this); }
  start() { if (FakeRecognition.failStart) throw new Error('microphone unavailable'); }
  abort() {}
  result(transcript: string) { this.onresult?.({ results: [[{ transcript }]] }); }
}

describe('Revisión de un gasto dictado', () => {
  beforeEach(() => {
    FakeRecognition.sessions = [];
    FakeRecognition.failStart = false;
    vi.stubGlobal('SpeechRecognition', undefined);
    vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
  });
  afterEach(() => vi.unstubAllGlobals());

  async function setup() {
    const fixture = TestBed.createComponent(ExpenseVoiceEntry);
    fixture.componentRef.setInput('accounts', [{ id: 'bank', nombre: 'Banco', moneda: 'ARS' }]);
    fixture.componentRef.setInput('categories', [{ id: 'food', label: 'Alimentos' }]);
    const component = fixture.componentInstance;
    const submitted = vi.fn();
    component.submitted.subscribe(submitted);
    const screen: HTMLElement = fixture.nativeElement;
    const refresh = async () => { fixture.detectChanges(); await fixture.whenStable(); fixture.detectChanges(); };
    const record = async () => {
      screen.querySelector<HTMLButtonElement>('button')!.click();
      await refresh();
      return FakeRecognition.sessions.at(-1)!;
    };
    const confirm = () => screen.querySelector<HTMLButtonElement>('button[type="submit"]');
    await refresh();
    return { component, screen, submitted, refresh, record, confirm };
  }

  const oldDraft = 'Gasté treinta con cinco pesos, cuenta Banco, categoría Alimentos, descripción cena anterior';
  const newDraft = 'Gasté cuarenta pesos, cuenta Banco, categoría Alimentos, descripción almuerzo';

  it.each(['no-speech', 'not-allowed', 'empty', 'start-failed'])(
    'un intento nuevo (%s) no permite confirmar el dictado anterior', async (failure) => {
      const { component, screen, submitted, refresh, record, confirm } = await setup();
      const first = await record();
      first.result(oldDraft);
      first.onend?.();
      await refresh();
      expect(component.draft()?.amount).toBe('30,05');
      expect(confirm()?.disabled).toBe(false);

      FakeRecognition.failStart = failure === 'start-failed';
      const second = await record();
      expect(component.draft()).toBeNull();
      expect(confirm()).toBeNull();
      if (failure !== 'empty' && failure !== 'start-failed') second.onerror?.({ error: failure });
      second.onend?.();
      await refresh();
      expect(component.listening()).toBe(false);
      expect(confirm()).toBeNull();
      expect(screen.textContent).toMatch(/No se detectó voz|No pudimos reconocer|No se habilitó el micrófono|No se pudo abrir el micrófono/);
      component.confirm();
      expect(submitted).not.toHaveBeenCalled();

      FakeRecognition.failStart = false;
      const third = await record();
      third.result(newDraft);
      third.onend?.();
      await refresh();
      expect(screen.textContent).toContain('Fecha de hoy · Personas: General');
      const description = screen.querySelector<HTMLInputElement>('[name="voiceDescription"]')!;
      description.value = 'almuerzo corregido';
      description.dispatchEvent(new Event('input'));
      await refresh();
      expect(confirm()?.disabled).toBe(false);
      confirm()!.click();
      await refresh();
      expect(submitted).toHaveBeenCalledExactlyOnceWith({
        amount: '40', account: 'bank', category: 'food', currency: 'ARS', description: 'almuerzo corregido',
      });
    },
  );

  it('un error tras un resultado cancela la sesión e invalida sus callbacks pendientes', async () => {
    const { component, submitted, refresh, record, confirm } = await setup();
    const first = await record();
    first.result(oldDraft);
    const lateResult = first.onresult!;
    const lateEnd = first.onend!;
    first.onerror?.({ error: 'network' });
    lateResult({ results: [[{ transcript: oldDraft }]] });
    lateEnd();
    await refresh();
    expect(component.listening()).toBe(false);
    expect(confirm()).toBeNull();
    expect(component.message()).toContain('No pudimos reconocer');
    component.confirm();
    expect(submitted).not.toHaveBeenCalled();
  });

  it('cancelar una grabación o recibir eventos tardíos no recupera el borrador', async () => {
    const { component, screen, submitted, refresh, record, confirm } = await setup();
    const first = await record();
    first.result(oldDraft);
    // A cancellation before onend must not leave an expense ready to confirm.
    const staleResult = first.onresult!;
    const staleEnd = first.onend!;
    await refresh();
    screen.querySelector<HTMLButtonElement>('button')!.click();
    await refresh();
    expect(component.listening()).toBe(false);
    expect(confirm()).toBeNull();
    const second = await record();
    staleResult({ results: [[{ transcript: oldDraft }]] });
    staleEnd();
    await refresh();
    expect(component.listening()).toBe(true);
    expect(confirm()).toBeNull();
    second.result(newDraft);
    second.onend?.();
    await refresh();
    confirm()!.click();
    expect(submitted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ amount: '40' }));
  });
});
