import { useEffect, useRef, useState } from 'react';

const sample = JSON.stringify({ name: 'Kịch bản dùng chung', variables: {}, steps: [{ action: 'wait', ms: 1000 }] }, null, 2);

export function ScenarioPool({ api }) {
  const [items, setItems] = useState([]), [devices, setDevices] = useState([]);
  const [current, setCurrent] = useState(null), [name, setName] = useState(''), [document, setDocument] = useState(sample);
  const [targets, setTargets] = useState({}), [variables, setVariables] = useState('{}');
  const [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  const intent = useRef(null);
  async function load() {
    const [pool, fleet] = await Promise.all([api('/api/scenarios-pool'), api('/api/devices')]);
    setItems(pool.scenarios); setDevices(fleet.devices);
  }
  useEffect(() => { load().catch(e => setMessage(e.message)); }, [api]);
  function choose(item) {
    setCurrent(item); setName(item?.name || '');
    setDocument(item ? JSON.stringify(item.document, null, 2) : sample);
    setVariables('{}'); intent.current = null; setMessage('');
  }
  async function action(fn) {
    setBusy(true); setMessage('');
    try { await fn(); } catch (e) { setMessage(e.message); } finally { setBusy(false); }
  }
  return <section className="panel" id="scenarios-pool" aria-labelledby="pool-title">
    <h2 id="pool-title">Scenarios pool · Kho kịch bản dùng chung</h2>
    <p className="muted">Kho của tài khoản này dùng chung cho các máy đã ghép nối. Tại Remote trên local, bật quyền nhận kịch bản server và cấp quyền profile trước khi chạy.</p>
    <fieldset disabled={busy}>
      <div className="two">
        <label>Kịch bản đã lưu<select value={current?.id || ''} onChange={e => choose(items.find(i => i.id === e.target.value))}>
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
      <label>Nội dung JSON<textarea aria-label="Nội dung JSON" rows={12} value={document} onChange={e => setDocument(e.target.value)} /></label>
      <div className="pool-actions"><button type="button" onClick={() => action(async () => {
        const result = await api('/api/scenarios-pool', { action: 'save', id: current?.id, revision: current?.revision, name, document: JSON.parse(document) });
        choose(result.scenario); await load(); setMessage('Đã lưu kịch bản trên server.');
      })}>Lưu vào kho server</button>{' '}
      <button type="button" onClick={() => action(load)}>Tải lại danh sách / thiết bị</button>{' '}
      {current && <button type="button" className="danger" onClick={() => action(async () => {
        if (!window.confirm('Xóa kịch bản khỏi kho server? Các lệnh đã gửi vẫn giữ bản chụp.')) return;
        await api('/api/scenarios-pool', { action: 'delete', id: current.id, revision: current.revision });
        choose(null); await load();
      })}>Xóa khỏi kho</button>}</div>
      <h3>Gửi chạy trên local</h3>
      <p className="muted">Chạy phiên bản đã lưu. Profile chọn bên dưới thay thế profile trong JSON. Đường dẫn file phải tồn tại trên máy đích. Tiến độ và nút dừng nằm trong Lịch sử điều khiển của từng thiết bị.</p>
      {devices.map(d => <label key={d.id}>{d.name} · {d.online ? 'Online' : 'Offline'}{!d.metadata.allowScenarioPool && ' · chưa bật quyền kho server'}
        <select value={targets[d.id] || ''} disabled={!d.online || d.revoked || !d.metadata.allowScenarioPool} onChange={e => {
          setTargets({ ...targets, [d.id]: e.target.value }); intent.current = null;
        }}><option value="">Không gửi tới máy này</option>
          {(d.metadata.profiles || []).map(p => <option key={p.directory} value={p.directory}>{p.name}</option>)}
        </select>
      </label>)}
      <label>Thay biến khi chạy (JSON, có thể nhập đường dẫn riêng cho đợt chạy)<textarea aria-label="Thay biến khi chạy" rows={3} value={variables} onChange={e => { setVariables(e.target.value); intent.current = null; }} /></label>
      <button type="button" className="primary" disabled={!current} onClick={() => action(async () => {
        const overrides = JSON.parse(variables);
        const selected = Object.entries(targets).filter(([, profile]) => profile);
        if (!selected.length) throw Error('Chọn ít nhất một máy và profile.');
        intent.current ||= selected.map(([deviceId, profile]) => ({ requestId: crypto.randomUUID(), type: 'run', deviceId, profile,
          scenario: 'pool-' + current.id, poolId: current.id, poolRevision: current.revision, variables: overrides }));
        const results = await Promise.allSettled(intent.current.map(payload => api('/api/commands', payload)));
        const failures = results.flatMap((r, index) => r.status === 'rejected' ? [`${devices.find(d => d.id === intent.current[index].deviceId)?.name}: ${r.reason.message}`] : []);
        setMessage(`Đã gửi ${results.length - failures.length}/${results.length} máy.${failures.length ? ' ' + failures.join('; ') + '. Bấm gửi lại để thử các máy lỗi.' : ''}`);
        if (!failures.length) intent.current = null;
      })}>Gửi kịch bản đã lưu đến các local đã chọn</button>
    </fieldset>
    <p role="status">{busy ? 'Đang xử lý…' : message}</p>
  </section>;
}
