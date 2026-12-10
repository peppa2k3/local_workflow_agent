# Control Center layout và luồng liên kết

Yêu cầu: cải thiện điều hướng và luồng giữa Thiết bị, Kho video và Scenario Pool theo control-server-demo.html.

Hiện có: Thiết bị có ghép, quyền, chọn profile/scenario, chạy/lịch, tác vụ local, xác nhận và lịch sử; Kho video có tìm/lọc/chọn nhiều, trạng thái, xóa, giao thủ công và giao tự động, quota; Scenario Pool có danh sách, editor, JSON, biến/bước, gửi nhiều máy, lịch.

Giao video thủ công hiện chọn profile rảnh tự động và không hỗ trợ lịch hoặc chọn profile; job giữ liên kết video và trạng thái used chỉ cập nhật theo kết quả. Chạy scenario thường cho phép chọn profile/lịch và biến. Profile và scenario được local cho phép qua metadata, quyền được kiểm tra lại khi chạy.

Đã làm: tìm thiết bị, thu gọn ghép máy, gom cài đặt tự động/quota, liên kết đến kho video và pool. Kiểm tra: build, remote-web, video-library. npm test đã chạy nhưng dừng tại kiểm thử video-library chưa mở nhóm cài đặt; đã cập nhật test và chạy lại riêng thành công.

Còn lại: luồng chọn video qua lại giữ draft, điều hướng từ pool tới luồng giao việc chung, xác nhận giao việc và test toàn bộ các luồng theo yêu cầu. Cần thiết kế kỹ để bảo toàn liên kết video/job và không mô phỏng chọn profile cho API giao video hiện tại.
