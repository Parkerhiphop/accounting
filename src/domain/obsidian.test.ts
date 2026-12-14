import { existsSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { privateFixture, readPrivateFixture, readPrivateSeed } from '../../test/fixtures/private-fixtures';
import syntheticJournal from '../../test/fixtures/synthetic/2026-12-journal.md?raw';
import { seedAccounts, seedFixedCosts } from '../data/seed';
import { obsidianParser } from './obsidian';
import { dailyTotal } from './totals';

const files = ['seed.json', 'parser-expectations.json', '2026-10-journal.md', '2026-11-journal.md', '2026-12-journal.md'];

describe.skipIf(files.some((file) => !existsSync(privateFixture(file))))('本機 Obsidian 流水帳', () => {
  let accounts: ReturnType<typeof readPrivateSeed>['accounts'];
  let nov: ReturnType<typeof obsidianParser.parse>;
  let headers: { day: string; jpy: string; twd: string }[];
  let expected: {
    header: string; rent: string; twd: string; suggestion: string;
    transit: { amount: string; description: string }; missingAmount: string;
    group: string; paid: { description: string; paid_by: string; offset_note: string };
    indentTransfer: string; cashExpense: string; exchange: { amount: string; to_amount: string };
    income: string; legacy: { amount: string; to_amount: string; description: string }; fixedCosts: string[];
  };
  beforeAll(() => {
    const seed = readPrivateSeed();
    accounts = seed.accounts;
    expected = JSON.parse(readPrivateFixture('parser-expectations.json'));
    const november = readPrivateFixture('2026-11-journal.md');
    nov = obsidianParser.parse(november, { month: '2026-11', accounts, fixedCosts: seed.fixedCosts });
    headers = [...november.matchAll(/^11\/(\d{2}) (.+)$/gm)].map(([, day, raw]) => ({
      day, jpy: raw.match(/¥([\d,]+)/)?.[1].replaceAll(',', '') ?? '0',
      twd: raw.match(/NT\$([\d,]+)/)?.[1].replaceAll(',', '') ?? '0',
    }));
  });
  const accountId = (name: string) => accounts.find((account) => account.name === name)!.id;
  const recalculated = (day: string) => dailyTotal(nov.drafts.filter(({ date }) => date === `2026-11-${day}`), accounts).value;

  const days = Array.from({ length: 30 }, (_, i) => String(i + 1).padStart(2, '0'));
  describe('11 月日期列對帳', () => {
    it('原檔 11/01 到 11/30 每天都有一個日期列，且除已知房租差異外無解析錯誤', () => {
      expect(headers.map(({ day }) => day).sort()).toEqual(days);
      expect(nov.issues.filter(({ kind }) => ['account', 'amount', 'date'].includes(kind))).toEqual([]);
      expect(nov.issues.filter(({ kind }) => kind === 'daily_total').map(({ raw }) => raw))
        .toEqual([expected.header]);
    });

    it.each(days.filter((day) => day !== '24'))('11/%s 重算與日期列相同', (day) => {
      const { jpy, twd } = headers.find((header) => header.day === day)!;
      const total = recalculated(day);
      expect([total.JPY.toFixed(), total.TWD.toFixed(), total.USD.toFixed()]).toEqual([jpy, twd, '0']);
    });

    it('原標題未列房租，保留原明細並回報差異', () => {
      const header = headers.find(({ day }) => day === '24')!;
      const total = recalculated('24');
      expect(total.JPY.toFixed()).toBe(header.jpy);
      expect(total.TWD.minus(header.twd).toFixed()).toBe(expected.rent);
      expect(total.TWD.toFixed()).toBe(expected.twd);
      expect(nov.drafts.find(({ date, description }) => date === '2026-11-24' && description === '房租'))
        .toMatchObject({ amount: expected.rent, account_id: accountId('中信 JCB 卡') });
      expect(nov.issues.find(({ kind }) => kind === 'daily_total')?.suggestion).toContain(expected.suggestion);
    });
  });

  describe('Obsidian 歷史寫法', () => {
    it('認得 12 月簡寫、行內 tag 與緊跟金額的括號', () => {
      const dec = obsidianParser.parse(readPrivateFixture('2026-12-journal.md'), { month: '2026-12', accounts });
      expect(dec.drafts).toContainEqual(expect.objectContaining({
        date: '2026-12-06', account_id: accountId('Suica'), ...expected.transit,
      }));
      expect(dec.issues.filter(({ kind }) => kind === 'amount').map(({ raw }) => raw)).toEqual([expected.missingAmount]);
    });

    it('保留分組、別人付、互抵和無金額，並提示縮排錯位', () => {
      expect(nov.drafts.filter(({ group_label }) => group_label === expected.group)).toHaveLength(4);
      expect(nov.drafts).toContainEqual(expect.objectContaining({
        date: '2026-11-06', type: 'paid_by_other', amount: null, ...expected.paid,
      }));
      expect(nov.drafts).toContainEqual(expect.objectContaining({
        date: '2026-11-07', type: 'transfer', group_label: null, amount: expected.indentTransfer,
      }));
      expect(nov.issues.filter(({ kind }) => kind === 'indent')).toHaveLength(1);
    });

    it('用幣別前綴區分現金帳戶，並解析換匯與舊式 To #TWD #LineBank', () => {
      expect(nov.drafts).toContainEqual(expect.objectContaining({
        account_id: accountId('現金TWD'), type: 'expense', amount: expected.cashExpense,
      }));
      expect(nov.drafts).toContainEqual(expect.objectContaining({
        account_id: accountId('國泰銀行'), type: 'transfer', to_account_id: accountId('現金JPY'), ...expected.exchange,
      }));
      expect(nov.drafts).toContainEqual(expect.objectContaining({
        account_id: accountId('LINE Bank'), type: 'income', amount: expected.income,
      }));
      const oct = obsidianParser.parse(readPrivateFixture('2026-10-journal.md'), { month: '2026-10', accounts });
      expect(oct.drafts).toContainEqual(expect.objectContaining({
        type: 'transfer', account_id: accountId('mercari 卡'), to_account_id: accountId('LINE Bank'), ...expected.legacy,
      }));
    });

    it('提示跨年、未知帳戶、金額缺失及固定開銷，不從日期讀入消費', () => {
      expect(nov.issues.filter(({ kind }) => kind === 'fixed_cost').map(({ raw }) => raw)).toEqual(expected.fixedCosts);
      const parsed = obsidianParser.parse('[[固定開銷]]\n> 3\n01/01\n#cash 10 早餐\n12/02 ¥999\n#unknown 10\n#cash\n- 早餐', {
        month: '2026-12', accounts,
      });
      expect(parsed.drafts).toEqual([]);
      expect(parsed.issues.map(({ kind }) => kind)).toEqual(['date', 'account', 'amount', 'daily_total']);
    });
  });
});

describe('示例 Obsidian 流水帳', () => {
  const accounts = seedAccounts;
  const accountId = (name: string) => accounts.find((account) => account.name === name)!.id;
  const parsed = obsidianParser.parse(syntheticJournal, { month: '2026-12', accounts, fixedCosts: seedFixedCosts });

  // JPY, TWD, USD ledger spending, excluding income, transfers, and fixed costs.
  it.each([
    ['01', '1200', '0', '0'], ['02', '400', '0', '0'], ['03', '600', '300', '0'],
    ['04', '0', '0', '0'], ['05', '0', '0', '0'], ['06', '1200', '0', '0'],
    ['07', '900', '0', '0'], ['08', '0', '0', '0'], ['09', '1500', '0', '0'],
    ['10', '0', '2600', '0'], ['11', '800', '0', '0'], ['12', '0', '0', '0'],
    ['13', '0', '0', '10'], ['14', '200', '0', '0'],
  ])('12/%s 的日消費', (day, jpy, twd, usd) => {
    const total = dailyTotal(parsed.drafts.filter(({ date }) => date === `2026-12-${day}`), accounts).value;
    expect([total.JPY.toFixed(), total.TWD.toFixed(), total.USD.toFixed()]).toEqual([jpy, twd, usd]);
  });

  it('保留帳戶、轉帳、收入、分組和付款人，並回報待確認項目', () => {
    const draft = (fields: object) => expect.objectContaining(fields);
    expect(parsed.drafts).toEqual(expect.arrayContaining([
      draft({ date: '2026-12-02', account_id: accountId('Suica'), amount: '400', description: '（電車）' }),
      draft({ account_id: accountId('現金TWD'), type: 'expense', amount: '300' }),
      draft({ account_id: accountId('現金JPY'), type: 'expense', amount: '600' }),
      draft({ account_id: accountId('LINE Bank'), type: 'income', amount: '2000' }),
      draft({ type: 'transfer', amount: '2000', to_account_id: accountId('Suica') }),
      draft({ type: 'transfer', amount: '2400', to_account_id: accountId('現金JPY'), to_amount: '12000' }),
      draft({ type: 'transfer', amount: '10000', to_account_id: accountId('LINE Bank'), to_amount: '2000', description: '（代購A）' }),
      draft({ group_label: '超市', amount: '500' }),
      draft({ group_label: '超市', amount: '700' }),
      draft({ date: '2026-12-07', amount: '900' }),
      draft({ type: 'paid_by_other', amount: null, paid_by: '朋友A', offset_note: '下次午餐我付抵' }),
      draft({ type: 'transfer', amount: '3000', group_label: null }),
      draft({ amount: '1000', fixed_cost_id: seedFixedCosts.find(({ name }) => name === '健身會費')!.id }),
    ]));
    expect(parsed.drafts).toHaveLength(21);
    expect(parsed.issues.map(({ kind, raw }) => [kind, raw])).toEqual([
      ['paid_by_other', '- 甜點 朋友A付（下次午餐我付抵）'],
      ['indent', '\t- 3000 To #suica 儲值'],
      ['fixed_cost', '- 1000 健身會費（手動繳費）'],
      ['daily_total', '12/10 NT$100'],
    ]);
  });

  it('提示跨年、未知帳戶和金額缺失', () => {
    const result = obsidianParser.parse('01/01\n#cash 10 早餐\n12/02 ¥999\n#unknown 10\n#cash\n- 早餐', {
      month: '2026-12', accounts,
    });
    expect(result.drafts).toEqual([]);
    expect(result.issues.map(({ kind }) => kind)).toEqual(['date', 'account', 'amount', 'daily_total']);
  });
});
