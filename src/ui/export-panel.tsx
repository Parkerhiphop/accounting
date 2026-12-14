import { useState } from 'react';
import type { LedgerData } from '../data/source';
import { buildAnalysisExport, wholeMonth } from '../domain/analysis-export';
import { todayTokyo } from '../domain/dates';
import { errorText } from './transactions';

export function ExportPanel({ data, month, close }: { data: LedgerData; month: string; close: () => void }) {
  const [mode, setMode] = useState('month');
  const [selected, setSelected] = useState(month);
  const [range, setRange] = useState(wholeMonth(month));
  const [result, setResult] = useState<ReturnType<typeof buildAnalysisExport>>();
  const [format, setFormat] = useState('markdown');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const preview = result && (format === 'json' ? JSON.stringify(result.json, null, 2) : result.markdown);
  return <section className="export-panel">
    <header className="section-row"><h2>匯出給 AI</h2><button className="secondary" onClick={close}>關閉</button></header>
    <form className="feature-form" onSubmit={(event) => {
      event.preventDefault();
      setError(''); setMessage('');
      try { setResult(buildAnalysisExport(mode === 'month' ? wholeMonth(selected) : range, data, todayTokyo())); }
      catch (error) { setError(errorText(error)); }
    }} onChange={() => { setResult(undefined); setMessage(''); }}>
      <label className="field">範圍<select value={mode} onChange={(event) => setMode(event.target.value)}>
        <option value="month">整月</option><option value="range">日期區間</option>
      </select></label>
      {mode === 'month' ? <label className="field">月份<input type="month" required value={selected} onChange={(event) => setSelected(event.target.value)} /></label>
      : <div className="form-grid">
        <label className="field">起日<input type="date" required value={range.from} onChange={(event) => setRange({ ...range, from: event.target.value })} /></label>
        <label className="field">迄日<input type="date" required value={range.to} onChange={(event) => setRange({ ...range, to: event.target.value })} /></label>
      </div>}
      <button className="secondary">產生預覽</button>
    </form>
    {preview && <div className="feature-form">
      <div className="actions">
        <select aria-label="預覽格式" value={format} onChange={(event) => { setFormat(event.target.value); setMessage(''); }}>
          <option value="markdown">Markdown</option><option value="json">JSON</option>
        </select>
        <button className="primary" onClick={async () => {
          try { await navigator.clipboard.writeText(preview); setMessage('已複製。'); setError(''); }
          catch { setMessage(''); setError('無法存取剪貼簿，可以選取下方文字複製。'); }
        }}>複製</button>
      </div>
      <textarea readOnly aria-label="匯出預覽" rows={10} value={preview} />
    </div>}
    {error && <p role="alert" className="error">{error}</p>}
    {message && <p role="status" className="hint">{message}</p>}
  </section>;
}
