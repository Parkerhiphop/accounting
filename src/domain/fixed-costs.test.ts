import { expect, it } from 'vitest';
import { memorySource } from '../data/memory';
import { fixedSpending, snapshotsForMonth } from './budget';

it('固定開銷月快照保留原費率，當月金額和扣款狀態可分開更新', async () => {
  const source = memorySource(false);
  const initial = await source.read();
  const old = initial.fixedCosts.find(({ name }) => name === '影音訂閱')!;
  const proposed = snapshotsForMonth('2026-11', [old], []);
  await source.initializeFixedCostMonths(proposed);
  await source.saveFixedCostMonth({ ...proposed[0], amount: '100', amount_twd: '100', paid: true });
  await source.initializeFixedCostMonths(proposed); // Opening the month again must preserve the edit.
  const revised = { ...old, id: crypto.randomUUID(), amount: '600', valid_from: '2026-12-01' };
  await source.saveFixedCost(revised, { ...old, valid_to: '2026-11-01', expected_valid_to: null });
  const data = await source.read();
  expect(data.fixedCostMonths).toContainEqual(expect.objectContaining({ fixed_cost_id: old.id, amount: '100', paid: true }));
  const ctx = { ...data, rates: undefined, snapshots: data.fixedCostMonths };
  expect(fixedSpending({ ...ctx, month: '2026-11' }).items.find(({ item }) => item.id === old.id)?.original.toFixed()).toBe('100');
  expect(fixedSpending({ ...ctx, month: '2026-12' }).items.find(({ item }) => item.id === revised.id)?.original.toFixed()).toBe('120');
  expect(fixedSpending({ ...ctx, month: '2026-12' }).items.some(({ item }) => item.id === old.id)).toBe(false);
});
