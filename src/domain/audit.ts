import type { DraftTransaction, Transaction } from './model';

export type McpWriteTool = 'classify_transactions' | 'add_transactions' | 'update_transaction';

export interface McpChange {
  before: Transaction | null;
  after: DraftTransaction & { id: string };
}

export interface AuditEntry {
  id: string;
  tool: McpWriteTool;
  args: Record<string, unknown>;
  affected_ids: string[];
  created_at: string;
  reverted_at: string | null;
  changes: { before: Transaction | null; after: Transaction }[];
}

export interface DescriptionMemory {
  normalized_description: string;
  category_id: string;
}
