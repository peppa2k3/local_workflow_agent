# Control Center layout và luồng liên kết

Yêu cầu: cải thiện điều hướng và luồng giữa Thiết bị, Kho video và Scenario Pool theo control-server-demo.html.

Hiện có: Thiết bị có ghép, quyền, chọn profile/scenario, chạy/lịch, tác vụ local, xác nhận và lịch sử; Kho video có tìm/lọc/chọn nhiều, trạng thái, xóa, giao thủ công và giao tự động, quota; Scenario Pool có danh sách, editor, JSON, biến/bước, gửi nhiều máy, lịch.

Giao video thủ công hiện chọn profile rảnh tự động và không hỗ trợ lịch hoặc chọn profile; job giữ liên kết video và trạng thái used chỉ cập nhật theo kết quả. Chạy scenario thường cho phép chọn profile/lịch và biến. Profile và scenario được local cho phép qua metadata, quyền được kiểm tra lại khi chạy.

Đã làm: tìm thiết bị, thu gọn ghép máy, gom cài đặt tự động/quota, liên kết đến kho video và pool. Bản nháp giao việc được lưu theo tài khoản trong sessionStorage khi chuyển từ thiết bị sang kho video hoặc Scenario Pool, rồi khôi phục thiết bị, profile, scenario, biến, clip và lịch khi quay lại. Chọn video từ kho gắn ID bản ghi vào lệnh, kiểm tra chủ sở hữu/trạng thái video phía server và liên kết lệnh vào video trong transaction. Lệnh dùng kịch bản pool đi qua cùng form chọn profile, biến, chạy ngay/đặt lịch và xác nhận. Thêm thông báo nếu thiết bị, profile, scenario hoặc revision pool đã đổi.

Giao video thủ công cũ từ menu hàng loạt vẫn dùng API assignment tự chọn profile rảnh và chưa nhận profile/lịch do API đó không hỗ trợ. Luồng chọn video mới đi qua form Thiết bị nên dùng profile và lịch của API run. Trạng thái job vẫn lấy từ xác nhận local/server.

Kiểm tra: `npm run build --prefix control-server`, `node tests/scenarios-pool-web.js` và `npm test`. Bộ test toàn dự án bao gồm luồng Scenario Pool, Remote, video library, lịch, responsive và các bài test agent. Luồng E2E mới nhất về quay lại với draft video và draft pool chưa có kiểm thử tự động riêng.
