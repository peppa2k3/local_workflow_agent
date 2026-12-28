import { readDraft, saveDraft, clearDraft, retarget } from '../shared/handoff.js';
import { createHistory } from './history.jsx';
import { openClipPicker } from './clipPicker.js';
import { el } from './forms.js';
import { renderLocalTasks } from './localTasks.js';
import { createConfirmations } from './confirmations.js';
import { createRoot } from 'react-dom/client';
import { DeviceList } from './DeviceList.jsx';
import { createApi } from '../shared/api.js';


export function start() {
  const $ = (id) => document.getElementById(id);
  let csrf = '',
    selected = '',
    devices = [],
    busy = false,
    timer,
    formSignature = '',
    runIntent = null;
  let clipSelections = {},
    closeClipPicker;
  const when = (n) => (n ? new Date(n).toLocaleString('vi-VN') : 'Chưa nhận heartbeat');
  const scheduleTime = $('schedule-at');
  let followClock = true;
  function setScheduleTime(offset = 0) {
    const date = new Date(Date.now() + offset * 60000);
    scheduleTime.value = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
      .toISOString()
      .slice(0, 16);
  }
  scheduleTime.oninput = () => {
    followClock = false;
  };
  $('schedule-now').onclick = () => {
    runIntent = null;
    followClock = true;
    setScheduleTime();
  };
  $('schedule-later').onclick = () => {
    runIntent = null;
    followClock = false;
    setScheduleTime(15);
  };
  setScheduleTime();
  function selectedTime() {
    if (followClock) setScheduleTime();
    const time = new Date(scheduleTime.value).getTime();
    if (!Number.isFinite(time) || time < Math.floor(Date.now() / 60000) * 60000)
      throw Error('Chọn phút hiện tại hoặc tương lai.');
    return time;
  }
  function message(text, error = false) {
    if (text) toast[error ? 'error' : 'success'](text);
  }
  const api = createApi(() => csrf, loginView);

  const { popup, closePrompt, showPendingConfirmation, reset } = createConfirmations({
    api,
    refresh,
    message,
  });
  const { resetHistory, updateHistory, clearHistory } = createHistory({
    $,
    api,
    submit,
    popup,
    message,
    refresh,
    getDevice: () => selected,
  });
  function loginView() {
    if (email) clearDraft(email);
    draft = {};
    pool = null;
    email = '';
    followClock = true;
    setScheduleTime();
    $('device-search').value = '';
    $('source-video').textContent = '';
    $('run-profile').replaceChildren();
    $('run-scenario').replaceChildren();
    $('variables').replaceChildren();
    clipSelections = {};
    closeClipPicker?.();
    reset();
    csrf = '';
    selected = '';
    devices = [];
    formSignature = '';
    runIntent = null;
    clearHistory();
    clearTimeout(timer);
    $('workspace').hidden = true;
    $('account').hidden = true;
    $('login').hidden = false;
  }
  let email, draft = {}, pool = null, sending = false;
  const params = new URLSearchParams(location.search);
  const historyTarget = params.get('device');
  let scrollToTask = false;
  function snapshot() {
    const fields = Object.fromEntries([...$('variables').querySelectorAll('[data-variable]')].map(check =>
      [check.dataset.variable, { checked: check.checked, value: check.closest('.two').querySelector('fieldset input').value }]));
    const scenario = $('run-scenario').value;
    // Keep a pending pool choice when this machine does not grant pool access.
    const pendingPool = !scenario && draft.pool;
    return {
      video: draft.video || null,
      pool: pendingPool || (pool && scenario === 'pool-' + pool.id
        ? { id: pool.id, revision: pool.revision, name: pool.name } : null),
      device: selected, profile: $('run-profile').value,
      scenario: pendingPool ? draft.scenario : scenario,
      fields, clips: { ...clipSelections }, time: followClock ? '' : scheduleTime.value,
    };
  }
  function saveForm(event) {
    if (!email || !selected || !formSignature) return;
    if (historyTarget && !event?.currentTarget?.closest('#dispatch')) return;
    draft = snapshot();
    try {
      saveDraft(email, draft);
    } catch {
      event?.preventDefault();
      message('Không lưu được bản nháp. Hãy cho phép lưu trữ trong tab này.', true);
    }
  }
  for (const link of document.querySelectorAll('a[href="/library"], a[href="/scenarios-pool"]')) {
    link.addEventListener('click', saveForm);
  }
  async function accountView(value) {
    csrf = value.csrf;
    email = value.email;
    $('resume-draft').hidden = !historyTarget;
    draft = historyTarget ? {} : readDraft(email);
    selected = historyTarget || draft.device || '';
    scrollToTask = params.has('draft') || !!historyTarget;
    if (draft.pool && draft.scenario === 'pool-' + draft.pool.id) {
      try {
        const { scenarios } = await api('/api/scenarios-pool');
        pool = scenarios.find(i => i.id === draft.pool.id && i.revision === draft.pool.revision);
        if (!pool) message('Kịch bản kho đã thay đổi. Hãy chọn lại phiên bản.', true);
      } catch (e) {
        if (!csrf) return;
        message(e.message, true);
      }
    }
    if (draft.time) {
      followClock = false;
      scheduleTime.value = draft.time;
    }
    $('email').textContent = value.email;
    $('account').hidden = false;
    $('login').hidden = true;
    $('workspace').hidden = false;
  }
  function options(target, items, valueKey, labelKey, value) {
    target.replaceChildren(...items.map(item => new Option(item[labelKey], item[valueKey])));
    if (value) target.value = value;
    if (!target.value) {
      target.prepend(new Option('Chọn lại…', '', true, true));
      if (value) message(target.id === 'run-profile'
        ? 'Profile không còn được cấp quyền. Hãy chọn lại.'
        : 'Kịch bản không còn khả dụng trên máy này. Chọn lại kịch bản.', true);
    }
  }
  function scenarioFor(device) {
    const name = $('run-scenario').value;
    return pool && name === 'pool-' + pool.id
      ? { variables: Object.keys(pool.document.variables || {}) }
      : device?.metadata.scenarios?.find(s => s.name === name);
  }
  function clipPicker(scenario, target, choose) {
    closeClipPicker = openClipPicker({ api, deviceId: selected }, scenario, target, choose);
  }
  function renderVariables(saved = {}) {
    closeClipPicker?.();
    runIntent = null;
    clipSelections = {};
    const s = scenarioFor(devices.find(d => d.id === selected));
    $('variables').replaceChildren();
    for (const name of s?.variables || []) {
      if (draft.video && name === 'video_url') continue;
      const row = el('div', undefined, 'two'),
        label = el('label', `Thay giá trị ${name}`),
        check = el('input'),
        input = el('input');
      check.type = 'checkbox';
      check.dataset.variable = name;
      label.prepend(check);
      const field = el('fieldset', undefined, 'variable-field');
      const prior = saved.fields?.[name];
      check.checked = !!prior?.checked;
      input.value = prior?.value ?? '';
      field.disabled = !check.checked;
      field.append(input);
      if (name === 'video_url') {
        const paste = el('button');
        paste.type = 'button';
        const icon = el('span', '📋');
        icon.setAttribute('aria-hidden', 'true');
        paste.append(icon, ' Dán');
        paste.onclick = async () => {
          try {
            const value = await navigator.clipboard.readText();
            if (!field.isConnected || field.disabled) return;
            input.value = value.slice(0, input.maxLength);
            input.dispatchEvent(new Event('input', { bubbles: true }));
          } catch {
            if (!field.isConnected || field.disabled) return;
            message('Không đọc được clipboard. Hãy dán thủ công vào ô video_url.', true);
            input.focus();
          }
        };
        field.append(paste);
      }
      input.maxLength = 4000;
      input.setAttribute('aria-label', `Giá trị ${name}`);
      check.addEventListener('change', () => {
        field.disabled = !check.checked;
      });
      row.append(label, field);
      const target = s.clipTargets?.find((target) => target.variable === name);
      if (target && !draft.video) {
        const choose = el('button', `Chọn clip cho ${name}…`);
        choose.type = 'button';
        choose.onclick = () =>
          clipPicker(s.name, target.id, (file) => {
            input.value = 'clip:' + file;
            check.checked = true;
            field.disabled = false;
            runIntent = null;
          });
        row.append(choose);
      }
      $('variables').append(row);
    }
    for (const target of s?.clipTargets || []) {
      if (draft.video && !saved.clips?.[target.id]) continue;
      const row = el('div', undefined, 'row'),
        name = el('small');
      const choose = el(
        'button',
        `Chọn clip · Bước ${target.index + 1} (${target.action === 'upload' ? 'Upload' : 'Nguồn video'})`,
      );
      const clear = el('button', 'Bỏ chọn');
      choose.type = clear.type = 'button';
      const file = saved.clips?.[target.id];
      if (file) {
        clipSelections[target.id] = file;
        name.textContent = file;
      }
      clear.hidden = !file;
      choose.disabled = !!draft.video;
      choose.onclick = () =>
        clipPicker(s.name, target.id, (file) => {
          clipSelections[target.id] = file;
          name.textContent = file;
          clear.hidden = false;
          updateDispatch();
          runIntent = null;
        });
      clear.onclick = () => {
        delete clipSelections[target.id];
        name.textContent = '';
        clear.hidden = true;
        if (draft.video) row.remove();
        updateDispatch();
        runIntent = null;
      };
      row.append(choose, name, clear);
      $('variables').append(row);
    }
    if (Object.keys(saved.clips || {}).length !== Object.keys(clipSelections).length)
      message('Một số bước chọn clip đã thay đổi. Hãy kiểm tra lại.', true);
    updateDispatch();
  }
  function hasClipVariable() {
    return [...$('variables').querySelectorAll('[data-variable]:checked')].some(check =>
      check.closest('.two').querySelector('fieldset input').value.startsWith('clip:'));
  }
  function updateDispatch() {
    const device = devices.find(d => d.id === selected);
    const scenario = scenarioFor(device);
    const video = draft.video;
    $('source-row').hidden = !video;
    $('source-video').textContent = video ? 'Video đã chọn: ' + video.title + ' · ' + video.url : '';
    let warning = '';
    if (device?.revoked) warning = 'Máy đã bị thu hồi quyền. Hãy chọn máy khác.';
    else if (!$('run-profile').value) warning = 'Chọn một profile được máy cấp quyền.';
    else if (!scenario && draft.pool && !device.metadata.allowScenarioPool)
      warning = 'Máy chưa cho phép kịch bản kho. Chọn máy khác hoặc chọn kịch bản local.';
    else if (!scenario) warning = 'Chọn kịch bản được máy cấp quyền.';
    else if (video && !scenario.variables?.includes('video_url'))
      warning = 'Kịch bản chưa cho phép biến video_url. Đổi kịch bản hoặc bỏ video.';
    else if (video && (Object.keys(clipSelections).length || hasClipVariable()))
      warning = 'Bỏ chọn clip local hoặc bỏ video trong kho để dùng đúng nguồn.';
    $('dispatch-warning').textContent = warning || (device?.online ? '' : 'Máy đang offline. Bạn vẫn có thể đặt lịch.');
    $('schedule-create').disabled = sending || !!warning;
    $('run').disabled = sending || !!warning || !device?.online;
  }
  const deviceList = createRoot($('devices'));
  function renderDevices() {
    deviceList.render(
      <DeviceList
        devices={devices.filter(d => d.name.toLocaleLowerCase('vi').includes($('device-search').value.trim().toLocaleLowerCase('vi')))}
        selected={selected}
        onSelect={(id) => {
          if (selected !== id) {
            closePrompt();
            if (selected) draft = snapshot();
            draft = retarget(draft, { device: id, scenario: draft.pool ? draft.scenario : '', pool: draft.pool });
            selected = id;
            formSignature = '';
            runIntent = null;
            resetHistory('Đang tải lịch sử…');
            renderDevices();
            renderDetail();
          }
          void refresh();
        }}
      />,
    );
  }
  $('device-search').addEventListener('input', renderDevices);
  function renderDetail() {
    const d = devices.find((d) => d.id === selected);
    $('detail').hidden = !d;
    $('empty').hidden = !!d;
    if (!d) {
      const items = [draft.video?.title, draft.pool?.name].filter(Boolean);
      $('draft-hint').textContent = items.length
        ? 'Chọn máy để tiếp tục giao việc · ' + items.join(' · ')
        : 'Chọn một thiết bị để xem trạng thái và chạy kịch bản.';
      return;
    }
    $('device-name').textContent = d.name;
    $('device-status').textContent = d.revoked ? 'Đã thu hồi' : d.online ? 'Online' : 'Offline';
    $('device-status').className = 'badge ' + (d.online ? 'online' : 'offline');
    $('device-seen').textContent = `Lần cuối kết nối: ${when(d.lastSeen)}`;
    const activity = d.activity;
    $('activity').textContent = activity
      ? [
          activity.enabled ? 'Scan bật' : 'Scan tắt',
          activity.scanning ? 'Đang quét' : 'Chờ quét',
          activity.runningCount + ' scenario đang chạy',
          ...activity.active.map(
            (run) =>
              run.scenario +
              ' (' +
              run.profile +
              ', ' +
              (run.remote ? 'remote' : 'local') +
              ', ' +
              run.id +
              ')',
          ),
          d.online && activity.canAccept ? 'Có thể nhận task' : 'Chưa thể nhận task',
          when(activity.updatedAt),
        ].join(' · ')
      : 'Chưa có trạng thái scanner.';
    const p = d.metadata.performance || {};
    const rate = (key) =>
      d.online && Number.isFinite(d.metadata.network?.[key])
        ? `${d.metadata.network[key].toFixed(2)} Mbps`
        : '—';
    $('metrics').replaceChildren(
      ...[
        [`${p.cpuPercent || 0}%`, 'CPU agent'],
        [`${p.memoryMb || 0} MB`, 'RAM agent'],
        [`${Math.floor((d.metadata.uptime || 0) / 60)} phút`, 'Uptime agent'],
        [rate('downloadMbps'), 'Tải xuống'],
        [rate('uploadMbps'), 'Tải lên'],
      ].map(([v, k]) => {
        const n = el('div', undefined, 'metric');
        n.append(el('strong', v), el('small', k));
        return n;
      }),
    );
    $('profiles').textContent =
      (d.metadata.profiles || [])
        .map(
          (p) =>
            `${p.name}: ${p.extensionConnected ? 'extension đã kết nối' + (p.bridgeVersion ? ' (bridge v' + p.bridgeVersion + ')' : ' (chưa báo phiên bản)') : 'extension offline'}${p.running ? ' · đang có tác vụ' : ''}`,
        )
        .join(' | ') || 'Máy chưa cấp quyền profile/kịch bản. Thiết lập tại trang Remote của máy local.';
    $('profiles').textContent = `Agent ${d.metadata.agentVersion || 'chưa báo phiên bản'} · ` + $('profiles').textContent;
    renderLocalTasks(d, { $, when, submit, message, api, refresh });
    $('revoke').disabled = d.revoked;
    $('remove-device').hidden = d.online;
    const signature = JSON.stringify([
      d.id,
      d.metadata.profiles?.map((p) => [p.directory, p.name]),
      d.metadata.scenarios, d.metadata.allowScenarioPool,
    ]);
    if (signature !== formSignature) {
      // A heartbeat can change permissions while the operator edits a draft.
      const saved = formSignature ? snapshot() : draft;
      options($('run-profile'), d.metadata.profiles || [], 'directory', 'name', saved.profile);
      const available = (d.metadata.scenarios || []).map(s => ({ name: s.name, label: s.name }));
      if (pool && d.metadata.allowScenarioPool)
        available.push({ name: 'pool-' + pool.id, label: pool.name + ' · v' + pool.revision });
      options($('run-scenario'), available, 'name', 'label', saved.scenario);
      renderVariables(saved);
      formSignature = signature;
      if (scrollToTask && !historyTarget) {
        $('dispatch').scrollIntoView({ block: 'start' });
        scrollToTask = false;
      }
    }
    if (followClock && document.activeElement !== scheduleTime) setScheduleTime();
    updateDispatch();
  }
  async function refresh() {
    if (busy || !csrf || document.hidden) return;
    busy = true;
    clearTimeout(timer);
    let deviceId = selected;
    const taskStatus = $('local-task-operation');
    taskStatus.textContent = 'Đang cập nhật tác vụ…';
    try {
      devices = (await api('/api/devices')).devices;
      if (selected && !devices.some((d) => d.id === selected)) {
        closePrompt();
        closeClipPicker?.();
        message('Máy đã bị gỡ. Hãy chọn lại thiết bị.', true);
        draft = retarget(draft, { device: '', scenario: draft.pool ? draft.scenario : '', pool: draft.pool });
        selected = '';
        formSignature = '';
        runIntent = null;
        resetHistory();
      }
      taskStatus.textContent = '';
      renderDevices();
      renderDetail();
      deviceId = selected;
      if (deviceId) {
        const { commands, prompts } = await api(`/api/commands?device=${encodeURIComponent(deviceId)}`);
        if (selected === deviceId) {
          showPendingConfirmation(commands, deviceId, prompts);
          updateHistory(commands, deviceId);
          if (scrollToTask && historyTarget) {
            scrollToTask = false;
            requestAnimationFrame(() => $('history-title').scrollIntoView({ block: 'start' }));
          }
        }
      }
    } catch (e) {
      if (taskStatus.textContent && selected === deviceId)
        taskStatus.textContent = 'Không cập nhật được tác vụ: ' + e.message;
      message(e.message, true);
    } finally {
      busy = false;
      if (csrf) timer = setTimeout(refresh, deviceId === selected ? 5000 : 0);
    }
  }
  async function submit(button, fn) {
    button.disabled = true;
    try {
      await fn();
    } catch (e) {
      message(e.message, true);
    } finally {
      button.disabled = false;
      if (csrf && ['run', 'schedule-create', 'revoke'].includes(button.id)) renderDetail();
    }
  }
  $('login-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void submit(event.submitter, async () => {
      const form = new FormData(event.target);
      await accountView(await api('/api/login', Object.fromEntries(form)));
      event.target.reset();
      message('');
      await refresh();
    });
  });
  $('logout').addEventListener('click', () =>
    submit($('logout'), async () => {
      await api('/api/logout', {});
      loginView();
      message('Đã đăng xuất.');
    }),
  );
  $('pair-form').addEventListener('submit', (event) => {
    event.preventDefault();
    void submit(event.submitter, async () => {
      const value = await api('/api/pair-claim', { code: new FormData(event.target).get('code') });
      event.target.reset();
      message(
        `Đã nhận mã của ${value.name}. Hãy xác nhận tài khoản trên máy local trước ${when(value.expires)}.`,
      );
      await refresh();
    });
  });
  $('remove-source').onclick = () => {
    draft = { ...snapshot(), video: null };
    renderVariables(draft);
    saveForm();
  };
  $('reset-draft').onclick = () => {
    clearDraft(email);
    draft = {};
    pool = null;
    followClock = true;
    setScheduleTime();
    formSignature = '';
    renderDetail();
  };
  $('run-scenario').addEventListener('change', () => renderVariables());
  $('run-profile').addEventListener('change', updateDispatch);
  function editRun() {
    runIntent = null;
    if (draft.video) updateDispatch();
  }
  $('run-form').addEventListener('input', editRun);
  $('run-form').addEventListener('change', editRun);
  $('run-form').addEventListener('submit', (event) => {
    event.preventDefault();
    if (sending || !event.submitter || event.submitter.disabled) return;
    void submit(event.submitter, async () => {
      const variables = Object.fromEntries(
        [...$('variables').querySelectorAll('input[type=checkbox]:checked')].map((check) => [
          check.dataset.variable,
          check.closest('.two').querySelector('input:not([type=checkbox])').value,
        ]),
      );
      const scheduled = event.submitter?.id === 'schedule-create';
      if (draft.video) {
        variables.video_url = draft.video.url;
      }
      const shared = pool && $('run-scenario').value === 'pool-'+pool.id;
      const payload = {
        ...(shared && {poolId:pool.id,poolRevision:pool.revision}),
        ...(draft.video && {videoRecordId:draft.video.id}),
        ...(scheduled && { scheduledAt: selectedTime() }),
        deviceId: selected,
        type: 'run',
        profile: $('run-profile').value,
        scenario: $('run-scenario').value,
        variables,
        ...(Object.keys(clipSelections).length ? { clips: { ...clipSelections } } : {}),
      };
      // Preserve the key after a lost HTTP response so retry does not create a second run.
      if (runIntent && Boolean(runIntent.scheduledAt) !== scheduled) runIntent = null;
      const summary = [
        devices.find(d => d.id === selected)?.name,
        payload.profile,
        shared ? pool.name + ' · v' + pool.revision : payload.scenario,
        draft.video?.title,
        scheduled ? new Date(payload.scheduledAt).toLocaleString('vi-VN') : 'Chạy ngay',
      ];
      if ((draft.video || shared) && !confirm(summary.filter(Boolean).join(' · '))) return;
      runIntent ||= { requestId: crypto.randomUUID(), ...payload };
      const intent = runIntent;
      sending = true;
      updateDispatch();
      try {
        await api('/api/commands', intent);
        if (runIntent === intent) {
          if (!historyTarget) clearDraft(email);
          if (draft.video || shared) {
            draft = {};
            followClock = true;
            setScheduleTime();
            renderVariables();
          }
          runIntent = null;
        }
      } finally {
        sending = false;
      }
      message(
        scheduled ? 'Đã lưu lịch chạy.' : 'Đã gửi lệnh chạy. Máy local sẽ xác nhận và cập nhật tiến độ.',
      );
      await refresh();
    });
  });
  $('remove-device').addEventListener('click', () =>
    submit($('remove-device'), async () => {
      const device = devices.find((d) => d.id === selected);
      if (
        !device ||
        device.online ||
        !confirm(`Gỡ “${device.name}” khỏi danh sách? Máy sẽ cần ghép nối lại để kết nối.`)
      )
        return;
      try {
        await api('/api/device-remove', { id: device.id });
        message('Đã gỡ thiết bị khỏi danh sách.');
      } finally {
        await refresh();
      }
    }),
  );
  $('revoke').addEventListener('click', () =>
    submit($('revoke'), async () => {
      if (!confirm('Thu hồi quyền điều khiển máy này? Máy local sẽ dừng tác vụ remote khi nhận thông báo.'))
        return;
      await api('/api/device-revoke', { id: selected });
      message('Đã thu hồi kết nối.');
      await refresh();
    }),
  );
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) clearTimeout(timer);
    else void refresh();
  });
  void api('/api/me')
    .then(async (value) => {
      await accountView(value);
      await refresh();
    })
    .catch(() => loginView());
}
