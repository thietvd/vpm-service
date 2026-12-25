# Task 07 – Màn `EM-04`: mẫu và chế độ

**Đọc trước:** [phần chung](README.md) K8; [Task 04](task-04-api-mau.md); thiết kế bộ đọc email §6.1, §10; mẫu `pages/customers/ConfigPanel.tsx`, `ConfigForm.tsx` và các ca `ConfigPanel.sync.test.tsx`.

## Phạm vi

| Tệp | Việc |
|---|---|
| `packages/api-client/src/endpoints/email-templates.ts` (mới), `index.ts` | Năm hàm gọi |
| `apps/web/src/queries/email-templates.ts` (mới) | `useListEmailTemplates`, `useEmailTemplate`, `useEmailTemplateMutations` |
| `apps/web/src/pages/email-templates/` (mới): `EmailTemplatesPage.tsx`, `EmailTemplateDetailPage.tsx`, `EmailTemplateForm.tsx`, `ModeModal.tsx`, `ReprocessModal.tsx`, `template-form.ts` | |
| `routes/management/mailbox.tsx`, `routes/management.test.tsx`, `e2e/real/phan-quyen-gd1.spec.ts`, `mailbox.json`, `nav.json`, `e2e/real/email-templates.spec.ts` | Route, menu (`nav:emailTemplates`), chữ, e2e |

## Hợp đồng riêng

```ts
export const emailTemplatesKeys = {
  list: (userId: number | null) => ['emailTemplates', 'list', userId] as const,
  detail: (userId: number | null, id: number | null) => ['emailTemplates', 'detail', userId, id] as const,
};
export const templateLockId = (id: number) => `email-template:${id}` as const;
export const TEMPLATE_CANCEL_KEYS = [['emailTemplates']] as const;
export const TEMPLATE_INVALIDATION_KEYS = [['emailTemplates'], ['mailbox'], ['audit']] as const;   // chế độ đổi làm đổi allowed_actions của thư

export interface EmailTemplateMutationsHandle extends CustomerWriteBase {
  update(p: { input: UpdateEmailTemplateInput; expectedScope: number }): Promise<ScopedWriteResult<EmailTemplateDto>>;
  setMode(p: { input: { base_version: number; mode: EmailMode }; expectedScope: number }): Promise<ScopedWriteResult<EmailTemplateDto>>;
  reprocess(p: { input: { from: string; to: string }; expectedScope: number }): Promise<ScopedWriteResult<{ queued: number }>>;
}
export function useEmailTemplateMutations(id: number): EmailTemplateMutationsHandle;

// template-form.ts
export interface TemplateDraft {
  name: string; senders: string[]; columns: Record<EmailTemplateColumnKey, string>;
  require_dmarc_pass: boolean; repeat_window_hours: number | '';
}
export function templateDraftFrom(dto: EmailTemplateDto): TemplateDraft;
```

**Route:** `/mau-email` (menu "Mẫu email", `order: 102`), `/mau-email/:id`; quyền `email_template.manage`.

**`EmailTemplatesPage`**: Tên, Khách hàng, Người gửi, Chế độ, Phiên bản, Cập nhật lúc. Danh sách rỗng: câu hướng dẫn mẫu do quản trị hệ thống tạo lúc cài đặt.

**`EmailTemplateDetailPage`**
- Đầu trang: tên, khách hàng, chế độ, phiên bản, nút "Đổi chế độ", "Chạy lại thư".
- Biểu mẫu: tên; người gửi (thêm, xóa từng dòng); 9 tên cột, nhãn là trường nghiệp vụ; chặn DMARC; cửa sổ cảnh báo lặp (giờ). Tắt chặn DMARC thì hiện cảnh báo: thư giả mạo người gửi sẽ được phân tích như thư thật.
- Khối chỉ đọc "Quy tắc nâng cao": các biểu thức chính quy, kèm câu "Liên hệ quản trị hệ thống để đổi".

**`ModeModal`**: `OFF` và `CHAY_THU` chọn được; `HO_TRO`, `TU_DONG` hiện nhưng khóa, ghi "Có khi quản lý ticket đi vào hoạt động". Mỗi chế độ một câu mô tả. Chuyển sang `OFF`: nêu rõ thư mới chỉ được lưu, chưa phân tích. Chuyển từ `OFF` sang `CHAY_THU` xong: gợi ý chạy lại thư đã nhận trong lúc tắt.

**`ReprocessModal`**: từ ngày, đến ngày (tối đa 366 ngày). Xong thì báo "Đã xếp {{count}} thư vào hàng chờ xử lý"; 0 thư thì báo không có thư nào. Khóa khi mẫu `OFF`.

**Kết quả lệnh ghi:** 409 giữ nháp và có nút tải bản mới; 422 `EMAIL_SENDER_TAKEN` hiện ở ô người gửi; 422 `EMAIL_MODE_NOT_AVAILABLE`, `EMAIL_TEMPLATE_OFF` hiện trong hộp; 503 `JOB_QUEUE_UNAVAILABLE` hiện câu "Chưa gửi được việc cho tiến trình xử lý thư. Kiểm tra tiến trình này rồi thử lại", giữ hộp; 404 về danh sách. Ba lệnh cùng khóa `templateLockId`, nên khi một lệnh đang chạy hoặc chờ tải lại thì cả ba nút khóa.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Tầng | Bỏ gì để đỏ |
|---|---|---|---|---|
| T07-01 | Quyền: `COORD`; vai trò chỉ có `email_template.manage` | Không menu, 0 GET; vào được | Vitest, e2e | Bỏ `ready` |
| T07-02 | Sửa một tên cột rồi lưu | Thân gửi đúng khóa của `updateEmailTemplateSchema`, không có `regex` | Vitest | Gửi cả `definition` |
| T07-03 | Hai cột trùng tên khác hoa thường; người gửi trùng; 0 người gửi; cửa sổ 0, 169, trống | Lỗi đúng ô, 0 PUT | Vitest | Bỏ từng kiểm |
| T07-04 | 409 khi lưu; khi đổi chế độ | Nháp biểu mẫu còn; hộp chế độ báo đã đổi và tải bản mới | Vitest | – |
| T07-05 | Từng mã lỗi ở "Kết quả lệnh ghi" | Đúng chỗ | Vitest | Gộp vào câu chung |
| T07-06 | Đang có nháp chưa lưu, bấm "Đổi chế độ" | Hỏi bỏ thay đổi hay ở lại; ở lại thì nháp còn, 0 PUT | Vitest | Bỏ câu hỏi |
| T07-07 | Đổi phạm vi khi lệnh đang chờ | `stale`, không báo | Vitest `createDeferred` | Bỏ kiểm thế hệ |
| T07-08 | Đổi chế độ xong | `['mailbox']` bị làm mới | Vitest | Bỏ khóa đó |
| T07-09 | API thật: `CHAY_THU` → `OFF` → `CHAY_THU`, sửa cửa sổ lặp, tải lại trang | Giá trị giữ, phiên bản tăng 3 | e2e | – |
| T07-10 | 390×844, 360×740 | Không tràn, vùng bấm đủ | e2e `[Bố cục]` | – |

## Bẫy

- Đổi chế độ cũng tăng `version` của mẫu: biểu mẫu đang mở sẽ gặp 409, vì vậy có T07-06.
- Máy chủ e2e không chạy tiến trình nền: nút "Chạy lại thư" trả 503, dùng chính ca này để kiểm câu báo.

## Bằng chứng trong PR

Dòng `FAIL` của T07-01 đến 08; ảnh chi tiết mẫu và hộp chế độ.
