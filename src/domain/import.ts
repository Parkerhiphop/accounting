import Decimal from 'decimal.js';
import type { Account, DraftTransaction, Transaction } from './model';

function normalized(value: string) {
  return value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu, '');
}

function similarity(left: string, right: string) {
  if (left === right) return 1;
  if (Math.min(left.length, right.length) < 3) return 0;
  if (left.includes(right) || right.includes(left)) return Math.min(left.length, right.length) / Math.max(left.length, right.length);
  const pairs = (value: string) => new Set(Array.from({ length: value.length - 1 }, (_, i) => value.slice(i, i + 2)));
  const a = pairs(left);
  const b = pairs(right);
  return 2 * [...a].filter((pair) => b.has(pair)).length / (a.size + b.size);
}

export function matchImported(
  drafts: readonly DraftTransaction[], existing: readonly Transaction[], accounts: readonly Account[] = [],
) {
  const currency = new Map(accounts.map((account) => [account.id, account.currency]));
  const seen = new Set<string>();
  const candidates = drafts.map((draft, index) => existing.flatMap((row) => {
    const sameAmount = draft.amount === null || row.amount === null
      ? draft.amount === row.amount : new Decimal(draft.amount).eq(row.amount);
    const sameAccount = row.account_id === draft.account_id;
    const draftCurrency = currency.get(draft.account_id);
    if (row.date !== draft.date || row.type !== draft.type || !sameAmount ||
        (!sameAccount && (!draftCurrency || draftCurrency !== currency.get(row.account_id))) ||
        (row.to_account_id ?? null) !== (draft.to_account_id ?? null) ||
        (draft.type === 'paid_by_other' && row.paid_by !== draft.paid_by)) return [];
    const score = similarity(normalized(draft.description), normalized(row.description));
    return score >= 0.66 ? [{ index, row, score: score + (sameAccount ? 0.01 : 0) }] : [];
  })).flat().sort((a, b) => b.score - a.score);

  const matches = new Map<number, Transaction>();
  for (const { index, row } of candidates) {
    if (matches.has(index) || seen.has(row.id)) continue;
    seen.add(row.id);
    matches.set(index, row);
  }
  return drafts.map((draft, index) => ({ draft, existing: matches.get(index) ?? null }));
}

export function importBaseline(drafts: DraftTransaction[], rows: Transaction[]) {
  const dates = new Set(drafts.map(({ date }) => date));
  return rows.filter(({ date }) => dates.has(date))
    .map(({ id, updated_at }) => ({ id, updated_at }))
    .sort((a, b) => a.id.localeCompare(b.id));
}
