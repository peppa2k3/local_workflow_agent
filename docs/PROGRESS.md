# Trạng thái hiện tại

| Mục | Trạng thái |
| --- | --- |
| Ba app triển khai độc lập | Hoàn tất; launcher/path legacy giữ tương thích. |
| Remote | HTTP polling local ↔ control server. |
| Scenarios pool | Trang riêng /scenarios-pool; kho JSON theo tài khoản trên server; gửi bản chụp đến nhiều local/profile qua polling, có quyền nhận riêng tại local. |
| Editor kho server | Editor bước và biến theo UI local, metadata action/defaults đồng nhất; JSON hai chiều, clone bản nháp và lịch chạy. |
| Migration | Có port guard và kiểm tra xung đột; chạy sau khi dừng agent. |
| Kiểm chứng refactor gần nhất | npm test, standalone app, migration, cú pháp JS/PowerShell và Compose config pass. |
| Docker image | Chưa build trong đợt refactor: Docker daemon không chạy. |
| Tài liệu | Gộp kiến trúc/module/remote vào [README](../README.md); bỏ bản trùng và lịch sử dài. |

Lệnh vận hành: [README](../README.md). Hợp đồng bảo trì: [PROJECT_CONTEXT](PROJECT_CONTEXT.md). Công việc chi tiết: `prompts/processing/`, `prompts/completed/` tại gốc repo.

## Chẩn đoán remote v5

- Webserver hiển thị phiên bản agent và phiên bản giao thức extension thực tế theo profile (máy cũ có thể chưa báo phiên bản).
- Lệnh bị từ chối trước khi chạy báo đúng nhóm lỗi: quyền, bản kịch bản, biến, giao việc, clip hoặc chuẩn bị workflow. Bước thiếu bằng chứng hiện lý do cố định thay vì gửi ngoại lệ/đường dẫn riêng tư từ máy local.
- Nếu server mới nhưng extension cũ, cập nhật và reload extension, rồi làm mới tab đích. Không tự chạy lại khi bước đăng chưa xác minh.

- Tương thích 2 dạng Reels cũ: nhận đúng chuỗi thao tác cũ (direct/indirect), chuẩn bị các bước v5 trong bộ nhớ, giữ biến/profile/đích đăng và nhãn upload của máy. Không ghi đè JSON đã lưu. Kịch bản tự tùy chỉnh không khớp vẫn bị chặn và cần điều kiện xác nhận.
