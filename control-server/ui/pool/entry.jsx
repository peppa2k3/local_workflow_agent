import { clearDraft } from '../shared/handoff';
import { useMemo, useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createApi } from '../shared/api';
import { ScenarioPool } from './ScenarioPool';
function Page() {
  const [account, setAccount] = useState(null), [error, setError] = useState('');
  const api = useMemo(() => createApi(() => account?.csrf, () => setAccount(null)), [account]);
  useEffect(() => { api('/api/me').then(setAccount).catch(() => {}); }, []);
  return <><header><h1>Scenario Pool</h1>{account && <button onClick={async () => { await api('/api/logout', {}); clearDraft(account.email); setAccount(null); }}>Đăng xuất</button>}</header>
    {account ? <ScenarioPool email={account.email} api={api} /> : <form id="login-form" className="panel" onSubmit={async e => {
      e.preventDefault(); try { setAccount(await api('/api/login', Object.fromEntries(new FormData(e.target)))); } catch(e) { setError(e.message); }
    }}><h2>Đăng nhập</h2><label>Email<input name="email" type="email" required /></label><label>Mật khẩu<input name="password" type="password" required /></label><button>Đăng nhập</button><p role="alert">{error}</p></form>}</>;
}
createRoot(document.getElementById('root')).render(<Page />);
