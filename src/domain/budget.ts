import Decimal from 'decimal.js';
import { daysInMonth, shiftMonth } from './dates';
import type { Account, Calculation, Category, Currency, DraftTransaction, FixedCost, FixedCostMonth, Rates } from './model';
import { convertMoney, formatMoney } from './totals';

interface MonthBudgetContext {
  month: string;
  transactions: readonly DraftTransaction[];
  accounts: readonly Account[];
  categories: readonly Category[];
  fixedCosts: readonly FixedCost[];
  snapshots?: readonly FixedCostMonth[];
  rates?: Rates | null;
}

export type BudgetItem = {
  item: FixedCost | DraftTransaction;
  actual?: DraftTransaction[];
  snapshot?: FixedCostMonth;
  currency: Currency;
  original: Decimal;
  jpy: Decimal;
  rates?: Rates;
};

type BudgetSpending = Calculation<Decimal, BudgetItem, FixedCost | DraftTransaction> & { fixedJpy: Decimal };

export function scheduled(fixed: FixedCost, month: string) {
  if (fixed.frequency === 'monthly') return true;
  if (!fixed.next_bill_date) return false;
  const bill = fixed.next_bill_date.slice(0, 7);
  const months = (Number(month.slice(0, 4)) - Number(bill.slice(0, 4))) * 12
    + Number(month.slice(5)) - Number(bill.slice(5));
  return months >= 0 && months % (fixed.frequency === 'yearly' ? 12 : 24) === 0;
}

export function monthBudgetSpent(ctx: MonthBudgetContext): BudgetSpending {
  const month = ctx.month.slice(0, 7);
  const result: BudgetSpending = {
    value: new Decimal(0), fixedJpy: new Decimal(0), items: [], excluded: [],
  };
  const rates = ctx.rates?.month.slice(0, 7) === shiftMonth(month, -1) ? ctx.rates : undefined;
  const accounts = new Map(ctx.accounts.map((account) => [account.id, account]));
  const categories = new Map(ctx.categories.map((category) => [category.id, category]));
  function exclude(item: FixedCost | DraftTransaction, reason: string) {
    result.excluded.push({ item, reason });
  }

  function add(item: FixedCost | DraftTransaction, amount: Decimal, currency: Currency, actual?: DraftTransaction[], snapshot?: FixedCostMonth) {
    const jpy = convertMoney(amount, currency, 'JPY', rates);
    if (!jpy) { exclude(item, 'missing_rate'); return; }
    result.value = result.value.plus(jpy);
    if ('frequency' in item) result.fixedJpy = result.fixedJpy.plus(jpy);
    result.items.push({ item, actual, snapshot, original: amount, currency, jpy, rates: currency === 'JPY' ? undefined : rates });
  }

  for (const row of ctx.transactions) {
    if (row.date.slice(0, 7) !== month) { exclude(row, '其他月份'); continue; }
    if (row.type !== 'expense' && row.type !== 'refund') { exclude(row, row.type); continue; }
    const account = accounts.get(row.account_id);
    if (!account || row.amount === null) { exclude(row, '缺帳戶或金額'); continue; }
    if (row.fixed_cost_id) { exclude(row, '由固定開銷計入'); continue; }
    if (!(row.budget_override ?? categories.get(row.category_id ?? '')?.counts_toward_budget ?? true)) {
      exclude(row, '不計入預算'); continue;
    }
    const amount = new Decimal(row.amount);
    add(row, row.type === 'refund' ? amount.negated() : amount, account.currency);
  }

  const fixed = fixedSpending(ctx);
  result.excluded.push(...fixed.excluded);
  for (const { item, original, currency, actual, snapshot } of fixed.items) {
    add(item, original, currency, actual, snapshot);
  }
  return result;
}

type FixedItem = Omit<BudgetItem, 'item' | 'jpy' | 'rates'> & { item: FixedCost };

export function fixedSpending(ctx: MonthBudgetContext, basis: 'budget' | 'spending' | 'analysis' = 'budget'): Calculation<null, FixedItem, FixedCost> {
  const month = ctx.month.slice(0, 7);
  const result: Calculation<null, FixedItem, FixedCost> = { value: null, items: [], excluded: [] };
  for (const item of ctx.fixedCosts) {
    const snapshot = ctx.snapshots?.find((row) => row.month.slice(0, 7) === month && row.fixed_cost_id === item.id);
    const actual = ctx.transactions.filter((row) => row.date.startsWith(month) && row.fixed_cost_id === item.id
      && row.amount !== null && (row.type === 'expense' || row.type === 'refund'));
    const exclude = (reason: string) => result.excluded.push({ item, reason });
    if (!snapshot && !actual.length && (item.valid_from.slice(0, 7) > month || (item.valid_to && item.valid_to.slice(0, 7) < month))) {
      exclude('費率未生效'); continue;
    }
    if (basis === 'budget' && !item.counts_toward_budget) { exclude('不計入預算'); continue; }
    if (basis === 'analysis' && item.is_loan) {
      if (snapshot?.paused && !actual.length) { exclude('本月暫停'); continue; }
      const interest = ctx.rates?.month.slice(0, 7) === month ? ctx.rates.loan_interest_twd : null;
      if (interest == null) { exclude('缺當月貸款利息'); continue; }
      result.items.push({ item, currency: 'TWD', original: new Decimal(interest), snapshot });
      continue;
    }
    if (actual.length) {
      const byCurrency = new Map<Currency | undefined, DraftTransaction[]>();
      for (const row of actual) {
        const currency = ctx.accounts.find(({ id }) => id === row.account_id)?.currency;
        byCurrency.set(currency, [...(byCurrency.get(currency) ?? []), row]);
      }
      for (const [currency, rows] of byCurrency) {
        if (!currency) { exclude('缺扣款帳戶'); continue; }
        const original = rows.reduce((sum, row) => sum.plus(new Decimal(row.amount!).times(row.type === 'refund' ? -1 : 1)), new Decimal(0));
        result.items.push({ item, currency, original, actual: rows, snapshot });
      }
      continue;
    }
    if (snapshot?.paused) { exclude('本月暫停'); continue; }
    if (!snapshot && !scheduled(item, month)) {
      exclude(item.next_bill_date ? '本月未扣款' : '缺扣款日期'); continue;
    }
    const amount = item.other_currency ? (snapshot ? snapshot.amount_twd : item.amount_twd) : (snapshot?.amount ?? item.amount);
    if (amount == null) { exclude('缺固定開銷的台幣換算金額'); continue; }
    result.items.push({ item, currency: item.other_currency ? 'TWD' : item.currency,
      original: new Decimal(amount).div(snapshot || item.other_currency ? 1 : item.share_divisor), snapshot });
  }
  return result;
}

export function snapshotsForMonth(month: string, fixedCosts: FixedCost[], snapshots: FixedCostMonth[], rates?: Rates): FixedCostMonth[] {
  return fixedCosts.filter((cost) => cost.valid_from.slice(0, 7) <= month &&
    (!cost.valid_to || cost.valid_to.slice(0, 7) >= month) && scheduled(cost, month) &&
    !snapshots.some((row) => row.month === `${month}-01` && row.fixed_cost_id === cost.id))
    .map((cost) => {
      const amount = new Decimal(cost.amount).div(cost.share_divisor).toFixed(2);
      return {
        month: `${month}-01`, fixed_cost_id: cost.id, amount,
        amount_twd: cost.other_currency ? cost.amount_twd : convertMoney(amount, cost.currency, 'TWD', rates)?.toFixed(2) ?? null,
        paused: false, paid: false,
      };
    });
}

type ProgressInput = { month: string; today: string; spentJpy: Decimal.Value; budgetJpy: Decimal.Value };
type ProgressItem = { days: number; elapsed: number; remaining: number; budget: Decimal; spent: Decimal };

function progress(input: ProgressInput): ProgressItem {
  const month = input.month.slice(0, 7);
  const days = daysInMonth(month);
  const todayMonth = input.today.slice(0, 7);
  const elapsed = todayMonth < month ? 0 : todayMonth > month ? days : Number(input.today.slice(8));
  const remaining = todayMonth > month ? 0 : Math.min(days, days - elapsed + 1);
  return { days, elapsed, remaining, budget: new Decimal(input.budgetJpy), spent: new Decimal(input.spentJpy) };
}

export function dailyAllowance(input: ProgressInput): Calculation<Decimal | null, ProgressItem> {
  const item = progress(input);
  return item.remaining
    ? { value: item.budget.minus(item.spent).div(item.remaining), items: [item], excluded: [] }
    : { value: null, items: [], excluded: [{ item, reason: '月份已結束' }] };
}

type Warning =
  | { kind: 'over_budget'; difference: Decimal; percent: null; daily: Decimal | null }
  | { kind: 'ahead'; difference: Decimal; percent: Decimal | null; daily: Decimal };

export function budgetStatus(
  month: string, today: string, spentJpy: Decimal.Value, budgetJpy: Decimal.Value, fixedJpy: Decimal.Value,
): Calculation<Warning | null, ProgressItem & { fixed: Decimal; pace: Decimal }> {
  const input = { month, today, spentJpy, budgetJpy };
  const item = progress(input);
  const fixed = new Decimal(fixedJpy);
  const pace = fixed.plus(item.budget.minus(fixed).times(item.elapsed).div(item.days));
  const difference = item.spent.minus(pace);
  const daily = dailyAllowance(input).value;
  const value: Warning | null = item.spent.gt(item.budget) || fixed.gte(item.budget)
    ? { kind: 'over_budget', difference: Decimal.max(item.spent, fixed).minus(item.budget), percent: null, daily }
    : daily !== null && item.elapsed > 0 && difference.gt(0)
      ? { kind: 'ahead', difference, percent: pace.gt(0) ? difference.div(pace).times('100') : null, daily }
      : null;
  return { value, items: [{ ...item, fixed, pace }], excluded: [] };
}

export function formatBudgetWarning(budgetJpy: Decimal.Value, warning: Warning): string {
  const budget = `¥${new Decimal(budgetJpy).div('10000').toFixed()} 萬`;
  const difference = formatMoney(warning.difference, 'JPY');
  if (warning.kind === 'over_budget') return `⛔ 已超過 ${budget}月預算 ${difference}。`;
  const percent = warning.percent === null ? '' : `（+${warning.percent.toFixed(0)}%）`;
  return `⚠️ 比 ${budget}預算進度超前 ${difference}${percent}，這個月剩下每天只能花 ${formatMoney(warning.daily, 'JPY')}。`;
}
