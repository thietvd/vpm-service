# VPM Service

Hệ thống quản lý dịch vụ bảo trì thiết bị ngân hàng của VPM (đang xây dựng, chưa đưa vào dùng; tiến độ từng đợt ở [`docs/plans/README.md`](docs/plans/README.md)).

- Đặc tả: [`docs/dac-ta-he-thong-vpm.md`](docs/dac-ta-he-thong-vpm.md)
- Thiết kế chi tiết: [`docs/thiet-ke/`](docs/thiet-ke/README.md) (bộ đọc email: [`bo-doc-email.md`](docs/thiet-ke/bo-doc-email.md))
- Kế hoạch theo giai đoạn: [`docs/plans/`](docs/plans/README.md)
- Bộ thư mẫu kiểm thử (đã ẩn danh): [`docs/test-emails/`](docs/test-emails/)
- Hướng dẫn cho AI agent: [`AGENTS.md`](AGENTS.md)

Quy trình: mỗi việc là một issue → nhánh riêng từ `dev` → Pull Request vào `dev` (`Closes #số`) → kiểm thử tự động + soát → gộp vào `dev`. Cuối mỗi đợt, chủ dự án nghiệm thu và gộp `dev → main`. Chi tiết: [`AGENTS.md`](AGENTS.md) mục 6–7.
