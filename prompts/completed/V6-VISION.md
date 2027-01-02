# Bước 5 · Đối chiếu hình ảnh và kiểm chứng chuyển màn hình

Tái hiện bằng trang có marker cũ, trạng thái tải, modal, nhãn nút đổi, ảnh chữ khác với stage hoặc thiếu biên nhận. Cần giữ đúng profile, document và bản nháp, kiểm tra điều kiện trước và sau, không lặp click khi thiếu bằng chứng. Đối chiếu OCR cục bộ trên vùng công khai được chọn. Kiểm tra hai mẫu, đối soát chỉ đọc và hành vi khi không có OCR.

Hoàn thành trên feature/v6-hybrid-engine. Bằng chứng gồm 51 kiểm thử core, 11 kiểm thử MV3, 25 kiểm thử Playwright và các ca tương tác trong tests/v6-mv3.mjs. Đã kiểm tra OCR cục bộ bằng tiếng Anh và tiếng Việt trên fixture. Bản thử nghiệm chưa tích hợp Facebook thật.
