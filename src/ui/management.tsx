import { useCallback, useState, type FormEvent } from 'react';
import Decimal from 'decimal.js';
import { Link } from 'react-router-dom';
import type { DataSource, LedgerData } from '../data/source';
import { rateDescription } from '../domain/analysis-export';
import { snapshotsForMonth } from '../domain/budget';
import { shiftMonth, todayTokyo } from '../domain/dates';
import { money } from '../domain/entry';
import { currencies, type Account, type Category, type CsvMapping, type Currency, type FixedCost, type FixedCostMonth } from '../domain/model';
import { convertMoney, formatMoney } from '../domain/totals';
import { MonthNavigation, useFixedSnapshots, useMonth } from './dashboard-page';
import { errorText } from './transactions';

type Props = { data: LedgerData; source: DataSource; changed: () => Promise<void> };
const kinds: Account['kind'][] = ['bank', 'cash', 'e_money', 'credit_card', 'loan', 'proxy', 'brokerage', 'other'];
const frequencies = { monthly: '每月', yearly: '每年', biennial: '每兩年' };
const commaList = (text: string) => [...new Set(text.split(/[,，\n]/).map((part) => part.trim()).filter(Boolean))];

function usingForm(handler: (form: FormData) => void) {
  return (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    handler(new FormData(event.currentTarget));
  };
}

function str(form: FormData, field: string) { return String(form.get(field) ?? '').trim(); }

function nonnegative(value: string) {
  if (value && /^0+(?:\.0{1,2})?$/.test(value)) return '0';
  const amount = money(value);
  if (amount === null) throw new Error('金額須介於 0 到 999,999,999,999.99，最多兩位小數');
  return amount;
}

function useSaving(changed: Props['changed']) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const report = useCallback((text: string) => setError(text), []);
  async function save(action: () => Promise<void>, text = '已儲存。') {
    setBusy(true); setError(''); setMessage('');
    try { await action(); await changed(); setMessage(text); }
    catch (error) { setError(errorText(error)); }
    finally { setBusy(false); }
  }
  return { busy, error, message, save, report };
}

function Feedback({ error, message }: { error: string; message: string }) {
  return <>{error && <p className="error" role="alert">{error}</p>}
    {message && <p className="notice success" role="status">{message}</p>}</>;
}

export function FixedCostsPage({ data, source, changed }: Props) {
  const [month, setMonth] = useMonth();
  const [editing, setEditing] = useState<FixedCost | 'new'>();
  const [monthly, setMonthly] = useState<string>();
  const [disabling, setDisabling] = useState<string>();
  const operation = useSaving(changed);
  useFixedSnapshots(data, source, month, changed, operation.report);
  const nextMonth = shiftMonth(todayTokyo().slice(0, 7), 1);
  const [showInactive, setShowInactive] = useState(false);
  const visible = data.fixedCosts.filter((cost) => showInactive || !cost.valid_to || cost.valid_to >= `${month}-01`);
  const saving = operation.busy;

  function saveCost(form: FormData) {
    void operation.save(async () => {
      const previous = typeof editing === 'object' ? editing : undefined;
      const validFrom = `${str(form, 'from')}-01`;
      const validTo = str(form, 'until');
      const currency = str(form, 'currency') as Currency | 'other';
      const amountTwd = str(form, 'twd');
      const frequency = str(form, 'frequency') as FixedCost['frequency'];
      const billDate = str(form, 'bill_date');
      const name = str(form, 'name');
      const otherCurrency = str(form, 'other_currency').toUpperCase();
      if (!name) throw new Error('請輸入名稱');
      if (currency === 'other' && (!otherCurrency || !amountTwd)) throw new Error('請填其他幣別及分攤後的台幣金額');
      if (frequency !== 'monthly' && !billDate) throw new Error('請輸入下次扣款日');
      if (validTo && validTo < validFrom.slice(0, 7)) throw new Error('結束月份不能早於生效月份');
      if (previous && validFrom <= previous.valid_from) throw new Error('新版費率須在舊版生效月份之後開始');
      if (previous && (data.fixedCostMonths.some((row) => row.fixed_cost_id === previous.id && row.month >= validFrom)
          || data.transactions.some((row) => row.fixed_cost_id === previous.id && row.date >= validFrom))) {
        throw new Error('新版生效月份已有扣款或固定開銷快照。請選擇較晚月份，當月金額可以直接修改。');
      }
      const cost: FixedCost = {
        id: crypto.randomUUID(), name, account_id: str(form, 'account') || null,
        currency: currency === 'other' ? 'TWD' : currency, amount: nonnegative(str(form, 'amount')),
        other_currency: currency === 'other' ? otherCurrency : null,
        amount_twd: currency === 'other' ? nonnegative(amountTwd) : null,
        billing_day: str(form, 'day') ? Number(str(form, 'day')) : null, frequency,
        next_bill_date: frequency !== 'monthly' ? billDate : null, share_divisor: Number(str(form, 'share')),
        counts_toward_budget: form.has('budget'), valid_from: validFrom, valid_to: validTo ? `${validTo}-01` : null,
        is_loan: form.has('loan'),
      };
      await source.saveFixedCost(cost, previous && {
        ...previous, valid_to: `${shiftMonth(validFrom.slice(0, 7), -1)}-01`, expected_valid_to: previous.valid_to,
      });
      setEditing(undefined);
    });
  }

  const cost = typeof editing === 'object' ? editing : undefined;
  const [formCurrency, setFormCurrency] = useState('JPY');
  return <div className="feature">
    <Link className="back-link" to="/more">‹ 更多</Link>
    <header className="page-header"><h1>固定開銷</h1><button className="secondary" onClick={() => {
      setEditing('new'); setFormCurrency('JPY');
    }}>新增</button></header>
    <MonthNavigation month={month} setMonth={(value) => { setMonth(value); setMonthly(undefined); }} />
    <Feedback {...operation} />
    {editing && <section className="export-panel">
      <div className="section-row"><h2>{cost ? `編輯 ${cost.name}` : '新增固定開銷'}</h2></div>
      <form key={cost?.id ?? 'new'} className="feature-form" onSubmit={usingForm(saveCost)}>
        <div className="form-grid">
          <label className="field">名稱<input name="name" required defaultValue={cost?.name} /></label>
          <label className="field">扣款帳戶<select name="account" defaultValue={cost?.account_id ?? ''}>
            <option value="">未指定</option>{data.accounts.map((row) => <option key={row.id} value={row.id}>{row.name}</option>)}
          </select></label>
          <label className="field">幣別<select value={formCurrency} name="currency" onChange={(event) => setFormCurrency(event.target.value)}>
            {currencies.map((currency) => <option key={currency}>{currency}</option>)}<option value="other">其他幣別</option>
          </select></label>
          <label className="field">完整金額<input name="amount" inputMode="decimal" required defaultValue={cost?.amount} /></label>
          {formCurrency === 'other' && <>
            <label className="field">其他幣別代碼<input name="other_currency" maxLength={12} required defaultValue={cost?.other_currency ?? ''} /></label>
            <label className="field">分攤後換算 TWD<input name="twd" inputMode="decimal" required defaultValue={cost?.amount_twd ?? ''} /></label>
          </>}
          <label className="field">分攤人數<input name="share" type="number" min="1" max="2147483647" required defaultValue={cost?.share_divisor ?? 1} /></label>
          <label className="field">頻率<select name="frequency" defaultValue={cost?.frequency ?? 'monthly'}>
            {Object.entries(frequencies).map(([key, display]) => <option key={key} value={key}>{display}</option>)}
          </select></label>
          <label className="field">每月扣款日<input name="day" type="number" min="1" max="31" defaultValue={cost?.billing_day ?? ''} /></label>
          <label className="field">下次扣款日（年繳用）<input name="bill_date" type="date" defaultValue={cost?.next_bill_date ?? ''} /></label>
          <label className="field">生效月份<input name="from" type="month" required defaultValue={cost
            ? [nextMonth, shiftMonth(cost.valid_from.slice(0, 7), 1)].sort()[1] : month} /></label>
          <label className="field">結束月份<input name="until" type="month" defaultValue={cost?.valid_to?.slice(0, 7) ?? ''} /></label>
        </div>
        <label><input type="checkbox" name="budget" defaultChecked={cost?.counts_toward_budget ?? true} /> 計入預算</label>
        <label><input type="checkbox" name="loan" defaultChecked={cost?.is_loan} /> 貸款（月預算含整筆月繳，消費匯出採利息）</label>
        {cost && <p className="hint">從生效月份起使用新版費率，先前月份保留原費率。</p>}
        <div className="actions"><button className="primary" disabled={saving}>儲存費率</button>
          <button type="button" className="secondary" onClick={() => setEditing(undefined)}>取消</button></div>
      </form>
    </section>}
    <label className="hint"><input type="checkbox" checked={showInactive} onChange={(event) => setShowInactive(event.target.checked)} /> 顯示歷史及停用費率</label>
    {!visible.length && <p className="empty">這個月沒有固定開銷費率。</p>}
    {visible.map((row) => {
      const snapshot = data.fixedCostMonths.find((item) => item.fixed_cost_id === row.id && item.month.startsWith(month))
        ?? snapshotsForMonth(month, [row], [], data.rates.find(({ month: m }) => m.startsWith(month)))[0];
      const actual = data.transactions.filter((item) => item.fixed_cost_id === row.id && item.date.startsWith(month) &&
        (item.type === 'expense' || item.type === 'refund'));
      const valid = row.valid_from.slice(0, 7) <= month && (!row.valid_to || row.valid_to.slice(0, 7) >= month);
      const inactive = row.valid_to !== null && row.valid_to < todayTokyo().slice(0, 7) + '-01';
      const endMonth = [month, row.valid_from.slice(0, 7), ...data.fixedCostMonths
        .filter((item) => item.fixed_cost_id === row.id).map(({ month }) => month.slice(0, 7)),
        ...data.transactions.filter(({ fixed_cost_id }) => fixed_cost_id === row.id).map(({ date }) => date.slice(0, 7))].sort().at(-1)!;
      return <section className="management-row" key={row.id}>
        <div className="section-row"><div><h3>{row.name}</h3><p className="hint">
          {frequencies[row.frequency]} · {data.accounts.find(({ id }) => id === row.account_id)?.name ?? '未指定帳戶'} · {row.valid_from.slice(0, 7)} ～ {row.valid_to?.slice(0, 7) ?? '持續'}
        </p></div><strong className="numeric">{row.other_currency ? `${row.other_currency} ${row.amount}`
          : formatMoney(snapshot?.amount ?? new Decimal(row.amount).div(row.share_divisor), row.currency)}</strong></div>
        <p className="hint">{actual.length ? `已連結 ${actual.length} 筆扣款，採實際金額` : snapshot?.paused ? '本月暫停' :
          snapshot ? snapshot.paid ? '本月已扣款' : '本月未標記扣款' : valid ? '本月無排定扣款' : '本月未生效'}</p>
        <div className="actions">
          {snapshot && <button className="secondary" onClick={() => setMonthly(monthly === row.id ? undefined : row.id)}>編輯當月</button>}
          {!inactive && <><button className="secondary" onClick={() => { setEditing(row); setFormCurrency(row.other_currency ? 'other' : row.currency); window.scrollTo(0, 0); }}>編輯費率</button>
            {(!row.valid_to || row.valid_to.slice(0, 7) > endMonth) && <button className="secondary" onClick={() => setDisabling(row.id)}>停用</button>}</>}
        </div>
        {disabling === row.id && <div className="actions"><p className="hint">最後生效月份為 {endMonth}。</p>
          <button className="secondary danger" disabled={saving} onClick={() => void operation.save(async () => {
            await source.saveFixedCost({ ...row, valid_to: `${endMonth}-01` }); setDisabling(undefined);
          }, '已排定停用。')}>確認停用</button>
          <button className="secondary" onClick={() => setDisabling(undefined)}>取消</button>
        </div>}
        {monthly === row.id && snapshot && <form className="feature-form" onSubmit={usingForm((form) => void operation.save(async () => {
          const amount = nonnegative(str(form, 'amount'));
          const amountTwd = str(form, 'twd');
          const rates = data.rates.find((rate) => rate.month.startsWith(month))
            ?? data.rates.find((rate) => rate.month.startsWith(shiftMonth(month, -1)));
          const value: FixedCostMonth = { ...snapshot, amount,
            amount_twd: row.other_currency ? (amountTwd ? nonnegative(amountTwd) : null)
              : convertMoney(amount, row.currency, 'TWD', rates)?.toFixed(2) ?? null,
            paused: form.has('paused'), paid: form.has('paid') };
          await source.saveFixedCostMonth(value); setMonthly(undefined);
        }))}>
          <div className="form-grid">
            <label className="field">當月分攤後金額<input name="amount" inputMode="decimal" required defaultValue={snapshot.amount} /></label>
            {row.other_currency && <label className="field">當月換算 TWD<input name="twd" inputMode="decimal" defaultValue={snapshot.amount_twd ?? ''} /></label>}
          </div>
          <label><input name="paid" type="checkbox" defaultChecked={snapshot.paid || actual.length > 0} /> 本月已扣款</label>
          <label><input name="paused" type="checkbox" defaultChecked={snapshot.paused} /> 本月暫停</label>
          <button className="primary" disabled={saving}>儲存當月</button>
        </form>}
      </section>;
    })}
  </div>;
}

export function SettingsPage({ data, source, changed }: Props) {
  const operation = useSaving(changed);
  const [account, setAccount] = useState<Account | 'new'>();
  const [category, setCategory] = useState<Category | 'new'>();
  const [mapping, setMapping] = useState<'card_csv' | 'suica_csv' | 'paypay_csv'>('card_csv');
  const selectedAccount = typeof account === 'object' ? account : undefined;
  const selectedCategory = typeof category === 'object' ? category : undefined;
  const selectedMapping = data.settings?.import_mappings?.[mapping];
  return <div className="feature">
    <Link className="back-link" to="/more">‹ 更多</Link>
    <header className="page-header"><h1>設定</h1></header>
    <Feedback {...operation} />
    <section className="feature-section">
      <h2>月預算</h2>
      <form className="feature-form" onSubmit={usingForm((form) => void operation.save(async () => {
        const target = money(str(form, 'target'));
        const trial = money(str(form, 'trial'));
        if (!target || !trial) throw new Error('兩個預算都須填正數，最多兩位小數');
        await source.saveSettings({ ...data.settings, budget_target_jpy: target, budget_trial_jpy: trial });
      }))}>
        <div className="form-grid">
          <label className="field">目標預算（JPY）<input name="target" inputMode="decimal" required defaultValue={data.settings?.budget_target_jpy} /></label>
          <label className="field">試算預算（JPY）<input name="trial" inputMode="decimal" required defaultValue={data.settings?.budget_trial_jpy} /></label>
        </div>
        <button className="primary" disabled={operation.busy}>儲存預算</button>
      </form>
    </section>
    <section className="feature-section">
      <h2>匯率</h2>
      {!data.rates.length && <p className="empty">缺匯率資料</p>}
      {[...data.rates].sort((a, b) => b.month.localeCompare(a.month)).map((rate) => <div className="management-row" key={rate.month}>
        <strong>{rate.month.slice(0, 7)}</strong><p className="hint">{rateDescription(rate)}</p>
      </div>)}
    </section>
    <section className="feature-section">
      <header className="section-row"><h2>帳戶</h2><button className="secondary" onClick={() => setAccount('new')}>新增帳戶</button></header>
      {account && <form key={selectedAccount?.id ?? 'new'} className="feature-form" onSubmit={usingForm((form) => void operation.save(async () => {
        const name = str(form, 'name');
        const kind = selectedAccount?.kind ?? str(form, 'kind') as Account['kind'];
        if (!name) throw new Error('請輸入帳戶名稱');
        await source.saveAccount({
          id: selectedAccount?.id ?? crypto.randomUUID(), name, short_name: name,
          currency: selectedAccount?.currency ?? str(form, 'currency') as Currency, kind,
          side: selectedAccount?.side ?? (['credit_card', 'loan', 'proxy'].includes(kind) ? 'liability' : 'asset'),
          legacy_tags: commaList(str(form, 'tags')).map((tag) => tag.replace(/^#/, '')).filter(Boolean),
          aliases: commaList(str(form, 'aliases')), sort_order: Number(str(form, 'order')),
          use_count: selectedAccount?.use_count ?? 0, in_quick_entry: form.has('quick'), archived: !form.has('active'),
        });
        setAccount(undefined);
      }))}>
        <div className="form-grid">
          <label className="field">名稱<input name="name" required defaultValue={selectedAccount?.name} /></label>
          <label className="field">別名（逗號分隔）<input name="aliases" defaultValue={selectedAccount?.aliases.join(', ')} /></label>
          <label className="field">Obsidian 標籤（逗號分隔）<input name="tags" defaultValue={selectedAccount?.legacy_tags.join(', ')} /></label>
          <label className="field">記帳排序（由小到大）<input name="order" type="number" required defaultValue={selectedAccount?.sort_order ?? 0} /></label>
          {!selectedAccount && <>
            <label className="field">幣別<select name="currency">{currencies.map((value) => <option key={value}>{value}</option>)}</select></label>
            <label className="field">種類<select name="kind">{kinds.map((value) => <option key={value}>{value}</option>)}</select></label>
          </>}
        </div>
        <label><input type="checkbox" name="active" defaultChecked={!selectedAccount?.archived} /> 啟用帳戶</label>
        <label><input type="checkbox" name="quick" defaultChecked={selectedAccount?.in_quick_entry ?? true} /> 顯示於記帳頁</label>
        <div className="actions"><button className="primary" disabled={operation.busy}>儲存帳戶</button>
          <button type="button" className="secondary" onClick={() => setAccount(undefined)}>取消</button></div>
      </form>}
      {[...data.accounts].sort((a, b) => a.sort_order - b.sort_order).map((row) => <div className="review-line" key={row.id}>
        <div><strong>{row.name}</strong><p className="hint">{row.currency} · {row.archived ? '停用' : row.in_quick_entry ? `記帳排序 ${row.sort_order}` : '隱藏於記帳頁'}</p></div>
        <button className="secondary" onClick={() => setAccount(row)}>編輯 <span className="visually-hidden">{row.name}</span></button>
      </div>)}
    </section>
    <section className="feature-section">
      <header className="section-row"><h2>類別</h2><button className="secondary" onClick={() => setCategory('new')}>新增類別</button></header>
      {category && <form key={selectedCategory?.id ?? 'new'} className="feature-form" onSubmit={usingForm((form) => void operation.save(async () => {
        const name = str(form, 'name');
        if (!name) throw new Error('請輸入類別名稱');
        await source.saveCategory({ id: selectedCategory?.id ?? crypto.randomUUID(), name,
          counts_toward_budget: form.has('budget'), sort_order: Number(str(form, 'order')) });
        setCategory(undefined);
      }))}>
        <div className="form-grid">
          <label className="field">名稱<input name="name" required defaultValue={selectedCategory?.name} /></label>
          <label className="field">排序<input name="order" type="number" required defaultValue={selectedCategory?.sort_order ?? 0} /></label>
        </div>
        <label><input name="budget" type="checkbox" defaultChecked={selectedCategory?.counts_toward_budget ?? true} /> 計入預算</label>
        <div className="actions"><button className="primary" disabled={operation.busy}>儲存類別</button>
          <button type="button" className="secondary" onClick={() => setCategory(undefined)}>取消</button></div>
      </form>}
      {[...data.categories].sort((a, b) => a.sort_order - b.sort_order).map((row) => <div className="review-line" key={row.id}>
        <div><strong>{row.name}</strong><p className="hint">{row.counts_toward_budget ? '計入預算' : '排除於預算'}</p></div>
        <button className="secondary" onClick={() => setCategory(row)}>編輯 <span className="visually-hidden">{row.name}</span></button>
      </div>)}
    </section>
    {data.settings && <details className="feature-section">
      <summary>CSV 欄位對應</summary>
      <p className="hint">可先儲存欄位對應。CSV 匯入規劃在下一版。</p>
      <form className="feature-form" key={mapping} onSubmit={usingForm((form) => void operation.save(async () => {
        const value: CsvMapping = { date_column: str(form, 'date'), amount_column: str(form, 'amount'),
          description_column: str(form, 'description'), date_format: str(form, 'format'),
          encoding: str(form, 'encoding') as CsvMapping['encoding'], skip_rows: Number(str(form, 'skip')) };
        await source.saveSettings({ ...data.settings!, import_mappings: { ...data.settings!.import_mappings, [mapping]: value } });
      }))}>
        <label className="field">格式<select value={mapping} onChange={(event) => setMapping(event.target.value as typeof mapping)}>
          <option value="card_csv">信用卡</option><option value="suica_csv">Suica</option><option value="paypay_csv">PayPay</option>
        </select></label>
        <div className="form-grid">
          <label className="field">日期欄<input name="date" defaultValue={selectedMapping?.date_column} /></label>
          <label className="field">金額欄<input name="amount" defaultValue={selectedMapping?.amount_column} /></label>
          <label className="field">店名欄<input name="description" defaultValue={selectedMapping?.description_column} /></label>
          <label className="field">日期格式<input name="format" defaultValue={selectedMapping?.date_format} /></label>
          <label className="field">編碼<select name="encoding" defaultValue={selectedMapping?.encoding}><option>UTF-8</option><option>Shift_JIS</option></select></label>
          <label className="field">跳過表頭行數<input name="skip" type="number" min="0" required defaultValue={selectedMapping?.skip_rows ?? 0} /></label>
        </div>
        <button className="primary" disabled={operation.busy}>儲存欄位對應</button>
      </form>
    </details>}
    <section className="feature-section connector-guide">
      <h2>MCP 連線</h2>
      <p>在 claude.ai 前往 Customize → Connectors → Add custom connector。填入 Worker 網址加上 <code>/mcp</code>，選 OAuth 和 Automatic registration（DCR），再用已開通的電子郵件登入並授權。</p>
      <ul>
        <li>「把這週未分類的分一分」會用 <code>get_reference</code> 讀取帳戶和類別，接著以 <code>list_transactions</code> 找未分類交易，再呼叫 <code>classify_transactions</code>。</li>
        <li>「11/07 午餐 1200 PayPay Card，抵 11/06 朋友A付的晚餐」會用 <code>add_transactions</code> 記午餐，再用 <code>update_transaction</code> 補上互抵說明。</li>
        <li>貼上各帳戶月底餘額、討論對帳差額、產出月報的流程規劃在 P2。</li>
      </ul>
    </section>
  </div>;
}
