import { readDraft, saveDraft, retarget, openDispatch } from '../shared/handoff.js';
import { useMemo, useState } from 'react';
import { useLibrary } from './useLibrary.js';
import { VideoCard } from './VideoCard.jsx';
import { Pagination } from './Pagination.jsx';
import { SelectionBar } from './SelectionBar.jsx';
import { AssignmentSettings } from './AssignmentSettings.jsx';

function QuotaForm({ scenario, data, api, refresh }) {
  const id = scenario?.assignment?.id ?? scenario?.name;
  const quota = data.quotas.find((q) => q.scenarioId === id);
  async function save(event) {
    event.preventDefault();
    const value = event.currentTarget.dailyLimit.value;
    try {
      await api('/api/scanner/quotas', { scenarioId: id, limit: value === '' ? null : Number(value) });
      await refresh();
      toast.success('Đã lưu hạn mức.');
    } catch (error) {
      toast.error(error.message);
    }
  }
  return (
    <form id="quotaForm" className="video-toolbar" onSubmit={save}>
      <label>
        Hạn mức job/ngày
        <input
          key={JSON.stringify([id, quota?.limit])}
          placeholder="Vô hạn"
          id="dailyLimit"
          type="number"
          min="0"
          step="1"
          defaultValue={quota?.limit ?? ''}
        />
      </label>
      <button id="saveLimit" disabled={!id}>
        Lưu hạn mức
      </button>
      <span id="quotaStatus">
        {id && id + ' · Đã giao hôm nay: ' + (quota && quota.day === data.day ? quota.count : 0)}
      </span>
    </form>
  );
}

function availableScenarios(device, selectedName) {
  return (device?.metadata.scenarios ?? []).filter(
    s => s.name === selectedName || s.libraryTarget || s.assignment || s.variables?.includes('video_url'),
  );
}

function defaultScenario(scenarios) {
  return scenarios.find(s => s.variables?.includes('video_url')) || scenarios[0];
}

export default function LibraryPage() {
  const { email, api, rule, query, setQuery, filter, setFilter, data, refresh, selected, setSelected } =
    useLibrary();
  const initial = useMemo(() => readDraft(email), [email]);
  const [target, setTarget] = useState(null);
  const draft = target || initial;
  const device = draft.device ? data.devices.find(d => d.id === draft.device) : data.devices[0];
  const scenarios = availableScenarios(device, draft.scenario);
  const pool = draft.pool && draft.scenario === 'pool-' + draft.pool.id ? draft.pool : null;
  const scenario = pool ? null : draft.scenario
    ? scenarios.find(s => s.name === draft.scenario)
    : defaultScenario(scenarios);
  const scenarioName = pool ? draft.scenario : scenario?.name || '';
  const stale = (draft.device && !device) || (draft.scenario && !scenarioName);
  const missingUrl = scenario && !scenario.variables?.includes('video_url');
  function changeDevice(id) {
    const nextDevice = data.devices.find(d => d.id === id);
    const nextName = defaultScenario(availableScenarios(nextDevice))?.name;
    changeTarget(id, pool ? draft.scenario : nextName, pool);
  }
  function changeTarget(deviceId, name, shared = null) {
    const next = retarget(draft, { device: deviceId, scenario: name, pool: shared });
    setTarget(next);
    try {
      saveDraft(email, next);
    } catch {
      toast.error('Không lưu được máy và kịch bản trong tab này.');
    }
  }
  function dispatch(video) {
    const next = retarget(draft, { device: device?.id || '', scenario: scenarioName, pool });
    openDispatch(email, { ...next, video: { id: video.id, title: video.title, url: video.video_url } });
  }
  function changeFilter(changes) {
    setFilter((old) => ({ ...old, page: 0, ...changes }));
  }
  function toggle(id, checked) {
    setSelected((old) => {
      const next = new Set(old);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  }
  return (
    <>
      <h1 className="visually-hidden">Kho video</h1>
      {rule && (
        <div id="library">
          <details className="panel">
            <summary>Cài đặt giao việc tự động và hạn mức</summary>
            <AssignmentSettings rule={rule} api={api} refresh={refresh} />
            <QuotaForm scenario={scenario} data={data} api={api} refresh={refresh} />
          </details>
          <section className="panel">
            <div className="section-heading">
              <h2>Danh sách video ({data.total})</h2>
              <a href="/devices?draft=1">Quay về giao việc</a>
            </div>
            <div className="library-filters">
              <label>
                Tìm video
                <input
                  id="query"
                  type="search"
                  placeholder="Tiêu đề, chủ đề, ID, máy gửi hoặc #tag"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                />
              </label>
              <label>
                Trạng thái sử dụng
                <select
                  id="used"
                  value={filter.used}
                  onChange={(e) => changeFilter({ used: e.target.value })}
                >
                  <option value="">Tất cả</option>
                  <option value="false">Chưa dùng</option>
                  <option value="true">Đã dùng</option>
                </select>
              </label>
              <label>
                Máy đích
                <select id="device" value={device?.id ?? ''} onChange={e => changeDevice(e.target.value)}>
                  {!device && <option value="">Chọn máy…</option>}
                  {data.devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                      {!d.online && ' (offline)'}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Kịch bản đích
                <select
                  id="scenario"
                  value={scenarioName}
                  onChange={(e) => changeTarget(device?.id || '', e.target.value)}
                >
                  {!scenarioName && <option value="">Chọn kịch bản…</option>}
                  {pool && <option value={scenarioName}>{pool.name || 'Kịch bản kho'} · v{pool.revision}</option>}
                  {scenarios.map((s) => (
                    <option key={s.name}>{s.name}</option>
                  ))}
                </select>
              </label>
            </div>
            {stale && <p role="alert">Máy hoặc kịch bản đã thay đổi. Chọn lại đích trước khi giao việc.</p>}
            {missingUrl && <p role="status">Kịch bản này không có biến video_url. Chọn kịch bản khác trong form giao việc.</p>}
            <div className="library-tools">
              <SelectionBar
                videos={data.videos}
                selected={selected}
                setSelected={setSelected}
                api={api}
                refresh={refresh}
              />
              <div className="video-toolbar">
                <label>
                  Video mỗi trang
                  <select
                    id="pageSize"
                    value={filter.pageSize}
                    onChange={(e) => changeFilter({ pageSize: Number(e.target.value) })}
                  >
                    {[12, 24, 48].map((size) => (
                      <option key={size}>{size}</option>
                    ))}
                  </select>
                </label>
                <button id="refresh" onClick={() => refresh().catch((error) => toast.error(error.message))}>
                  Làm mới
                </button>
              </div>
            </div>
            <div id="videos">
              {data.videos.map((video) => (
                <VideoCard
                  key={video.id}
                  video={video}
                  onDispatch={() => dispatch(video)}
                  dispatchDisabled={!!stale}
                  canAssign={!!(device?.online && scenario?.assignment)}
                  canCopy={!!scenario?.libraryTarget}
                  selected={selected.has(video.id)}
                  onSelect={(checked) => toggle(video.id, checked)}
                  onTag={(tag) => {
                    setQuery(tag);
                    changeFilter({ q: tag });
                  }}
                  target={{ device_id: device?.id, scenario: scenario?.name }}
                  api={api}
                  refresh={refresh}
                />
              ))}
              {!data.videos.length && (
                <p>
                  {filter.q || filter.used
                    ? 'Không có video khớp bộ lọc.'
                    : 'Chưa nhận video nào từ scanner.'}
                </p>
              )}
            </div>
            <Pagination
              page={data.pageIndex ?? 0}
              pageSize={data.size ?? filter.pageSize}
              total={data.total}
              length={data.videos.length}
              onChange={(page) => {
                changeFilter({ page });
                document.getElementById('videos').scrollIntoView({ block: 'start' });
              }}
            />
          </section>
        </div>
      )}
    </>
  );
}
