import { describe, expect, it } from 'vitest';
import { memorySource } from '../../src/data/memory';
import type { DraftTransaction } from '../../src/domain/model';
import { buildAnalysisExport, wholeMonth } from '../../src/domain/analysis-export';
import { getBudgetDetails } from '../../src/domain/dashboard';
import { executeMcpTool, toolDefinitions, toolDescription, type ToolName } from './tools';

const day = '2026-12-12';
const item = { date: day, account: 'PayPay Card', amount: 1200, description: '午餐' };
const call = (source: ReturnType<typeof memorySource>, tool: ToolName, input: unknown) => executeMcpTool(source, tool, input, day);

async function ledger() {
  const source = memorySource(false);
  const account = (await source.read()).accounts.find(({ name }) => name === item.account)!;
  const base: DraftTransaction = { date: day, account_id: account.id, type: 'expense', amount: '1200',
    description: '午餐', source: 'app' };
  await source.add([base, { ...base, description: '晚餐' }], crypto.randomUUID());
  const data = await source.read();
  const lunch = data.transactions.find(({ description }) => description === '午餐')!;
  const dinner = data.transactions.find(({ description }) => description === '晚餐')!;
  const meal = data.categories.find(({ name }) => name === '餐飲')!;
  await source.update(lunch, { category_id: meal.id, category_source: 'user' });
  return { source, lunch, dinner, meal };
}

describe('get_reference', () => {
  it('回傳帳戶、類別、固定開銷和記帳規則，工具說明包含記帳規則', async () => {
    const { source } = await ledger();
    expect(await call(source, 'get_reference', {})).toMatchObject({
      accounts: expect.arrayContaining([expect.objectContaining({ name: 'PayPay Card', currency: 'JPY', aliases: expect.any(Array) })]),
      fixed_costs: expect.arrayContaining([expect.objectContaining({ is_loan: true })]), categories: expect.any(Array),
      rules: expect.arrayContaining([expect.stringContaining('代購')]),
    });
    for (const name of Object.keys(toolDefinitions) as ToolName[]) expect(toolDescription(name)).toContain('轉帳不算消費');
  });
  it('拒絕未宣告的參數', async () => {
    await expect(call(memorySource(false), 'get_reference', { account: 'cash' })).rejects.toThrow();
  });
});

describe('list_transactions', () => {
  it('依日期、帳戶、類別及待確認旗標篩選，回傳相關分類記憶', async () => {
    const { source, lunch, dinner } = await ledger();
    await source.update(dinner, { review_status: 'needs_review' });
    expect(await call(source, 'list_transactions', { from: day, to: day, account: 'paypay_card', category: '餐飲' }))
      .toMatchObject({ transactions: [{ id: lunch.id }], description_memory: [{ normalized_description: '午餐', category: '餐飲' }] });
    expect(await call(source, 'list_transactions', { from: day, to: day, only_unclassified: true, only_needs_review: true }))
      .toMatchObject({ transactions: [{ id: dinner.id }] });
  });
  it('拒絕日期顛倒與未知帳戶', async () => {
    const source = memorySource(false);
    await expect(call(source, 'list_transactions', { from: day, to: '2026-12-01' })).rejects.toThrow('起日');
    await expect(call(source, 'list_transactions', { from: day, to: day, account: '不存在' })).rejects.toThrow('找不到帳戶');
  });
});

describe('classify_transactions', () => {
  it('保護手選類別，也能為手選交易標待確認，並撤銷類別與分類記憶', async () => {
    const { source, lunch, dinner, meal } = await ledger();
    expect(await call(source, 'classify_transactions', { items: [
      { id: lunch.id, category: '交通', review_note: '是否為代墊？' },
      { id: dinner.id, category: '餐飲' },
    ] })).toMatchObject({ summary: '已分類 1 筆；1 筆標成待確認；保留 1 筆手選類別。' });
    const updated = await source.read();
    expect(updated.transactions.find(({ id }) => id === lunch.id)).toMatchObject({
      category_id: meal.id, category_source: 'user', review_status: 'needs_review', review_note: '是否為代墊？',
    });
    expect(updated.transactions.find(({ id }) => id === dinner.id)).toMatchObject({ category_id: meal.id, category_source: 'ai' });
    expect(await source.readDescriptionMemory(['晚餐'])).toEqual([{ normalized_description: '晚餐', category_id: meal.id }]);
    const [record] = await source.readAudit();
    expect(record.changes.find(({ after }) => after.id === dinner.id)?.before?.category_id).toBeUndefined();
    await source.revertMcp(record.id);
    expect((await source.read()).transactions.find(({ id }) => id === lunch.id)?.review_status).toBeUndefined();
    expect((await source.read()).transactions.find(({ id }) => id === dinner.id)?.category_id).toBeUndefined();
    expect(await source.readDescriptionMemory(['晚餐'])).toEqual([]);
    expect((await source.readAudit())[0].reverted_at).toBeTruthy();
  });
  it('類別或交易不存在時，中止前面的變更與紀錄', async () => {
    const { source, dinner } = await ledger();
    await expect(call(source, 'classify_transactions', { items: [
      { id: dinner.id, category: '交通' }, { id: crypto.randomUUID(), category: '其他' },
    ] })).rejects.toThrow('找不到交易');
    await expect(call(source, 'classify_transactions', { items: [{ id: dinner.id, category: '不存在' }] })).rejects.toThrow('無法對應類別');
    expect(await source.readAudit()).toEqual([]);
    expect((await source.read()).transactions.find(({ id }) => id === dinner.id)?.category_id).toBeUndefined();
  });
});

describe('add_transactions', () => {
  it('用名稱、別名和標籤記帳，跨幣別保留兩個金額，audit 撤銷新增', async () => {
    const source = memorySource(false);
    const result = await call(source, 'add_transactions', { items: [
      { ...item, account: '#paypay_card' },
      { ...item, account: '樂天', description: '換匯', amount: '1000', to: '#cash', to_currency: 'TWD', to_amount: 200 },
      { ...item, account: '現金JPY', amount: null, type: 'paid_by_other', description: '甜點 朋友A付' },
    ] });
    expect(result).toMatchObject({ summary: '已新增 3 筆交易。' });
    expect((await source.read()).transactions).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'transfer', to_amount: '200', source: 'mcp' }),
      expect.objectContaining({ type: 'paid_by_other', amount: null, paid_by: '朋友A' }),
    ]));
    const [audit] = await source.readAudit();
    expect(audit.changes).toHaveLength(3);
    expect(audit.changes.every(({ before }) => before === null)).toBe(true);
    await source.revertMcp(audit.id);
    expect((await source.read()).transactions).toEqual([]);
  });
  it.each([
    [{ account: '不存在' }, '找不到帳戶'],
    [{ account: '#cash' }, '多個帳戶'],
    [{ currency: 'USD' }, '指定幣別與帳戶不符'],
    [{ to: '現金TWD' }, '指定轉入金額'],
    [{ amount: -4 }, '金額須為正數'],
  ])('任一輸入有誤時整批拒絕 %#', async (patch, message) => {
    const source = memorySource(false);
    await expect(call(source, 'add_transactions', { items: [item, { ...item, ...patch }] })).rejects.toThrow(message);
    expect((await source.read()).transactions).toHaveLength(0);
    expect(await source.readAudit()).toHaveLength(0);
  });
});

describe('update_transaction', () => {
  it('依序修改送禮、互抵與拆帳，逆序撤銷時還原先前的資料', async () => {
    const { source, dinner } = await ledger();
    await call(source, 'update_transaction', { id: dinner.id, is_gift: true, offset_note: '抵 12/11 晚餐' });
    const result = await call(source, 'update_transaction', { id: dinner.id, split: { recovered: 500, receiving_account: '現金JPY' } });
    expect(result).toMatchObject({ summary: '已拆帳為自己的消費及一筆代墊收回轉帳。' });
    const changed = await source.read();
    const expense = changed.transactions.find(({ id }) => id === dinner.id)!;
    expect(expense).toMatchObject({ amount: '700', is_gift: true, offset_note: '抵 12/11 晚餐' });
    expect(changed.transactions.find(({ type }) => type === 'transfer')).toMatchObject({ amount: '500', split_group_id: expense.split_group_id });
    const [splitAudit, editAudit] = await source.readAudit();
    await expect(source.revertMcp(editAudit.id)).rejects.toThrow('已在此操作後變更');
    await source.revertMcp(splitAudit.id);
    await source.revertMcp(editAudit.id);
    const restored = (await source.read()).transactions;
    expect(restored).toHaveLength(2);
    expect(restored.find(({ id }) => id === dinner.id)).toMatchObject({ amount: '1200', description: '晚餐' });
    expect(restored.find(({ id }) => id === dinner.id)?.is_gift).toBeUndefined();
  });
  it('可連到固定開銷，或改記為別人付', async () => {
    const { source, dinner } = await ledger();
    await call(source, 'update_transaction', { id: dinner.id, fixed_cost: '影音訂閱' });
    expect((await source.read()).transactions.find(({ id }) => id === dinner.id)?.fixed_cost_id).toBeTruthy();
    await call(source, 'update_transaction', { id: dinner.id, fixed_cost: null, type: 'paid_by_other', paid_by: '朋友A' });
    expect((await source.read()).transactions.find(({ id }) => id === dinner.id)).toMatchObject({ type: 'paid_by_other', amount: null, paid_by: '朋友A', fixed_cost_id: null });
  });
  it('拒絕不合規拆帳或不存在的固定開銷', async () => {
    const { source, dinner } = await ledger();
    await expect(call(source, 'update_transaction', { id: dinner.id, split: { recovered: 1200, receiving_account: '現金JPY' } }))
      .rejects.toThrow('收回金額小於原金額');
    await expect(call(source, 'update_transaction', { id: dinner.id, fixed_cost: '不存在' })).rejects.toThrow('無法對應固定開銷');
    expect(await source.readAudit()).toEqual([]);
  });
});

describe('get_month_summary', () => {
  it('跟網頁使用同一份分析匯出 JSON', async () => {
    const { source } = await ledger();
    const result = await call(source, 'get_month_summary', { month: '2026-12' });
    expect(result).toEqual(buildAnalysisExport(wholeMonth('2026-12'), await source.read(), day).json);
    expect(result).toMatchObject({
      summary: { spending: { JPY: '2400', TWD: '0', USD: '0' }, fixedTwd: '3650', totalTwd: '4250' },
      budgets: [{ spentJpy: '69400', fixedJpy: '67000' }],
    });
  });
  it('拒絕無效月份', async () => {
    await expect(call(memorySource(false), 'get_month_summary', { month: '2026-13' })).rejects.toThrow('月份');
  });
});

describe('get_budget_status', () => {
  it('回傳與網頁同源的預算、進度、每日可花及警告', async () => {
    const { source } = await ledger();
    const expected = getBudgetDetails(await source.read(), '2026-12', day);
    expect(await call(source, 'get_budget_status', {})).toMatchObject({
      month: '2026-12', spent_jpy: expected.spent.value, fixed_jpy: expected.spent.fixedJpy,
      budgets: expected.budgets.map(({ budget, daily, status, warning }) => ({
        budget_jpy: budget, daily_jpy: daily.value, pace_jpy: status.items[0].pace, warning,
      })),
    });
  });
  it('拒絕非月份格式', async () => {
    await expect(call(memorySource(false), 'get_budget_status', { month: day })).rejects.toThrow('月份');
  });
});
