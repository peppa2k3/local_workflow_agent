# Bước 3 — Chrome MV3

Core v6 mới chạy trong context Playwright. Cần chạy hai layout trên extension thật qua agent local, phân biệt node thay mới và stage đổi, hỗ trợ đối soát chỉ đọc khi mất ACK. Duy trì giao thức v5 mặc định, dùng profile thử nghiệm và origin cho phép. Kiểm thử transport, dashboard, worker thật và fallback v5.

Đã tạo transport, adapter, dashboard và test với agent local. Chạy npm run test:mv3 để kiểm tra claim, worker đổi, dừng và khôi phục SQLite. Chạy npm run test:mv3:browser để kiểm tra extension unpacked trên Chromium. v6 mặc định tắt.
