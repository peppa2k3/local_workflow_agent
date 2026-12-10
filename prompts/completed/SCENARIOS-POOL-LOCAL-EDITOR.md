# Local scenario editor UX on server

Yêu cầu: sao chép logic UI/UX trang Kịch bản local vào Scenarios pool.

Triển khai: tái sử dụng danh mục action, field và defaults từ controller local; editor React cho metadata, biến/tham chiếu, bước gọn mở/thu, đổi thứ tự/xóa và cấu hình nâng cao. Đồng bộ hai chiều JSON, bảo toàn trường chưa biết. Clone tạo bản nháp riêng; lịch chạy sử dụng API server hiện có. Picker Chrome, Windows file và thư mục clip vẫn thuộc local.

Kiểm chứng: build, node --check, kiểm thử UI thao tác bước/biến và roundtrip JSON, toàn bộ npm test.

Trạng thái: hoàn tất. npm test, build, node --check và kiểm thử editor desktop/mobile đều pass.
