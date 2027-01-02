# Local Workflow Automation

Dự án chạy kịch bản theo từng Chrome profile trên Windows. Máy local thực thi các bước và lưu file video. Control Server trên VPS nhận metadata, quản lý hàng đợi và trả lệnh khi local kết nối ra ngoài qua HTTPS. Dashboard local dùng cổng loopback 34719.

**Bản 5.0.0** cập nhật quy trình xử lý lỗi. Bước bắt buộc gặp lỗi sẽ dừng khi hết thời gian xác nhận. Xem [hướng dẫn nâng cấp, hai mẫu Reels và cách đối soát](local-workflow-agent/docs/SCENARIOS.md#chạy-hai-mẫu-reels-trên-v5) trước khi chạy với tài khoản thật.

| Bạn muốn làm gì? | Mở tài liệu |
| --- | --- |
| Cài agent, nạp extension và chạy kịch bản đầu tiên | [Hướng dẫn local](guides-local.md) |
| Chuẩn bị VPS, cấu hình HTTPS, chạy server và tạo tài khoản | [Hướng dẫn server](guides-server.md) |
| Tạo SSH key, khai báo GitHub Actions và phát hành | [Hướng dẫn deploy](guides-deploy.md) |
| Tra cứu profile, scanner, CLI/API và dữ liệu local | [Local Workflow Agent](local-workflow-agent/README.md) |
| Tra cứu lịch sử lệnh, quyền thiết bị và kho video | [Control Server](control-server/README.md) |

**Phát triển.** Tại gốc repo, chạy `npm ci` rồi `npm test`. Kiểm tra extension bằng `npm run test:extension` và đóng ZIP bằng `npm run package:extension`. Dùng profile trình duyệt riêng cho kiểm thử. Các launcher gốc là `node local-agent.js` và `node remote-control.js`.

## Phát triển v6

[Hybrid Step Engine](packages/engine-core/README.md) là package thử nghiệm độc lập trên Node.js 24. Sau `npm ci`, chạy `npm run test:core` để biên dịch TypeScript và kiểm thử. Các launcher hiện tại vẫn chạy v5.

[Adapter Playwright v6](packages/playwright-adapter/README.md) kiểm tra chuyển màn hình trên trang mô phỏng riêng. Chạy `npm run test:core:browser` sau khi cài Chromium. Lệnh `npm run test:extension` chạy cả kiểm thử MV3 hiện hành và adapter v6.

[Bước 3–6 · Chrome MV3, trình ghi, OCR và khôi phục kịch bản v6](packages/mv3-adapter/README.md) có thể bật riêng cho các origin thử nghiệm. Xem cách build, cấu hình ID extension và xử lý bước chờ đối soát trước khi dùng. Chạy `npm run demo:v6` để thử hai mẫu tại máy local.
