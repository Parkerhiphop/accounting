import { ExportPanel } from './export-panel';
import { Fragment, useState } from 'react';
import Decimal from 'decimal.js';
import { shiftMonth, todayTokyo } from '../domain/dates';
import type { Transaction } from '../domain/model';
import { dailyTotal, formatMoney, formatTotals } from '../domain/totals';
import type { DataSource, LedgerData } from '../data/source';

export const typeLabels = {
  expense: '消費', income: '收入', transfer: '轉帳', paid_by_other: '別人付', refund: '退款',
};

export function unclassified(row: Transaction) {
  return !row.category_id && row.type !== 'transfer' && row.type !== 'paid_by_other';
}

export function errorText(error: unknown) {
  return error instanceof Error ? error.message : '操作失敗，請再試一次。';
}

export function dayText(date: string) {
  const label = new Intl.DateTimeFormat('zh-TW', { timeZone: 'Asia/Tokyo', weekday: 'short' })
    .format(new Date(`${date}T00:00:00+09:00`)).slice(-1);
  return `${date.slice(5).replace('-', '/')}（${label}）`;
}

type ListProps = {
  rows: Transaction[];
  data: LedgerData;
  open: (row: Transaction) => void;
  recent?: boolean;
  selected?: string[];
  toggle?: (id: string) => void;
};

export function LedgerList({ rows, data, open, recent, selected = [], toggle }: ListProps) {
  const byDate = new Map<string, Transaction[]>();
  for (const row of rows) {
    const day = byDate.get(row.date) ?? [];
    day.push(row);
    byDate.set(row.date, day);
  }
  if (recent && !byDate.has(todayTokyo())) byDate.set(todayTokyo(), []);
  if (!byDate.size) return <p className="empty">這個月沒有符合條件的交易。</p>;

  function transactionRow(row: Transaction, grouped = false) {
    const from = data.accounts.find(({ id }) => id === row.account_id);
    const to = data.accounts.find(({ id }) => id === row.to_account_id);
    const category = data.categories.find(({ id }) => id === row.category_id);
    const amount = row.amount && from ? formatMoney(row.type === 'refund' ? new Decimal(row.amount).negated() : row.amount, from.currency) : '—';
    const received = row.to_amount && to ? ` → ${formatMoney(row.to_amount, to.currency)}` : '';
    const description = row.description || typeLabels[row.type];
    return <div className={`transaction ${row.type === 'transfer' ? 'transfer' : ''} ${grouped ? 'subitem' : ''}`} key={row.id}>
      {toggle && <input type="checkbox" aria-label={`選取 ${description}`} checked={selected.includes(row.id)} onChange={() => toggle(row.id)} />}
      <button className="transaction-button" onClick={() => open(row)}>
        <span className="transaction-copy">
          <strong>{description}</strong>
          <span className="metadata">
            <span className="tag account">{row.type === 'transfer' ? `${from?.name ?? '帳戶'} → ${to?.name ?? '帳戶'}` : from?.name}</span>
            {category && <span className="tag category">{category.name}{row.category_source === 'ai' ? ' · AI' : ''}</span>}
            {unclassified(row) && <span className="tag category">未分類</span>}
            {row.review_status === 'needs_review' && <span className="tag review">待確認</span>}
            {row.type === 'paid_by_other' && <span className="tag">{row.paid_by ? `${row.paid_by}付` : '別人付'}</span>}
            {row.is_gift && <span className="tag">送禮</span>}
          </span>
        </span>
        <span className="transaction-amount">{row.type === 'income' ? '+' : ''}{amount}{received}</span>
      </button>
    </div>;
  }

  return <div className="ledger-list">
    {[...byDate.entries()].sort(([a], [b]) => b.localeCompare(a)).map(([date, visible]) => {
      const total = dailyTotal(data.transactions.filter((row) => row.date === date), data.accounts);
      const yesterday = todayTokyo(new Date(Date.now() - 86_400_000));
      const prefix = recent && date === todayTokyo() ? '今天 ' : recent && date === yesterday ? '昨天 ' : '';
      const groups = new Map<string, Transaction[]>();
      const groupKey = (row: Transaction) => row.group_label ? `${row.account_id}:${row.group_id ?? row.group_label}` : '';
      for (const row of visible) {
        const key = groupKey(row);
        if (key) groups.set(key, [...(groups.get(key) ?? []), row]);
      }
      return <section className="day" key={date}>
        <div className="day-heading"><h3>{prefix}{dayText(date)}</h3><span aria-label="當日消費總額">{formatTotals(total.value) || '—'}</span></div>
        {!visible.length && <p className="empty inline">今天還沒有記錄。</p>}
        {visible.map((row) => {
          const key = groupKey(row);
          if (!key) return transactionRow(row);
          const members = groups.get(key)!;
          if (members[0] !== row) return null;
          const amount = formatTotals(dailyTotal(members, data.accounts).value);
          return <Fragment key={key}>
            <div className="group-heading"><strong>{row.group_label}</strong><span>{amount}</span></div>
            {members.map((member) => transactionRow(member, true))}
          </Fragment>;
        })}
      </section>;
    })}
  </div>;
}

export function TransactionsPage({ data, source, changed, open }: {
  data: LedgerData; source: DataSource; changed: () => Promise<void>; open: (row: Transaction) => void;
}) {
  const [month, setMonth] = useState(todayTokyo().slice(0, 7));
  const [account, setAccount] = useState('');
  const [category, setCategory] = useState('');
  const [type, setType] = useState('');
  const [flag, setFlag] = useState('');
  const [exporting, setExporting] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [bulkCategory, setBulkCategory] = useState('');
  const [bulkAccount, setBulkAccount] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const monthRows = data.transactions.filter((row) => row.date.startsWith(month));
  const rows = monthRows.filter((row) =>
    (!account || row.account_id === account || row.to_account_id === account) &&
    (!category || row.category_id === category) && (!type || type === row.type) &&
    (!flag || (flag === 'review' && row.review_status === 'needs_review') ||
      (flag === 'unclassified' && unclassified(row)) || (flag === 'ai' && (row.category_source === 'ai' || row.source === 'mcp' || data.mcpEditedIds.includes(row.id)))),
  );
  const visibleSelected = rows.filter((row) => selected.includes(row.id));
  const byId = (id?: string | null) => data.accounts.find((item) => item.id === id);
  const newAccount = byId(bulkAccount);

  async function bulkEdit() {
    if (!visibleSelected.length || (!bulkCategory && !newAccount)) return;
    if (newAccount && visibleSelected.some((row) => row.to_account_id === newAccount.id || byId(row.account_id)?.currency !== newAccount.currency)) {
      setError('批次改帳戶需使用相同幣別，且轉入與轉出帳戶必須不同。');
      return;
    }
    setBusy(true);
    setError('');
    try {
      await source.updateMany(visibleSelected.map(({ id }) => id), {
        ...(bulkCategory ? { category_id: bulkCategory === 'none' ? null : bulkCategory, category_source: 'user' } : {}),
        ...(newAccount ? { account_id: newAccount.id } : {}),
      });
      await changed();
      setSelected([]);
      setSelecting(false);
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <header className="page-header"><h1>交易</h1><div className="actions"><button className="secondary" aria-expanded={exporting} onClick={() => setExporting(!exporting)}>匯出給 AI</button><button className="secondary" onClick={() => {
      setSelecting(!selecting);
      setSelected([]);
    }}>{selecting ? '取消選取' : '多選'}</button></div></header>
    {exporting && <ExportPanel data={data} month={month} close={() => setExporting(false)} />}
    <div className="month-navigation">
      <button className="secondary" aria-label="上個月" onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
      <input aria-label="月份" type="month" value={month} onChange={(e) => e.target.value && setMonth(e.target.value)} />
      <button className="secondary" aria-label="下個月" onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
    </div>
    <div className="filters">
      <select aria-label="篩選帳戶" value={account} onChange={(e) => setAccount(e.target.value)}>
        <option value="">全部帳戶</option>{data.accounts.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <select aria-label="篩選類別" value={category} onChange={(e) => setCategory(e.target.value)}>
        <option value="">全部類別</option>{data.categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <select aria-label="篩選類型" value={type} onChange={(e) => setType(e.target.value)}>
        <option value="">全部類型</option>{Object.entries(typeLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    <div className="chips wrap" aria-label="交易狀態篩選">
      {[['review', `待確認 ${monthRows.filter((row) => row.review_status === 'needs_review').length}`],
        ['unclassified', `未分類 ${monthRows.filter(unclassified).length}`], ['ai', 'AI 改過']].map(([key, label]) =>
        <button type="button" className={key === 'ai' ? 'chip' : 'chip numeric'} key={key} aria-pressed={flag === key} onClick={() => setFlag(flag === key ? '' : key)}>{label}</button>)}
    </div>
    {selecting && <div className="bulk">
      <strong className="numeric">已選 {visibleSelected.length} 筆</strong>
      <select aria-label="批次修改類別" value={bulkCategory} onChange={(e) => setBulkCategory(e.target.value)}>
        <option value="">保留類別</option><option value="none">未分類</option>
        {data.categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <select aria-label="批次修改帳戶" value={bulkAccount} onChange={(e) => setBulkAccount(e.target.value)}>
        <option value="">保留帳戶</option>{data.accounts.filter(({ archived }) => !archived).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <button className="primary" disabled={busy || !visibleSelected.length || (!bulkCategory && !bulkAccount)} onClick={() => void bulkEdit()}>套用</button>
    </div>}
    {error && <p role="alert" className="error">{error}</p>}
    <LedgerList rows={rows} data={data} open={open} selected={selected} toggle={selecting
      ? (id) => setSelected((current) => current.includes(id) ? current.filter((key) => key !== id) : [...current, id])
      : undefined} />
  </>;
}
