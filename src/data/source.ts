import type { AuditEntry, DescriptionMemory, McpChange, McpWriteTool } from '../domain/audit';
import type {
  Account, Category, DraftTransaction, FixedCost, FixedCostMonth, ImportBatch, Rates, Settings, Transaction,
} from '../domain/model';

export interface LedgerData {
  accounts: Account[];
  categories: Category[];
  fixedCosts: FixedCost[];
  fixedCostMonths: FixedCostMonth[];
  rates: Rates[];
  settings: Settings | null;
  transactions: Transaction[];
  importBatches: ImportBatch[];
  mcpEditedIds: string[];
}

export type Changes = Partial<Omit<DraftTransaction, 'source' | 'entry_batch_id' | 'import_batch_id'>>;
export interface Split {
  recovered: string;
  receivingAccount: string;
  receivingAmount: string | null;
}
export type ImportBaseline = Pick<Transaction, 'id' | 'updated_at'>[];

export interface DataSource {
  read(): Promise<LedgerData>;
  readAudit(): Promise<AuditEntry[]>;
  readDescriptionMemory(descriptions: string[]): Promise<DescriptionMemory[]>;
  applyMcp(tool: McpWriteTool, args: Record<string, unknown>, changes: McpChange[]): Promise<string>;
  revertMcp(id: string): Promise<void>;
  commitImport(batch: Omit<ImportBatch, 'status' | 'created_at'>, drafts: DraftTransaction[], baseline?: ImportBaseline): Promise<void>;
  revertImport(id: string): Promise<void>;
  saveFixedCost(cost: FixedCost, previous?: FixedCost & { expected_valid_to: string | null }): Promise<void>;
  initializeFixedCostMonths(months: FixedCostMonth[]): Promise<void>;
  saveFixedCostMonth(month: FixedCostMonth): Promise<void>;
  saveSettings(settings: Settings): Promise<void>;
  saveAccount(account: Account): Promise<void>;
  saveCategory(category: Category): Promise<void>;
  add(drafts: DraftTransaction[], batchId: string): Promise<void>;
  undo(batchId: string): Promise<void>;
  update(row: Transaction, changes: Changes): Promise<void>;
  updateMany(ids: string[], changes: Changes): Promise<void>;
  split(row: Transaction, changes: Changes, split: Split): Promise<void>;
  remove(row: Transaction): Promise<void>;
}
