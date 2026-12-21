export type DictatedExpense = {
  amount: string;
  currency: 'ARS' | 'USD' | 'EUR' | '';
  account: string;
  category: string;
  description: string;
};

export function voiceKey(value: string): string {
  return value.trim().normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ');
}

const units = [
  'cero uno dos tres cuatro cinco seis siete ocho nueve',
  'diez once doce trece catorce quince dieciseis diecisiete dieciocho diecinueve',
  'veinte veintiuno veintidos veintitres veinticuatro veinticinco veintiseis veintisiete veintiocho veintinueve',
].join(' ').split(' ');
const tens = 'treinta cuarenta cincuenta sesenta setenta ochenta noventa'.split(' ');
const hundreds = 'ciento doscientos trescientos cuatrocientos quinientos seiscientos setecientos ochocientos novecientos'.split(' ');

function smallNumber(words: string): number | null {
  if (words === 'cien') return 100;
  if (words === 'un' || words === 'una') return 1;
  if (words === 'veintiun') return 21;
  const unit = units.indexOf(words);
  if (unit >= 0) return unit;
  const [first, tail, extra] = words.split(' y ');
  if (extra !== undefined) return null;
  const ten = tens.indexOf(first);
  if (ten >= 0) {
    const suffix = tail === undefined ? 0 : units.indexOf(tail);
    return suffix >= 0 && suffix < 10 ? (ten + 3) * 10 + suffix : null;
  }
  const split = words.indexOf(' ');
  const hundred = hundreds.indexOf(split < 0 ? words : words.slice(0, split));
  if (hundred < 0) return null;
  const remainder = split < 0 ? 0 : smallNumber(words.slice(split + 1));
  return remainder !== null && remainder < 100 ? (hundred + 1) * 100 + remainder : null;
}

function wholeNumber(words: string): number | null {
  if (/^\d{1,12}$/.test(words)) return Number(words);
  for (const [marker, factor] of [[/\bmillones?\b/, 1_000_000], [/\bmil\b/, 1_000]] as const) {
    const parts = words.split(marker);
    if (parts.length > 2) return null;
    if (parts.length === 2) {
      const left = parts[0].trim();
      const right = parts[1].trim();
      const multiplier = left ? wholeNumber(left) : 1;
      const remainder = right ? wholeNumber(right) : 0;
      return multiplier !== null && multiplier > 0 && multiplier < factor && remainder !== null && remainder < factor
        ? multiplier * factor + remainder : null;
    }
  }
  return smallNumber(words);
}

export function spokenAmount(value: string): string {
  const text = voiceKey(value.replace(/^[$\s]+/, ''));
  if (/^(?:\d{1,3}(?:\.\d{3})+|\d{1,12})(?:,\d{1,2})?$/.test(text)) return text.replace(/\./g, '');
  if (/^\d{1,12}\.\d{1,2}$/.test(text)) return text.replace('.', ',');
  const [whole, separator, fraction, extra] = text.split(/\s+(coma|con)\s+/);
  if (extra !== undefined) return '';
  const integer = wholeNumber(whole);
  if (integer === null || integer >= 1_000_000_000_000) return '';
  if (fraction === undefined) return String(integer);
  if (/^\d{1,2}$/.test(fraction)) return integer + ',' + fraction;
  const cents = wholeNumber(fraction);
  return cents !== null && cents < 100
    ? integer + ',' + (separator === 'coma' ? String(cents) : String(cents).padStart(2, '0')) : '';
}

export function decodeExpenseDictation(transcript: string): DictatedExpense {
  const draft: DictatedExpense = { amount: '', currency: '', account: '', category: '', description: '' };
  const chunks = transcript.trim().split(/\b(cuenta|categor[ií]a|descripci[oó]n)\b\s*[:,-]?\s*/iu);
  let amount = chunks[0].replace(/^(?:gast[eé]|pagu[eé]|monto|importe)\s*:?\s*/iu, '');
  const account = amount.match(/\s+(?:con|en)\s+(?!\d+\b)(.+)$/iu);
  if (account && spokenAmount(amount.replace(/\s+(?:pesos|d[oó]lares|euros)\s*[,.;]*$/iu, '')) === '') {
    const beforeAccount = amount.slice(0, account.index).trim();
    if (!/\b(?:coma|con)$/iu.test(beforeAccount)) {
      amount = beforeAccount;
      draft.account = account[1].trim().replace(/[,.;]+$/, '');
    }
  }
  const currency = amount.match(/\s+(pesos(?: argentinos)?|d[oó]lares|euros|ars|usd|eur)\s*[,.;]*$/iu);
  if (currency) {
    const name = voiceKey(currency[1]);
    draft.currency = name.startsWith('pesos') || name === 'ars' ? 'ARS' :
      name === 'dolares' || name === 'usd' ? 'USD' : 'EUR';
    amount = amount.slice(0, currency.index);
  }
  draft.amount = spokenAmount(amount.trim().replace(/[,.;]+$/, ''));
  for (let i = 1; i < chunks.length; i += 2) {
    const label = voiceKey(chunks[i]);
    if (label === 'descripcion') {
      draft.description = chunks.slice(i + 1).join(' ').trim().replace(/[.!?]+$/, '');
      break;
    }
    const field = chunks[i + 1].trim().replace(/[,.;]+$/, '').trim();
    if (label === 'cuenta') draft.account = field;
    else if (label === 'categoria') draft.category = field;
  }
  return draft;
}
