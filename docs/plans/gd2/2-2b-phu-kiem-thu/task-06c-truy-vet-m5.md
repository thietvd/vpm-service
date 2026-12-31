# Task 06c – Truy vết phần thư của M5, hai luật cuối, bỏ `pending`

**Đọc trước:** [Task 06](task-06-truy-vet.md) (hợp đồng dữ liệu, luật, "Cách điền M1", bẫy); [Task 06b](task-06b-truy-vet-m2-m4.md) mục "Cách điền" (năm điểm); đặc tả mục 3.2, 3.3, 5.5.2, 6.6, 9.2, 11.2, 11.4; `docs/thiet-ke/bo-doc-email.md` mục 4–13. Đối chiếu mã ở `07d19d0`. Issue #390.

**Mục đích:** 12 yêu cầu `FR-M5-01`…`12` hết `pending`; thêm hai luật kiểm tự động; bỏ hẳn trạng thái `pending` khỏi công cụ.

**Làm sau:** 06b đã gộp (`m2`, `m3`, `m4` không còn `pending`).

## Hai PR

| PR | Tệp | Mức |
|---|---|---|
| **06c-1** Dữ liệu | `scripts/traceability/m5.json` | Vừa |
| **06c-2** Công cụ, sau khi 06c-1 gộp | `scripts/traceability-rules.js`, `traceability-rules.test.js`, `check-traceability.js`, `traceability-files.js`; tệp mới `scripts/traceability-exempt.json`; [Task 06](task-06-truy-vet.md) phần hợp đồng dữ liệu | Vừa |

**Không làm:** sửa mã chạy thật, đặc tả, ca kiểm; đổi nhóm tệp khác; bật luật cấm `gap` (PR cuối của đợt). Ca thiếu ghi `gap`; PR bù ca làm riêng.

## 06c-1: cách điền

Hai lượt soát đầu của 06b mỗi lượt có 7 lỗi, cùng một gốc: câu `text` hứa nhiều hơn khẳng định của ca, vì đi tìm ca rồi viết câu cho gần giống. Làm ngược lại: đi từ khẳng định, hỏi mã sai kiểu nào vẫn xanh. Làm theo đúng thứ tự này cho mọi điều kiện, ghi kết quả vào bảng T06c-02 trước, rồi mới viết JSON từ bảng:

1. Tách câu thành từng vế: mỗi trường, mỗi giá trị, mỗi thao tác, mỗi biên, "đọc lại", "nhật ký cũ và mới", "dữ liệu không đổi", "cùng lúc". "Mỗi dấu hiệu một lần thử" nghĩa là mỗi dấu hiệu một vế.
2. Mở **thân ca**, ghi `tệp:dòng` của khẳng định chứng minh từng vế, và sửa mã sai kiểu nào thì dòng đó đỏ.
3. Vế có khẳng định thì giữ ở `tests`, `text` viết đúng phạm vi đã khẳng định. Vế thiếu thì tách thành điều kiện `gap` riêng. Trước khi ghi `gap`, tìm bằng `rg` trong `apps/api/test`, `packages/email-parser/test`, `apps/web/src`, `apps/web/e2e/real`.

Bảy chỗ 06b đã sai, phải tự soát lại trước khi báo xong:

| Vế trong câu | Chưa đủ khi ca chỉ |
|---|---|
| "Không đổi", "không ghi" | Kiểm mã trả về hay số dòng nhật ký, không đọc lại dữ liệu |
| "Đọc lại đúng", "đủ trường" | Kiểm phản hồi của lệnh ghi, kiểm vài trường, hoặc dùng giá trị giống nhau cho hai trường |
| "Có nhật ký" | Kiểm số dòng, không so tên trường, giá trị cũ và mới; hoặc chỉ đếm tổng qua nhiều lần lưu |
| "Hai người", "cùng lúc" | Gửi hai yêu cầu bằng **một phiên**. "Hai người" cần hai phiên độc lập; "cùng lúc" trên khóa cần PostgreSQL thật |
| Danh sách giá trị, cờ, trạng thái | Kiểm một phần danh sách |
| Giá trị "đúng" | Dùng giá trị trùng mặc định, trùng `null`, hoặc trùng trường, nhánh, bản ghi bên cạnh, nên lấy nhầm nguồn vẫn xanh |
| "Không lộ trường khác", "lỗi đúng" | So một phần đối tượng, hoặc hàm trợ giúp của ca bỏ bớt cột trước khi so |

## 06c-1: bảng điều kiện

Bảng là đáp án viết từ đặc tả, không bớt điều kiện, không gộp; được tách thêm. Cột cuối ghi `later: GĐx` thì khai trường `later`; ghi `gap: #n` thì khai `gap`. Nhiều mã trên một dòng: mỗi mã một điều kiện. Thấy đặc tả và mã lệch nhau thì ghi vào PR, không sửa câu theo mã. Câu có nhiều mã, nhiều biên thì mỗi mã, mỗi biên là một vế phải có khẳng định riêng. Cột "Tìm ở" chỉ nơi nên tìm, **chưa đọc thân ca**.

Tên ngắn: `m5/x` là `apps/api/test/m5/x`; `parser/x` là `packages/email-parser/test/x`; `e2e:x` là `apps/web/e2e/real/x.spec.ts`; `contracts/x` là `apps/api/test/contracts/x`.

### FR-M5-01, FR-M5-02, FR-M5-03

| Điều kiện | Nội dung | Tìm ở |
|---|---|---|
| **FR-M5-01** `.connector` | Kết nối hộp thư thật (Gmail OAuth *Internal* hoặc IMAP dự phòng) | `gap: #279` (2.3 Task 07, chờ hộp thư) |
| `.push` | Nhận đẩy thông báo thư mới | `gap: #279` |
| `.label` | Không xóa thư ở hộp thư, chỉ gắn nhãn | `gap: #279` |
| `.plugin` | Bộ nhận thư chỉ gọi nguồn qua giao diện `MailSource`; đổi nguồn không đổi kết quả lưu | `m5/file-mail-source`, `m5/mail-sweep.service` |
| `.sweep` | Vòng quét lấy đủ thư chưa có, thư đã có thì bỏ qua, thư hỏng không chặn thư sau | `m5/mail-sweep.service` |
| `.sweep-interval` | Quét lại theo chu kỳ, một lượt chưa xong thì không chạy lượt thứ hai | `m5/mail-sweep.service`, `m5/mail-source-state.service` |
| `.stop-safe` | Tắt tiến trình thì chờ thư đang dở tối đa 8 giây; thư chưa xong, thư `LOI`, `THAT_BAI` không bị báo là đã nhận, nên lần chạy sau nguồn đưa lại | `m5/mail-sweep.service` (T02-08), `jobs/worker.test.ts` |
| `.resume` | Nhớ mốc đã đọc của hộp thư thật và đọc tiếp từ mốc đó | `gap: #279` (bảng `mail_source_state` không lưu mốc; mốc thuộc bộ nối hộp thư) |
| **FR-M5-02** `.raw` | Lưu `.eml` đúng từng byte và khóa tệp gắn với dòng thư | `m5/email-ingest.service` |
| `.metadata` | Lưu đủ người gửi, người nhận, tiêu đề, giờ nhận, giờ trong header, `Message-ID`, mã nguồn, kết quả xác thực, có tệp đính kèm hay không | `m5/email-ingest.service`, `m5/email-schema` |
| `.no-duplicate` | Nhận lại cùng mã nguồn không tạo dòng thứ hai; cả khi hai lượt chạy cùng lúc | `m5/email-ingest.service` |
| `.no-duplicate-rfc` | Cùng `Message-ID` bị bỏ qua chỉ khi thư trước cùng khách hàng, đạt DMARC, đã lưu `.eml` và khác `BO_QUA`; thiếu **từng** điều kiện thì thư mới vẫn được nhận | `m5/email-ingest.service` |
| `.rollback` | Lỗi giữa lưu tệp và lưu CSDL thì không còn dòng thư trỏ tệp thiếu; chạy lại thì đủ | `m5/email-ingest.service` |
| `.reprocess-no-duplicate` | Chạy lại phân tích giữ nguyên một dòng thư, phần sửa tay không mất | `m5/email-actions`, `m5/email-process.service` |
| `.no-secret-fields` | Dữ liệu ở mục 11.2 (bảng thẻ, hộc tiền) không vào `parsed`, không ra API | `parser/mail-blocks`, `m5/emails-private` |
| `.store-failed` | Tải hoặc lưu `.eml` lỗi thì ghi `LOI`, `last_error`, tăng `retry_count`; lần quét sau làm lại và hết `LOI` | `m5/email-ingest.service` |
| `.header-unreadable` | Không đọc được header: vẫn lưu `.eml`, `HANG_DOI_TAY`, `LOI_HE_THONG`, `EML_READ_FAILED`, không khách hàng | `m5/email-ingest.service` |
| `.too-large` | Trên 50.000.000 byte: không lưu `.eml`, `HANG_DOI_TAY`, `LOI_HE_THONG`, `EML_FETCH_FAILED`; đúng 50.000.000 byte vẫn nhận | `m5/email-ingest.service` |
| `.encrypted` | Tệp `.eml` trên kho được mã hóa, đọc lại ra đúng từng byte | `apps/api/test/storage/eml-store.test.ts`, `apps/api/test/crypto.test.ts` |
| `.key-check` | Khóa tệp không phải của thư thì không đọc, không xóa | `apps/api/test/storage/eml-store.test.ts`, `m5/email-retention.service` |
| `.no-pii-log` | Log và `last_error` chỉ có mã lỗi, không có nội dung thư, email, số điện thoại | `m5/mail-sweep.service` (T02-12), `m5/email-ingest.service`, `m5/email-process.service` |
| `.retention` | Thư gốc quá `eml_retention_months` tháng bị xóa tệp, giữ dòng thư và `parsed`; chưa quá hạn thì còn | `m5/email-retention.service` |
| `.retention-orphans` | Tệp hơn 24 giờ, quá mốc xóa, không có dòng thư thì bị dọn; có dòng thư hoặc chưa quá 24 giờ thì còn | `m5/email-retention.service` |
| `.retention-audit` | Lượt có xóa hoặc có lỗi ghi đúng một dòng `email_retention` đủ `deleted`, `failed`, `orphans`, `run` | `m5/email-retention.service` |
| `.list-permission` | Danh sách, chi tiết, thư gốc cần quyền xem thư; thiếu thì `403` | `contracts/route-policy.test.ts`, `m5/emails-read` |
| `.scope` | Người có phạm vi trạm chỉ thấy thư của máy trong phạm vi và thư chưa khớp máy; ngoài phạm vi trả `404` | `m5/emails-scope`, `m5/email-visibility` |
| `.source-safe` | Thư gốc trả dạng khối chữ và bảng, không có HTML gốc | `m5/emails-private`, `parser/mail-blocks` |
| `.filters` | Lọc theo trạng thái, lý do, vòng đời, khách hàng, từ khóa, khoảng ngày `+07:00` tính cả ngày cuối | `m5/emails-read`, `e2e:mailbox` |
| `.read-session` | Phiên bị thu hồi hoặc hết hạn sau bước kiểm quyền thì API đọc thư trả `401`, không kèm dữ liệu | `m5/email-read-session` |
| `.audit-scope` | `GET /audit` lọc dòng `email_message`, `email_review` theo phạm vi xem thư, cả danh sách lẫn số đếm; thiếu `email.handle` thì không thấy dòng nào | `m5/email-visibility` (T01-08, T04-12) |
| `.audit-retention-scope` | Dòng `email_retention` chỉ người có `audit.view`, `email.handle` và phạm vi mọi trạm thấy; thiếu từng điều kiện thì không thấy | `m5/email-visibility` (#275) |
| `.audit-mask-mail` | `fault_description`, `contact_name`, `contact_phone`, `ignored_note` hiện `***`; mỗi trường một vế | `m5/email-actions`, `m1/audit` |
| `.audit-mask-equipment` | `manual_equipment_id` ở trạm ngoài phạm vi người đọc hiện `***`, trong phạm vi hiện giá trị | `m5/email-visibility` (T01-08) |
| `.audit-mask-review` | `note`, `reading_hash` của `email_review` hiện `***` | `m5/email-reviews`, `m5/email-visibility` |
| `.audit-mask-template` | Thiếu `email_template.manage` thì giá trị cũ, mới của dòng `email_template` là `***`; giá trị trống giữ trống | `m1/audit` (T01-12) |
| **FR-M5-03** `.header-first` | Thư bị loại theo header thì không tải thân thư | `m5/email-ingest.service`, `parser/source-filter` |
| `.reply-forward` | `Re:`, `Fw:`, `Fwd:`, `TL:`, `TR:`, `In-Reply-To`, `References` cho `BO_QUA`, `RE_FW`; mỗi dấu hiệu một lần thử | `parser/source-filter` |
| `.order` | Ghi lý do khớp đầu tiên theo thứ tự: `RE_FW`, địa chỉ gửi của VPM (`VONG_LAP`), ngoài danh sách (`NGUOI_GUI_LA`), dấu hiệu tự động và tiêu đề iService (`VONG_LAP`), DMARC (`XAC_THUC_THAT_BAI`); mỗi cặp kề nhau một thư dính cả hai | `parser/source-filter` |
| `.sender` | Người gửi ngoài danh sách cho `NGUOI_GUI_LA`; so đúng địa chỉ, không nhận địa chỉ gần giống | `parser/source-filter` |
| `.dmarc` | Không đạt DMARC cho `HANG_DOI_TAY`, `XAC_THUC_THAT_BAI`; tắt cấu hình thì đi tiếp | `parser/source-filter`, `parser/config`, `m5/email-ingest.service` |
| `.dmarc-header` | Chỉ xét header `Authentication-Results` trên cùng; thiếu header, sai cú pháp, `dmarc=` nằm trong chú thích hay ngoặc kép, hoặc chữ `dmarc` xuất hiện từ hai lần (không tính tên máy chủ ở đầu header) đều không đạt | `parser/source-filter` |
| `.dmarc-off` | Mẫu ở `OFF` thì thư không đạt DMARC giữ `MOI` (D62) | `m5/email-ingest.service` |
| `.loop` | Địa chỉ gửi của VPM, `Auto-Submitted` khác `no`, `X-Autoreply`, tiêu đề chứa `In Progress T\d{12}` hoặc `Đang xử lý T\d{12}` (không chặn chữ số thứ 13) cho `BO_QUA`, `VONG_LAP`; mỗi dấu hiệu một lần thử. `Auto-Submitted: no` không bị loại | `parser/source-filter` |
| `.iservice-sender` | Thư từ địa chỉ gửi của iService cho `BO_QUA`, `NGUOI_GUI_LA`, không phân biệt hoa thường | `parser/source-filter` |

### FR-M5-04, FR-M5-05, FR-M5-06

| Điều kiện | Nội dung | Tìm ở |
|---|---|---|
| **FR-M5-04** `.golden` | Khớp 100% `expected.json` trên đủ 70 thư, cả lõi phân tích và luồng xử lý có CSDL | `parser/golden`, `m5/email-golden` |
| `.template-version` | Sửa mẫu tạo phiên bản mới; thư ghi phiên bản đã dùng; đổi mẫu có hiệu lực không cần sửa mã | `m5/email-templates`, `m5/email-template.service` |
| `.template-audit` | Tạo, sửa mẫu ghi nhật ký `email_template`, đúng giá trị cũ, mới | `m5/email-templates` |
| `.template-sender-taken` | Địa chỉ người gửi đã thuộc mẫu khác thì `422 EMAIL_SENDER_TAKEN`, cả khi tạo và khi sửa; không mẫu nào đổi | `m5/email-templates` |
| `.template-stale` | Lưu mẫu từ phiên bản cũ thì `409 STALE_VERSION`, bản trước còn nguyên | `m5/email-templates` |
| `.template-permission` | Đọc và sửa mẫu chỉ người có quyền cấu hình mẫu; thiếu thì `403`, mẫu không đổi | `m5/email-templates`, `contracts/route-policy.test.ts` |
| `.step-last-line` | Ô `Step` nhiều dòng lấy dòng cuối khác rỗng, giữ nguyên văn ở `tms_step_raw` | `parser/table-fields` |
| `.step-values` | Đủ năm giá trị được nhận; giá trị khác cho `BUOC_TMS_LA` | `parser/table-fields`, `parser/lifecycle` |
| `.step-not-title` | Đuôi tiêu đề `In Progress` không đổi bước đọc từ ô `Step` | `parser/table-fields` |
| `.required-fields` | Thư giao thiếu hoặc sai mã sự cố, `ATM ID`, `Start Date` cho `THIEU_TRUONG_BAT_BUOC`; mỗi trường một lần thử. Thư bước chỉ cần mã sự cố (D58) | `parser/table-fields`, `parser/process-batch` |
| `.no-table` | Thư có `KPSC` mà không có bảng 9 cột cho `KHONG_KHOP_MAU` | `parser/process-batch`, `parser/html` |
| `.start-date` | `dd-Mmm-yyyy hh:mm:ss` đọc theo `+07:00` ra đúng giờ UTC; ngày không có thật bị từ chối | `parser/table-fields` |
| `.problem-verbatim` | Ô `Problem` giữ nguyên văn, kể cả xuống dòng và dấu phẩy (D34) | `parser/table-fields`, `parser/golden` |
| `.intro-fallback` | Câu mở đầu chỉ dùng lấy tên lỗi khi dòng đầu `Problem` trống; dạng (c) đọc được | `parser/intro` |
| `.review-rules` | Loại lỗi cần duyệt theo cấu hình khách hàng, `prefix` và `contains`, không phân biệt hoa thường; ở `CHAY_THU` chỉ ghi nhánh dự kiến (D10) | `parser/review-rules`, `m5/email-process.service` |
| `.terminal-no` | `terminal_no` giữ đủ 8 chữ số, cả số 0 đầu | `parser/table-fields` |
| **FR-M5-05** `.match` | Khớp đúng một máy theo Terminal No. thì ghi máy vào thư | `m5/email-process.service` |
| `.no-match`, `.many`, `.other-customer` | Không khớp, khớp nhiều, máy của khách hàng khác (D60) đều vào hàng đợi tay đúng mã lý do (ba điều kiện) | `m5/email-process.service` |
| `.not-in-use` | Máy không còn sử dụng vẫn khớp, có cờ dự kiến (D47, D61) | `m5/email-process.service` |
| `.steps-skip-match` | `Arrived`, `Pending Arrival`, `Close` không qua bước khớp máy, tra theo `(customer_id, reference_no)` | `m5/email-process.service`, `parser/lifecycle` |
| **FR-M5-06** `.from-equipment` | Khách hàng, trạm, loại máy, chi nhánh, mức SLA lấy từ danh mục máy; `ATM NAME` trái với danh mục thì vẫn theo danh mục (D48) | `m5/email-process.service` |
| `.contact-first-phone` | Lấy dòng đầu có số hợp lệ, bỏ dòng `N/A`; giữ toàn bộ các dòng trong `parsed` | `parser/contacts`, `m5/email-process.service` |
| `.phone-rule` | Số hợp lệ theo D59: bỏ dấu cách, dấu chấm, `+84` thành `0`, 9–11 chữ số; các biên bị từ chối | `parser/contacts` |
| `.contact-directory` | Thư không có số thì lấy từ danh bạ của máy, xếp theo `contact.id`; không có thì để trống và ghi cờ `THIEU_LIEN_HE` | `m5/email-process.service` |
| `.contact-last-ticket` | Lấy liên hệ từ ticket gần nhất của máy trước danh bạ | `later: GĐ3` |
| `.tower-read` | Đọc `LEFT`, `RIGHT` từ đầu tiên khớp, phần còn lại vào `tower_note` | `parser/tower` |
| `.tower-inferred` | Ô trống hoặc không khớp thì suy theo `tower_v1` và gắn `tower_inferred`; đủ hai luật và nhánh còn lại | `parser/tower` |
| `.tower-lines` | Áp dụng cho cả VTM, CDM, CRS | `parser/tower`, `m5/email-golden` |
| `.warning-flags` | Bốn cờ D61 ghi dự kiến vào `parsed`, không chặn xử lý thư; mỗi cờ một lần thử | `m5/email-process.service` |
| `.ticket-defaults` | Loại dịch vụ, mức lỗi, trạng thái, nguồn mặc định trên ticket | `later: GĐ3` |

### FR-M5-07, FR-M5-08, FR-M5-09

| Điều kiện | Nội dung | Tìm ở |
|---|---|---|
| **FR-M5-07** `.new` | Mã sự cố mới cho nhánh dự kiến tạo ticket | `parser/lifecycle`, `parser/incident` |
| `.per-customer` | Cùng mã sự cố ở hai khách hàng là hai chuỗi riêng | `parser/incident`, `m5/email-process.service` |
| `.resend-same` | Gửi lại không đổi `Problem`, `Tower` và không sau `Close` cho `TRUNG` dự kiến | `parser/lifecycle` |
| `.resend-changed` | Đổi `Problem`, đổi `Tower`, hoặc gửi sau `Close` cho nhánh cập nhật dự kiến; mỗi dấu hiệu một lần thử | `parser/lifecycle` |
| `.compare-latest` | So với thư giao gần nhất cùng mã, không so với thư đầu | `parser/lifecycle` |
| `.tower-not-overwritten` | Thư gửi lại có `Tower` suy luận không tính là đổi so với `Tower` đã rõ | `parser/lifecycle` |
| `.steps-with-chain`, `.steps-alone` | Thư bước có thư giao trước cho nhánh gắn; không có cho `TMS_KHONG_KHOP` dự kiến (hai điều kiện) | `parser/lifecycle`, `parser/incident` |
| `.late-assign` | Thư giao đến sau thư bước thì thư bước được gắn lại | `parser/incident`, `m5/email-process.service` |
| `.order-independent` | Cùng tập thư, thứ tự xử lý khác nhau ra cùng kết quả | `parser/incident`, `m5/email-process.service` |
| `.chain-concurrent` | Hai thư cùng mã xử lý cùng lúc ra đúng một chuỗi (PostgreSQL thật) | `m5/email-process.service` |
| `.unknown-step` | Bước lạ vào hàng đợi `BUOC_TMS_LA` kể cả khi thiếu mã sự cố | `parser/lifecycle` |
| `.wait-chain` | Thư giao đầu còn chờ (khớp luật duyệt, thiếu trường, không khớp máy) thì thư sau cùng mã, cả thư giao và thư bước, là `GAN_CHO`, `head_email_id` trỏ thư giao đầu; mỗi lý do chờ một lần thử | `parser/incident`, `parser/trial-state`, `m5/email-process.service` |
| `.wait-chain-scope` | Thư gắn chờ lấy phạm vi trạm theo máy hiệu lực của thư giao đầu | `m5/email-visibility` (T01-11) |
| `.no-ticket-gd2` | Ở `CHAY_THU` không ghi bảng ticket, không gửi thông báo | `later: GĐ3` (chưa có bảng `ticket`, `notification_log`) |
| `.ticket-create`, `.ticket-update`, `.ticket-locked`, `.pending-mail`, `.tms-times`, `.close-reminder`, `.late-merge`, `.reply` | Tạo ticket; cập nhật khi gửi lại; ticket đã khóa không đổi; thư chờ (D8); ba mốc TMS; nhắc gọi chi nhánh (D13); ghép muộn nhắc tối đa một lần (D57); trả lời ngân hàng (D65) (tám điều kiện) | `later: GĐ3` |
| **FR-M5-08** `.off` | `OFF` kiểm ngay sau chọn mẫu: giữ `MOI`, không phân tích thân thư | `m5/email-ingest.service`, `m5/email-process.service` |
| `.off-then-on` | Bật lại rồi chạy lại theo khoảng ngày thì thư `MOI` được phân tích, tính cả ngày cuối | `m5/email-templates` |
| `.rerun-off` | Chạy lại theo khoảng ngày khi mẫu đang `OFF` trả `422 EMAIL_TEMPLATE_OFF`, không tạo việc | `m5/email-templates` |
| `.rerun-skip-ignored` | Chạy lại theo khoảng ngày bỏ thư `TU_CHOI_THU_CONG`; khoảng dài hơn 366 ngày bị từ chối | `m5/email-templates` |
| `.rerun-audit` | Chạy lại theo khoảng ngày ghi nhật ký `email_template` | `m5/email-templates` |
| `.trial` | `CHAY_THU` cho `DA_PHAN_TICH` kèm nhánh dự kiến | `parser/trial-state`, `m5/email-process.service` |
| `.mode-permission` | Đổi chế độ cần quyền cấu hình mẫu, có nhật ký giá trị cũ, mới | `m5/email-templates` |
| `.mode-not-available` | `HO_TRO`, `TU_DONG` trả `422 EMAIL_MODE_NOT_AVAILABLE`, chế độ không đổi | `m5/email-templates` |
| `.assist`, `.auto` | Hành vi `HO_TRO`; hành vi `TU_DONG` (hai điều kiện) | `later: GĐ3` |
| **FR-M5-09** `.compare-file` | Nhập tệp iService, ghép theo `(Terminal No., Start Date)` | `gap: #279` (2.3 Task 08, chờ tệp mẫu) |
| `.compare-fields` | So các trường có trong tệp, bỏ `tower` khi tệp không có | `gap: #279` |
| `.compare-daily` | Báo tỷ lệ đúng từng trường theo ngày | `gap: #279` |
| `.manual-list` | Danh sách cần kiểm chỉ gồm thư giao ở `DA_PHAN_TICH`, đúng dòng máy, đúng khoảng ngày | `m5/email-reviews` |
| `.manual-save` | Lưu đúng, sai từng trường và ghi chú; đọc lại đúng, có nhật ký; không đổi `email_message` | `m5/email-reviews`, `e2e:email-reviews` |
| `.manual-rate` | Tỷ lệ từng trường tính trên thư đã kiểm, bỏ `STALE`, làm tròn xuống một chữ số thập phân | `m5/email-reviews` |
| `.manual-pass` | Đạt khi **từng** trường trong năm trường bắt buộc (mã sự cố, máy, giờ lỗi, mô tả lỗi, tháp) từ 97%; đúng 97% đạt, dưới 97% không đạt | `m5/email-reviews` |
| `.manual-optional` | Liên hệ, nhánh xử lý dưới 97% không làm mất đạt | `m5/email-reviews` |
| `.manual-excluded` | Đếm đúng thư chưa kiểm, thư giao chưa khớp máy, thư có máy chưa gán dòng | `m5/email-reviews` |
| `.manual-stale` | Chạy lại ra kết quả khác thì bản kiểm thành `STALE`; ra y hệt thì giữ | `m5/email-reviews` |
| `.manual-conflict` | Lưu bằng `reading_hash` cũ cho `409 EMAIL_READING_CHANGED`; bằng `base_version` cũ cho `409 STALE_VERSION`; bản trước còn nguyên | `m5/email-reviews` |
| `.manual-range` | Quá 5.000 thư cho `422 EMAIL_REVIEW_RANGE_TOO_LARGE`; quá 366 ngày bị từ chối | `m5/email-reviews` |
| `.manual-permission` | Thiếu quyền thì `403`, không ghi | `m5/email-reviews`, `contracts/route-policy.test.ts` |
| `.manual-scope` | Phải thấy cả trạm hiện tại lẫn trạm lúc khớp thì mới thấy và lưu được | `m5/email-reviews` |

### FR-M5-10, FR-M5-11, FR-M5-12

| Điều kiện | Nội dung | Tìm ở |
|---|---|---|
| **FR-M5-10** `.list` | Hàng đợi chỉ gồm thư `HANG_DOI_TAY`; lọc theo lý do, đã sửa hay chưa, từ khóa | `m5/emails-read`, `e2e:email-queue` |
| `.edit` | Sửa gợi ý và chọn máy: lưu riêng, không đổi bản máy đọc, có nhật ký | `m5/email-actions` |
| `.pick-equipment` | Chỉ chọn được máy cùng khách hàng và trong phạm vi trạm của người sửa; mỗi trường hợp sai trả `422 EMAIL_EQUIPMENT_INVALID`, thư không đổi | `m5/email-actions` |
| `.ignore` | Bỏ qua bắt buộc ghi chú; thư thành `BO_QUA`, `TU_CHOI_THU_CONG`, có nhật ký | `m5/email-actions`, `e2e:email-queue` |
| `.system-error` | Phân tích hỏng hết 5 lần thử lại thì thư `MOI` sang `HANG_DOI_TAY`, `LOI_HE_THONG`; thư đã có kết quả giữ nguyên; mẫu `OFF` giữ `MOI` | `jobs/worker.test.ts` (T03-01, T03-02), `m5/email-process.service` |
| `.reprocess` | Chạy lại sau khi sửa mẫu hoặc danh mục máy ra kết quả mới, có nhật ký | `m5/email-actions` |
| `.reprocess-off` | Chạy lại một thư khi mẫu `OFF` trả `422 EMAIL_TEMPLATE_OFF`, thư không đổi | `m5/email-actions` |
| `.state-not-allowed` | Sửa, bỏ qua thư ngoài `HANG_DOI_TAY`; chạy lại thư ngoài `MOI`, `DA_PHAN_TICH`, `HANG_DOI_TAY`: trả `422 EMAIL_STATE_NOT_ALLOWED`, thư không đổi; mỗi thao tác một lần thử | `m5/email-actions` |
| `.no-customer` | Thư chưa rõ khách hàng: chỉ bỏ qua được; sửa, chạy lại bị từ chối; mọi người có quyền đều thấy | `m5/email-actions`, `m5/email-visibility` |
| `.permission` | Ba thao tác cần quyền xử lý hàng đợi; thiếu thì `403`, thư không đổi | `m5/email-actions`, `contracts/route-policy.test.ts` |
| `.scope` | Thư ngoài phạm vi: ba thao tác trả `404`, thư không đổi | `m5/email-actions`, `m5/emails-scope` |
| `.stale` | Hai người cùng thao tác: người sau nhận `409 STALE_VERSION`, bản trước còn nguyên; mỗi thao tác một lần thử | `m5/email-actions` |
| `.left-scope` | Ghi xong mà thư rời phạm vi thì trả `email: null` | `m5/email-actions` |
| `.create-ticket`, `.attach`, `.confirm-group`, `.wait-link`, `.first-rejected` | Tạo ticket từ hàng đợi; gắn vào ticket có sẵn; nhóm chờ xác nhận; gom thư đến trong lúc chờ khi bấm tạo ticket (phần gắn chờ của GĐ2 ở `FR-M5-07.wait-chain`); thư đầu bị từ chối (năm điều kiện) | `later: GĐ3` |
| **FR-M5-11** `.repeat-24h` | Cùng máy, mã sự cố khác, trong cửa sổ mặc định 24 giờ theo giờ lỗi thì có cờ lặp dự kiến; đúng ở biên 24 giờ; bỏ thư `TMS_KHONG_KHOP` | `parser/incident`, `parser/golden`, `m5/email-golden` |
| `.repeat-config` | Đổi `repeat_window_hours` của mẫu thì cửa sổ đổi theo (D20) | `parser/incident`, `parser/config`, `m5/email-process.service` |
| `.same-problem` | Thông tin phụ trùng dòng đầu `Problem` đúng | `parser/incident`, `parser/golden` |
| `.no-merge` | Cờ không đổi trạng thái, không gộp thư | `parser/incident` |
| `.open-ticket`, `.ticket-flag`, `.clear-flag` | Cờ máy đang có ticket mở; cờ trên ticket và bộ lọc; bỏ cờ có nhật ký (ba điều kiện) | `later: GĐ3` |
| **FR-M5-12** `.latency` | API trả đúng p50, p99, lớn nhất và số thư đã đo (`sample`) trong 24 giờ | `m5/email-health` |
| `.latency-alert` | `EM-05` cảnh báo khi p99 trên 60 giây hoặc lớn nhất trên 5 phút; đúng bằng ngưỡng thì chưa cảnh báo | `apps/web/src/pages/mailbox/EmailHealthPage.test.tsx` `T08-13` |
| `.silence` | Im lặng chỉ đếm 08:00–21:00 `+07:00`, cộng dồn qua đêm; đúng ở biên 2 giờ, 4 giờ (D67) | `m5/email-health`, `m5/email-alert` |
| `.queue-count`, `.queue-wait` | Cảnh báo khi quá 10 thư chờ; khi có thư chờ quá 15 phút trong giờ làm việc (hai điều kiện, mặc định khi chưa cấu hình; đúng ở biên) | `m5/email-alert` |
| `.queue-edited` | Thư đã sửa tay không tính vào số thư chờ và thời gian chờ | `m5/email-alert`, `m5/email-health` |
| `.queue-config` | Đổi hai ngưỡng trong cấu hình thì cảnh báo theo ngưỡng mới | `m5/email-alert` |
| `.queue-scope` | Số thư chờ chỉ tính trong phạm vi người gọi | `m5/email-alert` |
| `.queue-rate` | Tỷ lệ vào hàng đợi theo mẫu mỗi ngày; trên 5% bị đánh dấu, đúng 5% thì không | `m5/email-health` |
| `.connection` | Lỗi kết nối, lỗi làm mới token hiện ngay; hồi phục thì hết | `m5/mail-source-state.service`, `m5/email-health` |
| `.connection-stale` | Tiến trình nền không cập nhật lần quét quá 10 phút thì trạng thái là `STALE` | `m5/email-alert` |
| `.error-mails` | Có thư `LOI` thì hiện ở giám sát | `m5/email-health` |
| `.permission` | Giám sát cần quyền quản trị; thiếu thì `403` | `m5/email-health`, `contracts/route-policy.test.ts` |
| `.screen` | Màn `EM-05` hiện đúng số máy chủ trả về | `e2e:email-health` |

Mã quyền chính xác lấy từ `contracts/route-policy.test.ts`; câu `text` ghi mã quyền, không ghi tên vai (D36).

### Tiêu chí đạt 06c-1

| ID | Kiểm | Khẳng định |
|---|---|---|
| T06c-01 | `node scripts/check-traceability.js`, `--report` | Thoát 0; `m5` không còn `pending`; đủ mọi mã ở ba bảng trên |
| T06c-02 | Bảng trong PR: mỗi điều kiện `due` một dòng gồm ca, dòng khẳng định `tệp:dòng`, sửa mã sai kiểu nào thì đỏ | Đủ dòng, không gộp. Dài quá giới hạn thân PR (65.536 ký tự) thì đặt ở bình luận |
| T06c-03 | Phá thử mã thật ít nhất 12 điều kiện: 5 ở `packages/email-parser`, 7 ở `apps/api`, ưu tiên phạm vi, phiên bản, chuỗi thư, bộ lọc nguồn | Dán dòng `FAIL` thật; khôi phục, `git status` sạch |

`gap` mới ghi tạm số issue của task này; trưởng nhóm thay số trước khi gộp nếu tách issue.

## 06c-2: hai luật và bỏ `pending`

### Hợp đồng

Ba hàm đọc thuần, thêm vào `scripts/traceability-rules.js`, chỉ dùng `ts.createSourceFile` (không `createProgram`):

```js
/** Mọi `export const *_CODES`. @returns {{ name: string, codes: string[] }[]} @throws khi có phần tử không phải chuỗi tĩnh */
export function readErrorCodes(sourceText)
/** Đối tượng `export const QUEUES`. @returns {{ key: string, name: string }[]} @throws khi có giá trị không phải chuỗi tĩnh */
export function readQueues(sourceText)
/** Mã lỗi mà tệp kiểm thử nhắc tới, chỉ xét cú pháp. @returns {Set<string>} */
export function readTestCodes(sourceText, fileName)
```

- Bóc `as const`, `satisfies`, ngoặc bằng `unwrapExpr` đang có. Phần tử là `...KHAC_CODES`, biến hay biểu thức: ném lỗi, CLI đổi thành lỗi `input`. Cả 13 mảng đều tính, kể cả `EXCEL_IMPORT_WARNING_CODES`: 61 mã ở `07d19d0`.
- `readTestCodes` xét `StringLiteral`, `NoSubstitutionTemplateLiteral`, `TemplateHead`. Chuỗi khớp `/^(?:\d{3} )?([A-Z][A-Z0-9_]*)(?= |$)/` thì lấy nhóm 1. Lý do nhận cả `'422 EMAIL_TEMPLATE_OFF'`: ca của M5 gộp mã HTTP với mã lỗi để không in dữ liệu thư khi đỏ; chỉ nhận chuỗi đơn thì 9 mã M5 đang có ca bị báo thiếu.
- `readTestCodes` bỏ qua: chú thích; đường dẫn `import`; tham số tiêu đề của `it`, `test`, `describe` với mọi hậu tố (`.each(…)(…)`, `.skipIf(…)(…)`); toàn bộ lời gọi đang tắt (`skip`, `todo`, `fails`, `fixme`, hoặc bảng rỗng `.each([])`), kể cả lời gọi trong hàm phụ và ca nằm trong `describe` đang tắt. Dữ liệu trong `.each([...])` của ca đang bật thì tính.
- Giới hạn chấp nhận: mã được nhắc trong ca chưa chắc được khẳng định đúng. Luật chỉ bắt mã **không ca nào nhắc tới**; từng yêu cầu vẫn do `m*.json` chứng minh.
- **Không đoán ca có chạy hay không** (chủ dự án chốt 31/12/2026): mã trong ca cạnh `.only`, trong `runIf(false)`, `skipIf(true)`, `if (false)`, hoặc sau `test.skip()` ở thân ca vẫn được tính. Lý do: Vitest trên CI từ chối `.only`; `apps/api/test` ở `767d824` không có dạng nào còn lại; bộ đọc cố đoán các dạng này đã qua ba lượt soát vẫn hở. `readCases` không đổi so với `767d824`.

Đã chạy nháp cách đọc này trên kho ở `07d19d0`: 61 mã, 149 tệp, 1,8 giây, không thiếu mã nào.

`checkTraceability` nhận thêm bốn trường, thiếu trường nào thì bỏ qua luật đó để các ca cũ chạy nguyên:

| Trường | Kiểu | Nguồn trong `check-traceability.js`, tính từ thư mục đang chạy |
|---|---|---|
| `errorCodes` | `{ name: string, codes: string[] }[]` | `readErrorCodes` trên `packages/shared/src/api.ts` |
| `testCodes` | `Set<string>` | Hợp của `readTestCodes` trên mọi tệp `apps/api/test/**/*.ts`, kể cả hàm trợ giúp |
| `queues` | `{ key: string, name: string }[]` | `readQueues` trên `apps/api/src/jobs/job-queue.ts` |
| `exempt` | `{ errorCodes: Record<string, string>, queueCases: Record<string, { file: string, title: string }> }` | `scripts/traceability-exempt.json` |

`exempt.errorCodes`: khóa là mã lỗi, giá trị là lý do có chứa `#<số issue dương>`. `exempt.queueCases`: khóa là **`name`** của hàng đợi (vd `email.process`), `file` là đường dẫn đầy đủ từ gốc kho như trong `m*.json`.

| Luật | `id` | Đỏ khi |
|---|---|---|
| `error-code` | Mã lỗi | Mã không có trong `testCodes` và không có trong `exempt.errorCodes`. Câu báo nêu tên mảng |
| `queue` | `name` | Hàng đợi không có dòng trong `exempt.queueCases`; hoặc dòng đó trỏ tới tệp hay ca không có, trùng tiêu đề, đang tắt, hoặc `conditional` theo điều kiện không được phép |
| `exempt-stale` | Mã lỗi hoặc `name` | Mã miễn đã có trong `testCodes`; mã không còn trong `errorCodes`; hàng đợi không còn trong `queues`; lý do trống hoặc không có `#<số issue dương>` |
| `shape` | `exempt` | Tệp miễn sai cú pháp JSON hoặc sai cấu trúc. Đúng cấu trúc: đối tượng có đúng hai khóa `errorCodes`, `queueCases`, cả hai là đối tượng (không phải mảng, `null`); mọi giá trị của `errorCodes` là chuỗi (chuỗi trống là việc của `exempt-stale`); mọi giá trị của `queueCases` có đúng hai khóa `file`, `title`, đều là chuỗi không rỗng, `file` không chứa `\`, không bắt đầu bằng `/` hay `./` |
| `duplicate` | `exempt` | Khóa lặp trong tệp miễn (`findDuplicateJsonKeys`) |
| `input` | `error-codes`, `api-tests`, `queues`, `exempt` | Không đọc được nguồn, hàm đọc ném lỗi, hoặc đọc ra 0 mảng, một mảng có 0 mã, 0 tệp kiểm thử, 0 hàng đợi |

- Phép kiểm ca của luật `queue` tách từ đoạn đang kiểm `tests` trong `checkTraceability` thành một hàm nội bộ dùng chung `caseProblem(ref, casesOf)`, trả `{ rule, message } | null`; câu báo và luật của `tests` giữ nguyên. Hàm chỉ xét `test-missing`, `test-ambiguous`, `test-off`, `test-condition` trên `ref` đã đúng kiểu; đoạn kiểm `shape` của `tests` ở lại chỗ cũ, còn `queueCases` sai kiểu đã bị `shape` của `exempt` chặn trước. Tệp miễn được kiểm `shape` xong mới chạy các luật; có nhiều chỗ sai cấu trúc thì chỉ báo một lỗi `shape`, nêu chỗ đầu tiên.
- Nguồn nào lỗi `input` hoặc `shape` thì bỏ qua các luật cần nguồn đó, để không báo dây chuyền. Các luật khác vẫn chạy: `error-code` cần `errorCodes`, `testCodes`, `exempt`; `queue` cần `queues`, `exempt`; `exempt-stale` xét riêng phần mã lỗi (cần `errorCodes`, `testCodes`, `exempt`) và phần hàng đợi (cần `queues`, `exempt`); lỗi truy vết của `m*.json` không cần nguồn nào trong bốn nguồn này. Lỗi `--spec` chỉ bỏ phần truy vết, bốn nguồn kia vẫn kiểm.
- Thứ tự in: lỗi `input`, `shape`, `duplicate` của nguồn; lỗi truy vết như hiện nay; rồi `error-code` theo thứ tự khai trong `api.ts`, `queue`, `exempt-stale`.
- `--report`: in lỗi nguồn ra `stderr` như lỗi `--spec` hiện nay, vẫn thoát 0. Không thêm cờ dòng lệnh.
- Ca `T06-06-cli` chạy trong thư mục tạm: thêm vào thư mục đó bốn nguồn tối thiểu hợp lệ (`api.ts` một mảng một mã, một tệp kiểm thử có mã đó, `job-queue.ts` một hàng đợi, tệp miễn trỏ tới `real.test.ts`). Danh sách lỗi mong đợi của ca giữ nguyên từng dòng.
- **Hàng đợi khai bằng ca, không dò chữ:** ca hiện có gọi qua hằng `QUEUES`, và một chuỗi tên hàng đợi không chứng minh ca chạy pg-boss thật. Việc ca có chạy pg-boss thật là do người làm đọc thân ca, ghi `tệp:dòng` vào PR, người soát kiểm lại. Không đòi riêng PostgreSQL: các ca này chạy trên PGlite ở máy và trên PostgreSQL ở job `api-postgres`.
- Ứng viên, đều trong `apps/api/test/jobs/`: `email.process` là `boss.test.ts` "T02-01: pg-boss starts on migrated DB, enqueues 1 job and delivers exact { email_id } once"; `email.process.dead` là `worker.test.ts` "T03-01: exhausted mail moves via dead-letter to HANG_DOI_TAY/LOI_HE_THONG while another mail still processes"; `email.retention` là `boss.test.ts` "T01-09: a job without data runs the handler once and completes".
- Mã đang thiếu ca khi bật luật: ghi vào `exempt.errorCodes` kèm `#<issue>`, trưởng nhóm mở issue. Không viết ca trong PR này.

### Bỏ `pending`
- `status` chỉ còn `due`, `later`. Gặp `pending` hoặc trường `pr`: lỗi `shape`.
- Bỏ cột "Chờ" ở báo cáo, trường `pending` của `summarize`. Sửa các ca đang dùng `pending` ở `traceability-rules.test.js:147,225,248,293-312,513,534-537`: ca chứng minh hành vi khác thì đổi sang `later`, ca chứng minh `pending` thì đổi thành ca bị từ chối. Không bớt khẳng định.
- Sửa [Task 06](task-06-truy-vet.md): mẫu JSON và bảng hợp đồng dữ liệu (dòng 48–56); chữ ký, JSDoc của `checkTraceability`, `summarize` (69–82) thêm bốn trường mới, bỏ `pending`; bảng Luật (96–103) thêm các luật ở trên; các dòng "`pending` cho 06b", "`pending` cho 06c" (206–207); khung 06c (248–253), sửa số 59 mã thành 61.

### Tiêu chí đạt 06c-2

| ID | Kiểm | Khẳng định |
|---|---|---|
| T06c-11 | Thêm một mã giả vào mảng `*_CODES` mẫu, lần lượt ở từng mảng, có mảng tên `*_WARNING_CODES` | Đúng một lỗi `error-code`, đúng mã và tên mảng |
| T06c-12a | Mã chỉ có ở: chú thích; đường dẫn `import`; tiêu đề `it`, `describe`, `it.each(…)(…)`, `it.skipIf(…)(…)`; thân `it.skip`, `it.todo`, `it.fails`, `test.fixme`; ca thường trong `describe.skip`; giữa câu văn; `'4222 MÃ'`; mã dài hơn chứa mã đó | Mỗi vị trí một lần thử, lần nào cũng còn lỗi |
| T06c-12b | Mã ở: thân ca dạng `'MÃ'`; `'422 MÃ'`; `'422 MÃ field=x'`; phần đầu của chuỗi mẫu `` `503 MÃ reason=${x}` ``; bảng `each`; hàm trợ giúp | Mỗi dạng một lần thử, lần nào cũng hết lỗi |
| T06c-12c | Mã ở: ca cạnh `it.only`; `it.runIf(false)`; `if (false)`; sau `test.skip()` trong thân | Vẫn được tính, đúng giới hạn chấp nhận ở trên |
| T06c-13 | Hàng đợi: không khai; tệp không có; tiêu đề không có; hai ca trùng tiêu đề; ca bị tắt; ca `it.runIf(false)` | Mỗi trường hợp đúng một lỗi `queue`, `id` là `name`. Ca `describe.skipIf(!HAS_POSTGRES)` thì không lỗi |
| T06c-14 | Miễn mã đã có ca; miễn mã không tồn tại; khai hàng đợi không còn trong nguồn; lý do trống; lý do không có `#`; lý do `#0` | Mỗi trường hợp đúng một lỗi `exempt-stale` |
| T06c-15 | Chạy CLI trong thư mục tạm, từng nguồn một: thiếu tệp; rỗng (0 mảng, mảng 0 mã, 0 tệp kiểm thử, 0 hàng đợi); phần tử `...KHAC_CODES`; giá trị hàng đợi là biến; tệp miễn sai JSON, trường lạ, khóa lặp, thiếu `errorCodes`, thiếu `queueCases`, một trong hai là mảng, lý do là số, mục `queueCases` thiếu `title`, có trường lạ, `file` rỗng, chứa `\`, bắt đầu bằng `/`, bắt đầu bằng `./`. Thêm ba ca hai lỗi độc lập: thiếu `job-queue.ts` + một mã lỗi không có ca; 0 tệp kiểm thử + một hàng đợi không có dòng miễn; `--spec` không có + một mã lỗi không có ca | Trường hợp một nguồn: đúng một lỗi, đúng `id` và luật ở bảng trên, thoát 1; `--report` in cùng lỗi, thoát 0. Ca hai lỗi: in đúng cả hai, đúng thứ tự in ở trên |
| T06c-16 | `status: pending`, trường `pr` | Lỗi `shape` |
| T06c-17 | `node scripts/check-traceability.js` trên kho thật | Thoát 0, dưới 5 giây trên máy phát triển, ghi số đo vào PR |

Mỗi luật một lần phá riêng từng vế điều kiện, dán dòng `FAIL` thật.

## Quyền và dữ liệu thay đổi
Không có. Hai PR chỉ đổi dữ liệu và công cụ kiểm trong `scripts/`, cùng tài liệu kế hoạch.

## Thư viện
Không thêm. Đọc cú pháp bằng gói `typescript` đã dùng ở `traceability-rules.js`.
