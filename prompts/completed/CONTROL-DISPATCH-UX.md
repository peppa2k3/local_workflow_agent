# Điều phối giữa ba trang Control Server

- Tái hiện bằng cách chọn máy thứ hai và kịch bản trong Kho video, chọn video rồi quay về Thiết bị. Chọn thêm clip local hoặc kịch bản kho và chuyển trang bằng thanh điều hướng.
- Mong đợi giữ đúng đích, profile, lịch, biến, clip tương thích và phiên bản kịch bản. Không gửi nhầm khi đích đổi hoặc thử lại sau lỗi một phần. Thu gọn bố cục cả ba trang.
- Đã sửa các trang Thiết bị, Kho video và Scenario Pool. Bổ sung `tests/control-dispatch.js` vào `npm run test:remote`.
- Kiểm tra bằng Chromium, HTTP và SQLite tạm với hai máy mô phỏng. Đã thử đổi máy, giữ profile, biến, clip, hẹn giờ, chặn nguồn xung đột, từ chối phiên bản cũ và thử lại sau khi mất phản hồi. Kiểm tra tràn ngang ở 320, 390, 768, 1024 và 1280 px.
