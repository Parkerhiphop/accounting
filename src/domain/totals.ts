import Decimal from 'decimal.js';
import { currencies, type Account, type Calculation, type Currency, type DraftTransaction } from './model';

export type MoneyTotals = Record<Currency, Decimal>;

export function dailyTotal<T extends DraftTransaction>(
  rows: readonly T[], accounts: readonly Account[],
): Calculation<MoneyTotals, T> {
  const result: Calculation<MoneyTotals, T> = {
    value: { JPY: new Decimal(0), TWD: new Decimal(0), USD: new Decimal(0) }, items: [], excluded: [],
  };
  const byId = new Map(accounts.map((account) => [account.id, account]));
  for (const row of rows) {
    const account = byId.get(row.account_id);
    const reason = row.fixed_cost_id ? '固定開銷'
      : row.type !== 'expense' && row.type !== 'refund' ? row.type
      : !account ? '缺帳戶' : row.amount === null ? '缺金額' : null;
    if (reason || !account || row.amount === null) {
      result.excluded.push({ item: row, reason: reason ?? '缺資料' });
      continue;
    }
    const amount = new Decimal(row.amount);
    result.value[account.currency] = result.value[account.currency].plus(row.type === 'refund' ? amount.negated() : amount);
    result.items.push(row);
  }
  return result;
}

const symbols = { JPY: '¥', TWD: 'NT$', USD: '$' };

export function formatMoney(value: Decimal.Value, currency: Currency): string {
  const amount = new Decimal(value).toFixed(currency === 'USD' ? 2 : 0);
  const [integer, cents] = amount.replace(/^-/, '').split('.');
  return `${amount.startsWith('-') ? '−' : ''}${symbols[currency]}${integer.replace(/\B(?=(\d{3})+(?!\d))/g, ',')}${cents ? `.${cents}` : ''}`;
}

export function formatTotals(value: MoneyTotals): string {
  return currencies.filter((currency) => !value[currency].isZero())
    .map((currency) => formatMoney(value[currency], currency)).join('　');
}

export function convertMoney(
  amount: Decimal.Value, from: Currency, to: Currency, rates?: import('./model').Rates | null,
): Decimal | null {
  const value = new Decimal(amount);
  if (from === to) return value;
  const rate = (currency: Currency) => currency === 'TWD' ? '1'
    : currency === 'JPY' ? rates?.rate_jpy_twd : rates?.rate_usd_twd;
  const fromRate = rate(from);
  const toRate = rate(to);
  return fromRate && toRate && new Decimal(fromRate).gt(0) && new Decimal(toRate).gt(0)
    ? value.times(fromRate).div(toRate) : null;
}
