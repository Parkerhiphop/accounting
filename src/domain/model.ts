export const currencies = ['JPY', 'TWD', 'USD'] as const;
export type Currency = typeof currencies[number];
export type TransactionType = 'expense' | 'income' | 'transfer' | 'paid_by_other' | 'refund';

export interface Account {
  id: string;
  name: string;
  short_name: string;
  currency: Currency;
  kind: 'bank' | 'cash' | 'e_money' | 'credit_card' | 'loan' | 'proxy' | 'brokerage' | 'other';
  side: 'asset' | 'liability';
  in_quick_entry: boolean;
  legacy_tags: string[];
  aliases: string[];
  use_count: number;
  sort_order: number;
  archived: boolean;
}

export interface Category {
  id: string;
  name: string;
  counts_toward_budget: boolean;
  sort_order: number;
}

export interface DraftTransaction {
  date: string;
  account_id: string;
  type: TransactionType;
  amount: string | null;
  description: string;
  to_account_id?: string | null;
  to_amount?: string | null;
  group_label?: string | null;
  group_id?: string | null;
  group_receipt_amount?: string | null;
  paid_by?: string | null;
  offset_note?: string | null;
  is_gift?: boolean;
  budget_override?: boolean | null;
  fixed_cost_id?: string | null;
  split_group_id?: string | null;
  category_id?: string | null;
  category_source?: 'user' | 'ai' | 'import' | null;
  review_status?: 'none' | 'needs_review';
  review_note?: string | null;
  entry_batch_id?: string | null;
  source: 'app' | 'mcp' | 'import';
  import_batch_id?: string | null;
}

export interface Transaction extends DraftTransaction {
  id: string;
  created_at: string;
  updated_at: string;
}

export interface FixedCost {
  id: string;
  name: string;
  account_id: string | null;
  currency: Currency;
  amount: string;
  other_currency: string | null;
  amount_twd: string | null;
  billing_day: number | null;
  frequency: 'monthly' | 'yearly' | 'biennial';
  next_bill_date: string | null;
  share_divisor: number;
  counts_toward_budget: boolean;
  valid_from: string;
  valid_to: string | null;
  is_loan: boolean;
}

export interface FixedCostMonth {
  month: string;
  fixed_cost_id: string;
  amount: string;
  amount_twd: string | null;
  paused: boolean;
  paid?: boolean;
}

export interface Rates {
  month: string;
  rate_jpy_twd: string | null;
  rate_usd_twd: string | null;
  rate_date: string | null;
  rate_source_url: string | null;
  loan_interest_twd?: string | null;
}

export interface CsvMapping {
  date_column: string;
  amount_column: string;
  description_column: string;
  date_format: string;
  encoding: 'UTF-8' | 'Shift_JIS';
  skip_rows: number;
}

export interface Settings {
  import_mappings?: Partial<Record<'card_csv' | 'suica_csv' | 'paypay_csv', CsvMapping>>;
  budget_target_jpy: string;
  budget_trial_jpy: string;
}

export interface Calculation<Value, Item, Excluded = Item> {
  value: Value;
  items: Item[];
  excluded: { item: Excluded; reason: string }[];
}

export interface ImportBatch {
  id: string;
  format: string;
  filename: string | null;
  status: 'previewed' | 'committed' | 'reverted';
  stats: { month: string; written: number; issues: number; skipped: number };
  created_at: string;
}
