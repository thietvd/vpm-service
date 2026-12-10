#!/usr/bin/env sh
# Tạo bộ nhãn cho kho (chạy một lần sau khi tạo kho trên GitHub). Cần gh đã đăng nhập.
set -e
R="${1:?Truyền tên kho, ví dụ owner/vpm-service}"
mk() { gh label create "$1" --repo "$R" --color "$2" --description "$3" --force; }
mk "gđ0" "0e8a16" "Giai đoạn 0 – nền tảng"
mk "gđ1" "1d76db" "Giai đoạn 1 – bộ đọc email"
mk "gđ2" "5319e7" "Giai đoạn 2"
mk "gđ3" "b60205" "Giai đoạn 3"
mk "phức-tạp" "d93f0b" "Độ khó cao – Carbon"
mk "vừa" "fbca04" "Độ khó vừa – Neon"
mk "đơn-giản" "c2e0c6" "Độ khó thấp – Hydrogen"
mk "tính-năng" "a2eeef" "Tính năng mới"
mk "lỗi" "d73a4a" "Chạy sai so với đặc tả"
mk "tài-liệu" "0075ca" "Tài liệu"
mk "chờ-làm" "ededed" "Chưa giao"
mk "cần-hỏi" "e99695" "Đặc tả chưa rõ, chờ chủ dự án trả lời"
