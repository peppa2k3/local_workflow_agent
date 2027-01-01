# Engine v6 trên Chrome MV3

Bản thử nghiệm kết nối [Core v6](../engine-core/README.md) với extension qua agent local. Dùng trong bản checkout đầy đủ trên Node.js 24. Agent v5, launcher, CSS selector cũ và dashboard cũ vẫn là mặc định. Không cần Playwright để chạy adapter MV3.

## Bật trên Windows

1. Chạy `npm ci` rồi `npm run build:mv3` tại gốc repo.
2. Trong profile Chrome thử nghiệm, mở `chrome://extensions` và nạp hoặc reload thư mục `chrome-reels-extension`. Bản 5.1.0 giữ bridge v5 và bổ sung khả năng nhận lệnh v6. Sao chép ID hiển thị trong Options.
3. Đặt ba biến bên dưới trong file môi trường agent đang sử dụng. Thay các giá trị mẫu. Mỗi origin gồm giao thức, tên miền và cổng nếu có, không chứa đường dẫn, dấu gạch chéo cuối hoặc wildcard. Chỉ thêm ứng dụng đã cho phép tự động hóa.
4. Khởi động lại bằng `node local-agent.js`. Trong Options chọn đúng profile. Mở trang đích, sau đó vào [Engine v6 trên máy local](http://127.0.0.1:34719/v6). Nếu cần, tải lại trang đích sau khi cập nhật extension.

```dotenv
LOCAL_AGENT_V6=1
LOCAL_AGENT_V6_EXTENSION_ID=abcdefghijklmnopabcdefghijklmnop
LOCAL_AGENT_V6_ORIGINS=https://app.example.test,https://staging.example.test
```

## Chạy và đối soát

1. Chọn profile, origin và mẫu một hoặc hai lần Tiếp. Chỉ mở một tab cùng origin hoặc nhập ID tab chính xác. Frame mặc định là 0. Frame con cần cùng origin với tab chính.
2. Kiểm tra mã yêu cầu và JSON. Giữ lại cả hai để đối soát sau sự cố. Với ứng dụng có biên nhận, dùng mã yêu cầu đã được ứng dụng liên kết với nghiệp vụ.
3. Chọn **Kiểm tra trên Chrome**. Đọc lại mã bản nháp, stage, tab và frame. Phiếu xem trước có hiệu lực hai phút, gắn với một worker và chỉ sử dụng được một lần. Sửa cấu hình cần kiểm tra lại.
4. Nếu có bước Đăng cuối, đánh dấu phê duyệt rồi bấm **Chạy kịch bản**. Dừng khi chưa gửi sẽ hủy lệnh. Sau khi gửi, dừng có thể để lại kết quả chưa xác minh.
5. Nếu hiện **Chờ đối soát**, giữ nguyên tab, document, profile, intentId và JSON. Kiểm tra lại rồi chọn **Chỉ đối soát**. Chế độ này không phát thao tác. Khi đã xác minh, nếu còn bước chưa chạy, kiểm tra lại trước khi tiếp tục.
6. Khi không còn bằng chứng hoặc document đã thay đổi, giữ nguyên journal và kiểm tra lịch sử ở ứng dụng đích. Bản này chưa hỗ trợ xác nhận thủ công sau khi mất document. Không khởi tạo intent mới hoặc xóa dữ liệu để lặp lại bước chưa rõ kết quả. Profile còn hàng chờ trong SQLite vẫn chặn chạy v5 sau khi tắt v6.

## Phạm vi tích hợp

- Chỉ nhận lệnh từ dashboard local có phiên đăng nhập hợp lệ. Worker phải khớp ID extension đã cấu hình, profile, client và phiên worker. Bridge quảng bá `engineV6: 1` qua `/next`. Claim chỉ được cấp một lần trước click. Worker không nhận mã JavaScript hoặc selector tùy ý.
- Adapter dùng hợp đồng [DOM cho ứng dụng thử nghiệm](../playwright-adapter/README.md). Vùng khai báo `data-testid`, `data-wf-entity`, `data-wf-stage`. Mỗi stage cần marker hiển thị. Nút có tên chính xác và `data-wf-action="navigate"` hoặc `"publish"`. Chỉ hỗ trợ điều hướng bằng nút và một bước Đăng cuối có biên nhận. Tín hiệu cần tồn tại đủ lâu để đọc lại.
- Extension sử dụng `chrome.scripting` trong isolated world của document đã chọn. Nút phải đang hiển thị, không bị che và giữ nguyên vị trí khi gửi. Lệnh `HTMLElement.click()` tạo sự kiện tổng hợp, không dùng cho trang đòi thao tác thật của người dùng. Không sao chép cookie hoặc nội dung trang vào trace.
- Hai mẫu dùng SPA có dữ liệu kiểm chứng. Trang Facebook thật chưa có bộ nhận diện v6 riêng. Luồng upload, nhập mô tả và các kịch bản Reels v5 vẫn dùng bộ thực thi cũ.
- Tắt thử nghiệm bằng `LOCAL_AGENT_V6=0` và khởi động lại sau khi đã xử lý các bước chờ.

## Kiểm thử

```sh
npm run test:mv3
npx playwright install chromium --no-shell
npm run test:mv3:browser
```

Bài test trình duyệt chạy extension unpacked trong profile tạm, agent loopback có xác thực và trang mô phỏng. Nó kiểm tra số click, hai layout, đích trùng, biên nhận xuất hiện muộn, khóa v5 và đường dẫn đối soát.
