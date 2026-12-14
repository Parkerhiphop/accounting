import { useEffect, useRef, useState, type FormEvent } from 'react';
import Decimal from 'decimal.js';
import type { Changes, DataSource, LedgerData } from '../data/source';
import { validDate } from '../domain/dates';
import { money } from '../domain/entry';
import type { Transaction, TransactionType } from '../domain/model';
import { dailyTotal, formatMoney } from '../domain/totals';
import { errorText } from './transactions';

export function Editor({ row, data, source, close, changed }: {
  row: Transaction; data: LedgerData; source: DataSource; close: () => void; changed: () => Promise<void>;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [date, setDate] = useState(row.date);
  const [account, setAccount] = useState(row.account_id);
  const [destination, setDestination] = useState(row.to_account_id ?? row.type);
  const [amount, setAmount] = useState(row.amount ?? '');
  const [toAmount, setToAmount] = useState(row.to_amount ?? '');
  const [description, setDescription] = useState(row.description);
  const [category, setCategory] = useState(row.category_id ?? '');
  const [categoryTouched, setCategoryTouched] = useState(false);
  const [budget, setBudget] = useState(row.budget_override == null ? 'auto' : String(row.budget_override));
  const [gift, setGift] = useState(row.is_gift ?? false);
  const [paidBy, setPaidBy] = useState(row.paid_by ?? '');
  const [offset, setOffset] = useState(row.offset_note ?? '');
  const [fixedId, setFixedId] = useState(row.fixed_cost_id ?? '');
  const [fixedOpen, setFixedOpen] = useState(!!row.fixed_cost_id);
  const [reviewed, setReviewed] = useState(false);
  const [split, setSplit] = useState(false);
  const [recovered, setRecovered] = useState('');
  const [receivingAccount, setReceivingAccount] = useState('');
  const [receivingAmount, setReceivingAmount] = useState('');
  const [groupOpen, setGroupOpen] = useState(false);
  const [groupLabel, setGroupLabel] = useState(row.group_label ?? '');
  const [receiptAmount, setReceiptAmount] = useState(row.group_receipt_amount ?? '');
  const [groupIds, setGroupIds] = useState(() => data.transactions.filter((item) => item.id === row.id ||
    (row.group_label && item.date === row.date && item.account_id === row.account_id &&
      (row.group_id ? item.group_id === row.group_id : item.group_label === row.group_label))).map(({ id }) => id));
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const accounts = data.accounts.filter(({ archived, id }) => !archived || id === account || id === destination);
  const selectedAccount = accounts.find(({ id }) => id === account);
  const target = accounts.find(({ id }) => id === destination);
  const receiving = accounts.find(({ id }) => id === receivingAccount);
  const type: TransactionType = target ? 'transfer' : destination as TransactionType;
  const crossCurrency = !!target && target.currency !== selectedAccount?.currency;
  const crossSplit = !!receiving && receiving.currency !== selectedAccount?.currency;
  const paid = type === 'paid_by_other';
  const canSplit = type === 'expense' && !row.split_group_id && !fixedId;
  const showFixed = type === 'expense' || type === 'refund';
  const groupAccount = data.accounts.find(({ id }) => id === row.account_id);
  const groupCandidates = data.transactions.filter((item) =>
    item.date === row.date && item.account_id === row.account_id && (item.type === 'expense' || item.type === 'refund') && !item.fixed_cost_id);
  const pickedGroup = groupCandidates.filter(({ id }) => groupIds.includes(id));
  const receipt = money(receiptAmount);
  const groupTotal = groupAccount && dailyTotal(pickedGroup, data.accounts).value[groupAccount.currency];

  useEffect(() => {
    const modal = dialog.current;
    modal?.showModal();
    return () => modal?.close();
  }, []);

  async function perform(action: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      await action();
      await changed();
      close();
    } catch (error) {
      setError(errorText(error));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent) {
    event.preventDefault();
    if (groupOpen) {
      setError('請先儲存或收合分組區塊。');
      return;
    }
    const value = paid ? null : money(amount);
    const targetAmount = crossCurrency ? money(toAmount) : null;
    if (!validDate(date) || !selectedAccount || (!paid && !value) || (crossCurrency && !targetAmount) ||
        (type === 'transfer' && (!target || target.id === account)) || (paid && !paidBy.trim())) {
      setError('請確認日期、帳戶與金額。別人付需填寫付款人。');
      return;
    }
    const sameGroup = date === row.date && account === row.account_id && (type === 'expense' || type === 'refund');
    const changes: Changes = {
      date, account_id: account, type, amount: value, to_account_id: target?.id ?? null, to_amount: targetAmount,
      description, category_id: category || null, category_source: categoryTouched ? 'user' : row.category_source,
      budget_override: budget === 'auto' ? null : budget === 'true', paid_by: paid ? paidBy.trim() : null,
      offset_note: offset.trim() || null, fixed_cost_id: showFixed ? fixedId || null : null, is_gift: gift,
      ...(sameGroup ? {} : { group_id: null, group_label: null, group_receipt_amount: null }),
      ...(reviewed ? { review_status: 'none', review_note: null } : {}),
    };
    if (split && canSplit) {
      const recoveredMoney = money(recovered);
      const received = crossSplit ? money(receivingAmount) : null;
      if (!recoveredMoney || !value || new Decimal(recoveredMoney).gte(value) ||
          !receiving || receiving.id === account || (crossSplit && !received)) {
        setError('收回金額須小於原金額。請選不同的收款帳戶，跨幣別時也要填入帳金額。');
        return;
      }
      void perform(() => source.split(row, changes, { recovered: recoveredMoney, receivingAccount: receiving.id, receivingAmount: received }));
      return;
    }
    void perform(() => source.update(row, changes));
  }

  function saveGroup() {
    if (!groupLabel.trim() || !receipt || !pickedGroup.length) {
      setError('請填寫店名、小票總額並選擇品項。');
      return;
    }
    const id = crypto.randomUUID();
    void perform(() => source.updateMany(pickedGroup.map(({ id }) => id), {
      group_id: id, group_label: groupLabel.trim(), group_receipt_amount: receipt,
    }));
  }

  return <dialog className="sheet" ref={dialog} aria-labelledby="edit-title"
    onCancel={(event) => { event.preventDefault(); if (!busy) close(); }}
    onClick={(event) => { if (event.target === event.currentTarget && !busy) close(); }}>
    <form className="sheet-body" onSubmit={save}>
      <div className="sheet-grip" />
      <header className="sheet-heading"><h2 id="edit-title">編輯交易</h2><button type="button" className="secondary"
        aria-label="關閉編輯" onClick={close} disabled={busy}>關閉</button></header>
      {row.review_note && !reviewed && <div className="notice review-note"><strong>待確認留言</strong><span>{row.review_note}</span>
        {row.review_status === 'needs_review' && <div className="actions">
          {canSplit && <button type="button" className="secondary" onClick={() => { setSplit(true); setGroupOpen(false); }}>拆帳</button>}
          <button type="button" className="secondary" onClick={() => setReviewed(true)}>已處理</button>
        </div>}
      </div>}
      <fieldset disabled={busy} className="edit-fields">
        <label className="field">日期<input type="date" required value={date} onChange={(e) => setDate(e.target.value)} /></label>
        <label className="field">帳戶<select value={account} onChange={(e) => {
          setAccount(e.target.value);
          if (destination === e.target.value) setDestination('expense');
        }}>{accounts.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}</select></label>
        <label className="field">去向<select className={destination === 'expense' ? undefined : 'is-alt'} value={destination} onChange={(e) => { setDestination(e.target.value); setSplit(false); }}>
          <option value="expense">消費</option><option value="income">收入</option>
          <option value="paid_by_other">別人付</option><option value="refund">退款</option>
          {accounts.filter(({ id }) => id !== account).map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></label>
        {!paid && <label className="field">金額 {selectedAccount?.currency}<input inputMode="decimal" required value={amount} onChange={(e) => setAmount(e.target.value)} /></label>}
        {crossCurrency && <label className="field">轉入金額 {target.currency}<input inputMode="decimal" required value={toAmount} onChange={(e) => setToAmount(e.target.value)} /></label>}
        <label className="field">說明<input value={description} onChange={(e) => setDescription(e.target.value)} /></label>
        <label className="field">類別 {row.category_source === 'ai' && !categoryTouched && <span className="tag">AI</span>}
          <select value={category} onChange={(e) => { setCategory(e.target.value); setCategoryTouched(true); }}>
            <option value="">未分類</option>{data.categories.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
          </select>
        </label>
        <div className="field"><span>計入預算</span><div className="segmented" role="group" aria-label="計入預算">
          {[['auto', '依類別'], ['true', '計入'], ['false', '不計入']].map(([value, label]) =>
            <button type="button" key={value} aria-pressed={budget === value} onClick={() => setBudget(value)}>{label}</button>)}
        </div></div>
        <div className="actions edit-actions">
          <button type="button" className="secondary" aria-expanded={split && canSplit} disabled={!canSplit}
            onClick={() => { setSplit(!split); setGroupOpen(false); }}>拆帳</button>
          <button type="button" className="secondary" aria-pressed={paid} onClick={() => { setDestination(paid ? 'expense' : 'paid_by_other'); setSplit(false); }}>別人付</button>
          <button type="button" className="secondary" aria-pressed={gift} onClick={() => setGift(!gift)}>送禮</button>
          <button type="button" className="secondary" aria-expanded={groupOpen} disabled={!groupCandidates.some(({ id }) => id === row.id)}
            onClick={() => { setGroupOpen(!groupOpen); setSplit(false); }}>分組</button>
          {showFixed && <button type="button" className="secondary" aria-expanded={fixedOpen} onClick={() => setFixedOpen(!fixedOpen)}>連固定開銷</button>}
        </div>
        {paid && <div className="subfields">
          <label className="field">付款人<input required value={paidBy} onChange={(e) => setPaidBy(e.target.value)} /></label>
          <label className="field">互抵說明<input value={offset} onChange={(e) => setOffset(e.target.value)} /></label>
          <label className="field">抵哪一筆<select className="numeric" value="" onChange={(e) => {
            const match = data.transactions.find(({ id }) => id === e.target.value);
            if (match) setOffset(`抵 ${match.date.slice(5).replace('-', '/')} ${match.description}`);
          }}>
            <option value="">選擇一筆記錄</option>
            {data.transactions.filter((item) => item.id !== row.id && item.type === 'expense').map((item) =>
              <option key={item.id} value={item.id}>{item.date} {item.description}</option>)}
          </select></label>
        </div>}
        {showFixed && fixedOpen && <label className="field">固定開銷<select value={fixedId} onChange={(e) => {
          setFixedId(e.target.value);
          setSplit(false);
        }}><option value="">一般消費</option>
          {data.fixedCosts.filter((item) => item.id === fixedId ||
            (item.valid_from.slice(0, 7) <= date.slice(0, 7) && (!item.valid_to || item.valid_to.slice(0, 7) >= date.slice(0, 7))))
            .map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
        </select></label>}
        {split && canSplit && <div className="subfields">
          <label className="field">收回金額 {selectedAccount?.currency}<input inputMode="decimal" required value={recovered} onChange={(e) => setRecovered(e.target.value)} /></label>
          <label className="field">收款帳戶<select required value={receivingAccount} onChange={(e) => setReceivingAccount(e.target.value)}>
            <option value="">請選帳戶</option>{accounts.filter(({ id }) => id !== account).map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select></label>
          {crossSplit && <label className="field">實際入帳 {receiving.currency}<input inputMode="decimal" required
            value={receivingAmount} onChange={(e) => setReceivingAmount(e.target.value)} /></label>}
          {money(amount) && money(recovered) && selectedAccount && new Decimal(amount.replaceAll(',', '')).gt(recovered.replaceAll(',', '')) &&
            <p className="hint numeric">自己份 {formatMoney(new Decimal(amount.replaceAll(',', '')).minus(recovered.replaceAll(',', '')), selectedAccount.currency)}</p>}
        </div>}
        {groupOpen && <div className="subfields">
          <label className="field">店名<input value={groupLabel} onChange={(e) => setGroupLabel(e.target.value)} /></label>
          <label className="field">小票總額<input inputMode="decimal" value={receiptAmount} onChange={(e) => setReceiptAmount(e.target.value)} /></label>
          <div className="group-options">{groupCandidates.map((item) => <label key={item.id}><input type="checkbox"
            checked={groupIds.includes(item.id)} onChange={() => setGroupIds((ids) => ids.includes(item.id)
              ? ids.filter((id) => id !== item.id) : [...ids, item.id])} />{item.description}</label>)}</div>
          {groupAccount && groupTotal && <p className="hint numeric">品項加總 {formatMoney(groupTotal, groupAccount.currency)}
            {receipt && ` ｜差額 ${formatMoney(groupTotal.minus(receipt), groupAccount.currency)}`}</p>}
          <button type="button" className="secondary" onClick={saveGroup}>儲存分組</button>
        </div>}
      </fieldset>
      {error && <p role="alert" className="error">{error}</p>}
      <footer className="sheet-footer">
        {confirmDelete ? <div className="actions">
          <button type="button" className="secondary danger" disabled={busy} onClick={() => void perform(() => source.remove(row))}>確認刪除</button>
          <button type="button" className="text-button" onClick={() => setConfirmDelete(false)}>取消</button>
        </div> : <button type="button" className="secondary danger" disabled={busy} onClick={() => setConfirmDelete(true)}>刪除</button>}
        <button className="primary" disabled={busy}>{busy ? '處理中…' : split && canSplit ? '儲存拆帳' : '儲存'}</button>
      </footer>
    </form>
  </dialog>;
}
