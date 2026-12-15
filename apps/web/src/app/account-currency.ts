export type AccountOption = {
  id: string;
  nombre: string;
  tipo?: string;
  moneda?: 'ARS' | 'USD' | 'EUR' | null;
};

export function accountCurrency(accounts: readonly AccountOption[], id: string) {
  return accounts.find(account => account.id === id)?.moneda ?? null;
}

export function compatibleAccounts(accounts: readonly AccountOption[], currency: string) {
  return accounts.filter(account => !account.moneda || account.moneda === currency);
}

function supportsInternalExchange(account: AccountOption): boolean {
  return !account.moneda || (account.tipo === 'efectivo' && account.moneda !== 'EUR');
}

export function exchangeSources(accounts: readonly AccountOption[], sourceCurrency: 'ARS' | 'USD') {
  return accounts.filter(account => !account.moneda || account.moneda === sourceCurrency || supportsInternalExchange(account));
}

export function exchangeDestinations(
  accounts: readonly AccountOption[], sourceId: string, sourceCurrency: 'ARS' | 'USD',
) {
  const destinationCurrency = sourceCurrency === 'ARS' ? 'USD' : 'ARS';
  return accounts.filter(account => {
    if (account.id === sourceId) return supportsInternalExchange(account);
    return account.moneda === destinationCurrency || supportsInternalExchange(account);
  });
}
