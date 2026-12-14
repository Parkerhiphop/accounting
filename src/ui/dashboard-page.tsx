import { useEffect } from 'react';
import Decimal from 'decimal.js';
import { Link, useParams, useSearchParams } from 'react-router-dom';
import type { DataSource, LedgerData } from '../data/source';
import { rateDescription } from '../domain/analysis-export';
import { snapshotsForMonth } from '../domain/budget';
import { buildDashboard, missingRate, type Metric } from '../domain/dashboard';
import { daysInMonth, shiftMonth, todayTokyo, validDate } from '../domain/dates';
import { currencies } from '../domain/model';
import { convertMoney, formatMoney } from '../domain/totals';
import { typeLabels } from './transactions';

export function useFixedSnapshots(data: LedgerData, source: DataSource, month: string, changed: () => Promise<void>, onError: (msg: string) => void) {
  useEffect(() => {
    const rate = data.rates.find((row) => row.month === `${month}-01`) ?? data.rates.find((row) => row.month === `${shiftMonth(month, -1)}-01`);
    const snapshots = snapshotsForMonth(month, data.fixedCosts, data.fixedCostMonths, rate);
    if (snapshots.length) void source.initializeFixedCostMonths(snapshots).then(changed).catch((error) => onError(String(error.message)));
  }, [data, source, month, changed, onError]);
}

export function useMonth() {
  const [params, setParams] = useSearchParams();
  const selected = params.get('month') ?? '';
  const month = validDate(`${selected}-01`) ? selected : todayTokyo().slice(0, 7);
  return [month, (value: string) => { if (validDate(`${value}-01`)) setParams({ month: value }); }] as const;
}

export function MonthNavigation({ month, setMonth }: { month: string; setMonth: (value: string) => void }) {
  return <div className="month-navigation">
    <button className="secondary" aria-label="上個月" onClick={() => setMonth(shiftMonth(month, -1))}>‹</button>
    <input aria-label="月份" type="month" value={month} onChange={(event) => setMonth(event.target.value)} />
    <button className="secondary" aria-label="下個月" onClick={() => setMonth(shiftMonth(month, 1))}>›</button>
  </div>;
}

const valueLabel = (metric: Metric) => metric.value === null ? '—' : formatMoney(metric.value, metric.currency);
const width = (amount: Decimal | null, max: Decimal) => amount ? `${Math.min(100, amount.abs().div(max).times(100).toNumber())}%` : '0%';

export function DashboardPage({ data, month, setMonth, error }: {
  data: LedgerData; month: string; setMonth: (month: string) => void; error: string;
}) {
  const today = todayTokyo();
  const { metrics, rates, categories, days, budgets } = buildDashboard(data, month, today);
  const trace = (key: string) => `/trace/${key}?month=${month}`;
  const metric = (key: string, label?: string) => <Link className="metric-link" to={trace(key)}>
    <span className="hint">{label ?? metrics[key].title}</span><strong className="numeric">{valueLabel(metrics[key])}</strong>
  </Link>;
  const categoryMax = Decimal.max(1, ...categories.map(({ value }) => value?.abs() ?? 0));
  const dayMax = Decimal.max(1, ...days.map(({ value }) => value?.abs() ?? 0));
  const dayMin = Decimal.min(0, ...days.map(({ value }) => value ?? 0)).abs();
  const plotMax = Decimal.max(dayMax, dayMin);
  const rateString = rateDescription(rates);
  return <div className="feature">
    <header className="page-header"><h1>儀表板</h1>
      {today.startsWith(month) && <span className="hint">第 {Number(today.slice(8))}／{daysInMonth(month)} 天</span>}
    </header>
    <MonthNavigation month={month} setMonth={setMonth} />
    {error && <p className="error" role="alert">{error}</p>}
    <section className="dashboard-spend">
      <h2>已花</h2>
      <div className="metric-grid">{currencies.map((currency) => <div key={currency}>{metric(currency, currency)}</div>)}</div>
      <div className="metric-grid totals">{metric('total-JPY', '換算 JPY')}{metric('total-TWD', '換算 TWD')}</div>
      <div className="metric-grid">{metric('fixed', '其中固定開銷（含貸款月繳）')}</div>
      <p className="hint">{rateString}{metrics['total-JPY'].excluded.some(({ reason }) => reason === missingRate) && ' · 部分支出缺匯率'}</p>
    </section>
    <section className="feature-section">
      <h2>預算進度</h2>
      {budgets.map(({ key, label, budget, status, warning }) => <div className="budget-panel" key={key}>
        <div className="section-row"><h3>{label}</h3>{metric(`${key}-daily`, '每日可花')}</div>
        <div className="budget-meter" aria-hidden="true">
          <span style={{ width: width(Decimal.max(0, metrics['budget-spent'].value ?? 0), budget) }} />
          <i style={{ left: width(Decimal.max(0, status.items[0].pace), budget) }} />
        </div>
        <div className="metric-grid">{metric('budget-spent', '已花')}{metric(`${key}-pace`, '進度預算')}{metric(`${key}-limit`, '整月預算')}</div>
        {warning && <p className="hint">{warning}</p>}
      </div>)}
    </section>
    <section className="feature-section">
      <h2>類別花費 <span className="hint">JPY</span></h2>
      {categories.map(({ key, name, value }) => <Link className="category-bar" key={key} to={trace(key)}>
        <span>{name}</span><span className="bar-track"><span className={value?.isNegative() ? 'negative-bar' : ''} style={{ width: width(value, categoryMax) }} /></span>
        <span className="numeric">{valueLabel(metrics[key])}</span>
      </Link>)}
    </section>
    <section className="feature-section">
      <h2>每日花費 <span className="hint">JPY</span></h2>
      <div className="daily-plot">
        {days.map(({ key, day, value }) => <Link to={trace(key)} key={key} title={`${day} 日 ${valueLabel(metrics[key])}`}
          aria-label={`${day} 日 ${valueLabel(metrics[key])}`}>
          <span className="daily-column"><span className={value?.isNegative() ? 'negative-bar' : ''} style={{ height: width(value, plotMax) }} /></span>
          <small aria-hidden="true">{day === 1 || day % 5 === 0 ? day : ''}</small>
        </Link>)}
      </div>
    </section>
  </div>;
}

export function TracePage({ data }: { data: LedgerData }) {
  const { metric = '' } = useParams();
  const [month] = useMonth();
  const { metrics, rates } = buildDashboard(data, month, todayTokyo());
  const result = Object.hasOwn(metrics, metric) ? metrics[metric] : undefined;
  const itemName = (item: Metric['items'][number]['item']) => 'frequency' in item ? item.name : item.description || typeLabels[item.type];
  return <div className="feature">
    <Link className="back-link" to={`/dashboard?month=${month}`}>‹ 儀表板</Link>
    <header className="page-header"><h1>{result?.title ?? '數字追溯'}</h1></header>
    {result ? <>
      <div className="dashboard-spend trace-head"><strong className="numeric">{valueLabel(result)}</strong>
        {result.formula && <p>{result.formula}</p>}
        <p className="hint">固定開銷：{result.fixed ? '計入' : '未計入'} · {month}</p>
        <p className="hint">{metric in { JPY: 1, TWD: 1, USD: 1 } ? '原幣加總' : rateDescription(rates)}</p>
      </div>
      <section className="feature-section"><h2>算入項目（{result.items.length}）</h2>
        {result.items.map(({ item, original, currency, account, actual }, index) => <div className="review-line" key={index}>
          <div><strong>{itemName(item)}</strong>
            <p className="hint">{'date' in item ? item.date : `固定開銷${item.is_loan ? ' · 貸款整筆月繳' : ''}`}{account && ` · ${account}`}</p>
            {actual?.map((row, i) => <p className="hint" key={i}>{row.date} · {row.description} · {row.amount && formatMoney(row.amount, currency)}</p>)}
          </div><div className="trace-amount numeric">{formatMoney(original, currency)}
            {currency !== result.currency && convertMoney(original, currency, result.currency, rates) !== null &&
              <p className="hint">{formatMoney(convertMoney(original, currency, result.currency, rates)!, result.currency)}</p>}
          </div>
        </div>)}
        {!result.items.length && <p className="empty">沒有計入的交易。</p>}
      </section>
      <section className="feature-section"><h2>排除項目（{result.excluded.length}）</h2>
        {result.excluded.map(({ item, reason }, index) => <div className="review-line" key={index}>
          <strong>{itemName(item)}</strong><span className="hint">{Object.hasOwn(typeLabels, reason) ? typeLabels[reason as keyof typeof typeLabels] : reason}</span>
        </div>)}
      </section>
    </> : <p className="empty">找不到這個統計項目。</p>}
  </div>;
}
