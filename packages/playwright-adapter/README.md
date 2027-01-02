# Adapter Playwright cho Engine v6

Dùng với ứng dụng SPA do nhóm kiểm soát và trang thử nghiệm có các thuộc tính DOM bên dưới. Adapter gắn với một frame cùng một document suốt vòng đời. Nó kiểm tra lại đích khi người dùng phê duyệt xong, giới hạn mỗi token cho một lần gửi và đọc lại màn hình khi mất ACK.

## Chạy hai mẫu

Tại gốc repo, dùng Node.js 24 và profile Chromium tạm của Playwright.

```sh
npm ci
npx playwright install chromium --no-shell
npm run test:core:browser
```

Có thể đặt `PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH` trỏ đến Chromium thử nghiệm đã cài. Bộ test tự cung cấp HTML trong context riêng, chặn URL ngoài fixture và quan sát bộ đếm click trên trang. Xem [mẫu trực tiếp và gián tiếp](test/browser.test.mjs).

## Hợp đồng DOM

```html
<section data-testid="draft-dialog" data-wf-entity="draft-1" data-wf-stage="EDIT">
  <h2 data-wf-marker="edit-panel">Chỉnh sửa</h2>
  <button data-wf-action="navigate">Tiếp</button>
</section>
```

- Ứng dụng chủ cấp scope, origin, profile, frame, tab, document và mã bản nháp dự kiến. Dùng cấu hình test ID mặc định của Playwright. Chỉ một vùng có `data-testid` tương ứng được phép xuất hiện.
- Dùng role `button` và tên truy cập chính xác theo danh sách ngôn ngữ. Nút điều hướng mang `data-wf-action="navigate"`. Trước khi bấm, adapter kiểm tra khả năng tương tác, số lượng đích, node, stage và mã bản nháp. Token hết hiệu lực khi hủy hoặc hết hạn.
- Màn hình sau phải đổi `data-wf-stage` và có `data-wf-marker` hiển thị đúng trong cùng bản nháp. Tín hiệu phải tồn tại đủ lâu để đọc lại được. Khi document đổi, dừng và xác minh ngữ cảnh trước khi tạo binding khác.
- Bước `publish` trong fixture cần nút mang `data-wf-action="publish"`, host bật `allowPublish`, callback phê duyệt và biên nhận mới. Bốn trường trên vùng gốc là `data-wf-receipt`, `data-wf-receipt-entity`, `data-wf-intent`, `data-wf-step`. Ứng dụng phải lấy chúng từ kết quả nghiệp vụ có thể xác minh. Không tự gắn dữ liệu dự kiến để làm bằng chứng.
- Khi adapter chứng minh chưa gọi API click, `not_sent` dừng bước. Nếu click đã bắt đầu mà mất phản hồi, core chỉ đọc lại kết quả. Hủy tác vụ không thu hồi được sự kiện trình duyệt đã phát.

## Gắn vào host thử nghiệm

```ts
import type { Frame } from 'playwright';
import { StepEngine, type Run, type Journal } from '@local-workflow/engine-core';
import { PlaywrightAdapter } from '@local-workflow/playwright-adapter';

async function navigate(frame: Frame, workflow: unknown, run: Run, journal: Journal) {
  const adapter = await PlaywrightAdapter.bind(frame, {
    context: run.context, scope: 'draft-dialog'
  });
  try {
    return await new StepEngine({ adapter, journal }).run(workflow, run);
  } finally {
    await adapter.close();
  }
}
```

Host chỉ truyền frame đã kiểm tra quyền, origin và danh tính đối tượng. DOM là nguồn bằng chứng của fixture này. Adapter dành cho website khác cần cơ chế xác nhận riêng. Chrome MV3 dùng adapter riêng. Không dùng profile đã đăng nhập cho kiểm thử.


## Kiểm tra ảnh trong fixture

Để bật, truyền `allowVisual: true` khi bind frame chính và thiết lập [visualEvidence](../mv3-adapter/README.md) trên bước. Bộ kiểm tra vùng công khai dùng chung với extension trong repo. Khi thiếu Tesseract hoặc bộ ngôn ngữ tương ứng, các ca OCR thật được bỏ qua khi chạy local, CI cài Tesseract với eng, vie và chạy đầy đủ. Các ca âm kiểm tra marker cũ, vùng riêng tư, ô nhập che nhãn, chữ sai, popup và đối soát không lặp click.
