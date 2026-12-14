import { describe, expect, it } from 'vitest';
import { memorySource } from '../data/memory';
import { seedAccounts, seedCategories, seedFixedCosts } from '../data/seed';
import { budgetStatus, dailyAllowance, formatBudgetWarning, monthBudgetSpent } from './budget';
import type { DraftTransaction, Rates } from './model';
import { dailyTotal } from './totals';

const month = '2026-11';
const accounts = seedAccounts;
const categories = seedCategories;
const jpy = accounts.find(({ currency }) => currency === 'JPY')!;
const twd = accounts.find(({ name }) => name === '中信 JCB 卡')!;
const usd = accounts.find(({ currency }) => currency === 'USD')!;
const rates: Rates = {
  month: '2026-10-01', rate_jpy_twd: '0.2', rate_usd_twd: '30', rate_date: '2026-10-30', rate_source_url: null,
};
const expense: DraftTransaction = {
  date: '2026-11-01', account_id: jpy.id, amount: '1000', type: 'expense', description: '午餐', source: 'app',
};

describe('預算進度', () => {
  it('使用記憶體種子的 11 月底匯率換算 12 月台幣貸款與美金固定開銷', async () => {
    const data = await memorySource(false).read();
    const rates = data.rates.find((rate) => rate.month === '2026-11-01');
    expect(rates).toMatchObject({
      month: '2026-11-01',
      rate_jpy_twd: '0.2',
      rate_usd_twd: '30',
      rate_date: '2026-11-30',
      rate_source_url: null,
    });

    const result = monthBudgetSpent({
      ...data, month: '2026-12', rates, snapshots: data.fixedCostMonths,
    });
    const fixedItems = result.items.filter(({ item }) => 'name' in item);
    expect(fixedItems).toContainEqual(expect.objectContaining({
      item: expect.objectContaining({ is_loan: true }), currency: 'TWD', rates,
    }));
    expect(fixedItems).toContainEqual(expect.objectContaining({
      item: expect.objectContaining({ name: '雲端空間' }), currency: 'USD', rates,
    }));
    expect(result.excluded.some(({ reason }) => reason === 'missing_rate')).toBe(false);
    expect(result.fixedJpy.eq(result.value)).toBe(true);
    expect(budgetStatus('2026-12', '2026-12-12', result.value.plus('3000'), '280000', result.fixedJpy).value)
      .toBeNull();
  });

  it.each([
    ['超前', '2026-11', '2026-11-10', '120000', '300000', 'ahead', '20000'],
    ['剛好', '2026-11', '2026-11-10', '100000', '300000', null, null],
    ['整月超支', '2026-11', '2026-11-10', '308200', '300000', 'over_budget', '8200'],
    ['月初', '2026-11', '2026-11-01', '10001', '300000', 'ahead', '1'],
    ['月底', '2026-11', '2026-11-30', '300000', '300000', null, null],
    ['二月', '2027-02', '2027-02-14', '140001', '280000', 'ahead', '1'],
    ['閏年二月', '2028-02', '2028-02-29', '290000', '290000', null, null],
  ])('%s', (_, month, today, spent, budget, kind, difference) => {
    const result = budgetStatus(month, today, spent, budget, '0');
    expect(result.value?.kind ?? null).toBe(kind);
    expect(result.value?.difference.toFixed() ?? null).toBe(difference);
    expect(result.items).toHaveLength(1);
  });

  it('月初第 1 天只計入固定開銷時不警告', () => {
    const status = budgetStatus('2026-12', '2026-12-01', '218000', '280000', '218000');
    expect(status.value).toBeNull();
    expect(status.items[0].pace.toFixed()).toBe('220000');
  });

  it.each([
    ['280000', '0'],
    ['288200', '8200'],
  ])('固定開銷 ¥%s 達到或超過整月預算時顯示已超過', (fixed, difference) => {
    const { value } = budgetStatus('2026-12', '2026-12-01', fixed, '280000', fixed);
    expect(value?.kind).toBe('over_budget');
    expect(value?.difference.toFixed()).toBe(difference);
  });

  it('用扣除固定開銷後的進度計算超前金額與百分比，並使用規格文案', () => {
    const { value, items } = budgetStatus('2026-12', '2026-12-07', '115000', '280000', '63000');
    expect(items[0].pace.toFixed()).toBe('112000');
    expect(value?.daily?.toFixed()).toBe('6600');
    expect(value && formatBudgetWarning('280000', value))
      .toBe('⚠️ 比 ¥28 萬預算進度超前 ¥3,000（+3%），這個月剩下每天只能花 ¥6,600。');
  });

  it('整月超支時使用規格文案', () => {
    const { value } = budgetStatus('2026-12', '2026-12-12', '288200', '280000', '200000');
    expect(value && formatBudgetWarning('280000', value)).toBe('⛔ 已超過 ¥28 萬月預算 ¥8,200。');
  });

  it('每日可花包含今天，最後一天還有一天', () => {
    expect(dailyAllowance({ month, today: '2026-11-29', spentJpy: '280000', budgetJpy: '300000' }).value?.toFixed()).toBe('10000');
    expect(dailyAllowance({ month, today: '2026-11-30', spentJpy: '280000', budgetJpy: '300000' }).value?.toFixed()).toBe('20000');
  });

  it('計入未分類、套用預算覆寫，並用上月底匯率轉日幣', () => {
    const travel = { ...categories[0], counts_toward_budget: false };
    const result = monthBudgetSpent({ month, accounts, categories: [travel], rates, fixedCosts: [], transactions: [
      expense,
      { ...expense, account_id: twd.id, amount: '100', category_id: travel.id, budget_override: true },
      { ...expense, account_id: usd.id, amount: '2' },
      { ...expense, type: 'refund', amount: '50' },
      { ...expense, category_id: travel.id },
    ] });
    expect(result.value.toFixed()).toBe('1750');
    expect(result.items[1].rates).toBe(rates);
    expect(result.excluded).toMatchObject([{ reason: '不計入預算' }]);
  });

  it('缺上月底匯率時保留日幣，排除不能換算的台幣／美金', () => {
    const transactions = [expense, { ...expense, account_id: twd.id }, { ...expense, account_id: usd.id }];
    const result = monthBudgetSpent({ month, accounts, categories, transactions, fixedCosts: [], rates: { ...rates, month: '2026-11-01' } });
    expect(result.value.toFixed()).toBe('1000');
    expect(result.excluded.map(({ reason }) => reason)).toEqual(['missing_rate', 'missing_rate']);
    const partial = monthBudgetSpent({ month, accounts, categories, transactions, fixedCosts: [], rates: { ...rates, rate_usd_twd: null } });
    expect(partial.value.toFixed()).toBe('6000');
    expect(partial.excluded).toHaveLength(1);
  });
});

describe('固定開銷與日總額', () => {
  const monthly = seedFixedCosts.find(({ name }) => name === '健身會費')!;
  it('改價保留舊月份，且固定開銷快照可手動覆寫或暫停', () => {
    const old = { ...monthly, valid_from: '2026-10-01', valid_to: '2026-11-30' };
    const current = { ...monthly, id: 'new', amount: '6000', valid_from: '2026-12-01' };
    const context = { accounts, categories, transactions: [], fixedCosts: [old, current] };
    expect(monthBudgetSpent({ ...context, month }).value.toFixed()).toBe('5000');
    expect(monthBudgetSpent({ ...context, month: '2026-12' }).value.toFixed()).toBe('6000');
    const snapshot = { fixed_cost_id: old.id, month: '2026-11-01', amount: '5200', amount_twd: null, paused: false };
    expect(monthBudgetSpent({ ...context, month, snapshots: [snapshot] }).value.toFixed()).toBe('5200');
    expect(monthBudgetSpent({ ...context, month, snapshots: [{ ...snapshot, paused: true }] }).value.toFixed()).toBe('0');
  });

  it('用實際扣款金額和幣別取代固定開銷，日總額排除該筆及非消費', () => {
    const charged = { ...expense, account_id: twd.id, fixed_cost_id: monthly.id, amount: '1600' };
    const transactions: DraftTransaction[] = [
      expense, charged, { ...expense, type: 'transfer' }, { ...expense, type: 'income' },
      { ...expense, type: 'paid_by_other', amount: null }, { ...expense, type: 'refund', amount: '200' },
    ];
    const day = dailyTotal(transactions, accounts);
    expect([day.value.JPY.toFixed(), day.value.TWD.toFixed()]).toEqual(['800', '0']);
    expect(day.excluded).toHaveLength(4);
    const result = monthBudgetSpent({ month, accounts, categories, transactions, fixedCosts: [monthly], rates });
    expect(result.value.toFixed()).toBe('8800');
    expect(result.fixedJpy.toFixed()).toBe('8000');
    expect(result.items.find(({ actual }) => actual)?.actual).toEqual([charged]);
  });

  it('月初計入整筆貸款及分攤後費用，年費只在扣款月計入', () => {
    const fixedCosts = seedFixedCosts.filter(({ name }) => ['LINE Bank 貸款', '影音訂閱', '年度會籍'].includes(name));
    const context = { accounts, categories, transactions: [], fixedCosts, rates };
    expect(monthBudgetSpent({ ...context, month }).value.toFixed()).toBe('64500');
    const next = monthBudgetSpent({ ...context, month: '2026-12' });
    expect(next.excluded.find(({ item, reason }) => 'name' in item && item.name === '年度會籍' && reason === '本月未扣款')).toBeDefined();
  });
});
