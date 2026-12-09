# Scenario Pool UI

Thiết kế theo scenario-ui-reference/SCENARIO_POOL_UIUX.md và prototype HTML: route /scenarios-pool, entry React riêng, điều hướng ba trang, thống kê thật, kho tìm kiếm, editor import/format/validation và cảnh báo chưa lưu, dispatch chọn nhiều máy/profile bằng checkbox và xác nhận gửi. API, revision, quyền và executor giữ nguyên.

Kiểm thử: build Vite, node --check, scenarios-pool-web (route trực tiếp, đăng nhập, lưu/xóa, gửi hai local, runtime overrides, desktop/mobile), remote web/backend. npm test gặp timeout khởi động daemon; chạy lại riêng daemon pass; tiếp tục chạy các nhóm sau đó.
