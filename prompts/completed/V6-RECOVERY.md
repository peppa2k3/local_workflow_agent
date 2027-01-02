# Bước 6 · Khôi phục kịch bản và đối soát sau gián đoạn

Tái hiện khi reload dashboard hoặc mở lại agent sau khi mất ACK, thiếu biên nhận hay đã qua bước đầu. Profile đang chờ phải mở được đúng JSON và mã yêu cầu cũ, chỉ đọc để đối soát, yêu cầu kiểm tra mới và duyệt lại trước khi đi tiếp. Không tự chạy hoặc mở khóa bước chưa rõ kết quả. Dữ liệu chỉ ở SQLite local.

Đã triển khai. Kiểm thử lỗi ghi SQLite, bản sao sai, hai lần khởi động lại, từ chối sai document hoặc entity, duyệt mới, tải lại dashboard và không lặp Đăng. Xem packages/engine-core/test/journal.test.mjs, packages/mv3-adapter/test/transport.test.mjs và tests/v6-mv3.mjs.
