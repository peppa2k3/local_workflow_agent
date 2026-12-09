# Scenarios pool

- Yêu cầu: kho JSON trên control-server để dùng chung và gửi chạy trên nhiều local.
- Trước thay đổi: server chỉ liệt kê metadata các scenario đã có tại local.
- Kết quả: kho theo tài khoản, tạo/nhập/sửa/xóa có revision; chọn nhiều thiết bị/profile; chạy bản chụp qua polling và luồng workflow hiện có; local cấp quyền riêng, mặc định tắt.
- Xác minh: npm test pass; tests/scenarios-pool.js (auth, phân tách tài khoản, revision, snapshot, polling, xác nhận lỗi, thu hồi quyền, chống replay, engine thật); tests/scenarios-pool-web.js (lưu/xóa, gửi hai local, biến, desktop/mobile); bộ remote hiện có; build hai dashboard; node --check.
- Trạng thái: hoàn tất.
