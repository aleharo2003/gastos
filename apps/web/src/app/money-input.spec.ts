import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { FormsModule } from '@angular/forms';
import { MoneyInput } from './money-input';

@Component({
  imports: [FormsModule, MoneyInput],
  template: '<input inputmode="decimal" appMoneyInput [(ngModel)]="amount">',
})
class Example {
  amount = '';
}

describe('Formato de importes', () => {
  async function setup(initial = '') {
    const fixture = TestBed.createComponent(Example);
    const model = fixture.componentInstance;
    model.amount = initial;
    fixture.detectChanges();
    await fixture.whenStable();
    const field: HTMLInputElement = fixture.nativeElement.querySelector('input');
    const edit = (value: string, caret: number, inputType: string, data?: string) => {
      field.value = value;
      field.setSelectionRange(caret, caret);
      field.dispatchEvent(new InputEvent('input', { inputType, data, bubbles: true }));
    };
    return { field, model, edit };
  }

  it('agrupa mientras se escribe y conserva el cursor al insertar en el medio', async () => {
    const { field, model, edit } = await setup('125');
    edit('1250', 4, 'insertText', '0');
    expect(field.value).toBe('1.250');
    expect(field.selectionStart).toBe(5);
    edit('1.2950', 4, 'insertText', '9');
    expect(field.value).toBe('12.950');
    expect(field.selectionStart).toBe(4);
    expect(model.amount).toBe('12950');
    edit('12.950,75', 9, 'insertText', '5');
    expect(field.value).toBe('12.950,75');
    expect(model.amount).toBe('12950.75');
  });

  it('formatea un valor cargado y admite importes pegados con moneda de precisión mayor', async () => {
    const { field, model, edit } = await setup('-1234.56');
    expect(field.value).toBe('-1.234,56');
    edit('1.234.567,8901', 14, 'insertFromPaste');
    expect(field.value).toBe('1.234.567,8901');
    expect(model.amount).toBe('1234567.8901');
  });

  it('acepta el punto decimal del teclado numérico y la coma sin cero inicial', async () => {
    const { field, model, edit } = await setup('1200');
    edit('1.200.', 6, 'insertText', '.');
    expect(field.value).toBe('1.200,');
    expect(model.amount).toBe('1200.');
    edit(',50', 3, 'insertFromPaste');
    expect(field.value).toBe('0,50');
    expect(model.amount).toBe('0.50');
  });

  it('rechaza texto escrito o pegado sin perder el importe anterior', async () => {
    const { field, model, edit } = await setup('1234.56');
    const typing = new InputEvent('beforeinput', {
      inputType: 'insertText', data: 'L', cancelable: true,
    });
    field.dispatchEvent(typing);
    expect(typing.defaultPrevented).toBe(true);

    edit('Luz 2000', 8, 'insertFromPaste');
    expect(field.value).toBe('1.234,56');
    expect(model.amount).toBe('1234.56');
    edit('2.500,20', 8, 'insertFromPaste');
    expect(field.value).toBe('2.500,20');
    expect(model.amount).toBe('2500.20');
  });

  it('borra un dígito al retroceder sobre un separador de miles', async () => {
    const { field, model } = await setup('1234');
    field.setSelectionRange(2, 2);
    const backspace = new InputEvent('beforeinput', { inputType: 'deleteContentBackward', cancelable: true });
    field.dispatchEvent(backspace);
    expect(backspace.defaultPrevented).toBe(true);
    expect(field.value).toBe('234');
    expect(model.amount).toBe('234');
  });
});
