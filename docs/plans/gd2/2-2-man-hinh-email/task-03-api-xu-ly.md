# Task 03 – API xử lý: sửa gợi ý, bỏ qua, chạy lại

**Đọc trước:** [phần chung](README.md) K3–K5, "Thứ tự khóa khi ghi", "Ràng buộc chung"; [Task 08 đợt 2.1](../2-1-duong-ong-xu-ly-thu/task-08-xu-ly-thu.md) (`process`, bước 3–8); đặc tả FR-M5-10, 6.2; `customers.service.ts` (`update`), `caller-verification.service.ts` (`verifyWriterInTx`).

## Phạm vi

Tệp nằm trong `apps/api/src/modules/m5-tickets/email/`.

| Tệp | Việc |
|---|---|
| `email-chain.service.ts` (mới) | Chuyển nguyên phần chạy lại chuỗi và cảnh báo lặp của `EmailProcessService` sang đây: `replayChain`, `widestWindow`, `refreshRepeats`, `matchDevice`, `repeatPointOf`, `byArrival`, phần gom `changes` trong `save`. `matchDevice` để công khai vì `withCustomerData` cũng gọi |
| `email-process.service.ts` | Gọi `EmailChainService`; **không đổi hành vi** |
| `email.module.ts` (tiến trình nền) | Thêm provider `EmailChainService`; thiếu thì mọi ca T08-* của đợt 2.1 đỏ |
| `email-action.service.ts` (mới), `emails.controller.ts`, `email-api.module.ts` | Ba API; `EmailApiModule` khai thêm `EmailMatchService`, `EmailChainService`, `EmailProcessService`, `EmailActionService`. `JOB_QUEUE` lấy từ `JobSenderModule` (Task 04, đã gộp) |
| `docs/dac-ta-he-thong-vpm.md` 9.2 | Thêm `PUT /emails/{id}/manual`; ghi `ignore` nhận `base_version` |

Làm hai commit: tách `EmailChainService` trước, khai ở **cả** `email.module.ts` lẫn `email-api.module.ts` (Task 04 đã đưa `EmailProcessService` vào module API, thiếu thì API không khởi động; kiểm thử cũ xanh, không sửa kiểm thử), rồi mới thêm API.

## Hợp đồng riêng

```ts
interface ChainPoint {
  referenceNo: string | null;
  repeat: RepeatPoint | null;      // kiểu có sẵn của EmailProcessService, chuyển sang cùng tệp
}
class EmailChainService {
  /** Điểm của thư theo dữ liệu đang có trong `tx`. */
  pointOf(tx: Db, emailId: number): Promise<ChainPoint>;
  /** Chạy lại chuỗi và cảnh báo lặp, cho mã INC trước và sau. Gọi sau khi đã ghi thư `emailId`, đang giữ khóa [5001, customerId]. */
  replay(tx: Db, input: { customerId: number; emailId: number; before: ChainPoint; now: Date }): Promise<void>;
}

class EmailActionService {
  updateManual(id: number, input: UpdateEmailManualInput, caller: WriteCaller): Promise<EmailActionResultDto>;
  ignore(id: number, input: IgnoreEmailInput, caller: WriteCaller): Promise<EmailActionResultDto>;
  reprocess(id: number, caller: WriteCaller): Promise<EmailActionResultDto>;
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
2. `requireVisible(id, callerScope, tx)` để biết `customer_id`. `customer_id` null → `assertBaseVersion`, rồi 422 `EMAIL_STATE_NOT_ALLOWED` (đúng thứ tự 404 → 409 → 422 của đặc tả 6.2). **Đổi 28/12/2026 (#263):** `ignore` nhận thư này: khóa chính dòng thư thay cho bước 3, không chạy lại chuỗi. `updateManual` vẫn 422.
3. Khóa `[5001, customer_id]`. Tính lại phạm vi: `scope = await scopeService.forUser(caller.userId, tx)`, rồi **gọi lại `requireVisible(id, scope, tx)`**. Dòng thư, trạm của máy và phạm vi người gọi ở bước 1–2 đều có thể đã cũ sau khi chờ khóa. `callerScope` của `verifyWriterInTx` là bản chụp, dùng lại nó thì không thấy thay đổi.
4. `assertBaseVersion('Email', …)` → `state` khác `HANG_DOI_TAY` thì 422 `EMAIL_STATE_NOT_ALLOWED`.
5. Quy tắc riêng, ghi `version + 1`, `updated_at`, nhật ký.
6. **Kết quả (K11):** `detailInTx(id, scope, tx)`. Ném 404 (thư vừa rời phạm vi, ví dụ xóa máy chọn tay nên thư theo lại máy của trạm khác) → bắt đúng lỗi 404 đó, trả `{ email: null }`, **giao dịch vẫn thành công**.

| API | Quy tắc riêng |
|---|---|
| `updateManual` | `equipment_id` khác null: máy phải có, trạm thuộc phạm vi người sửa, cùng `customer_id` với thư; sai một trong ba → 422 `EMAIL_EQUIPMENT_INVALID`. Kiểm cả khi máy không đổi so với lần trước. Nội dung giống hệt bản đang lưu → trả bản hiện tại, không ghi |
| `ignore` | `before = pointOf(tx, id)`. Ghi `state = 'BO_QUA'`, `reason = 'TU_CHOI_THU_CONG'`, `lifecycle` và `head_email_id` null, `ignored_note/by/at`. `parsed` khác null thì `parsed.repeat = { repeat: false, same_problem: null }`; `parsed` null (thư `LOI_HE_THONG`) thì **giữ null**, không tạo JSON cụt. **Giữ** `parsed`, `reference_no`, `equipment_id` và bản sửa tay để xem lại. Rồi `chain.replay(…)` |

Bỏ qua thư giao đầu thì các thư cùng INC tính lại như chưa có thư đó: `Arrived`, `Pending Arrival`, `Close` về nhánh `TMS_KHONG_KHOP` (FR-M5-10); thư giao gửi lại thành thư giao đầu mới ở kết quả dự kiến. Cách xử lý thật của trường hợp sau là R9, chốt trước GĐ3; ghi rõ trong PR.

**`reprocess(id)`**

1. Một giao dịch: bước 1–3 của khung chung (có khóa, có đọc lại; `customer_id` null → 422). Mẫu `OFF` → 422 `EMAIL_TEMPLATE_OFF`. Không thuộc điều kiện `REPROCESS` ở Task 02 → 422 `EMAIL_STATE_NOT_ALLOWED`. Ghi một dòng nhật ký `field = 'reprocess'`, `new_value = 'REQUESTED'`.
2. Ngoài giao dịch: `emailProcessService.process(id)`.
3. Giao dịch chỉ đọc mới, tính lại phạm vi:

   | Bước 2 | Thư lúc này | Trả |
   |---|---|---|
   | Ném lỗi | Ngoài phạm vi | 404. Kiểm **trước** khi đọc `last_error`, không thì lộ lỗi của thư trạm khác |
   | Ném lỗi | Trong phạm vi | 503 `EMAIL_PROCESS_FAILED`, `details.reason` là `last_error` |
   | Xong | `reason = 'TU_CHOI_THU_CONG'` (người khác vừa bỏ qua) | 422 `EMAIL_STATE_NOT_ALLOWED` |
   | Xong | Mẫu đã `OFF` | 422 `EMAIL_TEMPLATE_OFF` |
   | Xong | Ngoài phạm vi | `{ email: null }` |
   | Xong | Còn lại | `{ email }` |

   `process` thoát êm khi gặp thư đã bỏ qua hoặc mẫu `OFF`, nên phải xét lại ở đây; không thì API báo thành công dù chưa chạy gì.

Bản sửa tay giữ nguyên khi chạy lại, nhưng thư đã `DA_PHAN_TICH` thì máy chọn tay không còn quyết định phạm vi (K2). Thư không còn ở `HANG_DOI_TAY` thì bản sửa vẫn xem được ở chi tiết, không sửa tiếp được.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T03-01 | `[Hồi quy]` Toàn bộ T08-* của đợt 2.1 sau commit tách | Xanh, không sửa tệp kiểm thử | – |
| T03-02 | `updateManual` đủ bảy trường | `manual_*` đúng; `parsed`, `equipment_id`, `lifecycle`, `state`, `reason` **giống hệt trước**; `version` 2; thư khác cùng INC không đổi | Ghi vào `equipment_id` |
| T03-03 | Gửi lại cùng nội dung với `version` mới; rồi gửi bảy null | Không tăng `version`, không thêm nhật ký; sau đó cả bốn cột `manual_*` null, thư về nhóm chờ | Bỏ so nội dung; giữ `manual_edited_at` |
| T03-04 | Máy không có; máy ngoài phạm vi; máy cùng phạm vi nhưng khác khách hàng | Cùng thân 422, `details.field = 'equipment_id'`; không ghi | Bỏ từng vế |
| T03-05 | `base_version` cũ; `state` là `DA_PHAN_TICH`; thư ngoài phạm vi với `base_version` cũ; thư `BO_QUA` không có khách hàng, `base_version` đúng rồi sai | 409 kèm `current_version`; 422; **404**; 422, 409 | Đổi thứ tự kiểm |
| T03-06 | Chuỗi giao (`KHONG_TIM_THAY_THIET_BI`), giao gửi lại giống hệt, `Arrived`; bỏ qua thư đầu | Thư đầu `BO_QUA`, giữ `parsed`; thư hai `head_email_id` trỏ chính nó; `Arrived` theo thư hai. Bỏ qua tiếp thư hai → `Arrived` là `TMS_KHONG_KHOP`, `head_email_id` null | Không gọi `replay` |
| T03-07 | `INC_A`: thư đầu có mã máy không tồn tại, thư gửi lại có mã đúng của máy X. `INC_B`: máy X, lỗi sau 1 giờ. Bỏ qua thư đầu của `INC_A` | Trước: `INC_B` `repeat` sai. Sau: thư gửi lại là `TAO_MOI`, `INC_B` `repeat` đúng | Bỏ phần cảnh báo lặp trong `replay` |
| T03-08 | `process` rồi `reprocess` khoảng ngày trên thư đã bỏ qua | Không đổi (giữ T08-21) | – |
| T03-09 | PostgreSQL (`advisory-race.ts`): (a) hai người cùng `ignore`; (b) `process` cùng thư giữ khóa trước và đưa thư sang `DA_PHAN_TICH`, `ignore` chờ; (c) `ignore` giữ khóa trước, `process` chờ | (a) một 200, một 409; (b) `ignore` **phải** 422, thư giữ `DA_PHAN_TICH`, `ignored_at` null; (c) 200, thư giữ `BO_QUA`, `TU_CHOI_THU_CONG` | Không đọc lại sau khóa |
| T03-10 | PostgreSQL, thay đổi trong lúc chờ khóa: (a) máy của thư chuyển sang trạm khác; (b) xóa thẳng dòng `user_station` của người sửa bằng kết nối khác | 404, không ghi, ở cả hai | Bỏ `requireVisible` lần hai; dùng lại `callerScope` của bước 1 |
| T03-11 | `reprocess` sau khi thêm máy đúng mã; thư có bản sửa tay chọn máy khác | `DA_PHAN_TICH`, `equipment_id` có; bản sửa tay còn nguyên; `equipment` là máy tự khớp; một dòng nhật ký `reprocess` | Xóa bản sửa; để máy chọn tay thắng |
| T03-12 | `reprocess`: mẫu `OFF`; thư `BO_QUA`; kho tệp lỗi; kho tệp lỗi và máy của thư vừa chuyển sang trạm khác; máy khớp được nằm ngoài phạm vi người gọi | 422 `EMAIL_TEMPLATE_OFF`; 422; 503 với `reason = 'EML_READ_FAILED'`; 404 không có `details`; 200 `{ email: null }` và thư đã `DA_PHAN_TICH` | Bỏ từng kiểm; đọc `last_error` trước khi kiểm phạm vi |
| T03-16 | `updateManual` bảy null trên thư tự khớp máy ở trạm B, máy chọn tay ở trạm A; người gọi là `COORD` của A | 200 `{ email: null }`; bốn cột `manual_*` null; thân trả về không có gì của trạm B | Trả chi tiết không kiểm lại phạm vi |
| T03-17 | `ignore` thư `LOI_HE_THONG` có `parsed` null | 200; `parsed` vẫn null; chi tiết đọc lại được | Ghi `{ ...parsed, repeat }` |
| T03-18 | `reprocess` khi, giữa bước 1 và 2, người khác bỏ qua thư; hoặc mẫu chuyển `OFF` | 422 đúng mã, không phải 200 | Bỏ kiểm ở bước 3 |
| T03-13 | Nhật ký của `updateManual`, `ignore` | Có người, nguồn; bốn trường nhạy cảm là `'***'`; không có dòng `version` | Bỏ `secretFields` |
| T03-14 | Quyền: `ENG`; `COORD` bị thu quyền sau khi đăng nhập; thiếu CSRF | 403; 403; 403 `CSRF_INVALID` | – |
| T03-15 | `contact_phone`: `+84 900.000.001`, `0900 000 001`, `900000001`, `N/A` | `0900000001`, `0900000001`, 400, 400 | Bỏ chuẩn hóa |

## Bẫy

- `verifyWriterInTx` đặt `lock_timeout` cho cả giao dịch nên chờ `[5001, …]` quá hạn thành 429; đừng bắt lỗi này thành lỗi khác.
- `manual_edit` là `jsonb`: so nội dung bằng `isDeepStrictEqual`, không so chuỗi.
- `auditDiff` nhận cả dòng: tách `manual_edit` thành từng trường trước khi gọi, nếu không cả khối JSON (có SĐT) vào một dòng nhật ký không che.
- `process` tự mở giao dịch: gọi khi đang giữ giao dịch sẽ treo trên PGlite. Giao dịch đó không đặt `lock_timeout`, nên bước 2 của `reprocess` có thể chờ khóa khách hàng lâu hơn các API khác; giữ như vậy, ghi vào mục rủi ro của PR.

## Bằng chứng trong PR

Dòng `FAIL` của T03-02 đến 07, 09 đến 13, 15 đến 18; job `api-postgres`.
