import type { AuditEntry, DescriptionMemory } from '../domain/audit';
import { type SupabaseClient } from '@supabase/supabase-js';
import type { LedgerData, DataSource } from './source';

function unwrap<T>({ data, error }: { data: T; error: { message: string } | null }): T {
  if (error) throw new Error(error.message);
  return data;
}

export function supabaseSource(db: SupabaseClient): DataSource {
  async function all<Key extends Exclude<keyof LedgerData, 'settings' | 'mcpEditedIds'>>(
    table: string, columns: string, order: string,
  ): Promise<LedgerData[Key]> {
    const rows: unknown[] = [];
    const pageSize = 250;
    for (let from = 0; ; from += pageSize) {
      let query = db.from(table).select(columns);
      for (const key of order.split(',')) query = query.order(key, { ascending: true });
      const page = unwrap(await query.range(from, from + pageSize - 1)) ?? [];
      rows.push(...page);
      if (page.length < pageSize) return rows as LedgerData[Key];
    }
  }

  return {
    async read() {
      const [accounts, categories, fixedCosts, fixedCostMonths, rates, settings, transactions, importBatches, mcpIds] = await Promise.all([
        all<'accounts'>('accounts', '*', 'sort_order,id'),
        all<'categories'>('categories', '*', 'sort_order,id'),
        all<'fixedCosts'>('fixed_costs',
          'id,name,account_id,currency,amount::text,other_currency,amount_twd::text,billing_day,frequency,next_bill_date,share_divisor,counts_toward_budget,valid_from,valid_to,is_loan', 'id'),
        all<'fixedCostMonths'>('fixed_cost_months', 'month,fixed_cost_id,amount::text,amount_twd::text,paused,paid', 'month,fixed_cost_id'),
        all<'rates'>('month_ends', 'month,rate_jpy_twd::text,rate_usd_twd::text,rate_date,rate_source_url,loan_interest_twd::text', 'month'),
        db.from('settings').select('budget_target_jpy::text,budget_trial_jpy::text,import_mappings').maybeSingle(),
        all<'transactions'>('transactions',
          'id,date,account_id,type,amount::text,description,category_id,category_source,review_status,review_note,to_account_id,to_amount::text,group_label,group_id,group_receipt_amount::text,paid_by,offset_note,is_gift,budget_override,fixed_cost_id,split_group_id,entry_batch_id,source,import_batch_id,created_at,updated_at',
          'date,created_at,id'),
        all<'importBatches'>('import_batches', 'id,format,filename,status,stats,created_at', 'created_at,id'),
        db.rpc('mcp_edited_ids'),
      ]);
      const userSettings = unwrap(settings) as LedgerData['settings'];
      if (!userSettings) throw new Error('帳戶尚未設定。請確認白名單和種子資料已建立。');
      return { accounts, categories, fixedCosts, fixedCostMonths, rates, settings: userSettings, importBatches: importBatches.reverse(), mcpEditedIds: unwrap(mcpIds) ?? [], transactions: transactions.reverse() };
    },
    async readAudit() {
      const rows: AuditEntry[] = [];
      const pageSize = 50;
      for (let from = 0; ; from += pageSize) {
        const page = unwrap(await db.from('mcp_audit_log').select('id,tool,args,affected_ids,created_at,reverted_at,changes')
          .order('created_at', { ascending: false }).order('id').range(from, from + pageSize - 1)) as AuditEntry[];
        rows.push(...page);
        if (page.length < pageSize) return rows;
      }
    },
    async readDescriptionMemory(descriptions) {
      const keys = [...new Set(descriptions)];
      const matches: DescriptionMemory[] = [];
      for (let offset = 0; offset < keys.length; offset += 100) {
        matches.push(...unwrap(await db.rpc('find_description_memory', { descriptions: keys.slice(offset, offset + 100) })) ?? []);
      }
      return matches;
    },
    async applyMcp(tool, args, changes) {
      return unwrap(await db.rpc('apply_mcp_change', { tool_name: tool, tool_args: args, operations: changes }));
    },
    async revertMcp(id) {
      unwrap(await db.rpc('revert_mcp_change', { audit_id: id }));
    },
    async commitImport(batch, drafts, baseline) {
      unwrap(await db.rpc('commit_import', { batch, drafts, baseline: baseline ?? null }));
    },
    async revertImport(id) {
      unwrap(await db.rpc('revert_import', { batch_id: id }));
    },
    async saveFixedCost(cost, previous) {
      if (previous) unwrap(await db.rpc('version_fixed_cost', { previous, replacement: cost }));
      else unwrap(await db.from('fixed_costs').upsert(cost));
    },
    async initializeFixedCostMonths(months) {
      if (months.length) unwrap(await db.from('fixed_cost_months').upsert(months, { ignoreDuplicates: true }));
    },
    async saveFixedCostMonth(month) {
      unwrap(await db.from('fixed_cost_months').upsert(month));
    },
    async saveSettings(settings) {
      // RLS exposes the owner's single row.
      unwrap(await db.from('settings').update(settings).not('user_id', 'is', null).select('user_id').single());
    },
    async saveAccount({ use_count: _useCount, ...account }) {
      unwrap(await db.from('accounts').upsert(account));
    },
    async saveCategory(category) {
      unwrap(await db.from('categories').upsert(category));
    },
    async add(drafts, batchId) {
      unwrap(await db.from('transactions').insert(drafts.map((draft) => ({ ...draft, entry_batch_id: batchId }))));
    },
    async undo(batchId) {
      unwrap(await db.from('transactions').delete().eq('entry_batch_id', batchId));
    },
    async update(row, changes) {
      const edited = unwrap(await db.from('transactions').update(changes)
        .eq('id', row.id).eq('updated_at', row.updated_at).select('id').maybeSingle());
      if (!edited) throw new Error('這筆交易已變更，請重新開啟');
    },
    async updateMany(ids, changes) {
      unwrap(await db.from('transactions').update(changes).in('id', ids));
    },
    async split(row, changes, split) {
      unwrap(await db.rpc('split_transaction', {
        transaction_id: row.id, expected_updated_at: row.updated_at, changes,
        recovered: split.recovered, receiving_account: split.receivingAccount, receiving_amount: split.receivingAmount,
      }));
    },
    async remove(row) {
      const removed = unwrap(await db.from('transactions').delete()
        .eq('id', row.id).eq('updated_at', row.updated_at).select('id').maybeSingle());
      if (!removed) throw new Error('這筆交易已變更，請重新開啟');
    },
  };
}
