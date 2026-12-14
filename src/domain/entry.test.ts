import { describe, expect, it } from 'vitest';
import { seedAccounts } from '../data/seed';
import { parseEntryLines, type Destination } from './entry';
import { todayTokyo } from './dates';

const account = seedAccounts.find(({ name }) => name === 'PayPay Card')!;
const cash = seedAccounts.find(({ name }) => name === '現金TWD')!;
const suica = seedAccounts.find(({ name }) => name === 'Suica')!;
const date = '2026-12-12';
const parse = (text: string, destination: Destination = 'expense') => parseEntryLines(text, { date, account, destination });

describe('parseEntryLines', () => {
  it('解析單行、金額千分位與兩種順序，保留說明內容', () => {
    expect(parse('午餐 1,200').drafts[0]).toMatchObject({ date, type: 'expense', amount: '1200', description: '午餐' });
    expect(parse('午餐 1,200\r\n\r\n250.50 手沖  咖啡').drafts.map(({ amount, description }) => [amount, description]))
      .toEqual([['1200', '午餐'], ['250.5', '手沖  咖啡']]);
  });

  it('跨幣別取前兩個金額，缺少轉入金額會留在輸入框', () => {
    const parsed = parse('換匯 50,000 10,000\n換匯 100', { account: cash });
    expect(parsed.drafts).toMatchObject([{ type: 'transfer', amount: '50000', to_amount: '10000', to_account_id: cash.id }]);
    expect(parsed.errors).toMatchObject([{ line: 2, raw: '換匯 100' }]);
    expect(parsed.remaining).toBe('換匯 100');
  });

  it('接受別人付，其他缺金額或金額格式錯誤保留原行', () => {
    const parsed = parse('甜點 朋友A付\n  晚餐\n錯誤 1,2\n負數 -10');
    expect(parsed.drafts).toMatchObject([{ type: 'paid_by_other', amount: null, description: '甜點', paid_by: '朋友A' }]);
    expect(parsed.errors.map(({ line }) => line)).toEqual([2, 3, 4]);
    expect(parsed.remaining).toBe('  晚餐\n錯誤 1,2\n負數 -10');
  });

  it.each([
    ['expense', 'expense'], ['income', 'income'], [{ account: suica }, 'transfer'],
  ] as const)('去向 %j 對應 %s', (destination, expected) => {
    expect(parse('測試 5000', destination).drafts[0].type).toBe(expected);
  });

  it('依東京日期跨日', () => {
    expect(todayTokyo(new Date('2026-12-11T15:00:00Z'))).toBe('2026-12-12');
  });
});
