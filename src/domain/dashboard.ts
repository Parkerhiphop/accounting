import Decimal from 'decimal.js';
import type { LedgerData } from '../data/source';
import { budgetStatus, dailyAllowance, fixedSpending, formatBudgetWarning, monthBudgetSpent } from './budget';
import { daysInMonth, shiftMonth } from './dates';
import { currencies, type Calculation, type Currency, type DraftTransaction, type FixedCost, type Rates } from './model';
import { convertMoney, dailyTotal } from './totals';

export type SpendingLine = {
  item: DraftTransaction | FixedCost;
  original: Decimal;
  currency: Currency;
  account: string | undefined;
  actual?: DraftTransaction[];
};

export type AmountTrace = Calculation<Decimal | null, SpendingLine, DraftTransaction | FixedCost>;
export const missingRate = '缺匯率，這筆金額未換算';

export function convertLines(
  lines: SpendingLine[], currency: Currency, rates: Rates | undefined,
  exclusions: AmountTrace['excluded'] = [], nativeOnly = false,
): AmountTrace {
  const result: AmountTrace = { value: new Decimal(0), items: [], excluded: [...exclusions] };
  for (const line of lines) {
    const converted = nativeOnly && line.currency !== currency ? null : convertMoney(line.original, line.currency, currency, rates);
    if (converted === null) {
      result.excluded.push({ item: line.item, reason: nativeOnly ? '其他幣別' : missingRate });
      continue;
    }
    result.items.push(line);
    result.value = result.value!.plus(converted);
  }
  if (!nativeOnly && lines.length && !result.items.length) result.value = null;
  return result;
}

export function spendingLines(data: LedgerData, rows: DraftTransaction[]) {
  const { items, excluded } = dailyTotal(rows, data.accounts);
  const lines = items.map((item): SpendingLine => {
    const account = data.accounts.find(({ id }) => id === item.account_id)!;
    return { item, original: new Decimal(item.amount!).times(item.type === 'refund' ? -1 : 1),
      account: account.name, currency: account.currency };
  });
  return { lines, excluded };
}

export function getBudgetDetails(data: LedgerData, month: string, today: string) {
  const rates = data.rates.find((rate) => rate.month.slice(0, 7) === shiftMonth(month, -1));
  const transactions = data.transactions.filter((row) => row.date.startsWith(month));
  const spent = monthBudgetSpent({ ...data, month, transactions, snapshots: data.fixedCostMonths, rates });
  const budgets = data.settings ? ([
    ['target', '目標預算', data.settings.budget_target_jpy],
    ['trial', '試算預算', data.settings.budget_trial_jpy],
  ] as const).map(([key, label, amount]) => {
    const daily = dailyAllowance({ month, today, spentJpy: spent.value, budgetJpy: amount });
    const status = budgetStatus(month, today, spent.value, amount, spent.fixedJpy);
    return { key, label, budget: new Decimal(amount), daily, status, warning: status.value && formatBudgetWarning(amount, status.value) };
  }) : [];
  return { rates, spent, budgets };
}

export type Metric = AmountTrace & { title: string; currency: Currency; formula?: string; fixed: boolean };

export function buildDashboard(data: LedgerData, month: string, today: string) {
  const budget = getBudgetDetails(data, month, today);
  const rates = budget.rates;
  const rows = data.transactions.filter((row) => row.date.startsWith(month));
  const transactions = spendingLines(data, rows);
  const fixed = fixedSpending({ ...data, month, transactions: rows, snapshots: data.fixedCostMonths, rates }, 'spending');
  const fixedLines: SpendingLine[] = fixed.items.map((line) => ({
    ...line, account: data.accounts.find(({ id }) => id === (line.actual?.[0]?.account_id ?? line.item.account_id))?.name,
  }));
  const lines = [...transactions.lines, ...fixedLines];
  const excluded = [...transactions.excluded, ...fixed.excluded];
  const metrics: Record<string, Metric> = {};
  const store = (key: string, title: string, currency: Currency, trace: AmountTrace, includeFixed: boolean, formula?: string) => {
    metrics[key] = { ...trace, title, currency, fixed: includeFixed, formula };
  };

  for (const currency of currencies) {
    store(currency, `${currency} 原幣已花`, currency, convertLines(lines, currency, rates, excluded, true), true);
  }
  for (const currency of ['JPY', 'TWD'] as const) {
    store(`total-${currency}`, `已花合計（${currency}）`, currency, convertLines(lines, currency, rates, excluded), true);
  }
  store('fixed', '固定開銷', 'JPY', convertLines(fixedLines, 'JPY', rates, fixed.excluded), true);
  const budgetItems = budget.spent.items.map((line) => ({
    ...line, account: data.accounts.find(({ id }) => id === (line.actual?.[0]?.account_id ?? line.item.account_id))?.name,
  }));
  const budgetExcluded = budget.spent.excluded.map(({ item, reason }) => ({ item, reason: reason === 'missing_rate' ? missingRate : reason }));
  const budgetTrace = { value: budget.spent.value, items: budgetItems, excluded: budgetExcluded };
  store('budget-spent', '計入預算的已花', 'JPY', budgetTrace, true);
  for (const { key, label, daily, budget: limit, status } of budget.budgets) {
    const progress = status.items[0];
    store(`${key}-limit`, `${label}整月額度`, 'JPY', { value: limit, items: [], excluded: [] }, false, '設定中的整月預算');
    store(`${key}-pace`, `${label}進度`, 'JPY', {
      value: progress.pace, items: budgetItems.filter(({ item }) => 'frequency' in item), excluded: [
        ...budgetExcluded, ...budgetItems.filter(({ item }) => !('frequency' in item)).map(({ item }) => ({ item, reason: '進度預算公式只使用固定開銷' })),
      ],
    }, true, `固定開銷 ＋（月預算 − 固定開銷）× ${progress.elapsed} ÷ ${progress.days}`);
    store(`${key}-daily`, `${label}每日可花`, 'JPY', { ...budgetTrace, value: daily.value }, true,
      daily.value ? `（月預算 − 計入預算的已花）÷ 剩餘 ${progress.remaining} 天` : '月份已結束');
  }

  const groups = [{ id: 'fixed', name: '固定開銷', lines: fixedLines }];
  const catalog = [{ id: 'uncategorized', name: '未分類' }, ...data.categories];
  for (const { id, name } of catalog) {
    groups.push({ id, name, lines: transactions.lines.filter(({ item }) =>
      'type' in item && (id === 'uncategorized' ? !catalog.some((category) => category.id === item.category_id) : item.category_id === id)) });
  }
  const categories = groups.filter(({ id, lines }) => id === 'uncategorized' || lines.length).map(({ id, name, lines }) => {
    const key = `category-${id}`;
    const other = transactions.lines.filter((line) => !lines.includes(line)).map(({ item }) => ({ item, reason: '其他類別' }));
    store(key, name, 'JPY', convertLines(lines, 'JPY', rates, [...excluded, ...other]), id === 'fixed');
    return { key, name, value: metrics[key].value };
  }).sort((a, b) => (b.value ?? new Decimal(0)).cmp(a.value ?? 0));

  const days = Array.from({ length: daysInMonth(month) }, (_, index) => {
    const day = index + 1;
    const key = `day-${day}`;
    const date = `${month}-${String(day).padStart(2, '0')}`;
    const daily = spendingLines(data, rows.filter((row) => row.date === date));
    store(key, date, 'JPY', convertLines(daily.lines, 'JPY', rates, daily.excluded), false);
    return { key, day, value: metrics[key].value };
  });
  return { ...budget, metrics, categories, days };
}
