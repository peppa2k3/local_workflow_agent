import { readDraft, retarget, openDispatch } from '../shared/handoff.js';
import { ScenarioEditor } from './ScenarioEditor';
import { useEffect, useRef, useState } from 'react';

const sample = JSON.stringify({ name: 'Kịch bản dùng chung', variables: {}, steps: [{ action: 'wait', ms: 1000 }] }, null, 2);

export function ScenarioPool({ api, email }) {
  const [items, setItems] = useState([]), [devices, setDevices] = useState([]);
  const [current, setCurrent] = useState(null), [name, setName] = useState(''), [document, setDocument] = useState(sample);
  const [targets, setTargets] = useState({}), [variables, setVariables] = useState('{}');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const intent = useRef(null);
  const [sent, setSent] = useState([]);
  function dispatch(item) {
    const pool = { id: item.id, revision: item.revision, name: item.name };
    openDispatch(email, retarget(readDraft(email), { scenario: 'pool-' + item.id, pool }));
  }
  const [scheduledAt, setScheduledAt] = useState('');
  const [tab, setTab] = useState('library'), [query, setQuery] = useState('');
  const dirty = name !== (current?.name || '') || document !== (current ? JSON.stringify(current.document, null, 2) : sample);
  function navigate(next) { if (tab === 'editor' && dirty && !window.confirm('Bỏ các thay đổi chưa lưu?')) return; setTab(next); }
  useEffect(() => { const guard = e => { if (tab === 'editor' && dirty) { e.preventDefault(); e.returnValue = ''; } }; window.addEventListener('beforeunload', guard); return () => window.removeEventListener('beforeunload', guard); }, [tab, dirty]);
  function parseDocument() { const value = JSON.parse(document); if (!value || !Array.isArray(value.steps) || !value.steps.length || value.steps.some(s => !s || typeof s.action !== 'string') || (value.variables !== undefined && (!value.variables || typeof value.variables !== 'object' || Array.isArray(value.variables)))) throw Error('JSON cần steps không rỗng, action dạng chữ và variables dạng object.'); if (new TextEncoder().encode(document).length > 48000) throw Error('JSON vượt quá 48 KB.'); return value; }
  let validation = ''; try { parseDocument(); } catch(e) { validation = e.message; }

  async function load() {
    const [pool, fleet] = await Promise.all([api('/api/scenarios-pool'), api('/api/devices')]);
    setItems(pool.scenarios); setDevices(fleet.devices);
  }
  useEffect(() => { action(load); }, [api]);
  function choose(item) {
    setCurrent(item); setName(item?.name || '');
    setDocument(item ? JSON.stringify(item.document, null, 2) : sample);
    setTargets({}); setSent([]);
    setScheduledAt(''); setVariables('{}'); intent.current = null; setMessage('');
  }
  async function action(fn) {
    setBusy(true); setMessage('');
    try { await fn(); } catch (e) { setMessage(e.message); } finally { setBusy(false); }
  }
  return <section className="panel" id="scenarios-pool" aria-labelledby="pool-title">
    <div className="section-heading">
      <h2 id="pool-title">Kho kịch bản dùng chung</h2>
      <a href="/devices?draft=1">Quay về giao việc</a>
    </div>
    <p className="muted">Kho của tài khoản này dùng chung cho các máy đã ghép nối. Tại Remote trên local, bật quyền nhận kịch bản server và cấp quyền profile trước khi chạy.</p>
    <div className="pool-stats"><div><strong>{items.length}</strong>Kịch bản</div><div><strong>{devices.filter(d => d.online).length}/{devices.length}</strong>Local online</div><div><strong>{devices.filter(d => d.online && !d.revoked && d.metadata.allowScenarioPool && d.metadata.profiles?.length).length}</strong>Sẵn sàng chạy</div></div>
    <nav className="pool-tabs" aria-label="Chức năng kho">{[['library','Kho kịch bản'],['editor','Chỉnh sửa'],['dispatch','Gửi chạy']].map(([key,label]) => <button key={key} aria-current={tab === key ? 'page' : undefined} onClick={() => navigate(key)}>{label}</button>)}</nav>
    <fieldset disabled={busy}>
    {tab === 'library' && <section><div className="pool-actions"><input aria-label="Tìm kịch bản" placeholder="Tìm tên hoặc ID…" value={query} onChange={e => setQuery(e.target.value)} /><button className="primary" onClick={() => { choose(null); setTab('editor'); }}>Tạo mới</button><button onClick={() => action(load)}>Làm mới</button></div>
    {!items.length && <p>Kho chưa có kịch bản. Tạo mới hoặc nhập JSON để bắt đầu.</p>}
    {items.filter(i => (i.name + i.id).toLowerCase().includes(query.toLowerCase())).map(i => (
      <article className="pool-item" key={i.id}>
        <div>
          <h3>{i.name}</h3>
          <p className="muted">v{i.revision} · {i.document.steps.length} bước · {i.id}</p>
        </div>
        <div className="pool-actions">
          <button className="primary" onClick={() => dispatch(i)}>Giao cho thiết bị</button>
          <button onClick={() => { choose(i); setTab('dispatch'); }}>Gửi nhiều máy</button>
          <button onClick={() => { choose(i); setTab('editor'); }}>Chỉnh sửa</button>
          <button onClick={() => action(async () => {
            await navigator.clipboard.writeText(JSON.stringify(i.document, null, 2));
            setMessage('Đã copy JSON.');
          })}>Copy JSON</button>
          <button onClick={() => {
            choose(null);
            setName(i.name + ' (bản sao)');
            setDocument(JSON.stringify(i.document, null, 2));
            setTab('editor');
          }}>Clone kịch bản</button>
        </div>
      </article>
    ))}</section>}
    <section hidden={tab !== 'editor'}>
      <div className="two">
        <label>Kịch bản đã lưu<select value={current?.id || ''} onChange={e => { if (dirty && !window.confirm('Bỏ thay đổi chưa lưu?')) return; choose(items.find(i => i.id === e.target.value)); }}>
          <option value="">Tạo kịch bản mới</option>
          {items.map(i => <option key={i.id} value={i.id}>{i.name} · v{i.revision}</option>)}
        </select></label>
        <label>Tên kịch bản<input value={name} maxLength={120} onChange={e => setName(e.target.value)} /></label>
      </div>
      <label>Nhập file JSON<input type="file" accept=".json,application/json" onChange={e => {
        const file = e.target.files[0]; if (!file) return;
        if (file.size > 48000) { setMessage('File vượt quá 48 KB.'); return; }
        action(async () => { const text = await file.text(); JSON.parse(text); setDocument(text); });
        e.target.value = '';
      }} /></label>
      <ScenarioEditor text={document} onChange={setDocument} />
      <details><summary>JSON nâng cao / nhập JSON</summary><div className="pool-actions"><button onClick={() => action(async () => setDocument(JSON.stringify(parseDocument(),null,2)))}>Format JSON</button><span role="alert">{validation || 'Cấu trúc hợp lệ; local kiểm tra action trước khi chạy.'}</span></div><label>Nội dung JSON<textarea aria-label="Nội dung JSON" rows={12} value={document} onChange={e => setDocument(e.target.value)} /></label></details>
      <div className="pool-actions"><button type="button" disabled={!!validation || !name.trim()} onClick={() => action(async () => {
        const result = await api('/api/scenarios-pool', { action: 'save', id: current?.id, revision: current?.revision, name, document: parseDocument() });
        choose(result.scenario); await load(); setMessage('Đã lưu kịch bản trên server.');
      })}>Lưu vào kho server</button>{' '}
      {current && <button disabled={dirty} onClick={() => dispatch(current)}>Giao cho thiết bị</button>}
      <button type="button" onClick={() => action(load)}>Tải lại danh sách / thiết bị</button>{' '}
      {current && <button type="button" className="danger" onClick={() => action(async () => {
        if (!window.confirm('Xóa kịch bản khỏi kho server? Các lệnh đã gửi vẫn giữ bản chụp.')) return;
        await api('/api/scenarios-pool', { action: 'delete', id: current.id, revision: current.revision });
        choose(null); setTab('library'); await load();
      })}>Xóa khỏi kho</button>}</div>
      </section><section hidden={tab !== 'dispatch'}><h3>Gửi chạy trên local</h3><p>{current ? current.name + " · v" + current.revision : "Chọn kịch bản từ tab Kho kịch bản trước khi gửi."}</p>
      <p className="muted">Chạy phiên bản đã lưu. Profile chọn bên dưới thay thế profile trong JSON. Đường dẫn file phải tồn tại trên máy đích. Tiến độ và nút dừng nằm trong Lịch sử điều khiển của từng thiết bị.</p>
      <button onClick={() => {
        setTargets(Object.fromEntries(devices.filter(d => d.online && !d.revoked && d.metadata.allowScenarioPool && d.metadata.profiles?.length)
          .map(d => [d.id, targets[d.id] || d.metadata.profiles[0].directory])));
        intent.current = null;
      }}>Chọn tất cả máy đủ điều kiện</button>
      {devices.map(d => <label className="pool-target" key={d.id}><span><input type="checkbox" aria-label={'Chọn ' + d.name} checked={!!targets[d.id]} disabled={!d.online || d.revoked || !d.metadata.allowScenarioPool || !d.metadata.profiles?.length} onChange={e => { setTargets({ ...targets, [d.id]: e.target.checked ? d.metadata.profiles[0].directory : '' }); intent.current = null; }} /> {d.name} · {d.online ? 'Online' : 'Offline'}{!d.metadata.allowScenarioPool && ' · chưa bật quyền kho server'}{d.revoked && ' · đã thu hồi'}{!d.metadata.profiles?.length && ' · chưa cấp quyền profile'}</span>
        <select value={targets[d.id] || ''} disabled={!d.online || d.revoked || !d.metadata.allowScenarioPool} onChange={e => {
          setTargets({ ...targets, [d.id]: e.target.value }); intent.current = null;
        }}><option value="">Không gửi tới máy này</option>
          {(d.metadata.profiles || []).map(p => <option key={p.directory} value={p.directory}>{p.name}</option>)}
        </select>
      </label>)}
      <details><summary>Biến khi chạy (tùy chọn)</summary><label>Thay biến khi chạy (JSON, có thể nhập đường dẫn riêng cho đợt chạy)<textarea aria-label="Thay biến khi chạy" rows={3} value={variables} onChange={e => { setVariables(e.target.value); intent.current = null; }} /></label>
      </details><label>Ngày và giờ chạy (để trống để chạy ngay)<input aria-label="Ngày và giờ chạy" type="datetime-local" value={scheduledAt} onChange={e => { setScheduledAt(e.target.value); intent.current = null; }} /></label><button type="button" className="primary" disabled={!current} onClick={() => action(async () => {
        const time = scheduledAt ? new Date(scheduledAt).getTime() : undefined;
        if (scheduledAt && (!Number.isFinite(time) || time < Math.floor(Date.now()/60000)*60000)) throw Error('Chọn phút hiện tại hoặc tương lai.');
        const overrides = JSON.parse(variables);
        if (!overrides || Array.isArray(overrides) || typeof overrides !== 'object' || Object.entries(overrides).some(([k,v]) => !Object.hasOwn(current.document.variables || {},k) || !['string','number','boolean'].includes(typeof v))) throw Error('Biến phải là object với key đã khai báo và giá trị chuỗi, số hoặc boolean.');
        const selected = Object.entries(targets).filter(([, profile]) => profile);
        if (selected.some(([id, profile]) => !devices.some(d => d.id === id && d.online && !d.revoked &&
          d.metadata.allowScenarioPool && d.metadata.profiles?.some(p => p.directory === profile))))
          throw Error('Máy hoặc quyền profile đã thay đổi. Chọn lại máy đích.');
        if (!selected.length) throw Error('Chọn ít nhất một máy và profile.');
        if (!intent.current && !window.confirm('Gửi phiên bản đã lưu đến ' + selected.length + ' máy?')) return;
        intent.current ||= selected.map(([deviceId, profile]) => ({ requestId: crypto.randomUUID(), type: 'run', deviceId, profile,
          ...(time !== undefined && { scheduledAt: time }), scenario: 'pool-' + current.id, poolId: current.id, poolRevision: current.revision, variables: overrides }));
        const batch = intent.current;
        const results = await Promise.allSettled(batch.map(payload => api('/api/commands', payload)));
        const failed = batch.filter((_, index) => results[index].status === 'rejected');
        const succeeded = batch.filter((_, index) => results[index].status === 'fulfilled');
        const errors = results.flatMap((r, index) => r.status === 'rejected'
          ? [devices.find(d => d.id === batch[index].deviceId)?.name + ' – ' + r.reason.message] : []);
        setSent(old => [...new Set([...old, ...succeeded.map(item => item.deviceId)])]);
        // Keep the original request IDs after a lost response. Exclude successful
        // machines even if the operator then edits the remaining selection.
        intent.current = failed.length ? failed : null;
        if (failed.length) setTargets(Object.fromEntries(failed.map(item => [item.deviceId, item.profile])));
        setMessage('Đã gửi ' + succeeded.length + '/' + batch.length + ' máy.' +
          (errors.length ? ' ' + errors.join(' · ') + '. Chỉ các máy lỗi còn được chọn để thử lại.' : ''));
      })}>Gửi kịch bản đã lưu đến các local đã chọn ({Object.values(targets).filter(Boolean).length})</button>
      {sent.length > 0 && <nav className="pool-actions" aria-label="Lịch sử các máy đã nhận lệnh">
        {devices.filter(d => sent.includes(d.id)).map(d =>
          <a key={d.id} href={'/devices?device=' + encodeURIComponent(d.id) + '#history'}>Lịch sử · {d.name}</a>)}
      </nav>}
    </section></fieldset>
    <p role="status">{busy ? 'Đang xử lý…' : message}</p>
  </section>;
}
