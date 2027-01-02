# Bước 4 · Biên tập và ghi thao tác v6

Mở /v6 với một SPA thử nghiệm có hai lần bấm Tiếp trên cùng node. Hiện người vận hành phải tự viết JSON. Cần ghi thao tác chủ động theo profile và tài liệu, xem lại gợi ý, sửa từng bước, lưu nháp và báo lỗi qua cùng compiler trước khi chạy. Thử cả đường trực tiếp, gián tiếp, thiếu bằng chứng và khóa v5 khi ghi.

Đã triển khai trên feature/v6-hybrid-engine. Các kiểm thử trong packages/mv3-adapter/test và tests/v6-mv3.mjs kiểm tra phiên ghi, bản nháp, duyệt lại, chạy trên demo, nút trùng và chuyển màn hình. npm test và 13 kiểm thử adapter Playwright đã qua ở máy thử.
