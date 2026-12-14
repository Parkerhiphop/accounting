import type { AuditEntry } from '../domain/audit';
import Decimal from 'decimal.js';
import { importBaseline } from '../domain/import';
import { todayTokyo } from '../domain/dates';
import type { DraftTransaction, ImportBatch, Transaction } from '../domain/model';
import { seedAccounts, seedCategories, seedFixedCostMonths, seedFixedCosts, seedRates, seedSettings } from './seed';
import type { Changes, DataSource, LedgerData } from './source';

export function memorySource(demo = true): DataSource {
  const accounts = structuredClone(seedAccounts);
  const categories = structuredClone(seedCategories);
  const fixedCosts = structuredClone(seedFixedCosts);
  const fixedCostMonths = structuredClone(seedFixedCostMonths);
  const importBatches: ImportBatch[] = [];
  const audit: (AuditEntry & { memoryChanges: { key: string; before?: string; after?: string }[] })[] = [];
  let timestampMs = 0;
  const timestamp = () => new Date(timestampMs = Math.max(Date.now(), timestampMs + 1)).toISOString();
  let settings = structuredClone(seedSettings);

  function save<T>(list: T[], value: T, matches: (item: T) => boolean) {
    const index = list.findIndex(matches);
    if (index < 0) list.push(structuredClone(value));
    else list[index] = structuredClone(value);
  }

  const meal = seedCategories.find(({ name }) => name === '餐飲')!.id;
  const memory = new Map<string, string>(demo ? [['午餐', meal]] : []);
  const rows = new Map<string, Transaction>();

  function insert(draft: DraftTransaction, id: string = crypto.randomUUID()) {
    const now = timestamp();
    const row = { ...draft, id, created_at: now, updated_at: now };
    rows.set(id, row);
    return row;
  }

  if (demo) {
    const today = todayTokyo();
    const yesterday = todayTokyo(new Date(Date.now() - 86_400_000));
    insert({
      date: yesterday, account_id: accounts[0].id, type: 'expense', amount: '1200',
      description: '午餐', category_id: meal, category_source: 'user', source: 'app',
    });
    insert({
      date: yesterday, account_id: accounts[3].id, type: 'expense', amount: '3000',
      description: '晚餐代墊', source: 'app', review_status: 'needs_review',
      review_note: '這筆晚餐有代墊的部分嗎？可以拆成自己的消費與收回的金額。',
    });
    insert({
      date: yesterday, account_id: accounts[1].id, type: 'expense', amount: '400',
      description: '電車', category_id: seedCategories.find(({ name }) => name === '交通')!.id,
      category_source: 'user', source: 'app',
    });
    // Keep the examples visible on the first day of a month as well.
    if (today.slice(0, 7) !== yesterday.slice(0, 7)) {
      for (const row of rows.values()) row.date = today;
    }
  }

  function edit(row: Transaction, changes: Changes) {
    const edited = { ...row, ...changes, updated_at: timestamp() };
    rows.set(row.id, edited);
    const description = edited.description.trim();
    if (edited.category_id && description &&
      (edited.category_source === 'user' || edited.category_source === 'ai') &&
      (row.category_id !== edited.category_id || row.category_source !== edited.category_source || row.description !== edited.description)) {
      memory.set(description, edited.category_id);
    } else if (!edited.category_id && edited.category_source === 'user' && row.category_id === memory.get(description)) {
      memory.delete(description);
    }
    return edited;
  }

  function current(row: Transaction) {
    const existing = rows.get(row.id);
    if (!existing || existing.updated_at !== row.updated_at) throw new Error('這筆交易已變更，請重新開啟');
    return existing;
  }

  return {
    async read() {
      const data: LedgerData = {
        accounts, categories: [...categories].sort((a, b) => a.sort_order - b.sort_order), fixedCosts, fixedCostMonths, importBatches,
        rates: seedRates, settings, mcpEditedIds: [...new Set(audit.filter(({ reverted_at }) => !reverted_at).flatMap(({ affected_ids }) => affected_ids))],
        transactions: [...rows.values()].reverse(),
      };
      return structuredClone(data);
    },
    async readAudit() {
      return structuredClone(audit.map(({ memoryChanges: _changes, ...entry }) => entry));
    },
    async readDescriptionMemory(descriptions) {
      return [...new Set(descriptions)].flatMap((normalized_description) => {
        const category_id = memory.get(normalized_description);
        return category_id ? [{ normalized_description, category_id }] : [];
      });
    },
    async applyMcp(tool, args, changes) {
      for (const { before, after } of changes) {
        if (before) current(before);
        else if (rows.has(after.id)) throw new Error('交易已存在');
      }
      const keys = [...new Set(changes.flatMap(({ before, after }) => [before?.description.trim(), after.description.trim()])
        .filter((key): key is string => Boolean(key)))];
      const beforeMemory = new Map(keys.map((key) => [key, memory.get(key)]));
      const affected = changes.map(({ before, after }) => ({ before, after: before ? edit(before, after) : insert(after, after.id) }));
      const id = crypto.randomUUID();
      audit.unshift(structuredClone({
        id, tool, args, affected_ids: affected.map(({ after }) => after.id), changes: affected,
        created_at: timestamp(), reverted_at: null,
        memoryChanges: keys.flatMap((key) => beforeMemory.get(key) === memory.get(key) ? []
          : [{ key, before: beforeMemory.get(key), after: memory.get(key) }]),
      }));
      return id;
    },
    async revertMcp(id) {
      const entry = audit.find((row) => row.id === id);
      if (!entry) throw new Error('找不到操作紀錄');
      if (entry.reverted_at) return;
      const values = (row: Transaction) => {
        const { updated_at: _updated, ...rest } = row;
        return JSON.stringify(rest);
      };
      for (const { after } of entry.changes) {
        const current = rows.get(after.id);
        if (!current || values(current) !== values(after)) throw new Error('交易已在此操作後變更，無法撤銷');
      }
      for (const { key, after } of entry.memoryChanges) {
        if (memory.get(key) !== after) throw new Error('分類記憶已變更，無法撤銷');
      }
      for (const { before, after } of entry.changes) {
        if (before) rows.set(before.id, { ...before, updated_at: timestamp() });
        else rows.delete(after.id);
      }
      for (const { key, before } of entry.memoryChanges) {
        if (before) memory.set(key, before);
        else memory.delete(key);
      }
      entry.reverted_at = timestamp();
    },
    async commitImport(batch, drafts, baseline) {
      if (importBatches.some(({ id }) => id === batch.id)) return;
      if (baseline && JSON.stringify(importBaseline(drafts, [...rows.values()])) !== JSON.stringify(baseline)) {
        throw new Error('交易已變更，請重新確認配對結果。');
      }
      importBatches.unshift({ ...batch, status: 'committed', created_at: new Date().toISOString() });
      for (const draft of drafts) insert({ ...draft, source: 'import', import_batch_id: batch.id, category_id: null, category_source: 'import' });
    },
    async revertImport(id) {
      const batch = importBatches.find((item) => item.id === id);
      if (batch?.status !== 'committed') return;
      for (const row of rows.values()) if (row.import_batch_id === id) rows.delete(row.id);
      batch.status = 'reverted';
    },
    async saveFixedCost(cost, previous) {
      if (previous) {
        const current = fixedCosts.find(({ id }) => id === previous.id);
        if (!current || current.valid_to !== previous.expected_valid_to) throw new Error('費率已變更，請重新開啟');
        save(fixedCosts, { ...current, valid_to: previous.valid_to }, ({ id }) => id === previous.id);
      }
      save(fixedCosts, cost, ({ id }) => id === cost.id);
    },
    async initializeFixedCostMonths(months) {
      for (const month of months) {
        if (!fixedCostMonths.some((row) => row.month === month.month && row.fixed_cost_id === month.fixed_cost_id)) {
          fixedCostMonths.push(structuredClone(month));
        }
      }
    },
    async saveFixedCostMonth(month) {
      save(fixedCostMonths, month, (row) => row.month === month.month && row.fixed_cost_id === month.fixed_cost_id);
    },
    async saveSettings(value) { settings = structuredClone(value); },
    async saveAccount(account) {
      if (accounts.some((row) => row.id !== account.id && row.name === account.name)) throw new Error('帳戶名稱已存在');
      const current = accounts.find(({ id }) => id === account.id);
      save(accounts, { ...account, use_count: current?.use_count ?? 0 }, ({ id }) => id === account.id);
    },
    async saveCategory(category) {
      if (categories.some((row) => row.id !== category.id && row.name === category.name)) throw new Error('類別名稱已存在');
      save(categories, category, ({ id }) => id === category.id);
    },
    async add(drafts, batchId) {
      for (const draft of drafts) {
        const category = draft.category_id ?? memory.get(draft.description.trim());
        insert({ ...draft, entry_batch_id: batchId, category_id: category, category_source: category ? 'user' : draft.category_source });
        const account = accounts.find(({ id }) => id === draft.account_id);
        if (account) account.use_count++;
      }
    },
    async undo(batchId) {
      for (const row of rows.values()) {
        if (row.entry_batch_id === batchId) rows.delete(row.id);
      }
    },
    async update(row, changes) {
      edit(current(row), changes);
    },
    async updateMany(ids, changes) {
      for (const id of ids) {
        const row = rows.get(id);
        if (row) edit(row, changes);
      }
    },
    async split(row, changes, split) {
      const existing = current(row);
      const updated = { ...existing, ...changes };
      const splitId = crypto.randomUUID();
      const recovered = new Decimal(split.recovered);
      if (existing.split_group_id || updated.type !== 'expense' || updated.fixed_cost_id || !updated.amount ||
          recovered.lte(0) || recovered.gte(updated.amount) || updated.account_id === split.receivingAccount) {
        throw new Error('請確認收回金額和收款帳戶');
      }
      edit(existing, { ...changes, split_group_id: splitId, amount: new Decimal(updated.amount).minus(recovered).toFixed() });
      insert({
        date: updated.date, account_id: updated.account_id, amount: split.recovered,
        type: 'transfer', to_account_id: split.receivingAccount, to_amount: split.receivingAmount,
        description: `代墊收回・${updated.description}`, split_group_id: splitId,
        entry_batch_id: existing.entry_batch_id, source: existing.source, import_batch_id: existing.import_batch_id,
      });
    },
    async remove(row) {
      rows.delete(current(row).id);
    },
  };
}
