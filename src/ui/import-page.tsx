import { useState } from 'react';
import { Link } from 'react-router-dom';
import type { DataSource, LedgerData } from '../data/source';
import { todayTokyo } from '../domain/dates';
import { importBaseline, matchImported } from '../domain/import';
import { obsidianParser, type ParseIssue } from '../domain/obsidian';
import { formatMoney } from '../domain/totals';
import { dayText, errorText, typeLabels } from './transactions';

export function ImportPage({ data, source, changed }: { data: LedgerData; source: DataSource; changed: () => Promise<void> }) {
  const [month, setMonth] = useState(todayTokyo().slice(0, 7));
  const [input, setInput] = useState('');
  const [filename, setFilename] = useState<string | null>(null);
  const [preview, setPreview] = useState<ReturnType<typeof obsidianParser.parse> | null>(null);
  const [years, setYears] = useState<Record<number, string>>({});
  const [choices, setChoices] = useState<Record<number, string>>({});
  const [duplicates, setDuplicates] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const [reverting, setReverting] = useState('');
  const matches = preview ? matchImported(preview.drafts, data.transactions, data.accounts) : [];
  const accepted = matches.flatMap(({ draft, existing }, index) => {
    const choice = choices[preview!.draftLines[index]];
    return choice === 'skip' || (existing && duplicates[index] !== existing.id) ? []
      : [{ ...draft, ...(choice === 'ordinary' ? { fixed_cost_id: null } : {}) }];
  });
  const pending = preview?.issues.filter(({ line }) => !choices[line]).length ?? 0;

  function parse(overrides = years) {
    setPreview(obsidianParser.parse(input, { month, accounts: data.accounts, fixedCosts: data.fixedCosts, yearsByLine: overrides }));
    setChoices({});
    setDuplicates({});
    setMessage('');
  }

  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError('');
    try { await action(); } catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }

  function issueActions(issue: ParseIssue) {
    const actions = issue.kind === 'fixed_cost' ? [['keep', '連到固定開銷'], ['ordinary', '一般消費']]
      : issue.kind === 'indent' ? [['keep', '當同層'], ['skip', '略過']]
      : issue.kind === 'account' || issue.kind === 'amount' || issue.kind === 'date' ? [['skip', '略過原文']]
      : [['keep', '確認'], ...(issue.kind === 'paid_by_other' ? [['skip', '略過']] : [])];
    return <div className="actions">
      {issue.kind === 'date' && [Number(month.slice(0, 4)) - 1, Number(month.slice(0, 4)) + 1].map((year) =>
        <button type="button" key={year} className="secondary" onClick={() => {
          const overrides = { ...years, [issue.line]: String(year) };
          setYears(overrides);
          parse(overrides);
        }}>用 {year} 年</button>)}
      {actions.map(([value, label]) => <button type="button" key={value} className="secondary"
        aria-pressed={choices[issue.line] === value} onClick={() => setChoices({ ...choices, [issue.line]: value })}>{label}</button>)}
    </div>;
  }

  return <div className="feature">
    <Link className="back-link" to="/more">‹ 更多</Link>
    <header className="page-header"><h1>匯入 Obsidian</h1></header>
    <form className="feature-form" onSubmit={(event) => { event.preventDefault(); parse(); }}>
      <div className="form-grid">
        <label className="field">流水帳月份<input type="month" required value={month} onChange={(event) => {
          setMonth(event.target.value); setYears({}); setPreview(null);
        }} /></label>
        <label className="field">上傳 Markdown<input type="file" accept=".md,text/markdown" onChange={(event) => {
          const file = event.target.files?.[0];
          if (!file) return;
          event.target.value = '';
          void run(async () => {
            if (!file.name.toLowerCase().endsWith('.md')) throw new Error('請選擇 .md 檔案');
            setInput(await file.text()); setFilename(file.name); setYears({}); setPreview(null);
          });
        }} /></label>
      </div>
      {filename && <p className="hint">{filename}</p>}
      <label className="field">流水帳文字<textarea rows={6} required value={input} onChange={(event) => {
        setInput(event.target.value); setFilename(null); setYears({}); setPreview(null);
      }} /></label>
      <button className="secondary" disabled={busy}>預覽匯入</button>
    </form>
    {error && <p role="alert" className="error">{error}</p>}
    {message && <p role="status" className="notice success">{message}</p>}
    {preview && <section className="feature-section">
      <header className="section-row"><h2>預覽對帳</h2><span className="hint">{matches.length} 筆・{matches.filter(({ existing }) => existing).length} 筆已存在</span></header>
      {preview.issues.length > 0 && <div className="issue-list">
        <h3>待決定事項（{pending}）</h3>
        {[...preview.issues].sort((a, b) => a.line - b.line).map((issue) =>
          <div className="review-line" key={`${issue.line}-${issue.kind}`}>
            <div><span className="small-label">第 {issue.line} 行</span><p>{issue.raw}</p><p className="hint">{issue.suggestion}</p></div>
            {issueActions(issue)}
          </div>)}
      </div>}
      <div className="ledger-list">
        {[...new Set(matches.map(({ draft }) => draft.date))].sort().reverse().map((date) => <section className="day" key={date}>
          <div className="day-heading"><h3>{dayText(date)}</h3></div>
          {matches.map(({ draft, existing }, index) => {
            if (draft.date !== date) return null;
            const account = data.accounts.find(({ id }) => id === draft.account_id);
            const keepBoth = existing && duplicates[index] === existing.id;
            return <div className="review-line" key={index}>
              <div><strong>{draft.description || typeLabels[draft.type]}</strong>
                <p className="hint">{account?.name}{draft.amount && account ? ` · ${formatMoney(draft.amount, account.currency)}` : ''}</p></div>
              {existing && <div className="actions"><span className="tag review" title={existing.description}>已存在</span>
                <span className="hint">{existing.description || typeLabels[existing.type]} · {data.accounts.find(({ id }) => id === existing.account_id)?.name}</span>
                <button type="button" className="secondary" aria-pressed={!keepBoth}
                  onClick={() => setDuplicates({ ...duplicates, [index]: '' })}>略過</button>
                <button type="button" className="secondary" aria-pressed={Boolean(keepBoth)}
                  onClick={() => setDuplicates({ ...duplicates, [index]: existing.id })}>兩筆都留</button>
              </div>}
              {choices[preview.draftLines[index]] === 'skip' && <span className="hint">已略過原文</span>}
            </div>;
          })}
        </section>)}
      </div>
      {!matches.length && <p className="empty">沒有解析到交易。請確認流水帳的日期和帳戶標籤。</p>}
      <div className="actions">
        <button className="primary" disabled={busy || pending > 0 || accepted.length === 0} onClick={() => void run(async () => {
          const ledger = await source.read();
          const latest = matchImported(preview.drafts, ledger.transactions, ledger.accounts);
          if (latest.some(({ existing }, index) => existing?.id !== matches[index].existing?.id)) {
            setDuplicates({});
            await changed();
            throw new Error('交易已變更，請重新確認配對結果。');
          }
          await source.commitImport({
            id: crypto.randomUUID(), format: obsidianParser.id, filename,
            stats: { month, written: accepted.length, skipped: matches.length - accepted.length, issues: preview.issues.length },
          }, accepted, importBaseline(accepted, ledger.transactions)).catch(async (error) => {
            await changed();
            throw error;
          });
          setMessage(`已寫入 ${accepted.length} 筆交易。`);
          setPreview(null);
          await changed();
        })}>確認寫入 {accepted.length} 筆</button>
        <button className="secondary" disabled={busy} onClick={() => setPreview(null)}>取消預覽</button>
      </div>
    </section>}
    <section className="feature-section">
      <h2>匯入歷史</h2>
      {!data.importBatches.length && <p className="empty">尚未匯入流水帳。</p>}
      {data.importBatches.map((batch) => <div className="review-line" key={batch.id}>
        <div><strong>{batch.stats.month} · {batch.filename || '貼上文字'}</strong>
          <p className="hint">{batch.stats.written} 筆 · {new Date(batch.created_at).toLocaleString('zh-TW', { timeZone: 'Asia/Tokyo' })}</p></div>
        {batch.status === 'committed' ? reverting === batch.id ? <div className="actions">
          <button className="secondary danger" disabled={busy} onClick={() => void run(async () => {
            await source.revertImport(batch.id); setReverting(''); await changed(); setMessage('已撤銷匯入批次。');
          })}>確認撤銷</button><button className="secondary" onClick={() => setReverting('')}>取消</button>
        </div> : <button className="secondary" onClick={() => setReverting(batch.id)}>撤銷整批</button> : <span className="hint">已撤銷</span>}
      </div>)}
    </section>
  </div>;
}
