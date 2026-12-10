# Control Server

Control Server quản lý thiết bị theo tài khoản. Người dùng đăng nhập qua HTTPS để chạy hoặc lên lịch scenario đã được local cấp quyền. Máy local nhận lệnh qua polling, thực thi trên profile được chọn và gửi tiến độ về server. [Cài và chạy trên VPS](../guides-server.md) · [Phát hành bằng GitHub Actions](../guides-deploy.md)

## Thiết bị và lịch sử

Trang chính hiển thị trạng thái online/offline, heartbeat, chỉ số tài nguyên, profile và tác vụ của thiết bị. Sau 45 giây thiếu heartbeat, máy chuyển offline và giao diện hiển thị trạng thái cuối. Có thể yêu cầu chạy, dừng, đổi giờ hoặc hủy lịch theo quyền và trạng thái tác vụ. **Lịch sử điều khiển** hiển thị 8 lệnh mỗi trang từ mới tới cũ, kèm profile, scenario, mốc thời gian và kết quả từng bước.

## Scenarios pool

Trang riêng `/scenarios-pool` (liên kết **Scenario Pool** trên thanh điều hướng) lưu kho kịch bản JSON theo tài khoản trong SQLite của server. Có thể tạo mới, nhập file JSON (tối đa 48 KB), sửa, xóa và chọn nhiều máy/profile để gửi chạy. Các máy ghép cùng tài khoản dùng chung kho; tài khoản khác không đọc hoặc sửa được.

Trên mỗi máy đích, mở **Remote**, cấp quyền Chrome profile, bật **Cho phép nhận và chạy kịch bản từ kho scenarios-pool** rồi lưu quyền. Quyền này mặc định tắt và cho phép tài khoản gửi nội dung workflow mới, bao gồm các thao tác file/website vốn được agent hỗ trợ. Máy cũ chưa hỗ trợ sẽ không được gửi lệnh kho server.

Lưu JSON trước khi gửi chạy. Mỗi lệnh chứa bản chụp JSON và revision; sửa/xóa kho không thay đổi lệnh đã gửi. Profile được chọn thay thế profile trong JSON. Biến chạy chỉ được thay các key đã khai báo trong `variables`; đường dẫn và công cụ phải có trên máy đích. Kịch bản được kiểm tra đầy đủ bằng executor local, không ghi đè file scenario trên máy. Chưa hỗ trợ trình chọn clip từ xa cho scenario trong kho; có thể dùng đường dẫn/biến trong JSON.

Theo dõi tiến độ, xác nhận và dừng ở Lịch sử điều khiển từng máy. Thu hồi quyền kho hoặc profile sẽ dừng lượt chạy pool trên máy đó. Nếu gửi nhiều máy có lỗi một phần, giao diện báo từng máy và giữ request ID khi thử lại để tránh chạy trùng.

API đã xác thực cookie/CSRF: `GET /api/scenarios-pool`; `POST /api/scenarios-pool` với `{action:"save", name, document, id?, revision?}` hoặc `{action:"delete", id, revision}`. Tạo lệnh qua `POST /api/commands` với `type:"run"`, `requestId`, `deviceId`, `profile`, `scenario:"pool-<id>"`, `poolId`, `poolRevision`, `variables`. Revision cũ khi sửa/xóa/chạy trả 409; lệnh retry cùng request ID vẫn trả biên nhận cũ.

## Kho video

Trang `/library` nhận metadata từ các scanner đã ghép, hỗ trợ tìm kiếm, lọc đã dùng/chưa dùng, xem check và sao chép biến scenario. SQLite ghi nhận submission theo tài khoản, trả lại biên nhận khi local gửi lại sau mất kết nối và chống trùng theo ID video hoặc hash đã xác minh.

**Tự tạo và giao job** mặc định tắt. Khi bật, server xét clip theo thứ tự nhập kho, khớp topic với `accepted_topics`, ưu tiên scenario có `assignment_priority` cao và chọn profile được phép còn rảnh. Job thành công mới đánh dấu video đã dùng. Với kết quả chưa rõ sau upload, đối chiếu lịch sử theo ID job và trang đích trước khi gửi lại.

## Runtime và lưu trữ

- `index.js` chạy trên Node.js 24. `src/` xử lý HTTP, auth, hàng đợi và SQLite. `web/` chứa dashboard. `deploy/` chứa Dockerfile, Compose và mẫu reverse proxy.
- Khi chạy trực tiếp bằng Node, cấu hình process bằng `.env` riêng theo [.env.example](.env.example). Launcher gốc `node remote-control.js` hỗ trợ checkout cũ và `.env.control`. Có thể chỉ định `CONTROL_ENV_FILE` và `CONTROL_DATABASE`.
- Container lưu SQLite ở `/data/control.sqlite` trong volume bền vững. Một instance quản lý volume. Deploy từ source dùng [mẫu env VPS](deploy/source.env.example). Nếu vận hành bằng image registry, dùng [Compose cho image](deploy/docker-compose.yml) với [mẫu env tương ứng](deploy/.env.example), đặt `CONTROL_IMAGE` theo tag và `CONTROL_TRUSTED_PROXY_IPS` theo IP nội bộ của Traefik. Script [publish-image.ps1](scripts/publish-image.ps1) hỗ trợ build/push image này.

## Phát triển giao diện

Mã nguồn React nằm trong `ui/devices/` và `ui/library/`. Mỗi trang có entry riêng. Hai trang dùng chung API client ở `ui/shared/api.js`, toast ở `ui/public/toast.js` và một bản React runtime. Vite tạo HTML có sẵn thanh điều hướng cho cả hai route.

CSS trong `ui/styles/` được chia theo nền chung, trang Thiết bị, trang Kho video, card video và toast. Card hiển thị hai cột từ 761 px, một cột từ 760 px trở xuống và thu gọn thumbnail ở 420 px. Bộ lọc dùng bốn cột trên 960 px, hai cột đến 560 px và một cột từ 560 px trở xuống.

Chạy các lệnh sau ở thư mục gốc với Node.js 24 để build và kiểm tra giao diện qua Control Server.

```sh
npm --prefix control-server ci
npm --prefix control-server run build
node tests/remote-web.js
node tests/video-library.js
```

Commit cả mã nguồn và tài nguyên do Vite xuất vào `control-server/web/`. Node và Docker phục vụ trực tiếp các tệp này. Khi phát triển có thể chạy `npm --prefix control-server run build -- --watch` cùng Control Server để build lại khi lưu.

Scenarios pool dùng editor trực quan theo trang Kịch bản local: metadata, biến/tham chiếu, danh sách bước mở/thu, chọn action, đổi thứ tự, xóa và cấu hình nâng cao. Có thể chuyển sang JSON nâng cao mà không mất trường tùy chỉnh. Clone tạo bản nháp độc lập; đặt giờ chạy tại Gửi chạy. Các picker thao tác trực tiếp Chrome hoặc file Windows vẫn sử dụng tại máy local.
