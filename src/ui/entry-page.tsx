import { useState, type FormEvent } from 'react';
import { budgetStatus, formatBudgetWarning, monthBudgetSpent } from '../domain/budget';
import { shiftMonth, todayTokyo, validDate } from '../domain/dates';
import { parseEntryLines } from '../domain/entry';
import { currencies, type Account, type DraftTransaction, type Transaction } from '../domain/model';
import { dailyTotal, formatMoney, formatTotals } from '../domain/totals';
import type { DataSource, LedgerData } from '../data/source';
import { errorText, LedgerList } from './transactions';

function AccountOptions({ accounts, transfer }: { accounts: Account[]; transfer?: boolean }) {
  return currencies.map((currency) => {
    const group = accounts.filter((account) => account.currency === currency);
    if (!group.length) return null;
    return <optgroup key={currency} label={transfer ? `轉到帳戶 · ${currency}` : currency}>
      {group.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
    </optgroup>;
  });
}

export function EntryPage({ data, source, changed, open, lastAccount, setLastAccount }: {
  data: LedgerData; source: DataSource; changed: () => Promise<void>; open: (row: Transaction) => void;
  lastAccount: string; setLastAccount: (id: string) => void;
}) {
  const [pickedDate, setPickedDate] = useState('');
  const [pickedAccount, setPickedAccount] = useState(lastAccount);
  const [pickedDestination, setPickedDestination] = useState('expense');
  const [input, setInput] = useState('');
  const [batch, setBatch] = useState<{ id: string; rows: DraftTransaction[] } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const today = todayTokyo();
  const date = pickedDate || today;
  const month = today.slice(0, 7);
  const accounts = data.accounts.filter(({ in_quick_entry, archived }) => in_quick_entry && !archived)
    .sort((a, b) => a.sort_order - b.sort_order || b.use_count - a.use_count);
  const account = accounts.find(({ id }) => id === pickedAccount) ?? accounts[0];
  const destinations = accounts.filter(({ id }) => id !== account?.id);
  const target = destinations.find(({ id }) => id === pickedDestination);
  const destination = target?.id ?? (pickedDestination === 'income' ? 'income' : 'expense');
  const crossCurrency = !!target && target.currency !== account?.currency;
  const parsed = account && validDate(date) ? parseEntryLines(input, {
    date, account, destination: target ? { account: target } : pickedDestination === 'income' ? 'income' : 'expense',
  }) : { drafts: [], errors: [], remaining: input };
  const previousMonth = shiftMonth(month, -1);
  const spent = monthBudgetSpent({
    month, transactions: data.transactions, accounts: data.accounts, categories: data.categories, fixedCosts: data.fixedCosts,
    snapshots: data.fixedCostMonths, rates: data.rates.find((rate) => rate.month.slice(0, 7) === previousMonth),
  });
  const hasMissingRate = spent.excluded.some(({ reason }) => reason === 'missing_rate');
  const converted = spent.items.find(({ rates }) => rates)?.rates;
  const monthTotal = dailyTotal(data.transactions.filter((row) => row.date.startsWith(month)), data.accounts);
  const savedTotal = batch ? formatTotals(dailyTotal(batch.rows, data.accounts).value) : '';
  const recentDates = [...new Set(data.transactions.filter((row) => row.date <= today).map((row) => row.date))]
    .sort().reverse().slice(0, 4);
  const recent = data.transactions.filter((row) => recentDates.includes(row.date) || row.date === date);

  function chooseAccount(id: string) {
    setPickedAccount(id);
    if (pickedDestination === id) setPickedDestination('expense');
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !account || !parsed.drafts.length) return;
    setBusy(true);
    setError('');
    const id = crypto.randomUUID();
    try {
      await source.add(parsed.drafts, id);
      setBatch({ id, rows: parsed.drafts });
      setInput(parsed.remaining);
      setLastAccount(account.id);
      await changed();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  async function undo() {
    if (busy || !batch) return;
    setBusy(true);
    setError('');
    try {
      await source.undo(batch.id);
      setBatch(null);
      await changed();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  return <>
    <header className="page-header">
      <h1>記帳</h1>
      <div className="date-chip">
        {!pickedDate && <span>今天</span>}
        <input aria-label="記帳日期" type="date" value={date} onChange={(e) => setPickedDate(e.target.value === today ? '' : e.target.value)} />
      </div>
    </header>
    {data.settings && [data.settings.budget_target_jpy, data.settings.budget_trial_jpy].map((limit, index) => {
      const warning = budgetStatus(month, today, spent.value, limit, spent.fixedJpy).value;
      if (!warning) return null;
      return <div className={`notice numeric ${warning.kind === 'over_budget' ? 'error' : 'warning'}`} key={index}>
        <span>{formatBudgetWarning(limit, warning)}</span>
        {hasMissingRate && <small>缺：上月底匯率，台幣／美金支出未計入</small>}
        {converted && <small className="rate-source">換算匯率 {converted.rate_date ?? '缺日期'}・
          {converted.rate_jpy_twd && ` JPY/TWD ${converted.rate_jpy_twd}`}
          {converted.rate_usd_twd && ` USD/TWD ${converted.rate_usd_twd}`}
          {converted.rate_source_url && /^https?:\/\//i.test(converted.rate_source_url) &&
            <>・<a href={converted.rate_source_url}>匯率來源</a></>}
        </small>}
      </div>;
    })}
    {batch && <div className="notice success" role="status">
      <span className="numeric"><strong>已記 {batch.rows.length} 筆</strong>{savedTotal ? `，${savedTotal}` : ''}｜本月消費 {formatTotals(monthTotal.value) || '—'}</span>
      <button className="text-button" onClick={() => void undo()} disabled={busy}>復原</button>
    </div>}
    <form className="entry-form" onSubmit={(event) => void submit(event)}>
      <div className="entry-selects">
        <label><span className="small-label">帳戶</span>
          <select id="entry-account" value={account?.id ?? ''} onChange={(e) => chooseAccount(e.target.value)}>
            <AccountOptions accounts={accounts} />
          </select>
        </label>
        <label><span className="small-label">去向</span>
          <select id="entry-destination" className={destination === 'expense' ? undefined : 'is-alt'}
            value={destination} onChange={(e) => setPickedDestination(e.target.value)}>
            <option value="expense">消費</option>
            <option value="income">收入</option>
            <AccountOptions accounts={destinations} transfer />
          </select>
        </label>
      </div>
      {crossCurrency && <div className="notice warning compact">{account?.name}（{account?.currency}）→ {target.name}（{target.currency}）。每行寫兩個金額。</div>}
      <label className="sr-only" htmlFor="entries">交易內容</label>
      <textarea id="entries" rows={4} value={input} disabled={busy} spellCheck={false}
        placeholder={crossCurrency ? '換匯 50000 240000' : '午餐 980\n咖啡 350'} onChange={(e) => setInput(e.target.value)} />
      {!!parsed.errors.length && <ul className="line-errors">{parsed.errors.map(({ line, raw, message }) =>
        <li key={line}>第 {line} 行 · {message}（{raw.trim()}）</li>)}</ul>}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="entry-actions">
        <span className={`hint${crossCurrency && parsed.drafts[0]?.amount && parsed.drafts[0]?.to_amount && account ? ' numeric' : ''}`}>{crossCurrency && parsed.drafts[0]?.amount && parsed.drafts[0]?.to_amount && account
          ? `${formatMoney(parsed.drafts[0].amount, account.currency)} → ${formatMoney(parsed.drafts[0].to_amount, target.currency)}`
          : crossCurrency ? '說明 轉出金額 轉入金額' : '一行一筆，輸入說明和金額'}</span>
        <button className="primary numeric" disabled={busy || !parsed.drafts.length}>{busy ? '處理中…' : `送出 ${parsed.drafts.length} 筆`}</button>
      </div>
    </form>
    <section className="recent"><h2>最近記錄</h2><LedgerList rows={recent} data={data} open={open} recent /></section>
  </>;
}
