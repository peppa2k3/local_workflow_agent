import { useState } from 'react';
import { actions, defaults } from './action-fields';

const choices = {
  locatorType: { role: 'Role + tên', text: 'Chữ hiển thị', label: 'Label', placeholder: 'Placeholder', testid: 'Test ID', xpath: 'XPath', css: 'CSS' },
  conditionState: { visible: 'Xuất hiện', hidden: 'Biến mất', appearedThenHidden: 'Xuất hiện rồi biến mất', enabled: 'Có thể tương tác' },
  splitMode: { byCount: 'Theo số phần', byDuration: 'Theo thời lượng' }, cutMode: { accurate: 'Chính xác', fast: 'Nhanh' },
  dateFormat: { 'DD/MM/YYYY': 'Ngày/tháng/năm', 'MM/DD/YYYY': 'Tháng/ngày/năm', 'YYYY-MM-DD': 'Năm-tháng-ngày' },
  audioLanguage: { vi: 'Tiếng Việt', en: 'Tiếng Anh', zh: 'Tiếng Trung', ja: 'Tiếng Nhật', ko: 'Tiếng Hàn', auto: 'Theo nguồn' },
  videoQuality: { 360: '360p', 480: '480p', 720: 'HD', 1080: 'Full HD', 1440: '2K', 2160: '4K', best: 'Cao nhất' },
  errorPolicy: { '': 'Dừng', continue: 'Bỏ qua nếu chưa gửi input' }, stage: { '': 'Chưa chỉ định', uploaded: 'Đã tải lên', processed: 'Đã xử lý', published: 'Đã đăng' }
};
const runtime = ['download_title', 'download_file_name', 'download_file_path', 'download_id', 'split_part_1_path', 'split_parts'];
function get(value, key) { return key.split('.').reduce((v, part) => v?.[part], value); }
function put(value, key, next) {
  const parts = key.split('.'); let target = value; const parents = [];
  for (const part of parts.slice(0, -1)) { target[part] = { ...target[part] }; parents.push([target,part]); target = target[part]; }
  if (next === undefined || next === '') delete target[parts.at(-1)]; else target[parts.at(-1)] = next;
  for (const [parent,part] of parents.reverse()) if (!Object.keys(parent[part]).length) delete parent[part];
}
function Field({ label, type = 'text', value, onChange, references = [] }) {
  const options = choices[type];
  const update = text => onChange(type === 'number' && text !== '' && !text.includes('{{') ? Number(text) : type === 'boolean' && ['true', 'false'].includes(text) ? text === 'true' : text);
  return <label>{label}{options ? <select aria-label={label} value={value ?? ''} onChange={e => update(e.target.value)}><option value="">Chưa chỉ định</option>{Object.entries(options).map(([k,v]) => <option key={k} value={k}>{v}</option>)}{value != null && !Object.hasOwn(options, value) && <option value={value}>{String(value)}</option>}</select> : <input type={['date','time'].includes(type) && !String(value ?? '').includes('{{') ? type : 'text'} aria-label={label} value={value ?? ''} inputMode={type === 'number' ? 'decimal' : undefined} onChange={e => update(e.target.value)} />}
    {!options && references.length > 0 && <select aria-label={'Chèn biến: ' + label} value="" onChange={e => { if (e.target.value) onChange(['number','boolean','date','time'].includes(type) ? '{{'+e.target.value+'}}' : String(value ?? '') + '{{'+e.target.value+'}}'); }}><option value="">Chèn tham chiếu biến…</option>{references.map(v => <option key={v} value={v}>{'{{'+v+'}}'}</option>)}</select>}
  </label>;
}
export function ScenarioEditor({ text, onChange }) {
  const [expanded, setExpanded] = useState({});
  let scenario;
  try { scenario = JSON.parse(text); if (!scenario || !Array.isArray(scenario.steps) || scenario.steps.some(s => !s || typeof s !== 'object' || Array.isArray(s)) || (scenario.variables != null && (typeof scenario.variables !== 'object' || Array.isArray(scenario.variables)))) throw Error(); }
  catch { return <p role="alert">Sửa cấu trúc JSON để mở trình chỉnh sửa trực quan.</p>; }
  const save = fn => { const copy = structuredClone(scenario); fn(copy); onChange(JSON.stringify(copy, null, 2)); };
  const references = [...new Set([...runtime, ...Object.keys(scenario.variables || {})])];
  return <div className="local-scenario-editor">
    <div className="two"><Field label="Tên hiển thị" value={scenario.name} onChange={v => save(s => { s.name = v; })} /><Field label="ID kịch bản dùng chung giữa các máy" value={scenario.scenario_id} onChange={v => save(s => put(s,'scenario_id',v))} /><Field label="Topic tự nhận (cách nhau bằng dấu phẩy)" value={(Array.isArray(scenario.accepted_topics) ? scenario.accepted_topics : []).join(', ')} onChange={v => save(s => { s.accepted_topics = v.split(',').map(t => t.trim()); })} /><Field label="Ưu tiên giao job (số lớn trước)" type="number" value={scenario.assignment_priority} onChange={v => save(s => put(s,'assignment_priority',v))} /></div>
    <section aria-label="Biến kịch bản"><h3>Danh sách biến</h3><p>Dùng {'{{ten_bien}}'} trong các input. Kết quả tải dùng {'{{download_file_path}}'}, {'{{download_title}}'} ở các bước sau tải.</p>
      {Object.entries(scenario.variables || {}).map(([name,value],i) => <div className="pool-variable" key={i}><Field label={'Tên biến '+(i+1)} value={name} onChange={v => save(s => { if (v !== name && Object.hasOwn(s.variables,v)) return; s.variables = Object.fromEntries(Object.entries(s.variables).map(([k,val]) => [k === name ? v : k,val])); })} /><Field label={'Giá trị biến '+(i+1)} value={typeof value === 'object' ? JSON.stringify(value) : value} onChange={v => save(s => { s.variables[name] = v; })} /><button onClick={() => save(s => { delete s.variables[name]; })}>Xóa biến</button></div>)}
      <button onClick={() => save(s => { s.variables ||= {}; let i=1; while(Object.hasOwn(s.variables,'bien_'+i)) i++; s.variables['bien_'+i]=''; })}>＋ Thêm biến</button>
    </section>
    <h3>Các bước thực hiện</h3><p>Dùng ↑ ↓ để đổi thứ tự. Mở chi tiết để sửa từng bước.</p>
    {scenario.steps.map((step,index) => {
      const change = (key,v) => save(s => put(s.steps[index],key,v));
      const fields = [...(actions[step.action]?.fields || [])];
      if (['downloadVideo','splitVideo'].includes(step.action)) fields.push(['language','Ngôn ngữ âm thanh','audioLanguage'],['quality','Độ phân giải','videoQuality']);
      const advanced = [['retry.attempts','Số lần thử lại (0–5)','number'],['retry.delayMs','Chờ giữa hai lần thử (ms)','number'],['onError','Khi thiếu phần tử','errorPolicy'],['completion.timeoutMs','Timeout điều kiện hoàn tất (ms)','number'],['completion.stage','Giai đoạn đã xác nhận','stage'],['uploadStep','Bước upload liên quan (tính từ 1)','number']];
      if (step.action === 'upload') advanced.push(['completion.mediaSelector','CSS mục media chứa đúng tên file','text'],['completion.rejectSelector','CSS báo lỗi trong mục media','text'],['completion.publishSelector','CSS nút đăng phải khả dụng','text']);
      if (['click','upload'].includes(step.action)) {
        advanced.push(['reconcile.selector','CSS mục media hoặc bản nháp cần đối soát','text'],['reconcile.attribute','Thuộc tính chứa ID','text'],['reconcile.value','ID duy nhất của media hoặc bản nháp','text'],['reconcile.successSelector','CSS trạng thái thành công bên trong mục','text']);
        if (step.action === 'click') advanced.push(['sideEffect','Tác động của click (menu hoặc publish)','text'],['reconcile.url','URL chính xác của bài đã đăng','text']);
        else advanced.push(['reconcile.retrySelector','CSS xác nhận bản nháp cho phép gửi lại file','text']);
      }
      const renderField = ([key,label,type]) => <Field key={key} label={label} type={type} value={get(step,key)} references={references} onChange={v => change(key,key === 'quality' && v !== 'best' && v !== '' ? Number(v) : v)} />;
      return <article className="pool-step" key={index}><div className="pool-step-head"><strong>{index+1}. {step.label || 'Bước '+(index+1)}</strong><select aria-label={'Thao tác bước '+(index+1)} value={step.action} onChange={e => save(s => { s.steps[index] = { action:e.target.value,...structuredClone(defaults[e.target.value]) }; })}>{!actions[step.action] && <option value={step.action}>{step.action}</option>}{Object.entries(actions).map(([k,a]) => <option key={k} value={k}>{a.label}</option>)}</select>
        <button aria-expanded={!!expanded[index]} aria-label={'Mở chi tiết bước '+(index+1)} onClick={() => setExpanded({...expanded,[index]:!expanded[index]})}>{expanded[index] ? '▴ Thu' : '▾ Mở'}</button>
        {[-1,1].map(offset => <button key={offset} aria-label={(offset<0?'Lên':'Xuống')+' bước '+(index+1)} disabled={index+offset<0 || index+offset>=scenario.steps.length} onClick={() => { save(s => { [s.steps[index],s.steps[index+offset]]=[s.steps[index+offset],s.steps[index]]; }); setExpanded({}); }}>{offset<0?'↑':'↓'}</button>)}<button aria-label={'Xóa bước '+(index+1)} onClick={() => { save(s => { s.steps.splice(index,1); }); setExpanded({}); }}>×</button></div>
        {expanded[index] && <div><Field label="Tên bước (tùy chọn)" value={step.label} onChange={v => change('label',v)} />{step.selector !== undefined && <Field label="CSS selector (legacy)" value={step.selector} onChange={v => change('selector',v)} references={references} />}<div className="two">{fields.filter(([key]) => step.action !== 'splitVideo' || (step.mode === 'byDuration' ? !['count','cutPoints'].includes(key) : key !== 'duration')).map(renderField)}</div><details><summary>Nâng cao</summary><div className="two">{advanced.map(renderField)}</div></details></div>}
      </article>;
    })}
    <button onClick={() => { save(s => { s.steps.push({action:'click',...structuredClone(defaults.click)}); }); setExpanded({...expanded,[scenario.steps.length]:true}); }}>＋ Thêm bước</button><p>{scenario.steps.length} bước</p>
    <p className="muted">Profile thực thi chọn tại Gửi chạy. Chọn phần tử trên trang, duyệt clip và chọn file Windows thực hiện trên máy local; có thể nhập đường dẫn hoặc locator trực tiếp ở đây.</p>
  </div>;
}
