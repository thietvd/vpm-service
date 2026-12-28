# Task 06 – Truy vết yêu cầu → ca kiểm (khung)

**Đọc trước:** [phần chung](README.md); đặc tả mục 5, 7, 10.4, 13.3, Phụ lục B.

Ba PR: **06a** công cụ và M1; **06b** M2, M3, M4; **06c** phần thư của M5, việc nền, mã lỗi. Chi tiết viết khi sắp giao; dưới đây là hợp đồng không đổi.

## Hợp đồng riêng
`scripts/traceability/<nhóm>.json`, `scripts/check-traceability.js` (Node thuần, chạy trong `pnpm lint`):

```json
{
  "FR-M1-05": {
    "status": "due",
    "conditions": [
      { "id": "FR-M1-05.scope", "text": "Điều phối viên chỉ thấy nhật ký trong phạm vi trạm",
        "tests": [{ "file": "apps/api/test/m1/audit.e2e.test.ts", "title": "…" }] },
      { "id": "FR-M1-05.x", "text": "…", "gap": "#300" }
    ]
  },
  "FR-M6-01": { "status": "later", "phase": "GĐ3" }
}
```

| Luật | Đỏ khi |
|---|---|
| Đủ yêu cầu | Mã `FR-*` ở đặc tả không có trong JSON, có hai nơi, hoặc JSON có mã lạ |
| Đủ ca | `due` mà không có điều kiện, hoặc điều kiện không có `tests` lẫn `gap` |
| Ca có thật | Tệp không có, tiêu đề không có trong tệp, hoặc ca bị `skip`, `todo`, `only` |
| Mã lỗi | Mã khai ở `packages/shared/src/api.ts` không được khẳng định trong kiểm thử API nào, trừ danh sách dự phòng có lý do |
| Hàng đợi | Hàng đợi trong `QUEUES` không có ca chạy với pg-boss thật |

`gap` chỉ được phép tới trước GĐ3. `--report` in số điều kiện đạt, thiếu, chưa đến đợt theo module.

## Cách tách điều kiện
Đọc yêu cầu, viết mỗi điều **có thể sai độc lập** thành một điều kiện: đúng, bị từ chối, biên, phạm vi, nhật ký. Rồi mới tìm ca có sẵn, đọc thân ca để chắc nó khẳng định đúng điều đó. Không viết điều kiện từ tên ca. Trưởng nhóm và người soát đối chiếu điều kiện với đặc tả trước khi điền ca.
