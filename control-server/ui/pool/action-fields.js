// Action field definitions copied from the local scenario editor.
const actions = {
  splitVideo: { label: 'Tách video (Split Video)', fields: [
    ['url', 'URL YouTube (hoặc nhập file nguồn bên dưới)', 'text'], ['filePath', 'File nguồn trên agent', 'text'],
    ['directory', 'Thư mục lưu (bắt buộc khi tải URL)', 'text'], ['prefix', 'Tiền tố tên file (mặc định theo nguồn)', 'text'],
    ['mode', 'Cách chia', 'splitMode'], ['count', 'Số phần N khi chia theo số phần', 'number'],
    ['cutPoints', 'N−1 mốc HH:MM:SS, cách nhau bằng dấu phẩy (để trống để chia đều)', 'text'],
    ['duration', 'Thời lượng mỗi phần khi chia theo thời lượng (HH:MM:SS)', 'text'], ['cutMode', 'Chế độ cắt', 'cutMode'],
    ['maxDriftSeconds', 'Sai lệch tối đa khi cắt nhanh (giây)', 'number']] },
  downloadVideo: { label: 'Tải video (yt-dlp + FFmpeg)', fields: [['url', 'URL video (tự lấy tiêu đề làm tên file)', 'text'], ['directory', 'Thư mục lưu (đường dẫn tuyệt đối)', 'text'], ['downloadTimeoutMs', 'Timeout tải (ms)', 'number']] },
  closeTab: { label: 'Đóng tab đã mở', fields: [] },
  openUrl: { label: 'Mở URL', fields: [['url', 'URL', 'text']] },
  openFolder: { label: 'Mở thư mục', fields: [['path', 'Đường dẫn thư mục', 'text']] },
  wait: { label: 'Chờ thời gian', fields: [['ms', 'Mili giây', 'number']] },
  waitFor: { label: 'Chờ phần tử', fields: [['locatorType', 'Cách tìm', 'locatorType'], ['locator', 'Chữ / tên / XPath / selector', 'text'], ['role', 'Role (khi tìm theo role)', 'text'], ['index', 'Vị trí từ 0 (nếu trùng)', 'number'], ['timeoutMs', 'Timeout (ms)', 'number']] },
  click: { label: 'Click phần tử', fields: [['locatorType', 'Cách tìm', 'locatorType'], ['locator', 'Chữ / tên / XPath / selector', 'text'], ['role', 'Role (khi tìm theo role)', 'text'], ['index', 'Vị trí từ 0 (nếu trùng)', 'number'], ['timeoutMs', 'Timeout (ms)', 'number']] },
  type: { label: 'Nhập chữ', fields: [['locatorType', 'Cách tìm', 'locatorType'], ['locator', 'Chữ / tên / XPath / selector', 'text'], ['role', 'Role (khi tìm theo role)', 'text'], ['index', 'Vị trí từ 0 (nếu trùng)', 'number'], ['text', 'Nội dung nhập', 'text'], ['clear', 'Xóa nội dung cũ (true/false)', 'boolean'], ['timeoutMs', 'Timeout chờ ô nhập / con trỏ (ms)', 'number']] },
  setDate: { label: 'Click và nhập ngày', fields: [['locatorType', 'Cách tìm', 'locatorType'], ['locator', 'Ô ngày tháng năm', 'text'], ['role', 'Role (khi tìm theo role)', 'text'], ['index', 'Vị trí từ 0 (nếu trùng)', 'number'], ['value', 'Ngày (YYYY-MM-DD hoặc biến)', 'date'], ['format', 'Định dạng cho input text', 'dateFormat'], ['timeoutMs', 'Timeout (ms)', 'number']] },
  setTime: { label: 'Click và nhập giờ', fields: [['locatorType', 'Cách tìm', 'locatorType'], ['locator', 'Ô giờ phút', 'text'], ['role', 'Role (khi tìm theo role)', 'text'], ['index', 'Vị trí từ 0 (nếu trùng)', 'number'], ['value', 'Giờ (HH:mm hoặc biến)', 'time'], ['timeoutMs', 'Timeout (ms)', 'number']] },
  upload: { label: 'Upload file', fields: [['locatorType', 'Cách tìm nút / input file', 'locatorType'], ['locator', 'Nút mở chọn file (click trước), hoặc input[type=file]', 'text'], ['role', 'Role (khi tìm theo role)', 'text'], ['index', 'Vị trí từ 0 (nếu trùng)', 'number'], ['filePath', 'Đường dẫn file đầy đủ', 'text'], ['folder', 'Thư mục lưu trữ (có thể dùng biến)', 'text'], ['filename', 'Tên file trong thư mục', 'text'], ['timeoutMs', 'Timeout chờ ô file (ms)', 'number'], ['waitAfterMs', 'Chờ sau khi chọn file (ms)', 'number']] },
  scroll: { label: 'Cuộn trang', fields: [['pixels', 'Số pixel', 'number'], ['times', 'Số lần', 'number'], ['intervalMs', 'Khoảng cách (ms)', 'number']] }
};
for (const action of ['openUrl', 'click', 'type', 'setDate', 'setTime', 'upload', 'waitFor']) {
  actions[action].fields.push(
    ['navigationTimeoutMs', 'Timeout tải trang / kết quả (ms, mặc định 30000)', 'number'],
    ['completion.locatorType', 'Điều kiện hoàn tất: cách tìm', 'locatorType'],
    ['completion.locator', 'Chờ phần tử kết quả (tùy chọn)', 'text'],
    ['completion.role', 'Role của phần tử kết quả', 'text'],
    ['completion.state', 'Trạng thái cần chờ', 'conditionState']
  );
}
actions.openUrl.fields.push(['settleMs', 'DOM ổn định (ms, mặc định 350; 0 để bỏ qua)', 'number']);
actions.click.fields.push(['settleMs', 'DOM ổn định sau click (ms, mặc định 0)', 'number']);
actions.upload.fields.push(
  ['pageId', 'UUID page trong Content Manager (nếu có)', 'text'],
  ['pageName', 'Tên page đích (khuyến nghị)', 'text'],
  ['pageUrl', 'URL page đích (nên dùng biến)', 'text'],
  ['platform', 'Nền tảng (ví dụ Facebook)', 'text'],
  ['publicationDesc', 'Mô tả lưu trong kho nội dung', 'text'],
  ['folderTag', 'Tag thư mục (mặc định automation)', 'text']
);
const defaults = {
  splitVideo: { directory: 'D:\\Videos', mode: 'byCount', count: 2, duration: '02:00:00', cutMode: 'accurate' },
  downloadVideo: { url: '', directory: 'D:\\Videos', quality: 1080, language: 'vi', downloadTimeoutMs: 1800000 },
  closeTab: {},
  openUrl: { url: 'https://www.facebook.com/' }, openFolder: { path: 'C:\\Users\\Administrator\\Downloads' },
  wait: { ms: 1000 }, waitFor: { locatorType: 'text', locator: 'Tiếp', timeoutMs: 5000 },
  click: { locatorType: 'role', role: 'button', locator: 'Tiếp', timeoutMs: 5000 },
  type: { locatorType: 'placeholder', locator: 'Tìm kiếm', text: '', clear: true },
  setDate: { locatorType: 'css', locator: 'input[type=date]', value: '', format: 'DD/MM/YYYY' },
  setTime: { locatorType: 'css', locator: 'input[type=time]', value: '' },
  upload: { locatorType: 'css', locator: '', filePath: '' },
  scroll: { pixels: 650, times: 3, intervalMs: 2500 }
};

export { actions, defaults };
