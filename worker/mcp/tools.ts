import Decimal from 'decimal.js';
import { z } from 'zod';
import type { DataSource, LedgerData } from '../../src/data/source';
import type { McpChange } from '../../src/domain/audit';
import { buildAnalysisExport, wholeMonth } from '../../src/domain/analysis-export';
import { getBudgetDetails } from '../../src/domain/dashboard';
import { todayTokyo, validDate } from '../../src/domain/dates';
import { money, paidByOther } from '../../src/domain/entry';
import { currencies, type Account, type Currency, type DraftTransaction, type Transaction } from '../../src/domain/model';

export const recordingRules = [
  '從帳戶幣別判斷付款幣別；帳戶須以名稱、別名或 Obsidian 標籤比對，模糊時要先問。',
  '轉帳、儲值、提領、繳卡費和換匯用 transfer，填轉出與轉入帳戶，跨幣別也要填實際轉入金額。轉帳不算消費。',
  '收入用 income，帳戶填實際收款帳戶。退款用 refund，抵減消費。',
  '代墊先記整筆 expense，再用 update_transaction 的 split 拆成自己的消費和收回款 transfer。',
  '別人付用 paid_by_other，金額為 null；送禮用 expense 並標記 is_gift。可用 offset_note 記互抵。',
  '代購的儲值與代付款走代購負債帳戶的 transfer，只有實際賺頭記 income。',
  '實際扣款可連到 fixed_cost，避免重算。貸款預算計整筆月繳，消費匯出計利息。',
];

const text = z.string().trim().min(1).max(300);
const note = z.string().trim().min(1).max(1500);
const date = z.string().refine(validDate, '請使用有效的 YYYY-MM-DD 日期');
const month = z.string().refine((value) => validDate(`${value}-01`), '請使用 YYYY-MM 月份');
const id = z.string().uuid();
const amount = z.union([z.string(), z.number()]).transform((value, ctx) => {
  const normalized = money(String(value));
  if (normalized !== null) return normalized;
  ctx.addIssue({ code: 'custom', message: '金額須為正數，最多兩位小數' });
  return z.NEVER;
});
const type = z.enum(['expense', 'income', 'transfer', 'paid_by_other', 'refund']);
const currency = z.enum(currencies);
const transaction = z.strictObject({
  date, account: text, currency: currency.optional(), to: text.optional(), to_currency: currency.optional(),
  amount: amount.nullable(), to_amount: amount.optional(), description: z.string().min(1).max(1500).refine((value) => Boolean(value.trim())),
  type: type.optional(), paid_by: text.optional(),
});
const classification = z.strictObject({ id, category: text, review_note: note.optional() });
const updateTransaction = z.strictObject({
  id, date: date.optional(), account: text.optional(), currency: currency.optional(),
  to: text.nullable().optional(), to_currency: currency.optional(), amount: amount.nullable().optional(), to_amount: amount.nullable().optional(),
  description: z.string().max(1500).optional(), type: type.optional(), paid_by: text.nullable().optional(),
  is_gift: z.boolean().optional(), offset_note: note.nullable().optional(), fixed_cost: text.nullable().optional(),
  split: z.strictObject({ recovered: amount, receiving_account: text, receiving_currency: currency.optional(),
    receiving_amount: amount.optional() }).optional(),
});

const ruleText = recordingRules.join('\n');
export const toolDefinitions = {
  get_reference: { schema: z.strictObject({}), description: '取得帳戶、別名、類別、固定開銷和記帳規則。', readOnly: true },
  list_transactions: { schema: z.strictObject({ from: date, to: date, account: text.optional(), category: text.optional(),
    only_unclassified: z.boolean().optional(), only_needs_review: z.boolean().optional() }),
    description: '查詢含起訖日的交易及相關說明分類記憶。分類前先讀 get_reference。', readOnly: true },
  classify_transactions: { schema: z.strictObject({ items: z.array(classification).min(1).max(100) }),
    description: '依 id 分類。使用者手選的類別保留；review_note 會把交易標成待確認。', readOnly: false },
  add_transactions: { schema: z.strictObject({ items: z.array(transaction).min(1).max(100) }),
    description: '批次記帳。任一帳戶或幣別對不上就整批拒絕。', readOnly: false },
  update_transaction: { schema: updateTransaction,
    description: '依 id 修改單筆，支援別人付、送禮、互抵、固定開銷及代墊拆帳。split.recovered 是原帳戶幣別的收回金額。',
    readOnly: false },
  get_month_summary: { schema: z.strictObject({ month }), description: '傳回與匯出給 AI 同源的月份摘要 JSON。', readOnly: true },
  get_budget_status: { schema: z.strictObject({ month: month.optional() }),
    description: '讀取兩個預算的已花、進度和每日可花。預算使用上月月底匯率，缺匯率的支出會列出。', readOnly: true },
};
export type ToolName = keyof typeof toolDefinitions;
export const toolDescription = (name: ToolName) => `${toolDefinitions[name].description}\n${ruleText}`;

const normalized = (value: string) => value.trim().normalize('NFKC').toLowerCase().replace(/^#/, '');

function resolveAccount(accounts: Account[], name: string, code?: Currency, includeArchived = false) {
  const matches = accounts.filter((account) => (includeArchived || !account.archived) &&
    (!code || account.currency === code) &&
    [account.id, account.name, account.short_name, ...account.aliases, ...account.legacy_tags].some((value) => normalized(value) === normalized(name)));
  if (matches.length !== 1) throw new Error(matches.length ? `帳戶「${name}」對應多個帳戶，請指定完整名稱或幣別`
    : `找不到帳戶「${name}」或指定幣別與帳戶不符`);
  return matches[0];
}

function findCategory(data: LedgerData, value: string) {
  const matches = data.categories.filter(({ id, name }) => [id, name].some((candidate) => normalized(candidate) === normalized(value)));
  if (matches.length !== 1) throw new Error(`無法對應類別「${value}」`);
  return matches[0];
}

function findTransaction(data: LedgerData, id: string) {
  const row = data.transactions.find((row) => row.id === id);
  if (!row) throw new Error(`找不到交易 ${id}`);
  return row;
}

function movement(from: Account, to: Account | null, type: DraftTransaction['type'], amount: string | null, received: string | null) {
  if (type === 'paid_by_other') {
    if (amount !== null || to || received !== null) throw new Error('別人付只記說明及付款人，金額須為 null');
    return { to_account_id: null, to_amount: null };
  }
  if (!amount) throw new Error('這種交易需要金額');
  if (type === 'transfer') {
    if (!to || from.id === to.id) throw new Error('轉帳需要不同的轉入與轉出帳戶');
    if (from.currency !== to.currency && !received) throw new Error('跨幣別轉帳須指定轉入金額');
    if (from.currency === to.currency && received && !new Decimal(received).eq(amount)) {
      throw new Error('同幣別轉帳的轉出與轉入金額須相同');
    }
    return { to_account_id: to.id, to_amount: from.currency === to.currency ? null : received };
  }
  if (to || received !== null) throw new Error('去向帳戶及轉入金額只能用於轉帳');
  return { to_account_id: null, to_amount: null };
}

export async function executeMcpTool(source: DataSource, name: ToolName, input: unknown, today = todayTokyo()): Promise<object> {
  switch (name) {
    case 'get_reference': {
      toolDefinitions[name].schema.parse(input);
      const { accounts, categories, fixedCosts } = await source.read();
      return { accounts, categories, fixed_costs: fixedCosts, rules: recordingRules };
    }
    case 'list_transactions': {
      const args = toolDefinitions[name].schema.parse(input);
      if (args.from > args.to) throw new Error('起日不能晚於迄日');
      const data = await source.read();
      const account = args.account ? resolveAccount(data.accounts, args.account, undefined, true) : null;
      const category = args.category ? findCategory(data, args.category) : null;
      const rows = data.transactions.filter((row) => row.date >= args.from && row.date <= args.to
        && (!account || row.account_id === account.id || row.to_account_id === account.id)
        && (!category || row.category_id === category.id)
        && (!args.only_unclassified || (!row.category_id && row.type !== 'transfer' && row.type !== 'paid_by_other'))
        && (!args.only_needs_review || row.review_status === 'needs_review'));
      const descriptionMemory = await source.readDescriptionMemory(rows.map(({ description }) => description.trim()).filter(Boolean));
      return {
        transactions: rows.map((row) => {
          const account = data.accounts.find(({ id }) => id === row.account_id);
          return { ...row, account: account?.name, currency: account?.currency,
            to_account: data.accounts.find(({ id }) => id === row.to_account_id)?.name,
            category: data.categories.find(({ id }) => id === row.category_id)?.name };
        }),
        description_memory: descriptionMemory.map((row) => ({
          ...row, category: data.categories.find(({ id }) => id === row.category_id)?.name,
        })),
      };
    }
    case 'classify_transactions': {
      const args = toolDefinitions[name].schema.parse(input);
      if (new Set(args.items.map(({ id }) => id)).size !== args.items.length) throw new Error('同一筆交易只能指定一次');
      const data = await source.read();
      const changes: McpChange[] = [];
      let classified = 0;
      let protectedCount = 0;
      let review = 0;
      for (const request of args.items) {
        const row = findTransaction(data, request.id);
        const category = findCategory(data, request.category);
        const after: Transaction = { ...row };
        if (row.category_source === 'user') protectedCount++;
        else if (row.category_id !== category.id || row.category_source !== 'ai') {
          after.category_id = category.id;
          after.category_source = 'ai';
          classified++;
        }
        if (request.review_note) {
          after.review_status = 'needs_review';
          after.review_note = request.review_note;
          review++;
        }
        if (JSON.stringify(after) !== JSON.stringify(row)) changes.push({ before: row, after });
      }
      const auditId = await source.applyMcp(name, args, changes);
      return { summary: `已分類 ${classified} 筆；${review} 筆標成待確認；保留 ${protectedCount} 筆手選類別。`, audit_id: auditId };
    }
    case 'add_transactions': {
      const args = toolDefinitions[name].schema.parse(input);
      const data = await source.read();
      const changes = args.items.map((request, index): McpChange => {
        try {
          const account = resolveAccount(data.accounts, request.account, request.currency);
          if (request.to_currency && !request.to) throw new Error('請提供轉入帳戶');
          const to = request.to ? resolveAccount(data.accounts, request.to, request.to_currency) : null;
          const type = request.type ?? (to ? 'transfer' : 'expense');
          const paid = type === 'paid_by_other' ? paidByOther(request.description) : null;
          if (request.paid_by && type !== 'paid_by_other') throw new Error('paid_by 只能用於別人付');
          return { before: null, after: {
            id: crypto.randomUUID(), account_id: account.id, date: request.date, type, amount: request.amount,
            description: paid?.description || request.description, source: 'mcp', paid_by: request.paid_by ?? paid?.paid_by ?? null,
            offset_note: paid?.offset_note ?? null,
            ...movement(account, to, type, request.amount, request.to_amount ?? null),
          } };
        } catch (error) {
          throw new Error(`第 ${index + 1} 筆：${error instanceof Error ? error.message : String(error)}`);
        }
      });
      const auditId = await source.applyMcp(name, args, changes);
      return { summary: `已新增 ${changes.length} 筆交易。`, audit_id: auditId, ids: changes.map(({ after }) => after.id) };
    }
    case 'update_transaction': {
      const args = toolDefinitions[name].schema.parse(input);
      if (Object.keys(args).length < 2) throw new Error('請提供要修改的欄位');
      const data = await source.read();
      const row = findTransaction(data, args.id);
      const account = resolveAccount(data.accounts, args.account ?? row.account_id, args.currency, !args.account);
      const type = args.type ?? (args.to ? 'transfer' : row.type);
      const destination = args.to !== undefined ? args.to : type === 'transfer' ? row.to_account_id : null;
      if (args.to_currency && !destination) throw new Error('請提供轉入帳戶');
      const to = destination ? resolveAccount(data.accounts, destination, args.to_currency, !args.to) : null;
      const amount = args.amount !== undefined ? args.amount : type === 'paid_by_other' ? null : row.amount;
      const description = args.description ?? row.description;
      const paid = type === 'paid_by_other' ? paidByOther(description) : null;
      const after: Transaction = {
        ...row, date: args.date ?? row.date, description: paid?.description || description, account_id: account.id, type, amount,
        offset_note: args.offset_note === undefined ? paid?.offset_note ?? row.offset_note : args.offset_note,
        paid_by: type === 'paid_by_other' ? (args.paid_by === undefined ? paid?.paid_by ?? row.paid_by : args.paid_by) : null,
        is_gift: args.is_gift ?? (type === 'expense' && Boolean(row.is_gift)),
        ...movement(account, to, type, amount, args.to_amount === undefined ?
          type === 'transfer' ? row.to_amount ?? null : null : args.to_amount),
      };
      if (args.paid_by && type !== 'paid_by_other') throw new Error('paid_by 只能用於別人付');
      if (after.is_gift && type !== 'expense') throw new Error('只有消費可以標為送禮');
      if (args.fixed_cost !== undefined) {
        const label = args.fixed_cost;
        if (label === null) after.fixed_cost_id = null;
        else {
          const month = after.date.slice(0, 7);
          const matches = data.fixedCosts.filter(({ id, name, valid_from, valid_to }) =>
            id === label || (normalized(name) === normalized(label) && valid_from.slice(0, 7) <= month && (!valid_to || valid_to.slice(0, 7) >= month)));
          if (matches.length !== 1) throw new Error(`無法對應固定開銷「${label}」`);
          after.fixed_cost_id = matches[0].id;
        }
      }
      if (after.fixed_cost_id && type !== 'expense' && type !== 'refund') throw new Error('固定開銷只能連到消費或退款');
      const changes: McpChange[] = [{ before: row, after }];
      if (args.split) {
        const target = resolveAccount(data.accounts, args.split.receiving_account, args.split.receiving_currency);
        if (row.split_group_id || type !== 'expense' || after.fixed_cost_id || !amount || new Decimal(amount).lte(args.split.recovered)) {
          throw new Error('代墊拆帳需是未拆分的消費，且收回金額小於原金額');
        }
        const recovered = args.split.recovered;
        const splitId = crypto.randomUUID();
        after.amount = new Decimal(amount).minus(recovered).toFixed();
        after.split_group_id = splitId;
        changes.push({ before: null, after: {
          id: crypto.randomUUID(), date: after.date, account_id: account.id, type: 'transfer', amount: recovered,
          description: `代墊收回・${after.description}`, split_group_id: splitId, source: 'mcp', import_batch_id: row.import_batch_id,
          ...movement(account, target, 'transfer', recovered, args.split.receiving_amount ?? null),
        } });
      }
      const auditId = await source.applyMcp(name, args, changes);
      return { summary: args.split ? '已拆帳為自己的消費及一筆代墊收回轉帳。' : '已更新 1 筆交易。', audit_id: auditId,
        ids: changes.map(({ after }) => after.id) };
    }
    case 'get_month_summary': {
      const args = toolDefinitions[name].schema.parse(input);
      return buildAnalysisExport(wholeMonth(args.month), await source.read(), today).json;
    }
    case 'get_budget_status': {
      const args = toolDefinitions[name].schema.parse(input);
      const month = args.month ?? today.slice(0, 7);
      const { rates, spent, budgets } = getBudgetDetails(await source.read(), month, today);
      return { month, today, rates: rates ?? null, spent_jpy: spent.value, fixed_jpy: spent.fixedJpy,
        excluded: spent.excluded, budgets: budgets.map(({ key, label, budget, daily, status, warning }) => ({
          key, label, budget_jpy: budget, daily_jpy: daily.value, pace_jpy: status.items[0].pace, warning,
        })) };
    }
  }
}
