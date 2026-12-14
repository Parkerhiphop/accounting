import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Link, Navigate, NavLink, Route, Routes, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { createClient, type Session } from '@supabase/supabase-js';
import { developmentSource } from './data/development';
import { memorySource } from './data/memory';
import { supabaseSource } from './data/supabase';
import type { Transaction } from './domain/model';
import { DashboardPage, TracePage, useFixedSnapshots, useMonth } from './ui/dashboard-page';
import { ImportPage } from './ui/import-page';
import { FixedCostsPage, SettingsPage } from './ui/management';
import { AuditPage } from './ui/audit-page';
import { Editor } from './ui/editor';
import { EntryPage } from './ui/entry-page';
import { errorText, TransactionsPage, unclassified } from './ui/transactions';
import '@fontsource/space-grotesk/400.css';
import '@fontsource/space-grotesk/600.css';
import '@fontsource/space-grotesk/700.css';
import '@fontsource/jetbrains-mono/500.css';
import '@fontsource/jetbrains-mono/700.css';
import './styles.css';

const url = import.meta.env.VITE_SUPABASE_URL;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;
const supabase = url && anonKey ? createClient(url, anonKey) : null;
const source = supabase ? supabaseSource(supabase) : developmentSource(memorySource());
const queryClient = new QueryClient({ defaultOptions: { queries: { staleTime: 15_000, retry: 1 } } });
const lastAccountKey = 'accounting.lastAccount';

function Login() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);

  async function send(event: FormEvent) {
    event.preventDefault();
    if (!supabase) return;
    setBusy(true);
    setMessage('');
    try {
      const { error } = await supabase.auth.signInWithOtp({
        email: email.trim(), options: { shouldCreateUser: false, emailRedirectTo: `${location.origin}/login` },
      });
      if (error) throw error;
      setFailed(false);
      setMessage('登入連結已寄出。請開啟電子郵件中的連結。');
    } catch {
      setFailed(true);
      setMessage('無法寄出登入連結，請確認已使用開通的電子郵件，再試一次。');
    } finally {
      setBusy(false);
    }
  }

  return <main className="shell login">
    <header className="page-header"><h1>登入記帳</h1></header>
    <form onSubmit={(event) => void send(event)}>
      <label htmlFor="email">電子郵件</label>
      <input id="email" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
      <button className="primary" disabled={busy}>{busy ? '寄送中…' : '寄送登入連結'}</button>
      {message && <p role={failed ? 'alert' : 'status'} className={failed ? 'error' : 'notice success'}>{message}</p>}
    </form>
  </main>;
}

function Dashboard({ data, changed }: { data: Awaited<ReturnType<typeof source.read>>; changed: () => Promise<void> }) {
  const [month, setMonth] = useMonth();
  const [error, setError] = useState('');
  useFixedSnapshots(data, source, month, changed, setError);
  return <DashboardPage data={data} month={month} setMonth={setMonth} error={error} />;
}

function Ledger({ identity }: { identity: string }) {
  const cache = useQueryClient();
  const key = ['ledger', identity];
  const query = useQuery({ queryKey: key, queryFn: () => source.read() });
  const location = useLocation();
  const [editing, setEditing] = useState<{ row: Transaction; route: string } | null>(null);
  const [lastAccount, setLastAccount] = useState(() => localStorage.getItem(lastAccountKey) ?? '');
  const [logoutError, setLogoutError] = useState('');
  const changed = useCallback(() => cache.invalidateQueries({ queryKey: ['ledger', identity] }), [cache, identity]);
  const data = query.data;
  const count = data?.transactions.filter((row) => row.review_status === 'needs_review' || unclassified(row)).length ?? 0;

  useEffect(() => {
    setEditing((current) => current?.route === location.pathname ? current : null);
  }, [location.pathname]);

  const open = (row: Transaction) => setEditing({ row, route: location.pathname });

  async function logout() {
    const result = await supabase?.auth.signOut();
    if (result?.error) setLogoutError('登出失敗，請再試一次。');
    else cache.removeQueries({ queryKey: key });
  }

  return <div className="shell">
    <main className="main-content">
      {query.isPending && <p className="empty" role="status">載入記帳資料中…</p>}
      {query.isError && <div className="error" role="alert"><p>{errorText(query.error)}</p>
        <button className="secondary" onClick={() => void query.refetch()}>重新載入</button>
        {supabase && <button className="secondary" onClick={() => void logout()}>登出</button>}
        {logoutError && <p>{logoutError}</p>}
      </div>}
      {data && <Routes>
        <Route path="/" element={<EntryPage data={data} source={source} open={open} changed={changed}
          lastAccount={lastAccount} setLastAccount={(id) => { setLastAccount(id); localStorage.setItem(lastAccountKey, id); }} />} />
        <Route path="/transactions" element={<TransactionsPage data={data} source={source} open={open} changed={changed} />} />
        <Route path="/dashboard" element={<Dashboard data={data} changed={changed} />} />
        <Route path="/trace/:metric" element={<TracePage data={data} />} />
        <Route path="/import" element={<ImportPage data={data} source={source} changed={changed} />} />
        <Route path="/fixed-costs" element={<FixedCostsPage data={data} source={source} changed={changed} />} />
        <Route path="/audit" element={<AuditPage data={data} source={source} identity={identity} changed={changed} />} />
        <Route path="/settings" element={<SettingsPage data={data} source={source} changed={changed} />} />
        <Route path="/more" element={<div className="feature"><header className="page-header"><h1>更多</h1></header>
          <nav className="more-links" aria-label="更多功能">
            <Link to="/import">匯入 Obsidian <span aria-hidden="true">›</span></Link>
            <Link to="/fixed-costs">固定開銷 <span aria-hidden="true">›</span></Link>
            <Link to="/settings">設定 <span aria-hidden="true">›</span></Link>
            <Link to="/audit">MCP 操作紀錄 <span aria-hidden="true">›</span></Link>
          </nav>
          {supabase && <button className="secondary" onClick={() => void logout()}>登出</button>}
          {logoutError && <p role="alert" className="error">{logoutError}</p>}
        </div>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>}
    </main>
    <nav className="tab-bar" aria-label="主要導覽">
      <NavLink to="/" end>記帳</NavLink><NavLink to="/dashboard">儀表板</NavLink>
      <NavLink to="/transactions">交易{count > 0 && <span className="badge" aria-label={`${count} 筆待確認或未分類`}>{count}</span>}</NavLink>
      <NavLink to="/more">更多</NavLink>
    </nav>
    {editing?.route === location.pathname && data && <Editor key={editing.row.id} row={editing.row} data={data} source={source} close={() => setEditing(null)} changed={changed} />}
  </div>;
}

function App() {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const location = useLocation();

  useEffect(() => {
    if (!supabase) return;
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    return () => subscription.unsubscribe();
  }, []);

  if (!supabase) return <Ledger identity="memory" />;
  if (session === undefined) return <main className="shell login" role="status">確認登入狀態中…</main>;
  if (!session) return location.pathname === '/login' ? <Login /> : <Navigate to="/login" replace />;
  if (location.pathname === '/login') return <Navigate to="/" replace />;
  return <Ledger key={session.user.id} identity={session.user.id} />;
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={queryClient}>
    <BrowserRouter><App /></BrowserRouter>
  </QueryClientProvider>,
);
