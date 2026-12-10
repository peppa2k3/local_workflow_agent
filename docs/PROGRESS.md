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
