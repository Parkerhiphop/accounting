import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import type { DataSource, LedgerData } from '../data/source';
import type { Transaction } from '../domain/model';
import { formatMoney } from '../domain/totals';
import { errorText, typeLabels } from './transactions';

const toolNames = { classify_transactions: '分類交易', add_transactions: '新增交易', update_transaction: '修改交易' };

export function AuditPage({ data, source, identity, changed }: {
  data: LedgerData; source: DataSource; identity: string; changed: () => Promise<void>;
}) {
  const records = useQuery({ queryKey: ['mcp-audit', identity], queryFn: () => source.readAudit() });
  const [confirming, setConfirming] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const description = (row: Transaction | null) => {
    if (!row) return '無';
    const account = data.accounts.find(({ id }) => id === row.account_id);
    const to = data.accounts.find(({ id }) => id === row.to_account_id);
    const category = data.categories.find(({ id }) => id === row.category_id)?.name;
    return [
      row.date, row.description, typeLabels[row.type], account?.name,
      account && row.amount !== null ? formatMoney(row.amount, account.currency) : null,
      to && `轉入 ${to.name}${row.to_amount ? ` ${formatMoney(row.to_amount, to.currency)}` : ''}`,
      category, row.is_gift && '送禮', row.paid_by && `${row.paid_by}付`,
      row.review_status === 'needs_review' && `待確認 ${row.review_note ?? ''}`, row.offset_note,
      row.fixed_cost_id && data.fixedCosts.find(({ id }) => id === row.fixed_cost_id)?.name,
    ].filter(Boolean).join(' · ');
  };
  return <div className="feature">
    <Link className="back-link" to="/more">‹ 更多</Link>
    <header className="page-header"><h1>MCP 操作紀錄</h1></header>
    {records.isPending && <p className="empty" role="status">載入操作紀錄中…</p>}
    {(error || records.isError) && <p role="alert" className="error">{error || errorText(records.error)}</p>}
    {message && <p role="status" className="notice success">{message}</p>}
    {records.data?.length === 0 && <p className="empty">尚無 MCP 寫入紀錄。</p>}
    {records.data?.map((entry) => <section className="management-row" key={entry.id}>
      <div className="section-row">
        <h2>{toolNames[entry.tool] ?? entry.tool}</h2>
        {entry.reverted_at && <span className="tag">已撤銷</span>}
      </div>
      <p className="hint">{new Date(entry.created_at).toLocaleString('zh-TW', { timeZone: 'Asia/Tokyo' })} · {entry.affected_ids.length} 筆</p>
      {entry.changes.length > 0 && <details>
        <summary>查看變更</summary>
        {entry.changes.map(({ before, after }) => <div className="review-line" key={after.id}>
          <div><p><strong>原先</strong> {description(before)}</p><p><strong>寫入</strong> {description(after)}</p></div>
        </div>)}
      </details>}
      {!entry.reverted_at && (entry.changes.length || !entry.affected_ids.length ? confirming === entry.id ? <div className="actions">
        <button className="secondary danger" disabled={busy} onClick={async () => {
          setBusy(true); setError(''); setMessage('');
          try {
            await source.revertMcp(entry.id);
            await Promise.all([records.refetch(), changed()]);
            setConfirming(''); setMessage('已撤銷操作。');
          } catch (error) { setError(errorText(error)); }
          finally { setBusy(false); }
        }}>確認撤銷</button><button className="secondary" disabled={busy} onClick={() => setConfirming('')}>取消</button>
      </div> : <div className="actions"><button className="secondary" disabled={busy} onClick={() => setConfirming(entry.id)}>撤銷</button></div>
        : <p className="hint">這筆舊紀錄缺少可還原的資料。</p>)}
    </section>)}
  </div>;
}
