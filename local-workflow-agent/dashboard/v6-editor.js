const byId = id => document.getElementById(id);
const token = document.querySelector('meta[name=local-agent-session]').content;
const profile = byId('profile'), editor = byId('workflow'), prepare = byId('prepare');
const start = byId('start'), stop = byId('stop'), approve = byId('approve'), intent = byId('intent');
const errors = {
  stale_checkpoint: 'Mốc khôi phục đã thay đổi. Hãy kiểm tra lại trạng thái profile.',
  invalid_checkpoint: 'Kịch bản đã lưu không hợp lệ. Giữ nguyên dữ liệu để đối soát.',
  checkpoint_unavailable: 'Kiểm tra origin được phép và bản lưu trên agent.',
  intent_conflict: 'Mã yêu cầu đã gắn với kịch bản, tài liệu hoặc bản nháp khác. Mở lại đúng bước trên tab gốc.',
  visual_unavailable: 'Không đọc được vùng ảnh. Kiểm tra cờ VISION, extension, vùng công khai và Tesseract.',
  visual_uncertain: 'OCR chưa đủ tin cậy. Kiểm tra vùng chữ và ngôn ngữ.',
  visual_conflict: 'Chữ trên ảnh khác với kịch bản. Kiểm tra màn hình trước khi tiếp tục.',
  marker_already_present: 'Dấu hiệu kết quả đã hiện trước khi bấm. Hãy chọn dấu hiệu mới.',
  previous_marker_lost: 'Không còn dấu hiệu đã xác nhận ở bước trước.',
  popup: 'Có hộp thoại đang mở. Kiểm tra trang trước khi tiếp tục.',
  loading: 'Trang chưa tải xong.',
  bridge_update_required: 'Cần tải lại extension 5.3 để dùng mã nút ổn định.',
  bridge_unavailable: 'Chưa thấy bridge v6. Kiểm tra ID extension, profile và tải lại extension.',
  origin_not_allowed: 'Origin chưa được phép.', profile_busy: 'Profile đang bận.',
  target_unavailable: 'Kiểm tra tab, frame, vùng bản nháp và dữ liệu stage.',
  bridge_error: 'Không đọc được đích. Nếu mở nhiều tab cùng origin, hãy nhập Tab ID.',
  pending_intent: 'Cần đối soát mã yêu cầu trước đó.', stale_preview: 'Kết quả xem trước đã hết hạn. Hãy kiểm tra lại.',
  call_interrupted: 'Extension chưa trả lời kịp. Kiểm tra lại kết nối.',
  recorder_unavailable: 'Cần tải lại extension 5.2 để ghi thao tác.',
  stale_recording: 'Phiên ghi đã hết hạn.',
  invalid_recording: 'Không thể dùng bản ghi. Kiểm tra đúng tab, bản nháp, giới hạn 32 bước và thời gian ghi.',
  invalid_binding: 'Kiểm tra profile, tab, frame và mã yêu cầu.',
  resume_required: 'Đã đối soát. Kiểm tra lại trước khi chạy các bước còn lại.'
};
let prepared, execution, connected = false, busy = false, loading = false;
function reset() {
  prepared = null;
  approve.checked = false;
  byId('approval').hidden = true;
  byId('review').textContent = 'Hãy kiểm tra lại đích trước khi chạy.';
  start.textContent = 'Chạy kịch bản';
  buttons();
}
async function api(path, body) {
  const response = await fetch('/api/v6/' + path, { method: 'POST', headers: {
    'Content-Type':'application/json','X-Local-Agent-Session':token }, body: JSON.stringify({ profile:profile.value, ...body }) });
  const data = await response.json();
  if (!response.ok) throw Error(errors[data.error] || data.error);
  return data;
}
function notice(error) { byId('notice').textContent = error.message; }
const layout = byId('layout'), fields = byId('fields'), properties = byId('properties');
let selected = 0, model, valid = false, issues = [], revision = 0, debounce;
let recovery, recording, proposal, recorderReady = false, pending = false;

function buttons() {
  const locked = !!(busy || execution || recording || proposal);
  fields.disabled = locked;
  byId('recover').disabled = locked || !recovery;
  prepare.disabled = locked || !valid || !connected;
  start.disabled = prepare.disabled || !prepared || (prepared.publish && !approve.checked);
  stop.disabled = !execution || busy;
  byId('record').disabled = locked || !connected || !recorderReady || pending;
  byId('finish').disabled = byId('cancel').disabled = busy || !connected;
  byId('save').disabled = !model || !profile.value || !byId('origin').value;
  byId('load').disabled = !hasDraft();
}

function target() {
  const tab = byId('tab').value;
  return { origin: byId('origin').value, frameId: Number(byId('frame').value), ...(tab ? { tabId: Number(tab) } : {}) };
}
function makeStep(stepId, before, after, publish, scope) {
  return {
    stepId,
    action: { type: publish ? 'publish' : 'click', effect: publish ? 'irreversible' : 'reversible_navigation',
      target: { scope, role: 'button', names: publish ? ['Đăng','Publish'] : ['Tiếp','Next'], unique: true } },
    precondition: { stage: before }, postcondition: { stage: after, semanticMarker: after ? after + '-panel' : '' }
  };
}
function sample() {
  const stages = layout.value === 'indirect' ? ['EDIT','DETAILS','REVIEW','PUBLISHED'] : ['EDIT','REVIEW','PUBLISHED'];
  const steps = layout.value === 'blank' ? [] : stages.slice(1).map((stage, i) =>
    makeStep(stage.toLowerCase(), stages[i], stage, stage === 'PUBLISHED', 'draft-dialog'));
  replacePlan({ schemaVersion: 6, steps }, layout.value);
}

// The form only edits representable JSON. Keep unsupported input intact in the JSON pane.
function editable(value) {
  const string = v => typeof v === 'string';
  const only = (obj, keys) => obj && Object.keys(obj).every(key => keys.includes(key));
  return value?.schemaVersion === 6 && only(value, ['schemaVersion', 'steps']) && Array.isArray(value.steps) && value.steps.length <= 200 &&
    value.steps.every(step => {
      const action = step?.action, target = action?.target, policy = step?.policy;
      const visual = step?.visualEvidence;
      return only(step, ['stepId','action','precondition','postcondition','policy','visualEvidence']) &&
        (visual === undefined || (only(visual, ['mode','roi','before','after','language','minConfidence']) &&
          ['optional','required'].includes(visual.mode) && string(visual.roi) && string(visual.before) &&
          string(visual.after) && (visual.language === undefined || ['eng','vie','vie+eng'].includes(visual.language)) &&
          (visual.minConfidence === undefined || typeof visual.minConfidence === 'number'))) &&
        only(action, ['type','effect','target']) && only(target, ['scope','role','names','unique','testId']) &&
        (target.testId === undefined || string(target.testId)) &&
        only(step.precondition, ['stage']) && only(step.postcondition, ['stage','semanticMarker']) &&
        string(step.stepId) && ['click','publish'].includes(action?.type) &&
        action.effect === (action.type === 'publish' ? 'irreversible' : 'reversible_navigation') &&
        target?.role === 'button' && target.unique === true && string(target.scope) &&
        Array.isArray(target.names) && target.names.every(string) && string(step.precondition?.stage) &&
        string(step.postcondition?.stage) && string(step.postcondition?.semanticMarker) &&
        (policy === undefined || (only(policy, ['deadlineMs','maxAttempts']) && typeof policy === 'object' && !Array.isArray(policy) &&
          (policy.deadlineMs === undefined || typeof policy.deadlineMs === 'number') &&
          (policy.maxAttempts === undefined || [1,2].includes(policy.maxAttempts))));
    });
}
function view(raw) {
  byId('visual').setAttribute('aria-pressed', String(!raw));
  byId('raw').setAttribute('aria-pressed', String(raw));
  byId('canvas').hidden = raw;
  byId('json').hidden = !raw;
  if (!raw) draw();
}
function replacePlan(value, source = 'custom') {
  selected = 0;
  model = value;
  layout.value = source;
  editor.value = JSON.stringify(value, null, 2);
  view(!editable(value));
  changed();
}
function updateModel(rebuild = false) {
  layout.value = 'custom';
  editor.value = JSON.stringify(model, null, 2);
  changed();
  if (rebuild) draw();
  else drawList();
}
const reasons = {
  visual_change_required: 'Chữ trước và sau phải khác nhau.',
  marker_change_required: 'Hai bước liên tiếp cần dấu hiệu khác nhau.',
  stage_chain_broken: 'Màn hình trước phải trùng màn hình sau của bước liền trước.',
  stage_change_required: 'Cần chuyển sang màn hình khác.',
  duplicate_step_id: 'Mã bước đã tồn tại.',
  unsupported_mv3_action: 'Dùng nút cùng vùng, chỉ đặt Đăng ở bước cuối.',
  too_small: 'Thiếu dữ liệu hoặc giá trị quá nhỏ.', too_big: 'Vượt giới hạn cho phép.',
  invalid_format: 'Kiểm tra định dạng mã bước.', invalid_json: 'JSON không hợp lệ.',
  unrecognized_keys: 'Có thuộc tính ngoài schema v6.'
};
const fieldNames = {
  'action.target.testId': 'Mã nút', 'visualEvidence.roi': 'Vùng ảnh',
  'visualEvidence.minConfidence': 'Điểm tối thiểu', 'visualEvidence.before': 'Chữ trước', 'visualEvidence.after': 'Chữ sau',
  stepId: 'Mã bước', action: 'Thao tác', 'action.target.scope': 'Vùng nút', 'action.target.names': 'Tên nút',
  'precondition.stage': 'Màn hình trước', 'postcondition.stage': 'Màn hình sau',
  'postcondition.semanticMarker': 'Dấu hiệu mới', 'policy.deadlineMs': 'Thời hạn', 'policy.maxAttempts': 'Số lần thử'
};
function explain(issue) {
  const path = issue.path.replace(/^steps\.(\d+)\.(.+)$/, (_, i, key) =>
    'Bước ' + (+i + 1) + ' · ' + (fieldNames[key] || key));
  return [path, reasons[issue.code] || issue.code].filter(Boolean).join(' · ');
}
function perStep(index) { return issues.filter(issue => issue.path.startsWith('steps.' + index + '.')); }
function showIssues() {
  byId('jsonIssues').textContent = issues.map(explain).join('\n');
  if (byId('canvas').hidden) return;
  const local = perStep(selected);
  byId('issues').textContent = [...local, ...issues.filter(issue => !/^steps\.\d+\./.test(issue.path))].map(explain).join('\n');
  for (const input of properties.querySelectorAll('[data-key]')) {
    const path = 'steps.' + selected + '.' + input.dataset.key;
    input.setAttribute('aria-invalid', String(local.some(issue => issue.path === path || issue.path.startsWith(path + '.'))));
  }
  for (const [i, button] of byId('steps').querySelectorAll('button').entries()) {
    const bad = perStep(i).length > 0;
    button.dataset.error = String(bad);
    button.querySelector('b').textContent = (i + 1) + (bad ? ' !' : '');
  }
}
function validation(result) {
  valid = result.ok;
  issues = result.issues || [];
  byId('validation').dataset.ok = String(valid);
  byId('validation').textContent = valid ? '✓ Kịch bản hợp lệ' :
    issues.length ? issues.length + ' lỗi cần sửa' : 'Đang kiểm tra…';
  showIssues();
  buttons();
}
function changed() {
  const current = ++revision;
  clearTimeout(debounce);
  byId('notice').textContent = byId('saved').textContent = '';
  reset();
  validation({ ok: false });
  let workflow;
  try { workflow = JSON.parse(editor.value); }
  catch { validation({ ok: false, issues: [{ path: '', code: 'invalid_json' }] }); return; }
  debounce = setTimeout(async () => {
    try {
      const result = await api('validate', { workflow });
      if (current === revision) validation(result);
    } catch (error) {
      if (current !== revision) return;
      byId('validation').textContent = 'Chưa kiểm tra được';
      notice(error);
    }
  }, 180);
}
function drawList() {
  const list = byId('steps');
  list.replaceChildren();
  byId('count').textContent = model.steps.length;
  model.steps.forEach((step, index) => {
    const li = document.createElement('li'), button = document.createElement('button');
    const no = document.createElement('b'), label = document.createElement('span'), hint = document.createElement('em');
    button.setAttribute('aria-current', index === selected ? 'step' : 'false');
    label.textContent = (step.action.target.names[0] || 'Chưa rõ nút') + ' · ' + step.stepId;
    hint.textContent = (step.precondition.stage || '?') + ' → ' + (step.postcondition.stage || '?');
    button.onclick = () => { selected = index; draw(); };
    label.append(hint); button.append(no, label); li.append(button); list.append(li);
  });
  showIssues();
}
function drawVision(mode) {
  byId('visionOptions').hidden = !mode;
  byId('visionHint').textContent = mode === 'required' ?
    'Cần OCR khớp và đủ điểm ở cả hai màn hình.' :
    'Dừng khi OCR đủ điểm và trái với kịch bản. Khi thiếu ảnh hoặc điểm thấp, dùng điều kiện trang.';
}
function draw() {
  const steps = model.steps;
  selected = Math.max(0, Math.min(steps.length - 1, selected));
  const step = steps[selected];
  drawList();
  byId('heading').textContent = step ? 'Bước ' + (selected + 1) + ' · Điều kiện và thao tác' : 'Kịch bản trống';
  properties.hidden = !step;
  byId('empty').hidden = !!step;
  byId('remove').disabled = !step;
  byId('clone').disabled = !step || steps.length >= 200;
  byId('add').disabled = steps.length >= 200;
  byId('up').disabled = !selected;
  byId('down').disabled = !step || selected === steps.length - 1;
  if (!step) return;
  const rule = step.visualEvidence;
  drawVision(rule?.mode);
  const values = {
    buttonId: step.action.target.testId ?? '', vision: rule?.mode ?? '', roi: rule?.roi ?? 'panel',
    language: rule?.language ?? 'eng', minConfidence: rule?.minConfidence ?? 85,
    beforeText: rule?.before ?? '', afterText: rule?.after ?? '',
    stepId: step.stepId, type: step.action.type, targetScope: step.action.target.scope,
    names: step.action.target.names.join('\n'), before: step.precondition.stage,
    after: step.postcondition.stage, marker: step.postcondition.semanticMarker,
    deadline: step.policy?.deadlineMs ?? 15000, attempts: step.policy?.maxAttempts ?? 2
  };
  for (const [id, value] of Object.entries(values)) byId(id).value = value;
}
properties.oninput = event => {
  const input = event.target;
  const step = model.steps[selected];
  const path = input.dataset.key.split('.');
  const key = path.pop();
  if (input.id === 'vision') {
    if (input.value) {
      step.visualEvidence = { mode: input.value, roi: byId('roi').value, language: byId('language').value,
        before: byId('beforeText').value, after: byId('afterText').value, minConfidence: Number(byId('minConfidence').value) };
    } else delete step.visualEvidence;
    drawVision(input.value);
    return updateModel();
  }
  if (input.id === 'buttonId' && !input.value) {
    delete step.action.target.testId;
    return updateModel();
  }
  if (path[0] === 'policy') step.policy ??= {};
  const parent = path.reduce((object, prop) => object[prop], step);
  if (input.id === 'type') step.action.effect = input.value === 'publish' ? 'irreversible' : 'reversible_navigation';
  parent[key] = input.id === 'names' ? input.value.split('\n').map(s => s.trim()).filter(Boolean) :
    path[0] === 'policy' || input.id === 'minConfidence' ? Number(input.value) : input.value;
  updateModel();
};
function nextId() {
  let n = model.steps.length + 1;
  while (model.steps.some(step => step.stepId === 'step-' + n)) n++;
  return 'step-' + n;
}
byId('add').onclick = () => {
  const last = model.steps.at(-1);
  selected = model.steps.length;
  model.steps.push(makeStep(nextId(), last?.postcondition.stage ?? '', '', false, last?.action.target.scope ?? byId('scope').value));
  updateModel(true);
};
byId('clone').onclick = () => {
  const copy = structuredClone(model.steps[selected]);
  copy.stepId = nextId();
  model.steps.splice(++selected, 0, copy);
  updateModel(true);
};
byId('remove').onclick = () => { model.steps.splice(selected, 1); updateModel(true); };
function move(delta) {
  const [step] = model.steps.splice(selected, 1);
  selected += delta;
  model.steps.splice(selected, 0, step);
  updateModel(true);
}
byId('up').onclick = () => move(-1);
byId('down').onclick = () => move(1);
byId('raw').onclick = () => view(true);
byId('visual').onclick = () => {
  if (!model) {
    byId('jsonIssues').textContent = 'Cần sửa cấu trúc JSON v6 trước khi chuyển sang từng bước.\n' + issues.map(explain).join('\n');
    return;
  }
  byId('notice').textContent = '';
  view(false);
};
editor.oninput = () => {
  layout.value = 'custom';
  try {
    const value = JSON.parse(editor.value);
    model = editable(value) ? value : null;
  } catch { model = null; }
  changed();
};
function draftKey() { return 'workflow.v6.draft.' + JSON.stringify([profile.value, byId('origin').value]); }
function hasDraft() {
  try { return !!localStorage.getItem(draftKey()); } catch { return false; }
}
byId('save').onclick = () => {
  try {
    localStorage.setItem(draftKey(), JSON.stringify(model));
    byId('saved').textContent = 'Đã lưu nháp';
    buttons();
  } catch { notice(Error('Trình duyệt không thể lưu nháp. Kiểm tra dung lượng hoặc quyền lưu trữ.')); }
};
byId('load').onclick = () => {
  try {
    const value = JSON.parse(localStorage.getItem(draftKey()));
    if (!editable(value)) throw Error();
    replacePlan(value);
    byId('saved').textContent = 'Đã mở nháp';
  } catch { notice(Error('Không đọc được bản nháp này.')); }
};

function showRecording(session) {
  if (recording && !session && !busy) notice(Error('Phiên ghi đã kết thúc hoặc hết hạn.'));
  if (!recording && session) {
    reset();
    // A reopened dashboard may have defaulted to a different origin.
    byId('origin').value = session.context.origin;
    byId('scope').value = session.scope;
    byId('frame').value = session.context.frameId;
    if (byId('tab').value) byId('tab').value = session.context.tabId;
  }
  recording = session;
  byId('recording').hidden = !session;
  if (session) {
    const c = session.context;
    const seconds = Math.max(0, Math.ceil((session.recordUntil - Date.now()) / 1000));
    byId('recordInfo').textContent = [c.origin, 'Tab ' + c.tabId, 'Frame ' + c.frameId, c.entityKey, session.scope,
      'Còn ' + seconds + ' giây'].join(' · ') + '. Bấm từng nút và chờ màn hình ổn định. Tối đa 32 bước.';
  }
  buttons();
}
function showProposal(workflow) {
  proposal = workflow;
  byId('suggestions').hidden = !workflow;
  const list = byId('proposals');
  list.replaceChildren();
  if (workflow) for (const step of workflow.steps) {
    const item = document.createElement('li');
    item.textContent = [step.action.target.names[0] || 'Tên nút không duy nhất',
      step.action.type === 'publish' ? 'Đăng · cần duyệt' : 'Chuyển màn hình',
      step.precondition.stage + ' → ' + (step.postcondition.stage || '?'),
      step.postcondition.semanticMarker || 'Chưa có dấu hiệu mới duy nhất'].join(' · ');
    list.append(item);
  }
  buttons();
}
byId('record').onclick = () => action(async () => {
  reset();
  showRecording(await api('record-start', { ...target(), scope: byId('scope').value }));
});
function finish(discard) {
  return action(async () => {
    const result = await api('record-stop', { recordingId: recording.recordingId, discard });
    showRecording(null);
    if (discard) return;
    if (!result.workflow.steps.length) throw Error('Không ghi được nút hợp lệ trong vùng đã chọn.');
    showProposal(result.workflow);
  });
}
byId('finish').onclick = () => finish(false);
byId('cancel').onclick = () => finish(true);
byId('apply').onclick = () => { replacePlan(proposal); showProposal(null); };
byId('dismiss').onclick = () => showProposal(null);
function showRecovery(item) {
  recovery = item;
  byId('recovery').hidden = !item;
  if (!item) return;
  byId('recovery').dataset.pending = String(item.reconcile);
  byId('recoveryTitle').textContent = item.reconcile ? 'Cần đối soát trước khi chạy tiếp' : 'Kịch bản chưa hoàn tất';
  byId('recoveryInfo').textContent = [profile.value, 'Bước ' + item.stepId, 'Yêu cầu ' + item.intentId,
    new Date(item.createdAt).toLocaleString('vi-VN')].join(' · ');
  byId('recoveryHint').textContent = 'Mở lại sẽ thay nội dung đang sửa. ' + (item.reconcile
    ? 'Giữ tab và bản nháp gốc. Chỉ đọc bằng chứng, không bấm lại.'
    : 'Các bước đã xác nhận sẽ được bỏ qua. Kiểm tra lại đích và duyệt Đăng nếu cần.');
}
byId('recover').onclick = () => action(async () => {
  reset();
  // Invalidate the initial sample and any outstanding validation before
  // awaiting SQLite. Its success must never describe the restored plan.
  ++revision;
  clearTimeout(debounce);
  validation({ ok: false });
  byId('validation').textContent = 'Đang mở lại bước đã lưu…';
  let saved;
  try {
    saved = await api('recover', { attemptId: recovery.attemptId });
  } catch (error) {
    changed();
    throw error;
  }
  byId('origin').value = saved.origin;
  byId('tab').value = saved.tabId;
  byId('frame').value = saved.frameId;
  intent.value = saved.intentId;
  replacePlan(saved.workflow);
  selected = saved.workflow.steps.findIndex(step => step.stepId === saved.stepId);
  draw();
  byId('saved').textContent = 'Đã mở bước ' + (selected + 1);
  byId('review').textContent = 'Đã mở kịch bản đã lưu. Kiểm tra lại trên Chrome trước khi tiếp tục.';
});
async function refresh() {
  if (loading || busy || !profile.value) return;
  const selected = profile.value, beforeAction = actionCount;
  loading = true;
  try {
    const state = await api('status');
    if (busy || selected !== profile.value || beforeAction !== actionCount) return;
    if (!byId('origin').options.length) for (const origin of state.origins) byId('origin').add(new Option(origin, origin));
    connected = state.connected;
    byId('connection').dataset.ready = String(connected);
    byId('connection').textContent = connected ? 'MV3 đã kết nối' : 'Chưa kết nối MV3';
    execution = state.executionId;
    recorderReady = state.recorderReady;
    byId('visionState').dataset.on = String(state.visualEnabled);
    byId('visionState').textContent = state.visualEnabled ? 'Đã bật chụp vùng công khai' : 'Chưa bật chụp ảnh trên agent hoặc extension';
    pending = !!state.pending;
    showRecovery(state.recovery);
    byId('recordHint').textContent = connected && !recorderReady ? errors.recorder_unavailable :
      'Chỉ ghi nút của trang thử nghiệm. Thao tác bạn bấm có hiệu lực thật, kể cả Đăng.';
    showRecording(state.recording);
    const result = state.result;
    byId('status').textContent = state.running ? 'Đang chạy · ' + state.intentId :
      state.pending ? 'Chờ đối soát · ' + state.pending.intentId + ' · ' + state.pending.stepId +
        (result?.reason ? ' · ' + (errors[result.reason] || result.reason) : '') :
      result ? result.status + ' · ' + (errors[result.reason] || result.reason) : 'Chưa chạy';
    byId('trace').textContent = result ? result.trace.map(item =>
      item.elapsedMs + ' ms   ' + item.stepId + '   ' + item.phase +
        (item.visual ? ' · ' + item.visual.status + (item.visual.confidence == null ? '' : ' · ' + item.visual.confidence + '/100') : '')).join('\n') || result.reason : 'Chưa có dữ liệu';
  } catch (error) { connected = false; notice(error); }
  finally { loading = false; buttons(); }
}
let actionCount = 0;
async function action(fn) {
  actionCount++;
  busy = true; buttons(); byId('notice').textContent = '';
  try { await fn(); } catch (error) { notice(error); }
  finally { busy = false; buttons(); await refresh(); }
}
fields.addEventListener('input', reset);
byId('origin').onchange = () => { byId('saved').textContent = ''; buttons(); };
byId('layout').onchange = () => { reset(); sample(); };
profile.onchange = () => { showRecovery(null); connected = false; changed(); refresh(); };
approve.onchange = buttons;
prepare.onclick = () => action(async () => {
  reset();

  const info = await api('prepare', {
    ...target(),
    intentId:intent.value, workflow:JSON.parse(editor.value)
  });
  if (!info.ok) throw Error(info.issues.map(issue => issue.path + ' · ' + issue.code).join('\n'));
  prepared = info;
  const c = info.context;
  byId('review').textContent = [c.profile, c.origin, 'Tab ' + c.tabId + ' · Frame ' + c.frameId,
    'Bản nháp ' + c.entityKey, 'Màn hình ' + info.stage, 'Mã yêu cầu ' + intent.value].join('\n');
  byId('approval').hidden = !info.publish;
  if (info.resumeStep) byId('review').textContent += '\nBước cần kiểm tra · ' + info.resumeStep;
  start.textContent = info.reconcile ? 'Chỉ đối soát' : info.resumeStep ? 'Tiếp tục từ bước đã lưu' : 'Chạy kịch bản';
});
start.onclick = () => action(async () => {
  const ticket = prepared.ticket, approvePublish = approve.checked;
  reset();
  execution = (await api('start', { ticket, approvePublish })).executionId;
});
stop.onclick = () => action(async () => { await api('stop', { executionId:execution }); });
async function init() {
  intent.value = crypto.randomUUID();
  const response = await fetch('/api/profiles', { headers: { 'X-Local-Agent-Session':token } });
  const data = await response.json();
  for (const item of data.profiles) profile.add(new Option(item.name + ' (' + item.directory + ')',item.directory));
  if (data.profiles.some(p => p.directory === data.defaultProfile)) profile.value = data.defaultProfile;
  sample();
  await refresh();
  setInterval(refresh, 1000);
}
init().catch(notice);
