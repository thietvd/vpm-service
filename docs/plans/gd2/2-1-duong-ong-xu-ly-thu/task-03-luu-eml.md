# Task 03 – Lưu `.eml` mã hóa

**Đọc trước:** [phần chung](README.md) K6, K7; thiết kế bộ đọc email §14; `apps/api/src/common/crypto.ts`, `config/env.ts` và kiểm thử của hai tệp này.

## Phạm vi

| Tệp | Việc |
|---|---|
| `apps/api/src/common/crypto.ts` | Thêm bản nhận byte |
| `apps/api/src/config/env.ts` | Biến môi trường |
| `apps/api/src/storage/eml-store.ts`, `s3-blob.ts`, `file-blob.ts`, `storage.module.ts` (mới) | Nơi lưu |
| `apps/api/src/worker.module.ts` | Thêm `StorageModule` |
| `apps/api/package.json` | `@aws-sdk/client-s3` |

Không làm: xóa thư quá 24 tháng (đợt 2.3), đường tải thư cho giao diện (đợt 2.2).

Tệp mẫu biến môi trường ở gốc kho: agent có thể không được phép mở. Khi đó liệt kê biến trong PR để trưởng nhóm thêm.

## Hợp đồng riêng

```ts
// common/crypto.ts – cùng định dạng [keyId 1][iv 12][tag 16][dữ liệu], AAD = keyId
export function encryptBytes(plain: Buffer, ring?: R): Buffer;    // R: đúng kiểu tham số `ring` của encryptSecret
export function decryptBytes(payload: Buffer, ring?: R): Buffer;
// encryptSecret, decryptSecret giữ chữ ký, gọi hai hàm trên

// storage/eml-store.ts
export interface BlobStore { put(key: string, body: Buffer): Promise<void>; get(key: string): Promise<Buffer> }
export class EncryptedEmlStore implements EmlStore { constructor(blobs: BlobStore, ring?: R) }
export function emlKeyOf(sourceId: string, receivedAt: Date): string;
//   eml/<yyyy>/<MM>/<sha256 hex của sourceId>.bin, năm và tháng theo UTC
export class EmlStoreError extends Error { constructor(readonly op: 'put' | 'get') }  // thông báo cố định, không kèm lỗi gốc, đường dẫn hay khóa
```

| Biến | Bắt buộc | Nghĩa |
|---|---|---|
| `S3_ENDPOINT` | Khi production | URL; production chỉ nhận `https:`, nơi khác nhận cả `http:` |
| `S3_BUCKET`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` | Khi production | |
| `S3_REGION` | Không, mặc định `us-east-1` | |
| `S3_FORCE_PATH_STYLE` | Không, mặc định `true` | |
| `EML_DIR` | Không | Thư mục lưu khi không có S3, chỉ ngoài production |
| `EMAIL_SYSTEM_SENDERS` | Không, mặc định rỗng | Các email cách nhau dấu phẩy, đổi chữ thường; sai dạng thì báo lỗi |

`Env` thêm:

```ts
s3: { endpoint: string; region: string; bucket: string; accessKeyId: string; secretAccessKey: string; forcePathStyle: boolean } | undefined;
emlDir: string | undefined;
emailSystemSenders: readonly string[];
```

- Có một trong bốn biến S3 bắt buộc mà thiếu biến khác → `Missing required environment variable: <tên>`.
- Chọn nơi lưu: có `s3` → S3; không thì `EML_DIR`; không có cả hai → thư mục `vpm-eml` trong `os.tmpdir()`.
- Production thiếu nhóm S3 thì cả API cũng không khởi động. Chấp nhận vì hệ thống chưa triển khai và đợt 2.2 API cần đọc `.eml`; ghi vào "Rủi ro" của PR.
- Cả `S3BlobStore`, `FileBlobStore` và `EncryptedEmlStore` (kể cả lỗi giải mã) chỉ ném `EmlStoreError`.
- `StorageModule` lấy bộ khóa từ `ENV` (`dataKeys`, `dataKeyCurrent`) đưa vào `EncryptedEmlStore`, không để nó tự đọc `process.env`.
- Có nhóm S3 hoặc `EML_DIR` mà thiếu `DATA_KEYS` → `Missing required environment variable: DATA_KEYS`, ở mọi môi trường. Thiếu khóa thì mỗi lần khởi động sinh khóa mới, thư đã lưu không đọc lại được.
- S3 client: `requestChecksumCalculation` và `responseChecksumValidation` đều `'WHEN_REQUIRED'` (nhiều kho tương thích S3 không nhận kiểu kiểm tra mới), `maxAttempts: 3`, `requestHandler: { connectionTimeout: 5_000, requestTimeout: 30_000, throwOnRequestTimeout: true }`. SDK nhận thẳng object này, không thêm gói. Ghi rõ `throwOnRequestTimeout` vì có bản quá giờ chỉ ghi cảnh báo. `Body` là `Buffer`, không dùng stream.
- `FileBlobStore`: từ chối khóa ra ngoài thư mục gốc (so bằng `path.relative`, không so tiền tố chuỗi); tạo thư mục `mode: 0o700`; ghi tệp tạm tên ngẫu nhiên `mode: 0o600` rồi đổi tên.

## Tiêu chí đạt

| ID | Ca | Khẳng định | Bỏ gì để đỏ |
|---|---|---|---|
| T03-01 | `Buffer.from([0, 255, 128, 13, 10])` và buffer rỗng | Mã hóa rồi giải mã ra đúng byte | Đi qua chuỗi |
| T03-02 | Một bản mã cố định sinh bằng mã trước khi sửa, khóa thử cố định | `decryptSecret` vẫn đọc được | Đổi định dạng |
| T03-03 | Sửa một byte ở từng phần: iv, tag, dữ liệu; keyId không có trong bộ khóa | `decryptBytes` ném lỗi | – |
| T03-04 | Mã hóa bằng khóa 1, đổi khóa hiện tại sang 2 | Vẫn giải được | – |
| T03-05 | `EncryptedEmlStore` với một thư mẫu | Dữ liệu tới `BlobStore` không chứa `Subject:`; `get` trả đúng thư gốc | Bỏ mã hóa |
| T03-06 | **Làm sớm.** S3 client thật gọi tới máy chủ `node:http` dựng trong kiểm thử | `PUT /<bucket>/<key>` nhận đúng byte, không có header `x-amz-checksum-*` và `aws-chunked`; `GET` trả đúng | Bỏ `WHEN_REQUIRED` |
| T03-07 | Máy chủ S3 trả 404 và 500; `FileBlobStore.get` tệp không có; `EncryptedEmlStore.get` dữ liệu bị sửa | Đều `EmlStoreError`; thông báo, `cause` và `stack` không chứa URL, bucket, khóa, đường dẫn kho tệp | Ném lỗi gốc, từng lớp |
| T03-08 | `FileBlobStore` với khóa `../x` và `../<tên thư mục gốc>-2/x` | Ném lỗi, không tạo tệp | Bỏ kiểm |
| T03-09 | `loadEnv` | Production thiếu từng biến S3 → lỗi đúng tên; `http:` ở production → lỗi; `" A@Example.com, b@example.com "` → hai địa chỉ chữ thường; `"abc"` → lỗi; ngoài production có `EML_DIR` mà thiếu `DATA_KEYS` → lỗi | Bỏ từng kiểm |
| T03-10 | `emlKeyOf` | Cùng đầu vào cho cùng khóa; khóa không chứa `sourceId`; `2026-12-31T23:30:00Z` → `eml/2026/12/` | – |
| T03-11 | Máy chủ S3 nhận kết nối nhưng không trả lời; ca thử đặt `requestTimeout` 200 ms, `maxAttempts` 1 | `EmlStoreError` trong 5 giây | Bỏ cả `requestHandler` |

## Bẫy

- Kiểm thử `loadEnv` không được in giá trị biến khi đỏ: dùng `expectSafe` (xem #112 mục C).
- Kiểm thử hiện có đang gọi `loadEnv` với `production` sẽ đỏ vì thiếu biến S3: thêm biến giả vào dữ liệu thử, không nới quy tắc.

## Bằng chứng trong PR

Dòng `FAIL` của T03-01, 05 đến 09, 11; `pnpm audit --prod`.
