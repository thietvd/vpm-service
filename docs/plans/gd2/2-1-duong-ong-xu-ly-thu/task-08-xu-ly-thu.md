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
| `docs/thiet-ke/kien-truc.md` | Sơ đồ 1.2: bỏ `WEB`, `API`, `WK`, `PG`, `S3` khỏi dòng `class … chuaco`, vì đã có mã |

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

1. Đọc dòng thư và mẫu. Không có dòng, `eml_path` trống, `reason = 'TU_CHOI_THU_CONG'`, hoặc mẫu `OFF` → kết thúc, không lỗi, không đọc kho tệp.
2. Ngoài giao dịch: `emlStore.get`, `readEml`, `filterSource`; không phải `BO_QUA` thì thêm `parseTableFields`, `parseTower`, `parseIntro`, `resolveFaultName`, theo mẫu vừa đọc và `env.emailSystemSenders`.
3. Mở giao dịch, khóa `[5001, customer_id]`, đọc lại mẫu và dòng thư:
   - kiểm lại đúng các điều kiện dừng của bước 1 → kết thúc, không ghi gì;
   - `version` của mẫu khác lúc phân tích → hủy, làm lại từ bước 1, tối đa 3 lần, quá thì coi là lỗi `PROCESS_FAILED`.

   Giữ lại **bản trước khi đổi** của thư này: `reference_no` cũ và điểm lặp cũ (bước 7).
4. Kết quả lọc khác `BO_QUA`: tính `is_review_fault` theo `getReviewRulesInTx` và `matchesReviewRules`; thư giao có `terminalNo` thì khớp máy.
5. Ghi thư đang xử lý, **mọi cột dưới đây đều ghi, kể cả khi giá trị là null**:

   | Cột | `BO_QUA` | Khác |
   |---|---|---|
   | `parsed`, `reference_no`, `step`, `fault_start_time` | null | Theo kết quả phân tích |
   | `equipment_id` | null | `enrich?.equipment_id ?? null` |
   | `lifecycle` | null | Không đạt DMARC: null. Còn lại: `ownQueueReason` (bước 6 ghi đè nếu thư vào chuỗi) |
   | `head_email_id` | null | null (bước 6 ghi đè) |
   | `state`, `reason` | `BO_QUA`, lý do lọc | Qua `trialStateOf` (bước 6 ghi đè) |
   | `template_version`, `auth_result` | Theo mẫu và header | Như bên trái |

6. **Chạy lại chuỗi**, cho cả `reference_no` cũ lẫn mới của thư này (bỏ giá trị null, bỏ trùng), kể cả khi thư vừa rời chuỗi vì `BO_QUA` hoặc không đạt DMARC. Với mỗi mã:
   1. Đọc mọi thư cùng `(customer_id, reference_no)` có `parsed`, trừ thư `BO_QUA` và thư có `reason = 'XAC_THUC_THAT_BAI'`. Đọc sau bước 5 nên đã thấy kết quả mới của thư đang xử lý.
   2. Thư giao **khác** trong chuỗi đang có `match.reason` khác null: khớp máy lại, cập nhật `match`, `enrich`, `warning_flags`, `equipment_id`. Thư đã khớp được thì giữ nguyên, để máy đổi mã sau này không làm hỏng kết quả cũ.
   3. Dựng `IncidentMail` từ `parsed` bằng `incidentMailOf`, `key` là `gmail_message_id`, `blocked = match !== null && match.reason !== null`; gọi `replayIncident`.
   4. Ghi `lifecycle`, `head_email_id`, `parsed.after_close`, `state`, `reason` (qua `trialStateOf`) cho những thư có giá trị đổi.
7. **Cảnh báo lặp** (bảng dưới).
8. Thư đang xử lý: `processed_at = now`, `last_error = null`. Thư khác chỉ đổi `updated_at`.

**Cảnh báo lặp** xét theo `equipment_id`:

| Điểm | Quy tắc |
|---|---|
| Thư được xét | `lifecycle = 'TAO_MOI'`, `state = 'DA_PHAN_TICH'`, có `equipment_id` và `fault_start_time` |
| So với | Thư được xét khác cùng `customer_id`, cùng máy, khác `reference_no`, đứng trước theo (`received_at`, `gmail_message_id`) |
| Cửa sổ | `options.repeat_window_hours`; dùng `checkRepeat` có sẵn |
| **Điểm lặp** của một thư | Bộ (`equipment_id`, `fault_start_time`, `reference_no`, dòng đầu `Problem`) khi thư được xét; không được xét thì là không có |
| Phải tính lại | Lấy điểm lặp **trước và sau** của thư đang xử lý và của **mọi thư bị bước 6 đổi**. Thư nào có hai điểm khác nhau thì cả hai là điểm đổi. Thư đang xử lý mà được xét thì điểm sau của nó **luôn** là điểm đổi, vì bước 5 vừa ghi đè `parsed.repeat` và cửa sổ lặp có thể đã đổi. Quanh mỗi điểm đổi, tính lại mọi thư được xét cùng máy có `fault_start_time` trong ±1 cửa sổ. Tải thư để so trong ±2 cửa sổ |
| Thư không còn được xét | `{ repeat: false, same_problem: null }` |

**Lỗi:** `emlStore.get` hoặc `readEml` lỗi → `EML_READ_FAILED`; phần còn lại của bước 2 → `PARSE_FAILED`; bước 1 và 3–8 → `PROCESS_FAILED`. Sau khi giao dịch đã hủy, ghi `retry_count + 1` và `last_error` bằng câu lệnh riêng, rồi ném `new Error(<mã>)`, không kèm `cause`. Câu lệnh riêng đó cũng hỏng thì vẫn ném lỗi chỉ có mã, không để lỗi CSDL gốc thoát ra. `markExhausted` và `reprocess` theo cùng quy tắc, mã `PROCESS_FAILED`.

**`markExhausted(emailId)`**: khóa khách hàng, đọc lại mẫu; mẫu `OFF` → giữ nguyên. Thư còn `MOI` → `HANG_DOI_TAY`, `LOI_HE_THONG`, `processed_at = now`. Trạng thái khác thì không đổi, để lần xử lý lại bị hỏng không làm mất kết quả cũ.

**`reprocess`**: tạo việc cho thư của mẫu có `received_at` trong `[from, to)`, có `eml_path`, trạng thái thuộc `MOI`, `DA_PHAN_TICH`, `HANG_DOI_TAY`, hoặc `BO_QUA` với `reason` khác `TU_CHOI_THU_CONG` (thư bị loại do mẫu sửa sai); trả số việc. Mẫu `OFF` → 0. Tạo theo lô 500, mỗi lô một giao dịch.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T08-01 | **70 thư mẫu**, `CHAY_THU` | Bảng chấm dưới đây, 70/70 | – |
| T08-02 | Xử lý lại cả 70 thư | Mọi dòng giống hệt, trừ `processed_at`, `updated_at`; gồm hai thư có `repeat` đúng | Chỉ tính lại khi điểm lặp đổi |
| T08-03 | Xử lý 70 thư theo thứ tự ngược, rồi theo một thứ tự trộn cố định | Cùng `state`, `reason`, `lifecycle`, `head_email_id`, `parsed` với T08-01 | Chỉ cập nhật thư đang xử lý |
| T08-04 | Khớp máy: từng dòng của bảng, gồm hai máy trùng mã ở hai khách hàng | Đúng `reason`; `equipment_id` null khi có `reason` | Bỏ kiểm khách hàng |
| T08-05 | `Close` xử lý trước thư giao cùng INC: (a) `Close` nhận sau; (b) `Close` nhận trước | (a) `TAO_MOI`, `DONG_TMS`; (b) `TAO_MOI`, `TMS_KHONG_KHOP`. Cả hai `head_email_id` trỏ thư giao | Không chạy lại chuỗi |
| T08-06 | PostgreSQL: hai thư giao giống nhau cùng INC mới, `process` đồng thời | Một `TAO_MOI`, một `BO_TRUNG` | Bỏ khóa |
| T08-07 | Thư giao đầu không thấy máy, rồi thư giao gửi lại giống hệt, rồi `Arrived`; thêm máy; chỉ xử lý lại thư đầu | Trước: `HANG_DOI_TAY`, `GAN_CHO`, `GAN_CHO`; sau: cả ba `DA_PHAN_TICH`, nhánh `TAO_MOI`, `BO_TRUNG`, `TMS_ARRIVED`; thư hai có `equipment_id` | Không cập nhật thư khác; không khớp lại máy cho thư khác |
| T08-08 | Hai khách hàng, hai mẫu, cùng mã INC | Hai chuỗi riêng | Bỏ `customer_id` |
| T08-09 | Máy ngừng dùng, không SLA, không chi nhánh; ô `Contact` toàn `N/A`; danh bạ: (a) người đầu không SĐT, người hai chỉ có `office_phone`; (b) trống | (a) người hai, ba cờ; (b) `contact` null, đủ bốn cờ đúng thứ tự. Cả hai `DA_PHAN_TICH` | Bỏ từng cờ |
| T08-10 | Mẫu `OFF`: (a) từ trước khi việc chạy, kho tệp đang lỗi, rồi `markExhausted`; (b) chuyển giữa bước 2 và 3. Sau đó bật lại và `reprocess` | (a) không gọi `emlStore.get`, `retry_count` 0; cả hai giữ `MOI`; sau đó `DA_PHAN_TICH` | Bỏ kiểm ở bước 1; ở bước 3; ở `markExhausted` |
| T08-11 | Thư không đạt DMARC cùng INC với chuỗi có sẵn | `HANG_DOI_TAY`, có `parsed`; chuỗi kia không đổi | Cho vào chuỗi |
| T08-12 | Hai INC cùng máy: cách 23 giờ, thư nhận sau xử lý trước; cách 25 giờ; cùng `terminal_no` nhưng hai máy khác `equipment_id`; ca 25 giờ sau khi nâng `repeat_window_hours` lên 48 và `reprocess` | Thư nhận sau `repeat` đúng; sai; sai; đúng | Bỏ tính lại; so theo `terminal_no` |
| T08-13 | `emlStore.get` lỗi | Ném; `MOI`, `retry_count` 1, `EML_READ_FAILED`. Sau `markExhausted`: `HANG_DOI_TAY`, `LOI_HE_THONG` | – |
| T08-14 | `markExhausted` trên thư `DA_PHAN_TICH` | Không đổi | Bỏ kiểm trạng thái |
| T08-15 | Bắt toàn bộ log và mọi lỗi ném ra khi chạy: 70 thư; T08-13; `TRUNG_RFC`; phân tích ném lỗi có nội dung thư; câu lệnh CSDL ở bước 1, bước 5, câu ghi `retry_count` và `markExhausted` ném lỗi có câu SQL | Không có `@`, `09000`, mã `INC`, tiêu đề, `sourceId`, câu SQL trong log, `message`, `stack`, `cause` | Ném lỗi gốc ở từng chỗ |
| T08-16 | Mẫu tăng `version` giữa bước 2 và 3 | Kết quả theo mẫu mới, `template_version` mới | Bỏ so `version` |
| T08-17 | Chuỗi giao, `Close`; bỏ người gửi khỏi mẫu rồi `process` thư giao; trả người gửi lại rồi `reprocess` | Giữa chừng: thư giao `BO_QUA` với `parsed`, `lifecycle`, `head_email_id`, `equipment_id` đều null, `Close` thành `TMS_KHONG_KHOP` và `head_email_id` null. Cuối: như ban đầu | Không chạy lại chuỗi cũ; không xóa cột; `reprocess` bỏ `BO_QUA` |
| T08-18 | `M1` giao không đạt DMARC, `M2` `Arrived`, xử lý khi `require_dmarc_pass` tắt; bật lên rồi `process` theo thứ tự `M1, M2` và `M2, M1` | Hai thứ tự cho cùng kết quả: `M1` `XAC_THUC_THAT_BAI`; `M2` `TMS_KHONG_KHOP`, `head_email_id` null | Chỉ chạy lại chuỗi khi thư qua xác thực |
| T08-19 | Máy X: `m1` (`INC_A`, nhận 10:05, lỗi 10:00) và `m2` (`INC_B`, nhận 11:00, lỗi 11:00) đã xử lý, `m2` có `repeat` đúng; rồi `m0` (`INC_A`, nhận 10:00, thiếu `Start Date`) tới muộn | `m1` thành `GAN_CHO`, `m2` thành `repeat` sai, giống khi xử lý đúng thứ tự | Chỉ tính quanh thư đang xử lý |
| T08-20 | Thư đã khớp máy và `TAO_MOI`; máy đổi mã; `Close` cùng INC tới | Thư giao giữ `DA_PHAN_TICH`, `Close` là `DONG_TMS` | Khớp lại máy cho mọi thư |
| T08-21 | Thư `BO_QUA`, `TU_CHOI_THU_CONG` có `eml_path`; `reprocess` và `process` | Không tạo việc, không đổi | Bỏ điều kiện `reason` |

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
- Bộ 70 thư có thư `BO_QUA` từ lúc thu nhận nên không có `eml_path`; đừng nhầm với thư `BO_QUA` lúc xử lý.
- `head_email_id` là `id`, còn `headKey` là `gmail_message_id`: phải đổi qua lại.
- Tìm thư "có giá trị đổi" bằng `isDeepStrictEqual`, không so chuỗi JSON: PostgreSQL đổi thứ tự khóa của `jsonb`.
- Kiểm thử đỏ không được in nội dung thư: dùng `expectSafe` với tên tệp và tên trường.
- Kết quả khác `expected.json` thì **dừng và hỏi**. Không sửa tệp đó, không thêm ngoại lệ vào bảng chấm.

## Bằng chứng trong PR

Dòng `FAIL` của T08-03 đến 12, 14 đến 21; bảng đếm trạng thái 70 thư trên PostgreSQL; thời gian chạy bộ 70 thư.

Con số 62/5/3 đã kiểm bằng mã nháp của lõi trong bộ nhớ, chưa qua CSDL.
