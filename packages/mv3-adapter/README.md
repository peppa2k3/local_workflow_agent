# Engine v6 trên Chrome MV3

Bản thử nghiệm kết nối [Core v6](../engine-core/README.md) với extension qua agent local. Dùng trong bản checkout đầy đủ trên Node.js 24. Agent v5, launcher, CSS selector cũ và dashboard cũ vẫn là mặc định. Không cần Playwright để chạy adapter MV3.

## Bật trên Windows

1. Chạy `npm ci` rồi `npm run build:mv3` tại gốc repo.
2. Trong profile Chrome thử nghiệm, mở `chrome://extensions` và nạp hoặc reload thư mục `chrome-reels-extension`. Bản 5.3.0 giữ bridge v5 và hỗ trợ ghi thao tác v6. Sao chép ID hiển thị trong Options.
3. Đặt ba biến bên dưới trong file môi trường agent đang sử dụng. Thay các giá trị mẫu. Mỗi origin gồm giao thức, tên miền và cổng nếu có, không chứa đường dẫn, dấu gạch chéo cuối hoặc wildcard. Chỉ thêm ứng dụng đã cho phép tự động hóa.
4. Khởi động lại bằng `node local-agent.js`. Trong Options chọn đúng profile. Mở trang đích, sau đó vào [Engine v6 trên máy local](http://127.0.0.1:34719/v6). Nếu cần, tải lại trang đích sau khi cập nhật extension.

```dotenv
LOCAL_AGENT_V6=1
LOCAL_AGENT_V6_EXTENSION_ID=abcdefghijklmnopabcdefghijklmnop
LOCAL_AGENT_V6_ORIGINS=https://app.example.test,https://staging.example.test
```

## Bước 4 · Ghi và sửa kịch bản

Có thể thử ngay trên máy local. Dùng `LOCAL_AGENT_V6_ORIGINS=http://127.0.0.1:34720` khi làm theo hướng dẫn bật v6 bên trên. Chạy `npm run demo:v6` trong terminal thứ hai rồi mở [trang demo](http://127.0.0.1:34720/) bằng profile đã nạp extension. Đăng ở đây chỉ tạo biên nhận giả lập trong tab. Dừng demo bằng Ctrl+C.

1. Chọn **Tiếp → Đăng** hoặc **Tiếp → Tiếp → Đăng** trên trang demo. Mở dashboard `/v6`, chọn profile và origin tương ứng. Giữ vùng ghi `draft-dialog`.
2. Chọn **Ghi thao tác** rồi chờ thông báo đang ghi. Quay sang trang demo, tự bấm các nút theo thứ tự. Sau mỗi lần bấm, chờ màn hình ổn định. Trên trang khác, mọi thao tác bạn bấm đều có hiệu lực thật.
3. Chọn **Dừng và xem gợi ý**. Nếu đúng, chọn **Áp dụng vào trình sửa** để thay kịch bản hiện tại. Chọn **Bỏ gợi ý** để giữ nguyên kịch bản cũ. Bản ghi không cấp quyền chạy hoặc quyền Đăng.
4. Kiểm tra từng bước, đặc biệt là hai lần Tiếp dùng chung một nút. Có thể thêm, nhân đôi, đổi thứ tự, xóa hoặc sửa JSON. Mã bước Đăng phải khớp `data-wf-step` trên biên nhận, ở demo là `published`. Mỗi lần sửa làm mất hiệu lực xác nhận trong giao diện. Trình biên tập và API chuẩn bị dùng chung bộ kiểm tra.
5. **Lưu nháp** ghi đè một bản cho cặp profile và origin trong localStorage của trình duyệt mở dashboard. Có thể lưu khi thiếu điều kiện nhưng cấu trúc phải mở được bằng trình sửa. Không lưu mã yêu cầu, biên nhận, vé chạy hay phê duyệt. Tránh đưa dữ liệu nhạy cảm vào nhãn hoặc JSON. Sao chép JSON nếu muốn giữ nhiều phiên bản.
6. Trên trang demo, chọn **Tạo bản nháp mới**, sao chép mã yêu cầu mới vào dashboard, giữ đúng mẫu chuyển màn hình đã ghi rồi làm theo phần chạy bên dưới. Dùng mã mới cho mỗi bản nháp mới. Chỉ đặt lại demo sau khi đã xử lý xong bước chờ đối soát, nếu có.

Phiên ghi tối đa 120 giây và 32 nút. Trong lúc ghi, profile bị khóa với v5 và v6. Nếu mất kết nối khi dừng, hãy để phiên hết hạn. Rời document, đổi bản nháp, vượt giới hạn hoặc hủy ghi có thể làm mất bản ghi. Bridge chỉ nghe click thật trên nút được khai báo trong vùng đã chọn. Không ghi phím, giá trị ô nhập hay ảnh màn hình. Tên nút, stage và marker được lấy từ ứng dụng, cần kiểm tra trước khi áp dụng.

Tại click tiếp theo hoặc khi dừng, trình ghi đọc lại stage và các marker đang hiện trong cùng vùng. Chỉ đề xuất marker khi có đúng một marker mới và stage đã đổi. Nút trùng tên hoặc thiếu bằng chứng cần sửa tay trước khi kiểm tra trên Chrome. Việc ghi không thay cho xác minh kết quả khi chạy.

## Bước 5 · Đối chiếu ảnh bằng OCR

Mặc định agent tắt chụp ảnh. Muốn thử OCR trên Windows, cài Tesseract 5 từ nguồn tin cậy, thêm thư mục chứa `tesseract.exe` vào PATH của tiến trình chạy agent, mở lại terminal rồi kiểm tra `tesseract --version` và `tesseract --list-langs`. Demo dùng dữ liệu `eng`. Muốn đọc tiếng Việt cần thêm `vie`. Đặt `LOCAL_AGENT_V6_VISION=1` cùng các biến v6, build lại adapter, reload extension 5.3.0 và khởi động lại agent. Không có dịch vụ OCR từ xa.

Trên trang demo, mỗi màn hình có nhãn chữ công khai riêng. Trong **Từng bước**, chọn **Đối chiếu ảnh bằng OCR → Bắt buộc**, nhập vùng `panel`, chọn tiếng Anh và điền hai nhãn đúng với bước. Thử ngưỡng 80 trên demo. Mặc định của engine là 85. Đây là điểm từ Tesseract, không phải xác suất quy trình thành công.

| Màn hình | Nhãn OCR trên demo |
| --- | --- |
| EDIT | Editing |
| DETAILS | Details |
| REVIEW | Review |
| PUBLISHED | Published |

Ví dụ cho bước Tiếp của mẫu trực tiếp. Đặt thuộc tính `visualEvidence` cùng cấp với `action`.

```json
{
  "visualEvidence": {
    "mode": "required",
    "roi": "panel",
    "language": "eng",
    "minConfidence": 80,
    "before": "Editing",
    "after": "Review"
  }
}
```

- **Tắt** bỏ thuộc tính này. **Bổ sung** (`optional`) dùng điều kiện trang khi ảnh không có hoặc OCR không chắc. **Bắt buộc** (`required`) cần OCR khớp cả trước và sau. Cả hai chế độ đều dừng nếu OCR đủ điểm nhưng chữ khác dự kiến. Hãy dùng chế độ bắt buộc nếu cần chặn cả trường hợp không đọc được.
- Chỉ chọn một nhãn văn bản một dòng không nhạy cảm trong đúng vùng, ví dụ `<div data-wf-visual="panel" data-wf-public="true">Review</div>`. Không đánh dấu công khai vùng có tài khoản, nội dung người dùng, thông tin xác thực hoặc trường nhập liệu. Nhãn cần nằm trọn trong viewport của frame chính, rộng 12–512 và cao 10–128 pixel CSS, không bị che hoặc chứa phần tử con. Không chụp iframe, khu vực `data-wf-private` hoặc ô nhập.
- Extension dùng quyền debugger hiện có để chụp vùng nhỏ trên chính tab đã chọn. Chrome có thể hiển thị thông báo debugger. Ảnh PNG tối đa 48 KiB đi qua loopback đến Tesseract trong bộ nhớ. Agent không lưu ảnh hoặc chữ nhận dạng trong journal và trace. Nhãn kỳ vọng do người dùng nhập vẫn là một phần của JSON đã lưu. Chỉ dùng trên ứng dụng thử nghiệm được tin cậy.
- Tesseract đọc một dòng. Engine so khớp toàn bộ dòng sau khi chuẩn hóa Unicode, kiểu chữ và khoảng trắng, giữ nguyên dấu tiếng Việt. Điểm của dòng là điểm thấp nhất trong các từ. Xem `OCR_BEFORE` và `OCR_AFTER` trong kết quả để phân biệt `match`, `visual_unavailable`, `visual_uncertain`, `visual_conflict`.
- Mỗi lần bấm cần marker mới, duy nhất và đúng màn hình. Dấu hiệu đã xác minh phải còn khi bắt đầu bước kế. Engine chờ trạng thái tải có khai báo trong thời hạn của bước. Nếu có hộp thoại chặn, xử lý trên trang rồi xem lại trạng thái. Khi đã gửi click, chỉ đối soát bằng mã yêu cầu và kịch bản cũ. Chữ hoặc ảnh giống nhau không xác nhận đã Đăng.
- Có thể nhập mã nút ổn định vào `action.target.testId`. Nếu có mã, tên và mã phải cùng trỏ tới một nút duy nhất. Khi không có tên nào khớp, chỉ bước điều hướng được tìm lại bằng mã duy nhất trong đúng vùng. Xem `LOCATED_BY_TEST_ID` trong trace. Bước Đăng luôn cần đúng tên, phê duyệt và biên nhận.

## Bước 6 · Mở lại đúng bước sau gián đoạn

Sau khi mất phản hồi, dừng giữa chừng hoặc tải lại dashboard, chọn đúng profile rồi bấm **Mở lại đúng bước**. Lưu nháp riêng trước nếu còn thay đổi trong trình sửa. Agent đọc phiên bản kịch bản đã dùng, điền lại intentId, origin, tab và frame rồi chọn bước cần kiểm tra. Việc mở lại không tương tác với Chrome, không khôi phục vé chạy hoặc quyền Đăng.

| Dashboard | Cần làm |
| --- | --- |
| Cần đối soát trước khi chạy tiếp | Giữ tab gốc, chọn **Kiểm tra trên Chrome** rồi **Chỉ đối soát**. Engine chỉ đọc. Nếu thiếu bằng chứng, bước vẫn chờ. |
| Kịch bản chưa hoàn tất | Bước trước đã xác nhận. Kiểm tra lại màn hình và mã bản nháp, duyệt Đăng nếu cần rồi chọn **Tiếp tục từ bước đã lưu**. Các bước đã xác nhận được bỏ qua. |
| Mã yêu cầu xung đột | Phiên bản JSON, profile, tab, frame, document hoặc bản nháp khác với lần đầu. Đừng tạo mã mới để thử đăng lại. Kiểm tra bản gốc và lịch sử ứng dụng. |

Khi xác nhận xong một bước chờ và còn bước kế tiếp, dashboard yêu cầu thêm một lần kiểm tra. Không tự chạy tiếp sau đối soát. Nếu tab đích đã tải lại, document mới không thể thay cho document cũ. Giữ journal để điều tra. Phiên bản này chưa có cơ chế tự chuyển sang tab hoặc document mới.

**Dữ liệu local.** Mốc khôi phục tách khỏi bản nháp của trình duyệt. Khi chuẩn bị gửi thao tác, agent ghi kịch bản đã biên dịch vào SQLite cùng giao dịch tạo khóa chống lặp. Lỗi ghi làm dừng trước click. Chỉ lưu một mốc gần nhất cho mỗi profile. Khi không còn bước chờ, bắt đầu gửi một kịch bản mới cùng profile có thể thay mốc dở cũ. Khi bước cuối được xác nhận hoặc thao tác kết thúc bằng bằng chứng từ chối hay không có hiệu lực, bản sao khôi phục được gỡ khỏi bảng. Lịch sử chống lặp vẫn được giữ.

SQLite lưu JSON gồm tên nút, mã bước và chữ kỳ vọng, cùng mã yêu cầu trong journal. Tránh nhập bí mật vào các trường đó. Mốc không chứa ảnh, OCR thực đọc, thông tin phê duyệt, cookie hoặc nội dung trang. Mốc chỉ có từ phiên bản này. Với các bước chờ từ phiên bản cũ hãy dùng lại JSON và mã yêu cầu gốc.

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

Cần Tesseract và dữ liệu tiếng Anh cho bài test OCR trên extension. Bài test trình duyệt chạy extension unpacked trong profile tạm, agent loopback có xác thực và trang mô phỏng. Bộ kiểm thử ghi hai mẫu trên trang demo, mở lại bản nháp lỗi, sửa và chạy lại. Các ca khác kiểm tra số click, đích trùng, đổi bản nháp, vẽ lại nút trên cùng màn hình, biên nhận đến muộn, khóa v5 và đường dẫn đối soát.
