# Control Server

Control Server quản lý thiết bị theo tài khoản. Người dùng đăng nhập qua HTTPS để chạy hoặc lên lịch scenario đã được local cấp quyền. Máy local nhận lệnh qua polling, thực thi trên profile được chọn và gửi tiến độ về server. [Cài và chạy trên VPS](../guides-server.md) · [Phát hành bằng GitHub Actions](../guides-deploy.md)

## Thiết bị và lịch sử

Trang chính hiển thị trạng thái online/offline, heartbeat, chỉ số tài nguyên, profile và tác vụ của thiết bị. Sau 45 giây thiếu heartbeat, máy chuyển offline và giao diện hiển thị trạng thái cuối. Có thể yêu cầu chạy, dừng, đổi giờ hoặc hủy lịch theo quyền và trạng thái tác vụ. **Lịch sử điều khiển** hiển thị 8 lệnh mỗi trang từ mới tới cũ, kèm profile, scenario, mốc thời gian và kết quả từng bước.

## Giao việc giữa các trang

1. Chọn máy và Chrome profile ở **Thiết bị**, hoặc bắt đầu tại **Kho video** bằng cách chọn máy và kịch bản đích.
2. Bấm **Chọn video để giao việc** hoặc **Giao cho thiết bị** trong Scenario Pool. Kiểm tra máy, profile, kịch bản, nguồn video và thời gian ở form **Giao việc** trước khi chạy hay đặt lịch. Nếu chưa chọn máy, chọn một máy đã ghép để tiếp tục.
3. Mở **Xem lịch sử** trên video đã giao hoặc liên kết lịch sử từng máy sau khi gửi nhiều máy. Bấm **Quay về giao việc** để trở lại bản nháp.

Bản nháp lưu trong `sessionStorage` theo tài khoản và tab. Thanh điều hướng và các liên kết trong form dùng chung bản nháp. Đổi máy sẽ bỏ profile, biến và clip của máy cũ. Đổi kịch bản hoặc phiên bản kho sẽ bỏ biến và clip cũ. Bấm **Đặt lại** để xóa bản nháp. Khi phiên bản kho đã thay đổi, chọn lại từ Scenario Pool.

Video từ kho cần biến `video_url`. Nếu đã chọn clip local cho một bước, bỏ clip hoặc bỏ video khỏi bản nháp để tránh ghi nhận nhầm nguồn. Trong menu **Tùy chọn**, thao tác **Giao job cho máy đã chọn** gửi ngay bằng profile rảnh theo cấu hình local. Muốn tự chọn profile hoặc đặt lịch, dùng **Chọn video để giao việc**.

## Scenarios pool

Trang riêng `/scenarios-pool` (liên kết **Scenario Pool** trên thanh điều hướng) lưu kho kịch bản JSON theo tài khoản trong SQLite của server. Có thể tạo mới, nhập file JSON (tối đa 48 KB), sửa, xóa và chọn nhiều máy/profile để gửi chạy. Các máy ghép cùng tài khoản dùng chung kho; tài khoản khác không đọc hoặc sửa được.

Trên mỗi máy đích, mở **Remote**, cấp quyền Chrome profile, bật **Cho phép nhận và chạy kịch bản từ kho scenarios-pool** rồi lưu quyền. Quyền này mặc định tắt và cho phép tài khoản gửi nội dung workflow mới, bao gồm các thao tác file/website vốn được agent hỗ trợ. Máy cũ chưa hỗ trợ sẽ không được gửi lệnh kho server.

Lưu JSON trước khi gửi chạy. Mỗi lệnh chứa bản chụp JSON và revision; sửa/xóa kho không thay đổi lệnh đã gửi. Profile được chọn thay thế profile trong JSON. Biến chạy chỉ được thay các key đã khai báo trong `variables`; đường dẫn và công cụ phải có trên máy đích. Kịch bản được kiểm tra đầy đủ bằng executor local, không ghi đè file scenario trên máy. Chưa hỗ trợ trình chọn clip từ xa cho scenario trong kho; có thể dùng đường dẫn/biến trong JSON.

Theo dõi tiến độ, xác nhận và dừng ở Lịch sử điều khiển từng máy. Thu hồi quyền kho hoặc profile sẽ dừng lượt chạy pool trên máy đó. Nếu chỉ một số máy báo lỗi, form tự bỏ chọn các máy đã nhận lệnh. Bấm gửi lại khi chưa sửa form để thử lại các máy lỗi với cùng request ID.

API đã xác thực cookie/CSRF: `GET /api/scenarios-pool`; `POST /api/scenarios-pool` với `{action:"save", name, document, id?, revision?}` hoặc `{action:"delete", id, revision}`. Tạo lệnh qua `POST /api/commands` với `type:"run"`, `requestId`, `deviceId`, `profile`, `scenario:"pool-<id>"`, `poolId`, `poolRevision`, `variables`. Revision cũ khi sửa/xóa/chạy trả 409; lệnh retry cùng request ID vẫn trả biên nhận cũ.

## Kho video

Trang `/library` nhận metadata từ các scanner đã ghép, hỗ trợ tìm kiếm, lọc đã dùng/chưa dùng, xem check và sao chép biến scenario. SQLite ghi nhận submission theo tài khoản, trả lại biên nhận khi local gửi lại sau mất kết nối và chống trùng theo ID video hoặc hash đã xác minh.

**Tự tạo và giao job** mặc định tắt. Khi bật, server xét clip theo thứ tự nhập kho, khớp topic với `accepted_topics`, ưu tiên scenario có `assignment_priority` cao và chọn profile được phép còn rảnh. Job thành công mới đánh dấu video đã dùng. Với kết quả chưa rõ sau upload, đối chiếu lịch sử theo ID job và trang đích trước khi gửi lại.

## Runtime và lưu trữ

- `index.js` chạy trên Node.js 24. `src/` xử lý HTTP, auth, hàng đợi và SQLite. `web/` chứa dashboard. `deploy/` chứa Dockerfile, Compose và mẫu reverse proxy.
- Khi chạy trực tiếp bằng Node, cấu hình process bằng `.env` riêng theo [.env.example](.env.example). Launcher gốc `node remote-control.js` hỗ trợ checkout cũ và `.env.control`. Có thể chỉ định `CONTROL_ENV_FILE` và `CONTROL_DATABASE`.
- Container lưu SQLite ở `/data/control.sqlite` trong volume bền vững. Một instance quản lý volume. Deploy từ source dùng [mẫu env VPS](deploy/source.env.example). Nếu vận hành bằng image registry, dùng [Compose cho image](deploy/docker-compose.yml) với [mẫu env tương ứng](deploy/.env.example), đặt `CONTROL_IMAGE` theo tag và `CONTROL_TRUSTED_PROXY_IPS` theo IP nội bộ của Traefik. Script [publish-image.ps1](scripts/publish-image.ps1) hỗ trợ build/push image này.

## Phát triển giao diện

Mã nguồn React nằm trong `ui/devices/`, `ui/library/` và `ui/pool/`. Ba trang dùng chung API client ở `ui/shared/api.js`, bản nháp ở `ui/shared/handoff.js`, toast và React runtime. Vite tạo HTML có sẵn thanh điều hướng.

CSS trong `ui/styles/` được chia theo nền chung, trang Thiết bị, trang Kho video, card video và toast. Card hiển thị hai cột từ 761 px, một cột từ 760 px trở xuống với ảnh thu nhỏ phù hợp từng kích thước. Bộ lọc dùng bốn cột trên 960 px và hai cột ở các màn hình nhỏ hơn.

Chạy các lệnh sau ở thư mục gốc với Node.js 24 để build và kiểm tra giao diện qua Control Server.

```sh
npm --prefix control-server ci
npm --prefix control-server run build
node tests/remote-web.js
node tests/video-library.js
node tests/scenarios-pool-web.js
node tests/control-dispatch.js
```

Commit cả mã nguồn và tài nguyên do Vite xuất vào `control-server/web/`. Node và Docker phục vụ trực tiếp các tệp này. Khi phát triển có thể chạy `npm --prefix control-server run build -- --watch` cùng Control Server để build lại khi lưu.

Scenarios pool dùng editor trực quan theo trang Kịch bản local: metadata, biến/tham chiếu, danh sách bước mở/thu, chọn action, đổi thứ tự, xóa và cấu hình nâng cao. Có thể chuyển sang JSON nâng cao mà không mất trường tùy chỉnh. Clone tạo bản nháp độc lập; đặt giờ chạy tại Gửi chạy. Các picker thao tác trực tiếp Chrome hoặc file Windows vẫn sử dụng tại máy local.
