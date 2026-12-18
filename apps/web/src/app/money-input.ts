import { Directive, ElementRef, forwardRef, inject } from '@angular/core';
import { ControlValueAccessor, NG_VALUE_ACCESSOR } from '@angular/forms';

const editableAmount = /^-?\d*(?:\.\d*)?$/;
const groupedInteger = /^-?\d{1,3}(?:\.\d{3})+$/;

function display(value: string): string {
  if (!editableAmount.test(value)) return value;
  const [whole, fraction] = value.split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, '.');
  return fraction === undefined ? grouped : grouped + ',' + fraction;
}

function canonical(value: string, incremental: boolean): string {
  if (value.includes(',')) {
    const [whole, fraction, extra] = value.split(',');
    if (extra === undefined && (incremental
      ? /^-?[\d.]*$/.test(whole) && /^[\d.]*$/.test(fraction)
      : (/^-?\d*$/.test(whole) || groupedInteger.test(whole)) && /^\d*$/.test(fraction))) {
      return whole.replaceAll('.', '') + '.' + fraction.replaceAll('.', '');
    }
  }
  if (groupedInteger.test(value) || (incremental && /^-?[\d.]*$/.test(value))) return value.replaceAll('.', '');
  return value;
}

@Directive({
  selector: 'input[appMoneyInput][ngModel]',
  providers: [{ provide: NG_VALUE_ACCESSOR, useExisting: forwardRef(() => MoneyInput), multi: true }],
  host: {
    '(beforeinput)': 'beforeInput($event)',
    '(input)': 'handleInput($event)',
    '(blur)': 'onTouched()',
  },
})
export class MoneyInput implements ControlValueAccessor {
  private readonly element = inject<ElementRef<HTMLInputElement>>(ElementRef).nativeElement;
  private rendered = '';
  private onChange: (value: string) => void = () => {};
  onTouched: () => void = () => {};

  writeValue(value: string | null | undefined): void {
    this.render(value?.replace(',', '.') ?? '');
  }

  registerOnChange(fn: (value: string) => void): void { this.onChange = fn; }
  registerOnTouched(fn: () => void): void { this.onTouched = fn; }
  setDisabledState(disabled: boolean): void { this.element.disabled = disabled; }

  beforeInput(event: InputEvent): void {
    if (event.cancelable && event.inputType?.startsWith('insert') &&
      typeof event.data === 'string' && /[^\d.,-]/.test(event.data)) {
      event.preventDefault();
      return;
    }
    const { selectionStart: caret, selectionEnd, value } = this.element;
    if (caret === null || caret !== selectionEnd || !event.cancelable || value !== this.rendered) return;
    const backward = event.inputType === 'deleteContentBackward' && value[caret - 1] === '.';
    const forward = event.inputType === 'deleteContentForward' && value[caret] === '.';
    if (!backward && !forward) return;
    event.preventDefault();
    const position = backward ? caret - 2 : caret;
    this.commit(value.slice(0, position) + value.slice(position + 2), position, true);
  }

  handleInput(event: InputEvent): void {
    let value = this.element.value;
    const caret = this.element.selectionStart ?? value.length;
    const typing = event.inputType === 'insertText';
    if (typing && event.data === '.' && value[caret - 1] === '.') {
      value = value.slice(0, caret - 1) + (value.includes(',') ? '' : ',') + value.slice(caret);
    }
    const incremental = (typing || event.inputType?.startsWith('delete')) && this.rendered.includes('.');
    this.commit(value, caret, !!incremental);
  }

  private commit(value: string, caret: number, incremental: boolean): void {
    const candidate = canonical(value, incremental);
    const normalized = candidate.replace(/^(-?)\.(?=\d*$)/, (_point, sign: string) => sign + '0.');
    if (!editableAmount.test(normalized)) {
      this.element.value = this.rendered;
      const position = Math.min(caret, this.rendered.length);
      this.element.setSelectionRange(position, position);
      return;
    }
    const previous = this.element.value;
    const formatted = display(normalized);
    let tokens = value.slice(0, caret).replaceAll('.', '').length;
    if (normalized === value && editableAmount.test(value) && value.slice(0, caret).includes('.')) tokens++;
    if (candidate !== normalized) tokens++;
    this.render(normalized);
    if (formatted !== previous) {
      let position = 0;
      while (position < formatted.length && tokens > 0) {
        if (formatted[position] !== '.') tokens--;
        position++;
      }
      this.element.setSelectionRange(position, position);
    }
    this.onChange(normalized);
  }

  private render(value: string): void {
    this.rendered = display(value);
    if (this.element.value !== this.rendered) this.element.value = this.rendered;
  }
}
