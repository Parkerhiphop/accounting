import { existsSync } from 'node:fs';
import Decimal from 'decimal.js';
import { beforeAll, describe, expect, it } from 'vitest';
import { privateFixture, readPrivateFixture, readPrivateSeed } from '../../test/fixtures/private-fixtures';
import syntheticJournal from '../../test/fixtures/synthetic/2026-12-journal.md?raw';
import type { LedgerData } from '../data/source';
import { memorySource } from '../data/memory';
import { buildAnalysisExport, wholeMonth } from './analysis-export';
import { buildDashboard, missingRate } from './dashboard';
import { matchImported } from './import';
import { obsidianParser } from './obsidian';
import { dailyTotal } from './totals';

const month = '2026-11';

async function fixture(sourceText: string, month: string, filename: string, seed?: Partial<LedgerData>) {
  const source = memorySource(false);
  const data = await source.read();
  const parsed = obsidianParser.parse(sourceText, { ...data, ...seed, month });
  const batch = { id: crypto.randomUUID(), format: obsidianParser.id, filename,
    stats: { month, written: parsed.drafts.length, skipped: 0, issues: parsed.issues.length } };
  await source.commitImport(batch, parsed.drafts);
  return { source, batch, parsed, data: { ...await source.read(), ...seed } };
}

const privateReport = 'source/財報 2026-11.md';
const privateFiles = [privateReport, 'seed.json', 'export-expectations.json'];

describe.skipIf(privateFiles.some((file) => !existsSync(privateFixture(file))))('本機 Obsidian 財報', () => {
  let sourceText: string;
  let expected: {
    correctedTwd: string; header: string; summary: object; markdown: string; budget: string; sameRatesBudget: string;
  };
  let seed: ReturnType<typeof readPrivateSeed>;
  beforeAll(() => {
    sourceText = readPrivateFixture(privateReport);
    expected = JSON.parse(readPrivateFixture('export-expectations.json'));
    seed = readPrivateSeed();
  });
  const load = () => fixture(sourceText, month, privateReport, seed);

  describe('整份 Obsidian 財報匯入', () => {
    it('寫入後每日消費符合原始日期列，11/24 保留未加到標題的房租', async () => {
      const { data, parsed, batch } = await load();
      for (const [, day, header] of sourceText.slice(sourceText.indexOf('## 流水帳')).matchAll(/^11\/(\d{2}) (.+)$/gm)) {
        const total = dailyTotal(data.transactions.filter(({ date }) => date === `${month}-${day}`), data.accounts).value;
        const jpy = header.match(/¥([\d,]+)/)?.[1].replaceAll(',', '') ?? '0';
        const twd = header.match(/NT\$([\d,]+)/)?.[1].replaceAll(',', '') ?? '0';
        expect(total.JPY.toFixed(), day).toBe(jpy);
        expect(total.TWD.toFixed(), day).toBe(day === '24' ? expected.correctedTwd : twd);
        expect(total.USD.toFixed(), day).toBe('0');
      }
      expect(parsed.issues.filter(({ kind }) => kind === 'daily_total').map(({ raw }) => raw)).toEqual([expected.header]);
      expect(data.transactions.length).toBeGreaterThan(0);
      expect(data.transactions.every((row) => row.category_source === 'import' && row.category_id === null && row.import_batch_id === batch.id)).toBe(true);
    });

    it('再次匯入時逐筆配對且可撤銷整批，保留別的批次', async () => {
      const { source, parsed, data, batch } = await load();
      const matches = matchImported(parsed.drafts, data.transactions);
      expect(new Set(matches.map(({ existing }) => existing?.id)).size).toBe(parsed.drafts.length);
      expect(matches.every(({ existing }) => existing)).toBe(true);
      const another = { ...batch, id: crypto.randomUUID() };
      await source.commitImport(another, [parsed.drafts[0]]);
      await source.revertImport(batch.id);
      await source.revertImport(batch.id);
      const changed = await source.read();
      expect(changed.importBatches.find(({ id }) => id === batch.id)?.status).toBe('reverted');
      expect(changed.transactions.map(({ import_batch_id }) => import_batch_id)).toEqual([another.id]);
    });

    it('近似說明可配對，同一筆既有交易不會覆蓋兩筆候選', async () => {
      const { data } = await load();
      const row = { ...data.transactions.find(({ amount }) => amount)!, description: 'カフェ ラテ' };
      const draft = { ...row, description: 'カフェラテ冰' };
      const different = { ...draft, date: '2026-12-01' };
      expect(matchImported([draft, draft, different], [row]).map(({ existing }) => existing?.id ?? null))
        .toEqual([row.id, null, null]);
    });
  });

  describe('11 月分析匯出', () => {
    it('以已寫入交易與固定開銷取得同源的 Markdown 和 JSON', async () => {
      const { data } = await load();
      const result = buildAnalysisExport(wholeMonth(month), data);
      expect(result.json.summary).toMatchObject(expected.summary);
      expect(result.markdown).toContain(expected.markdown);
      expect(result.json.fixedCosts.some(({ name }) => name === '房租')).toBe(false);
      expect(new Decimal(result.json.budgets[0].spentJpy).toFixed(0)).toBe(expected.budget);
      // The example's budget total uses November's rates. The live budget uses October's rates.
      const novemberRates = data.rates.find(({ month }) => month === '2026-11-01')!;
      const sameRates = { ...data, rates: [{ ...novemberRates, month: '2026-10-01' }, novemberRates] };
      expect(new Decimal(buildAnalysisExport(wholeMonth(month), sameRates).json.budgets[0].spentJpy).toFixed(0)).toBe(expected.sameRatesBudget);
    });

    it('儀表板回傳可追溯的預算項目與缺匯率原因', async () => {
      const { data } = await load();
      const result = buildDashboard({ ...data, rates: [] }, month, '2026-11-24');
      expect(result.budgets).toHaveLength(2);
      expect(result.metrics['day-24'].excluded).toContainEqual(expect.objectContaining({ reason: missingRate }));
      expect(result.metrics['budget-spent'].value?.eq(result.spent.value)).toBe(true);
      expect(result.metrics['fixed'].items.some(({ item }) => 'frequency' in item && item.is_loan)).toBe(false);
    });
  });
});

it('預覽後碰到同日新交易時拒絕舊批次，讓使用者重新配對', async () => {
  const source = memorySource(false);
  const data = await source.read();
  const parsed = obsidianParser.parse('11/05\n#paypay_card 100 咖啡', { ...data, month });
  const batch = { id: crypto.randomUUID(), format: 'obsidian', filename: null,
    stats: { month, written: 1, issues: 0, skipped: 0 } };
  await source.commitImport(batch, parsed.drafts, []);
  await expect(source.commitImport({ ...batch, id: crypto.randomUUID() }, parsed.drafts, [])).rejects.toThrow('交易已變更');
  expect((await source.read()).transactions).toHaveLength(1);
});

describe('示例 Obsidian 匯入與分析', () => {
  const syntheticMonth = '2026-12';
  const load = () => fixture(syntheticJournal, syntheticMonth, '2026-12-journal.md');

  it('逐筆配對重複匯入，撤銷時只移除該批交易', async () => {
    const { source, batch, data, parsed } = await load();
    expect(data.transactions).toHaveLength(parsed.drafts.length);
    expect(data.transactions.every((row) =>
      row.category_source === 'import' && row.category_id === null && row.import_batch_id === batch.id)).toBe(true);
    const matches = matchImported(parsed.drafts, data.transactions);
    const ids = matches.map(({ existing }) => existing?.id);
    expect(ids).not.toContain(undefined);
    expect(new Set(ids).size).toBe(parsed.drafts.length);

    const another = { ...batch, id: crypto.randomUUID(), stats: { ...batch.stats, written: 1 } };
    await source.commitImport(another, [parsed.drafts[0]]);
    await source.revertImport(batch.id);
    await source.revertImport(batch.id);
    const changed = await source.read();
    expect(changed.importBatches.find(({ id }) => id === batch.id)?.status).toBe('reverted');
    expect(changed.transactions.map(({ import_batch_id }) => import_batch_id)).toEqual([another.id]);
  });

  it('以本月底匯率匯出消費和利息，以前月底匯率和整筆月繳計算預算', async () => {
    const { data } = await load();
    const result = buildAnalysisExport(wholeMonth(syntheticMonth), data);
    // Spending = 6,800×0.25 + 2,900 + 10×30. Fixed = 2,000 + 1,000×0.25 + 500/5 + 10×30.
    expect(result.json.summary).toEqual({
      spending: { JPY: '6800', TWD: '2900', USD: '10' },
      income: { JPY: '500', TWD: '2000', USD: '0' },
      spendingTwd: '4900', fixedTwd: '2650', totalTwd: '7550',
      complete: true, missing: [], unclassified: 16,
    });
    expect(result.markdown).toContain('NT$7,550，含固定開銷 NT$2,650');
    expect(result.json.fixedCosts.map(({ name }) => name))
      .toEqual(['LINE Bank 貸款', '雲端空間', '影音訂閱', '健身會費']);
    // Budget fixed costs total ¥63,000. Ledger spending adds ¥6,800 + (2,900 + 10×30)/0.2.
    expect(result.json.budgets[0]).toMatchObject({
      spentJpy: '85800', fixedJpy: '63000', missingRate: false,
      budgets: [{ budget: '280000' }, { budget: '340000' }],
    });
  });
});
