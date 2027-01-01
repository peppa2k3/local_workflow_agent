# Adapter Playwright cho core v6

Bước 2. Cần một adapter chạy được trên Chromium tách biệt để kiểm tra hai layout, stage đổi nhưng giữ node, thay node nhưng stage giữ nguyên và mất ACK. Mọi thao tác chỉ thực hiện trong một frame đã liên kết. Dùng fixture nội bộ và kiểm tra số lần gọi bằng bộ đếm độc lập.

Đã thực hiện với package Playwright tách riêng. Kiểm tra bằng `npm run test:core` và `npm run test:core:browser`. Kết quả cục bộ trên Chrome Headless Shell gồm 43 test core và 13 test DOM qua. Tách trạng thái chắc chắn chưa gửi khi đích đổi trong lúc duyệt. Giữ launcher v5 và extension hiện hành.
