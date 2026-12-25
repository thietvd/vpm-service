# Task 03 – API xử lý: sửa gợi ý, bỏ qua, chạy lại

**Đọc trước:** [phần chung](README.md) K3–K5, "Thứ tự khóa khi ghi", "Ràng buộc chung"; [Task 08 đợt 2.1](../2-1-duong-ong-xu-ly-thu/task-08-xu-ly-thu.md) (`process`, bước 3–8); đặc tả FR-M5-10, 6.2; `customers.service.ts` (`update`), `caller-verification.service.ts` (`verifyWriterInTx`).

## Phạm vi

Tệp nằm trong `apps/api/src/modules/m5-tickets/email/`.

| Tệp | Việc |
|---|---|
| `email-chain.service.ts` (mới) | Chuyển nguyên bước 6 và 7 của `process` (chạy lại chuỗi, cảnh báo lặp) sang đây |
| `email-process.service.ts` | Gọi `EmailChainService`; **không đổi hành vi** |
| `email-action.service.ts` (mới), `emails.controller.ts`, `email-api.module.ts` | Ba API |
| `docs/dac-ta-he-thong-vpm.md` 9.2 | Thêm `PUT /emails/{id}/manual`; ghi `ignore` nhận `base_version` |

Làm hai commit: tách `EmailChainService` trước (kiểm thử cũ xanh, không sửa kiểm thử), rồi mới thêm API.

## Hợp đồng riêng

```ts
interface ChainPoint {
  reference_no: string | null;
  repeat: { equipment_id: number; fault_start_time: Date; reference_no: string; problem_first_line: string } | null;
}
class EmailChainService {
  /** Điểm của thư theo dữ liệu đang có trong `tx`. */
  pointOf(tx: Db, emailId: number): Promise<ChainPoint>;
  /** Bước 6 và 7 của `process`, cho mã INC trước và sau. Gọi sau khi đã ghi thư `emailId`, đang giữ khóa [5001, customerId]. */
  replay(tx: Db, input: { customerId: number; emailId: number; before: ChainPoint; repeatWindowHours: number }): Promise<void>;
}

class EmailActionService {
  updateManual(id: number, input: UpdateEmailManualInput, caller: WriteCaller): Promise<EmailDetailDto>;
  ignore(id: number, input: IgnoreEmailInput, caller: WriteCaller): Promise<EmailDetailDto>;
  reprocess(id: number, caller: WriteCaller): Promise<EmailDetailDto>;
}
```

**`updateEmailManualSchema`** (`strictObject`, thiếu khóa nào cũng là 400):

| Khóa | Quy tắc |
|---|---|
| `base_version` | `baseVersionSchema` |
| `equipment_id` | số nguyên dương hoặc null |
| `reference_no` | chuẩn hóa, 1–60 ký tự, hoặc null |
| `fault_start_time` | ISO 8601 có múi giờ, là thời điểm có thật, hoặc null |
| `fault_description` | giữ xuống dòng, 1–4000 ký tự, hoặc null |
| `tower` | `LEFT`, `RIGHT` hoặc null |
| `contact_name` | chuẩn hóa, 1–200 ký tự, hoặc null |
| `contact_phone` | bỏ dấu cách và dấu chấm, `+84` thành `0`, khớp `^0\d{8,10}$` (D59), hoặc null |

`null` nghĩa là "dùng bản máy đọc". Cả bảy trường đều null thì xóa bản sửa: `manual_edit`, `manual_equipment_id`, `manual_edited_by`, `manual_edited_at` về null, thư trở lại nhóm chờ.

**Khung chung của hai API ghi** (`updateManual`, `ignore`), trong `runAdminTx`:

1. `verifyWriterInTx(tx, caller, 'email.handle')`.
2. `requireVisible(id, callerScope, tx)` để biết `customer_id`. `customer_id` null → 422 `EMAIL_STATE_NOT_ALLOWED`.
3. Khóa `[5001, customer_id]`, rồi **gọi lại `requireVisible`**: dữ liệu ở bước 2 đã có thể cũ.
4. `assertBaseVersion('Email', …)` → `state` khác `HANG_DOI_TAY` thì 422 `EMAIL_STATE_NOT_ALLOWED`.
5. Quy tắc riêng, ghi `version + 1`, `updated_at`, nhật ký, trả `detailInTx`.

| API | Quy tắc riêng |
|---|---|
| `updateManual` | `equipment_id` khác null: máy phải có, trạm thuộc phạm vi người sửa, cùng `customer_id` với thư; sai một trong ba → 422 `EMAIL_EQUIPMENT_INVALID`. Kiểm cả khi máy không đổi so với lần trước. Nội dung giống hệt bản đang lưu → trả bản hiện tại, không ghi |
| `ignore` | `before = pointOf(tx, id)`. Ghi `state = 'BO_QUA'`, `reason = 'TU_CHOI_THU_CONG'`, `lifecycle` và `head_email_id` null, `parsed.repeat = { repeat: false, same_problem: null }`, `ignored_note/by/at`. **Giữ** `parsed`, `reference_no`, `equipment_id` và bản sửa tay để xem lại. Rồi `chain.replay(…)` |

Bỏ qua thư giao đầu thì các thư cùng INC tính lại như chưa có thư đó: `Arrived`, `Pending Arrival`, `Close` về nhánh `TMS_KHONG_KHOP` (FR-M5-10); thư giao gửi lại thành thư giao đầu mới ở kết quả dự kiến. Cách xử lý thật của trường hợp sau là R9, chốt trước GĐ3; ghi rõ trong PR.

**`reprocess(id)`**

1. Một giao dịch: `verifyWriterInTx`, `requireVisible`. Mẫu `OFF` → 422 `EMAIL_TEMPLATE_OFF`. Không thuộc điều kiện `REPROCESS` ở Task 02 → 422 `EMAIL_STATE_NOT_ALLOWED`. Ghi một dòng nhật ký `field = 'reprocess'`, `new_value = 'REQUESTED'`.
2. Ngoài giao dịch: `emailProcessService.process(id)`. Ném lỗi → đọc `last_error` của thư, trả 503 `EMAIL_PROCESS_FAILED` với `details.reason` là mã đó.
3. Giao dịch chỉ đọc mới: đọc lại phạm vi, `requireVisible`, `detailInTx`. Thư vừa khớp vào máy ngoài phạm vi người gọi → 404 như thường.

Bản sửa tay giữ nguyên khi chạy lại. Thư không còn ở `HANG_DOI_TAY` thì bản sửa vẫn xem được ở chi tiết, không sửa tiếp được.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T03-01 | `[Hồi quy]` Toàn bộ T08-* của đợt 2.1 sau commit tách | Xanh, không sửa tệp kiểm thử | – |
| T03-02 | `updateManual` đủ bảy trường | `manual_*` đúng; `parsed`, `equipment_id`, `lifecycle`, `state`, `reason` **giống hệt trước**; `version` 2; thư khác cùng INC không đổi | Ghi vào `equipment_id` |
| T03-03 | Gửi lại cùng nội dung với `version` mới; rồi gửi bảy null | Không tăng `version`, không thêm nhật ký; sau đó cả bốn cột `manual_*` null, thư về nhóm chờ | Bỏ so nội dung; giữ `manual_edited_at` |
| T03-04 | Máy không có; máy ngoài phạm vi; máy cùng phạm vi nhưng khác khách hàng | Cùng thân 422, `details.field = 'equipment_id'`; không ghi | Bỏ từng vế |
| T03-05 | `base_version` cũ; `state` là `DA_PHAN_TICH`; thư ngoài phạm vi với `base_version` cũ; thư `BO_QUA` không có khách hàng | 409 kèm `current_version`; 422; **404**; 422 | Đổi thứ tự kiểm |
| T03-06 | Chuỗi giao (`KHONG_TIM_THAY_THIET_BI`), giao gửi lại giống hệt, `Arrived`; bỏ qua thư đầu | Thư đầu `BO_QUA`, giữ `parsed`; thư hai `head_email_id` trỏ chính nó; `Arrived` theo thư hai. Bỏ qua tiếp thư hai → `Arrived` là `TMS_KHONG_KHOP`, `head_email_id` null | Không gọi `replay` |
| T03-07 | `INC_A`: thư đầu có mã máy không tồn tại, thư gửi lại có mã đúng của máy X. `INC_B`: máy X, lỗi sau 1 giờ. Bỏ qua thư đầu của `INC_A` | Trước: `INC_B` `repeat` sai. Sau: thư gửi lại là `TAO_MOI`, `INC_B` `repeat` đúng | Bỏ phần cảnh báo lặp trong `replay` |
| T03-08 | `process` rồi `reprocess` khoảng ngày trên thư đã bỏ qua | Không đổi (giữ T08-21) | – |
| T03-09 | PostgreSQL: hai người cùng `ignore`, và một người `ignore` khi `process` cùng thư đang giữ khóa (`advisory-race.ts`) | Một 200, một 409; ca sau: kết quả cuối là `BO_QUA`, `TU_CHOI_THU_CONG` hoặc 422 nếu `process` đã đưa thư ra khỏi hàng đợi, không có trạng thái lẫn | Không đọc lại sau khóa |
| T03-10 | PostgreSQL: người sửa bị rút trạm trong lúc chờ khóa | 404, không ghi | Bỏ `requireVisible` lần hai |
| T03-11 | `reprocess` sau khi thêm máy đúng mã; thư có bản sửa tay | `DA_PHAN_TICH`, `equipment_id` có; bản sửa tay còn nguyên; một dòng nhật ký `reprocess` | Xóa bản sửa |
| T03-12 | `reprocess`: mẫu `OFF`; thư `BO_QUA`; kho tệp lỗi; máy khớp được nằm ngoài phạm vi người gọi | 422 `EMAIL_TEMPLATE_OFF`; 422; 503 với `reason = 'EML_READ_FAILED'`; 404 | Bỏ từng kiểm |
| T03-13 | Nhật ký của `updateManual`, `ignore` | Có người, nguồn; bốn trường nhạy cảm là `'***'`; không có dòng `version` | Bỏ `secretFields` |
| T03-14 | Quyền: `ENG`; `COORD` bị thu quyền sau khi đăng nhập; thiếu CSRF | 403; 403; 403 `CSRF_INVALID` | – |
| T03-15 | `contact_phone`: `+84 900.000.001`, `0900 000 001`, `900000001`, `N/A` | `0900000001`, `0900000001`, 400, 400 | Bỏ chuẩn hóa |

## Bẫy

- `verifyWriterInTx` đặt `lock_timeout` cho cả giao dịch nên chờ `[5001, …]` quá hạn thành 429; đừng bắt lỗi này thành lỗi khác.
- `manual_edit` là `jsonb`: so nội dung bằng `isDeepStrictEqual`, không so chuỗi.
- `auditDiff` nhận cả dòng: tách `manual_edit` thành từng trường trước khi gọi, nếu không cả khối JSON (có SĐT) vào một dòng nhật ký không che.
- `process` tự mở giao dịch: gọi khi đang giữ giao dịch sẽ treo trên PGlite.

## Bằng chứng trong PR

Dòng `FAIL` của T03-02 đến 07, 09 đến 13, 15; job `api-postgres`.
