# Hybrid Step Engine v6

Bước 1. Hai fixture cần phân biệt chuyển stage thật khi giữ nút với việc dựng lại nút nhưng vẫn ở stage cũ. Mục tiêu là có package TypeScript dùng chung, kiểm tra kịch bản trước mọi thao tác, đối chiếu kết quả sau lỗi và giữ nguyên ba ứng dụng v5. Kiểm chứng bằng test theo hợp đồng cùng bộ test tại gốc repo.

Đã hoàn thành core độc lập. Chạy `npm run test:core` trên Node.js 24 để tái hiện. 42 test qua, bao gồm khởi động lại sau prepare, dispatch và commit, mất ACK, hai layout mô phỏng, sai đối tượng, tranh chấp SQLite và hủy tác vụ. Chrome thật được kiểm tra riêng qua CI.
