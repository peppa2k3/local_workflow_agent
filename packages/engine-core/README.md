# Hybrid Step Engine v6

Package TypeScript ESM dành cho Node.js 24. Agent, server, extension và JSON v5 vẫn dùng bộ thực thi hiện hành. Core này chỉ chạy khi ứng dụng chủ tạo `StepEngine` và truyền adapter. Mọi lệnh dưới đây chạy tại gốc repo.

```sh
npm ci
npm run build:core
npm run test:core
```

## Điểm tích hợp

| Import | Dùng ở đâu |
| --- | --- |
| `@local-workflow/engine-core/contracts` | Editor và API gọi `compileWorkflow(json)`. Kết quả lỗi có `issues[].path` và `code` để đánh dấu đúng trường. Có thể giữ JSON lỗi dưới dạng nháp. |
| `@local-workflow/engine-core` | Runner tạo `StepEngine` với `BrowserAdapter`, journal và callback phê duyệt. Trước khi chạy, runner kiểm tra lại toàn bộ dữ liệu. |
| `@local-workflow/engine-core/sqlite` | Runner mở `SqliteJournal` trên file bền vững của agent. Các bảng `v6_*` độc lập với bảng v5. Chỉ dùng `:memory:` trong test. |

Ví dụ về hợp đồng cho một lần chuyển màn hình trong cùng document.

```json
{
  "schemaVersion": 6,
  "steps": [{
    "stepId": "review",
    "action": {
      "type": "click",
      "effect": "reversible_navigation",
      "target": { "scope": "draft-dialog", "role": "button", "names": ["Tiếp", "Next"], "unique": true }
    },
    "precondition": { "stage": "EDIT" },
    "postcondition": { "stage": "REVIEW", "semanticMarker": "review-summary" },
    "policy": { "deadlineMs": 15000, "maxAttempts": 2 }
  }]
}
```

```ts
import { StepEngine, type BrowserAdapter, type Run, type Approval } from '@local-workflow/engine-core';
import { SqliteJournal } from '@local-workflow/engine-core/sqlite';

async function execute(input: unknown, binding: Run, adapter: BrowserAdapter,
                       dbFile: string, approve: Approval, stop: AbortSignal) {
  const journal = new SqliteJournal(dbFile);
  try {
    const engine = new StepEngine({ adapter, journal, approve });
    return await engine.run(input, binding, stop);
  } finally {
    journal.close();
  }
}
```

## Quy tắc cho feature mới

1. Ứng dụng chủ kiểm tra quyền và danh sách domain cho phép. Cấp một `intentId` ổn định cho cùng yêu cầu nghiệp vụ. Truyền `context` gồm `profile`, `origin`, `tabId`, `frameId`, `documentId`, `entityKey` từ nguồn đáng tin. Mỗi lần gọi nhận một `runId` riêng. Đổi contract hoặc context mà giữ intent sẽ bị chặn.
2. Adapter tự phân loại hiệu ứng và giới hạn loại action được hỗ trợ. `inspect` chỉ đọc trong đúng vùng, trả số đích khớp, trạng thái tương tác và token ngắn hạn. Adapter phải kiểm tra lại token, đích và ngữ cảnh ngay trước khi thao tác. Tôn trọng `signal` và `remainingMs`. Đăng ký quan sát trước khi phát lệnh nếu tín hiệu chỉ xuất hiện tức thời.
3. Core ghi `prepared` trước khi gọi `dispatch`. `observe` đọc trạng thái sau thao tác, kể cả khi mất ACK. Core yêu cầu cùng đối tượng, stage mới đúng và dấu hiệu ngữ nghĩa. Toast, node mới và ảnh đơn lẻ đều chưa đủ. Hiệu ứng `irreversible` còn cần phê duyệt từ host và biên nhận mới khớp intent, step, entity.
4. Hai lần thử là giới hạn tổng cho mỗi bước trong một lần chạy. Khi chưa gửi có thể tìm lại đích. Sau khi gửi chỉ được lặp điều hướng nếu nguồn đáng tin trả `no_effect` gắn đúng attempt. Thiếu phản hồi hoặc hết hạn không chứng minh điều này. Chỉ dùng `rejected` nếu đã xác minh từ chối.
5. Khi mất kết quả, giữ nguyên intent và mở lại cùng file SQLite. Bước đã commit được đọc lại, bước đang chờ chỉ đối soát. Hàng `prepared` khóa profile cho đến khi có bằng chứng. Không tự xóa hàng hoặc cấp intent mới để vượt qua trạng thái mơ hồ. Host phải duy trì một bộ điều phối cho mỗi profile và không chạy song song với v5.
6. Chỉ `SUCCEEDED` cho phép chuyển bước. Xem `reason`, `stepId` và `trace` khi nhận `BLOCKED`, `FAILED_BEFORE_DISPATCH`, `FAILED_VERIFIED`, `UNKNOWN_OUTCOME`, `CANCELLED_CONFIRMED` hoặc `NEEDS_REVIEW`. Trace gồm ID, giai đoạn, thời gian và kết luận kèm điểm OCR nếu có. Dùng ID kỹ thuật không chứa dữ liệu cá nhân.

## Kiểm chứng từng bước

Marker đích cần vắng mặt trước khi gửi và xuất hiện đúng một lần sau khi chuyển stage. Marker của bước liền trước cần còn hiển thị khi kiểm tra bước tiếp theo. Trạng thái `loading` chỉ chờ, `popup` yêu cầu kiểm tra. Trạng thái nào cũng dùng chung thời hạn của bước.

Nếu bật [đối chiếu OCR](../mv3-adapter/README.md), adapter cung cấp `capture(request, phase)` giới hạn ở vùng chữ công khai. Kết quả OCR không thể tự cấp quyền bấm hoặc thay thế dấu hiệu và biên nhận. Khi OCR khớp, adapter phải kiểm tra lại vùng gắn với attempt nếu `request.confirmVisual` bật. Sau khi đọc ảnh, engine kiểm tra lại DOM và biên nhận trước khi commit. Khi chưa rõ kết quả, chỉ được đọc lại bằng chứng trên chính đối tượng cũ.

## Giới hạn của bản alpha

Bản này hỗ trợ chuỗi chuyển stage tuyến tính trên cùng một đối tượng. Các tính năng nhập liệu cùng stage, chuyển document, chuyển profile, phê duyệt trên web và chuyển đổi JSON v5 cần tích hợp riêng. Journal lưu dấu vết băm của bằng chứng, không cung cấp bảo đảm exactly-once ở hệ thống ngoài. Mở rộng schema và test trước khi thêm loại step mới. Xem [fixture](test/fixture.mjs) và [kiểm thử sự cố](test/journal.test.mjs).

## Khôi phục trên agent local

`SqliteJournal.withRecovery(binding, workflow)` tạo journal cho một lần chạy MV3. Trong cùng giao dịch SQLite, `prepare` ghi cả khóa chống lặp và bản sao kịch bản đã biên dịch. Khi ghi kết quả, trigger SQLite giữ lại bước tiếp theo nếu có hoặc gỡ bản sao đã kết thúc. Journal thường của các adapter khác không sao chép kịch bản. Kiểm tra `compatible` tại bước xem trước và `bind` tại bước chạy dùng cùng fingerprint. Không dùng bản sao lưu như một phê duyệt. Xem [cách khôi phục trên dashboard](../mv3-adapter/README.md).
