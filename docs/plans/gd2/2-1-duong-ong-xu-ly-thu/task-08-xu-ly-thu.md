# Task 08 – Xử lý thư, xử lý lại, chấm 70 thư

**Đọc trước:** [phần chung](README.md) K4–K6; thiết kế bộ đọc email §7, §8 (dòng Khách hàng, SLA, Người liên hệ), §10, **§12.2, §12.3**; đặc tả D47, D57–D62; Task 05, 06, 07.

## Phạm vi

Tệp nằm trong `apps/api/src/modules/m5-tickets/email/` trừ khi ghi khác.

| Tệp | Việc |
|---|---|
| `parsed-email.ts` | Kiểu `ParsedEmailV1` (§12.2) và hàm chuyển từ kết quả của lõi |
| `email-match.service.ts` | Khớp máy, làm giàu, cờ |
| `email-process.service.ts` | `process`, `markExhausted`, `reprocess` |
| `email.module.ts`, `apps/api/src/worker.ts` | Đăng ký hai việc: `email.process` → `process`, `email.process.dead` → `markExhausted` |
| `apps/api/test/m5/email-golden.test.ts` | Chấm 70 thư |
| `docs/thiet-ke/kien-truc.md` | Đổi nét sơ đồ của phần đã có |

## Hợp đồng riêng

```ts
interface MatchOutcome {
  match: NonNullable<ParsedEmailV1['match']>;
  enrich: ParsedEmailV1['enrich'];
  warning_flags: TicketWarningFlag[];
}
class EmailMatchService {
  match(tx: Db, input: { customerId: number; terminalNo: string; contacts: ParsedEmailV1['contacts'] }): Promise<MatchOutcome>;
}
```

**Khớp máy** gọi `lookup(2, terminalNo, undefined, tx)`:

| Kết quả tra | `reason` | Làm giàu |
|---|---|---|
| `KHONG_TIM_THAY` | `KHONG_TIM_THAY_THIET_BI` | Không |
| `NHIEU_KET_QUA`, kể cả khác khách hàng | `NHIEU_THIET_BI` | Không |
| Một máy, `customer.id` khác khách hàng của mẫu | `KHAC_KHACH_HANG` | Không |
| Một máy đúng khách hàng | `null` | Có |

**Cờ**, chỉ khi có làm giàu, theo thứ tự này: `KHONG_CON_SU_DUNG` → `MAY_KHONG_CON_SU_DUNG`; không có liên hệ → `THIEU_LIEN_HE`; `sla_level` trống → `THIEU_MUC_SLA`; `branch` trống → `THIEU_CHI_NHANH`.

**Liên hệ:** `primaryContact` của thư (`source: 'EMAIL'`). Không có thì duyệt `getSystemProfile(...).contacts` theo `id`; mỗi người thử lần lượt `mobile_phone`, `office_phone`, `home_phone` qua `normalizePhone`, lấy số hợp lệ đầu tiên (`source: 'DANH_BA'`). Vẫn không có → `null`.

**`process(emailId)`**

1. Đọc dòng thư và mẫu. Không có dòng, trạng thái `BO_QUA`, hoặc `eml_path` trống → kết thúc, không lỗi.
2. Ngoài giao dịch: `emlStore.get`, `readEml`, `filterSource`, `parseTableFields`, `parseTower`, `parseIntro`, `resolveFaultName`, theo mẫu vừa đọc và `env.emailSystemSenders`. Kết quả lọc là `BO_QUA` (cấu hình đã đổi sau khi lưu thư) → trong giao dịch có khóa, ghi `BO_QUA` cùng lý do; thư từng ở trong chuỗi thì chạy lại chuỗi đó như bước 6.
3. Mở giao dịch, khóa `[5001, customer_id]`, đọc lại mẫu và dòng thư:
   - mẫu `OFF` → kết thúc, không ghi gì;
   - `version` của mẫu khác lúc phân tích → hủy, làm lại từ bước 1, tối đa 3 lần, quá thì coi là lỗi `PROCESS_FAILED`.
4. `is_review_fault` theo `getReviewRulesInTx` và `matchesReviewRules`. Thư giao có `terminalNo` thì khớp máy.
5. Ghi `parsed`, `reference_no`, `step`, `fault_start_time`, `equipment_id` (chỉ khi `match.reason` là `null`), `template_version`, `auth_result`.
6. **Chạy lại chuỗi** nếu thư có `reference_no` và qua bước xác thực: đọc mọi thư cùng `(customer_id, reference_no)` có `parsed`, trừ thư `BO_QUA` và thư có `reason = 'XAC_THUC_THAT_BAI'`; dựng `IncidentMail` từ `parsed` bằng `incidentMailOf`, `key` là `gmail_message_id`, `blocked = match !== null && match.reason !== null`; gọi `replayIncident`; ghi `lifecycle`, `head_email_id`, `parsed.after_close`, `state`, `reason` (qua `trialStateOf`) cho những thư có giá trị đổi.
   Thư đang xử lý mà không vào chuỗi: `lifecycle` là `ownQueueReason`, hoặc `null` với thư không đạt DMARC; `state`, `reason` cũng qua `trialStateOf`.
   `reference_no` đổi so với lần trước (mẫu mới đọc khác): chạy lại cả chuỗi cũ và chuỗi mới.
7. **Cảnh báo lặp** (bảng dưới).
8. Thư đang xử lý: `processed_at = now`, `last_error = null`. Thư khác trong chuỗi chỉ đổi `updated_at`.

**Cảnh báo lặp** xét theo `equipment_id`:

| Điểm | Quy tắc |
|---|---|
| Thư được xét | `lifecycle = 'TAO_MOI'`, `state = 'DA_PHAN_TICH'`, có `equipment_id` và `fault_start_time` |
| So với | Thư được xét khác cùng máy, khác `reference_no`, đứng trước theo (`received_at`, `gmail_message_id`) |
| Cửa sổ | `options.repeat_window_hours`; dùng `checkRepeat` có sẵn |
| Phải tính lại | Với mỗi máy của các thư trong chuỗi, cả máy trước và sau khi đổi: mọi thư có `fault_start_time` trong ±1 cửa sổ quanh thư vừa đổi. Tải thư để so trong ±2 cửa sổ |
| Thư không còn được xét | `{ repeat: false, same_problem: null }` |

**Lỗi:** `emlStore.get` hoặc `readEml` lỗi → `EML_READ_FAILED`; phần còn lại của bước 2 → `PARSE_FAILED`; bước 3–8 → `PROCESS_FAILED`. Sau khi giao dịch đã hủy, ghi `retry_count + 1` và `last_error` bằng câu lệnh riêng, rồi ném một lỗi mới chỉ có mã, không kèm `cause`.

**`markExhausted(emailId)`**: khóa khách hàng; thư còn `MOI` → `HANG_DOI_TAY`, `LOI_HE_THONG`, `processed_at = now`. Trạng thái khác thì không đổi, để lần xử lý lại bị hỏng không làm mất kết quả cũ.

**`reprocess`**: tạo việc cho thư của mẫu có `received_at` trong `[from, to)`, có `eml_path`, trạng thái thuộc `MOI`, `DA_PHAN_TICH`, `HANG_DOI_TAY`; trả số việc. Mẫu `OFF` → 0. Tạo theo lô 500, mỗi lô một giao dịch.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T08-01 | **70 thư mẫu**, `CHAY_THU` | Bảng chấm dưới đây, 70/70 | – |
| T08-02 | Xử lý lại cả 70 thư | Mọi dòng giống hệt, trừ `processed_at`, `updated_at` | – |
| T08-03 | Xử lý 70 thư theo thứ tự ngược, rồi theo một thứ tự trộn cố định | Cùng `state`, `reason`, `lifecycle`, `head_email_id`, `parsed` với T08-01 | Chỉ cập nhật thư đang xử lý |
| T08-04 | Khớp máy: từng dòng của bảng, gồm hai máy trùng mã ở hai khách hàng | Đúng `reason`; `equipment_id` null khi có `reason` | Bỏ kiểm khách hàng |
| T08-05 | `Close` xử lý trước thư giao cùng INC: (a) `Close` nhận sau; (b) `Close` nhận trước | (a) `TAO_MOI`, `DONG_TMS`; (b) `TAO_MOI`, `TMS_KHONG_KHOP`. Cả hai `head_email_id` trỏ thư giao | Không chạy lại chuỗi |
| T08-06 | PostgreSQL: hai thư giao giống nhau cùng INC mới, `process` đồng thời | Một `TAO_MOI`, một `BO_TRUNG` | Bỏ khóa |
| T08-07 | Thư giao đầu không thấy máy, rồi `Arrived`; thêm máy; xử lý lại thư đầu | Trước: `HANG_DOI_TAY` và `GAN_CHO`; sau: `DA_PHAN_TICH` và `TMS_ARRIVED` | Không cập nhật thư khác |
| T08-08 | Hai khách hàng, hai mẫu, cùng mã INC | Hai chuỗi riêng | Bỏ `customer_id` |
| T08-09 | Máy ngừng dùng, không SLA, không chi nhánh; ô `Contact` toàn `N/A`; danh bạ: (a) người đầu không SĐT, người hai chỉ có `office_phone`; (b) trống | (a) người hai, ba cờ; (b) `contact` null, đủ bốn cờ đúng thứ tự. Cả hai `DA_PHAN_TICH` | Bỏ từng cờ |
| T08-10 | Mẫu chuyển `OFF` khi việc còn chờ, rồi bật lại và `reprocess` | Giữ `MOI`; sau đó `DA_PHAN_TICH` | Bỏ kiểm ở bước 3 |
| T08-11 | Thư không đạt DMARC cùng INC với chuỗi có sẵn | `HANG_DOI_TAY`, có `parsed`; chuỗi kia không đổi | Cho vào chuỗi |
| T08-12 | Hai INC cùng máy: cách 23 giờ, thư nhận sau xử lý trước; cách 25 giờ; cùng `terminal_no` nhưng hai máy khác `equipment_id` | Thư nhận sau `repeat` đúng; sai; sai | Bỏ tính lại; so theo `terminal_no` |
| T08-13 | `emlStore.get` lỗi | Ném; `MOI`, `retry_count` 1, `EML_READ_FAILED`. Sau `markExhausted`: `HANG_DOI_TAY`, `LOI_HE_THONG` | – |
| T08-14 | `markExhausted` trên thư `DA_PHAN_TICH` | Không đổi | Bỏ kiểm trạng thái |
| T08-15 | Bắt toàn bộ log khi chạy 70 thư và ca T08-13 | Không có `@`, `09000`, mã `INC`, tiêu đề thư | – |
| T08-16 | Mẫu tăng `version` giữa bước 2 và 3 | Kết quả theo mẫu mới, `template_version` mới | Bỏ so `version` |

Ca hai máy khác `equipment_id` cùng `terminal_no` của T08-12: đổi `terminal_no` của máy thứ nhất sau khi xử lý thư đầu, rồi thêm máy thứ hai mang mã cũ.

**Bảng chấm T08-01.** Mỗi `terminal_no` khác null trong `expected.json` dựng một máy `IN_USE`, đủ chi nhánh và mức SLA, cùng một khách hàng. Chạy đủ `ingest` rồi `process`.

| `expected.json` | So với |
|---|---|
| `filter_action = 'BO_QUA'` | `state = 'BO_QUA'`; `reason` bằng `reject_reason`, riêng `NON_TMS_SENDER` → `NGUOI_GUI_LA`. Không so các dòng dưới |
| `queue_reason` khác null và khác `LOAI_LOI_CAN_DUYET` | `state = 'HANG_DOI_TAY'`, `reason` bằng `queue_reason` |
| Còn lại, gồm `LOAI_LOI_CAN_DUYET` | `state = 'DA_PHAN_TICH'`, `reason` null |
| `lifecycle` | `lifecycle` |
| `terminal_no`, `reference_no`, `step`, `step_raw`, `step_valid`, `fault_start_time`, `fault_name`, `fault_category`, `email_type` | Trường cùng nghĩa trong `parsed` (`step_raw` → `tms_step_raw`) |
| `machine_type`, `location_tag` | `parsed.atm_name` |
| `tower`, `tower_note`, `tower_inferred` | `parsed.tower` |
| `problem_first_line` | `parsed.problem_lines[0] ?? ''` |
| `contacts_count`, `events_count` | Độ dài `contacts`, `events` |
| `has_primary_contact` | `contacts` có dòng `phone` khác null |
| `is_d10_review_fault` | `is_review_fault` |
| `repeat_24h`, `repeat_24h_same_problem` | `repeat.repeat`, `repeat.same_problem` |

Tổng phải ra 62 `DA_PHAN_TICH`, 5 `HANG_DOI_TAY`, 3 `BO_QUA`. Tập tên tệp phải bằng đúng 70 tệp của `expected.json`.

## Bẫy

- Mọi service gọi trong bước 3–8 phải nhận `tx`. Mở giao dịch lồng nhau sẽ treo trên PGlite.
- `head_email_id` là `id`, còn `headKey` là `gmail_message_id`: phải đổi qua lại.
- Tìm thư "có giá trị đổi" bằng `isDeepStrictEqual`, không so chuỗi JSON: PostgreSQL đổi thứ tự khóa của `jsonb`.
- Kiểm thử đỏ không được in nội dung thư: dùng `expectSafe` với tên tệp và tên trường.
- Kết quả khác `expected.json` thì **dừng và hỏi**. Không sửa tệp đó, không thêm ngoại lệ vào bảng chấm.

## Bằng chứng trong PR

Dòng `FAIL` của T08-03 đến 12, 14, 16; bảng đếm trạng thái 70 thư trên PostgreSQL; thời gian chạy bộ 70 thư.

Con số 62/5/3 đã kiểm bằng mã nháp của lõi trong bộ nhớ, chưa qua CSDL.
