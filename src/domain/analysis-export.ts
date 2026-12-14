import Decimal from 'decimal.js';
import type { LedgerData } from '../data/source';
import { fixedSpending } from './budget';
import { getBudgetDetails, spendingLines } from './dashboard';
import { daysInMonth, shiftMonth, validDate } from './dates';
import { currencies, type Currency, type Rates } from './model';
import { convertMoney, formatMoney } from './totals';

type JsonExport<T> = T extends Decimal ? string : T extends object ? { [K in keyof T]: JsonExport<T[K]> } : T;

export type DateRange = { from: string; to: string };
export function wholeMonth(month: string): DateRange {
  if (!validDate(`${month}-01`)) throw new Error('請選擇有效月份');
  return { from: `${month}-01`, to: `${month}-${daysInMonth(month)}` };
}

type Totals = Record<Currency, Decimal>;
const zero = (): Totals => ({ JPY: new Decimal(0), TWD: new Decimal(0), USD: new Decimal(0) });
const sum = (a: Decimal, b: Decimal) => a.plus(b);

export function rateDescription(rates: Rates | undefined) {
  if (!rates) return '缺匯率';
  return `JPY/TWD ${rates.rate_jpy_twd ?? '缺'}、USD/TWD ${rates.rate_usd_twd ?? '缺'}（${rates.rate_date ?? '缺日期'}，${rates.rate_source_url ?? '缺來源'}）`;
}

export function buildAnalysisExport(range: DateRange, data: LedgerData, today = range.to) {
  if (!validDate(range.from) || !validDate(range.to) || range.to < range.from) throw new Error('請確認日期區間');
  const rows = data.transactions.filter(({ date }) => date >= range.from && date <= range.to)
    .sort((a, b) => a.date.localeCompare(b.date) || a.created_at.localeCompare(b.created_at));
  const monthOf = (date: string) => date.slice(0, 7);
  const months = [];
  for (let month = monthOf(range.from); month <= monthOf(range.to); month = shiftMonth(month, 1)) months.push(month);
  const rates = months.map((month) => ({
    month,
    rates: data.rates.find((rate) => monthOf(rate.month) === month && (rate.rate_jpy_twd || rate.rate_usd_twd))
      ?? data.rates.find((rate) => monthOf(rate.month) === shiftMonth(month, -1)),
  }));
  const rateFor = (month: string) => rates.find((rate) => rate.month === month)?.rates;
  const spending = zero();
  const income = zero();
  const missing = new Set<string>();
  const categoryTotals = new Map<string, { original: Totals; twd: Decimal; complete: boolean }>();
  let spendingTwd = new Decimal(0);
  let fixedTwd = new Decimal(0);

  function twd(amount: Decimal, currency: Currency, month: string) {
    const converted = convertMoney(amount, currency, 'TWD', rateFor(month));
    if (converted === null) missing.add(`${month} 缺 ${currency}/TWD 匯率`);
    return converted;
  }

  function categorize(name: string, currency: Currency, amount: Decimal, converted: Decimal | null) {
    const group = categoryTotals.get(name) ?? { original: zero(), twd: new Decimal(0), complete: true };
    group.original[currency] = group.original[currency].plus(amount);
    group.twd = group.twd.plus(converted ?? 0);
    group.complete &&= converted !== null;
    categoryTotals.set(name, group);
  }

  const categoryName = (id?: string | null) => data.categories.find((category) => category.id === id)?.name ?? '未分類';
  const account = (id?: string | null) => data.accounts.find((account) => account.id === id);
  for (const { item, original, currency } of spendingLines(data, rows).lines) {
    if (!('type' in item)) continue;
    spending[currency] = spending[currency].plus(original);
    const converted = twd(original, currency, monthOf(item.date));
    if (converted) spendingTwd = spendingTwd.plus(converted);
    categorize(categoryName(item.category_id), currency, original, converted);
  }
  for (const row of rows.filter(({ type }) => type === 'income')) {
    const currency = account(row.account_id)?.currency;
    if (currency && row.amount) income[currency] = income[currency].plus(row.amount);
  }
  const fixedCosts = months.flatMap((month) => {
    const monthRows = data.transactions.filter(({ date }) => date.startsWith(month));
    const result = fixedSpending({ ...data, month, transactions: monthRows, snapshots: data.fixedCostMonths, rates: rateFor(month) }, 'analysis');
    const dueDate = (cost: LedgerData['fixedCosts'][number]) => {
      if (cost.frequency !== 'monthly' && cost.next_bill_date) {
        return `${month}-${String(Math.min(Number(cost.next_bill_date.slice(8)), daysInMonth(month))).padStart(2, '0')}`;
      }
      return `${month}-${String(Math.min(cost.billing_day ?? 1, daysInMonth(month))).padStart(2, '0')}`;
    };
    const inRange = (date: string) => date >= range.from && date <= range.to;
    for (const { item, reason } of result.excluded) {
      if (reason.startsWith('缺') && inRange(dueDate(item))) missing.add(`${month} ${item.name}：${reason}`);
    }
    return result.items.flatMap(({ item, actual, original, currency, snapshot }) => {
      const selected = actual?.filter(({ date }) => inRange(date));
      if (actual ? !selected?.length : !inRange(dueDate(item))) return [];
      const amount = selected ? selected.map((row) => new Decimal(row.amount!).times(row.type === 'refund' ? -1 : 1))
        .reduce(sum, new Decimal(0)) : original;
      const converted = twd(amount, currency, month);
      if (converted) fixedTwd = fixedTwd.plus(converted);
      categorize('固定開銷', currency, amount, converted);
      return [{ month, name: item.name, account: account(selected?.[0]?.account_id ?? item.account_id)?.name ?? null,
        amount, currency, twd: converted,
        native: item.other_currency && !selected ? {
          currency: item.other_currency, amount: new Decimal(snapshot?.amount ?? item.amount).div(snapshot ? 1 : item.share_divisor),
        } : null,
        basis: item.is_loan ? '貸款利息' : selected ? '實際扣款' : '固定費率' }];
    });
  });
  const totalTwd = spendingTwd.plus(fixedTwd);
  const categories = [...categoryTotals].map(([name, totals]) => ({
    name, ...totals, percent: missing.size || totalTwd.isZero() ? null : totals.twd.div(totalTwd).times(100),
  })).sort((a, b) => b.twd.cmp(a.twd));
  const budgets = months.map((month) => {
    const { spent, budgets } = getBudgetDetails(data, month, today);
    return { month, spentJpy: spent.value, fixedJpy: spent.fixedJpy, missingRate: spent.excluded.some(({ reason }) => reason === 'missing_rate'),
      budgets: budgets.map(({ label, budget, daily, status }) => ({ label, budget, daily: daily.value, pace: status.items[0].pace })) };
  });
  const summary = {
    spending, income, spendingTwd, fixedTwd, totalTwd, complete: missing.size === 0, missing: [...missing],
    unclassified: rows.filter((row) => !row.category_id && row.type !== 'transfer' && row.type !== 'paid_by_other').length,
  };
  const transactions = rows.map((row) => ({
    ...row, account: account(row.account_id)?.name ?? null, to: account(row.to_account_id)?.name ?? null,
    currency: account(row.account_id)?.currency ?? null, category: row.category_id ? categoryName(row.category_id) : null,
  }));
  const payload = { range, rates, summary, categories, fixedCosts, budgets, transactions };
  const cell = (value: unknown) => String(value ?? '—').replaceAll('|', '\\|').replace(/[\r\n]+/g, ' ');
  const table = (headers: string[], values: unknown[][]) =>
    [headers, headers.map(() => '---'), ...values].map((row) => `| ${row.map(cell).join(' | ')} |`).join('\n');
  const totalsText = (totals: Totals) => currencies.map((currency) => `${currency} ${formatMoney(totals[currency], currency)}`).join('／');
  const title = months.length === 1 ? months[0] : `${range.from} ～ ${range.to}`;
  const markdown = [
    `# ${title} 記帳資料`,
    `期間：${range.from} ～ ${range.to}\n${rates.map(({ month, rates }) => `- ${month} 匯率：${rateDescription(rates)}`).join('\n')}`,
    `## 摘要\n- 記帳消費：${totalsText(spending)}（${missing.size ? '已知部分換算小計' : '換算合計'} ${formatMoney(totalTwd, 'TWD')}，含固定開銷 ${formatMoney(fixedTwd, 'TWD')}）\n- 收入：${totalsText(income)}\n- 未分類：${summary.unclassified} 筆`,
    ...summary.missing.map((item) => `- ${item}`),
    ...budgets.map(({ month, spentJpy, budgets, missingRate }) =>
      `- ${month} 預算：${budgets.map(({ label, budget }) => `${label} ${formatMoney(budget, 'JPY')}`).join('／')}，計入預算的已花 ${formatMoney(spentJpy, 'JPY')}（含貸款整筆月繳${missingRate ? '，部分支出缺上月匯率' : ''}）`),
    `## 類別合計\n${table(['類別', 'JPY', 'TWD', 'USD', '換算 TWD', '比例'], categories.map((row) =>
      [row.name, ...currencies.map((currency) => formatMoney(row.original[currency], currency)),
        row.complete ? formatMoney(row.twd, 'TWD') : `部分 ${formatMoney(row.twd, 'TWD')}`, row.percent && `${row.percent.toFixed(1)}%`]))}`,
    `## 固定開銷\n${table(['月份', '名稱', '帳戶', '原幣', '換算 TWD', '依據'], fixedCosts.map((row) =>
      [row.month, row.name, row.account, row.native ? `${row.native.currency} ${row.native.amount.toFixed(2)}` : formatMoney(row.amount, row.currency), row.twd === null ? '缺匯率' : formatMoney(row.twd, 'TWD'), row.basis]))}`,
    `## 交易明細\n${table(['日期', '帳戶', '去向', '類型', '金額', '幣別', '說明', '類別', '備註'], transactions.map((row) =>
      [row.date, row.account, row.to, row.type, row.currency && row.amount ? formatMoney(row.amount, row.currency) : null,
        row.currency, row.description, row.category, [row.offset_note, row.review_note, row.paid_by && `${row.paid_by}付`, row.is_gift && '送禮'].filter(Boolean).join('、')]))}`,
  ].join('\n\n');
  return { markdown, json: JSON.parse(JSON.stringify(payload)) as JsonExport<typeof payload> };
}
