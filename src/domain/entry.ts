import Decimal from 'decimal.js';
import type { Account, DraftTransaction, TransactionType } from './model';

export type Destination = 'expense' | 'income' | { account: Account };
export function destinationType(destination: Destination): TransactionType {
  return typeof destination === 'string' ? destination : 'transfer';
}

export type LineError = { line: number; raw: string; message: string };
type EntryContext = { date: string; account: Account; destination: Destination };

// Match a whole amount token so malformed decimals and comma groups can be reported.
const amountPattern = /(?<![\d.,+-])[+-]?\d+(?:[.,]\d+)*/g;

export function money(raw: string): string | null {
  if (!/^\+?(?:\d+|\d{1,3}(?:,\d{3})+)(?:\.\d{1,2})?$/.test(raw.trim())) return null;
  const amount = new Decimal(raw.trim().replaceAll(',', ''));
  return amount.gt(0) && amount.lt('1000000000000') ? amount.toFixed() : null;
}

export function paidByOther(line: string) {
  const match = line.match(/^(.*?)(?:[ \t]+|^)([^\s（）()]+)付(?:\s*[（(](.*)[）)])?$/);
  if (!match) return null;
  return { description: match[1].trim(), paid_by: match[2], offset_note: match[3] ?? null };
}

export function parseEntryLines(input: string, ctx: EntryContext) {
  const drafts: DraftTransaction[] = [];
  const errors: LineError[] = [];
  const remaining: string[] = [];
  const destination = typeof ctx.destination === 'object' ? ctx.destination.account : null;
  const crossCurrency = destination !== null && destination.currency !== ctx.account.currency;
  input.split(/\r?\n/).forEach((raw, index) => {
    if (!raw.trim()) return;
    const reject = (message: string) => {
      errors.push({ line: index + 1, raw, message });
      remaining.push(raw);
    };
    const base = { date: ctx.date, account_id: ctx.account.id, source: 'app' as const };
    if (!/\d/.test(raw) && raw.includes('付')) {
      drafts.push({ ...base, type: 'paid_by_other', amount: null, description: raw.trim(), ...paidByOther(raw) });
      return;
    }
    if (destination?.id === ctx.account.id) return reject('轉入與轉出帳戶必須不同');
    const matches = [...raw.matchAll(amountPattern)].slice(0, crossCurrency ? 2 : 1);
    if (!matches.length) return reject('沒有金額');
    if (crossCurrency && matches.length < 2) return reject('跨幣別轉帳需要兩個金額');
    const [amount, toAmount] = matches.map(([token]) => money(token));
    if (!amount || (crossCurrency && !toAmount)) return reject('金額須為正數，最多兩位小數');
    let description = raw;
    for (const match of matches.reverse()) {
      description = description.slice(0, match.index) + description.slice(match.index + match[0].length);
    }
    drafts.push({
      ...base, type: destinationType(ctx.destination), amount, description: description.trim(),
      to_account_id: destination?.id ?? null, to_amount: toAmount ?? null,
    });
  });
  return { drafts, errors, remaining: remaining.join('\n') };
}
