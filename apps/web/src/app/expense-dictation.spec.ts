import { decodeExpenseDictation, spokenAmount } from './expense-dictation';

describe('Dictado de gastos', () => {
  it('separa monto, cuenta, categoría y descripción en argentino', () => {
    expect(decodeExpenseDictation('Gasté doce mil quinientos pesos con Mercado Pago, categoría Alimentos, descripción Compra para la cena.'))
      .toEqual({ amount: '12500', currency: 'ARS', account: 'Mercado Pago', category: 'Alimentos', description: 'Compra para la cena' });
    expect(decodeExpenseDictation('Monto 12.500,50 pesos, cuenta Efectivo, categoría Alimentos, descripción Cena').amount)
      .toBe('12500,50');
  });

  it('interpreta igual los centavos dictados como palabras o dígitos', () => {
    const cases = [
      ['treinta con cinco', '30,05'],
      ['treinta con 5', '30,05'],
      ['treinta con 05', '30,05'],
      ['treinta con cero cinco', '30,05'],
      ['treinta coma cinco', '30,5'],
      ['treinta coma 5', '30,5'],
      ['treinta coma cero cinco', '30,05'],
      ['treinta coma 05', '30,05'],
      ['treinta coma cinco cero', '30,50'],
    ];
    for (const [spoken, amount] of cases) {
      expect(decodeExpenseDictation(`Gasté ${spoken} pesos, cuenta Banco, categoría Alimentos, descripción prueba`))
        .toEqual({ amount, currency: 'ARS', account: 'Banco', category: 'Alimentos', description: 'prueba' });
    }
    expect(spokenAmount('treinta coma cero cinco seis')).toBe('');
    expect(spokenAmount('treinta con cien')).toBe('');
    expect(decodeExpenseDictation('Gasté treinta con 123 pesos, cuenta Banco, categoría Alimentos, descripción prueba'))
      .toMatchObject({ amount: '', account: 'Banco' });
  });

  it('deja vacíos los datos que no pudo interpretar', () => {
    expect(decodeExpenseDictation('unos cuantos dólares').amount).toBe('');
    expect(decodeExpenseDictation('Gasté dos mil pesos').category).toBe('');
    expect(spokenAmount('treinta coma cinco')).toBe('30,5');
    expect(spokenAmount('treinta con cinco')).toBe('30,05');
    expect(spokenAmount('treinta y dos y cinco')).toBe('');
    expect(decodeExpenseDictation('Gasté treinta con cincuenta pesos con Mercado Pago, categoría Alimentos, descripción merienda'))
      .toMatchObject({ amount: '30,50', account: 'Mercado Pago', currency: 'ARS' });
  });
});
