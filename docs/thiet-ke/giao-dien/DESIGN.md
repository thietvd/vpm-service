---
version: alpha
name: VPM Service
description: Hệ thống giao diện của ứng dụng web VPM Service – quản lý dịch vụ bảo trì thiết bị ngân hàng. Màn điều phối, duyệt, quản trị trên máy tính; màn KTV và ký xác nhận trên điện thoại.
colors:
  primary: "#2563eb"
  primary-strong: "#1d4ed8"
  primary-soft: "#eef3ff"
  on-primary: "#ffffff"
  background: "#f6f7f9"
  surface: "#ffffff"
  text: "#111827"
  muted: "#5f6b7a"
  border: "#e4e7ec"
  logo: "#e8232a"
  danger: "#c62828"
  danger-soft: "#fdecec"
  warning: "#6b4e00"
  warning-soft: "#fff4d6"
  success: "#166534"
  success-soft: "#e7f6ec"
  info: "#1e40af"
  info-soft: "#e8efff"
  overtime-text: "#991b1b"
  overtime-soft: "#fee2e2"
  status-new-text: "#075985"
  status-new-bg: "#e0f2fe"
  status-assign-text: "#3730a3"
  status-assign-bg: "#e0e7ff"
  status-receiving-text: "#115e59"
  status-receiving-bg: "#ccfbf1"
  status-startoff-text: "#5b21b6"
  status-startoff-bg: "#ede9fe"
  status-arrived-text: "#155e75"
  status-arrived-bg: "#cffafe"
  status-solving-text: "#9a3412"
  status-solving-bg: "#ffedd5"
  status-solved-text: "#86198f"
  status-solved-bg: "#fae8ff"
  status-approval-text: "#92400e"
  status-approval-bg: "#fef3c7"
  status-rejected-text: "#9f1239"
  status-rejected-bg: "#ffe4e6"
  status-success-text: "#166534"
  status-success-bg: "#dcfce7"
  status-discard-text: "#4b5563"
  status-discard-bg: "#f3f4f6"
  chart-1: "#257de0"
  chart-2: "#f47230"
  chart-3: "#00b894"
  chart-4: "#f2a600"
  chart-5: "#ee7fac"
  chart-6: "#008a17"
typography:
  headline-lg:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 24px
    fontWeight: 700
    lineHeight: 1.3
    letterSpacing: -0.01em
  headline-md:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 20px
    fontWeight: 700
    lineHeight: 1.3
  title-md:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.4
  body-lg:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
  body-md:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.5
  body-sm:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.45
  label-md:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 14px
    fontWeight: 600
    lineHeight: 1.3
  label-sm:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 12px
    fontWeight: 600
    lineHeight: 1.3
  data-md:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.4
    fontFeature: "'tnum' 1"
  data-xl:
    fontFamily: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif"
    fontSize: 32px
    fontWeight: 700
    lineHeight: 1.1
    fontFeature: "'tnum' 1"
  code-sm:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontSize: 13px
    fontWeight: 500
    lineHeight: 1.4
rounded:
  sm: 6px
  md: 10px
  lg: 14px
  full: 9999px
spacing:
  xs: 4px
  sm: 8px
  md: 12px
  lg: 16px
  xl: 24px
  2xl: 32px
  touch-target: 48px
  ktv-column: 720px
motion:
  fast:
    duration: 150ms
    delay: 0ms
    timingFunction: ease
  standard:
    duration: 200ms
    delay: 0ms
    timingFunction: ease-out
components:
  page:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text}"
    typography: "{typography.body-md}"
  page-ktv:
    backgroundColor: "{colors.background}"
    textColor: "{colors.text}"
    typography: "{typography.body-lg}"
  header:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    height: 56px
  logo:
    textColor: "{colors.logo}"
    height: 32px
  nav-item:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 40px
  nav-item-active:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.primary-strong}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 40px
  bottom-nav-ktv:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    height: 64px
  card:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    padding: 16px
  divider:
    backgroundColor: "{colors.border}"
    height: 1px
  text-muted:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.muted}"
    typography: "{typography.body-sm}"
  text-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.danger}"
    typography: "{typography.body-sm}"
  button-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 40px
    padding: 16px
  button-primary-hover:
    backgroundColor: "{colors.primary-strong}"
    textColor: "{colors.on-primary}"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.primary-strong}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 40px
    padding: 16px
  button-secondary-hover:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.primary-strong}"
  button-danger:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.danger}"
    typography: "{typography.label-md}"
    rounded: "{rounded.md}"
    height: 40px
    padding: 16px
  button-danger-hover:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.danger}"
  button-ktv-primary:
    backgroundColor: "{colors.primary}"
    textColor: "{colors.on-primary}"
    typography: "{typography.title-md}"
    rounded: "{rounded.lg}"
    height: 52px
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body-md}"
    rounded: "{rounded.md}"
    height: 40px
  input-ktv:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.md}"
    height: 48px
  table-header:
    backgroundColor: "{colors.background}"
    textColor: "{colors.muted}"
    typography: "{typography.label-sm}"
    height: 40px
  table-row:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.body-md}"
    height: 44px
  table-row-hover:
    backgroundColor: "{colors.primary-soft}"
    textColor: "{colors.text}"
  stat-tile:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    typography: "{typography.data-xl}"
    rounded: "{rounded.lg}"
    padding: 16px
  alert-warning:
    backgroundColor: "{colors.warning-soft}"
    textColor: "{colors.warning}"
    rounded: "{rounded.md}"
    padding: 12px
  alert-danger:
    backgroundColor: "{colors.danger-soft}"
    textColor: "{colors.danger}"
    rounded: "{rounded.md}"
    padding: 12px
  alert-success:
    backgroundColor: "{colors.success-soft}"
    textColor: "{colors.success}"
    rounded: "{rounded.md}"
    padding: 12px
  alert-info:
    backgroundColor: "{colors.info-soft}"
    textColor: "{colors.info}"
    rounded: "{rounded.md}"
    padding: 12px
  badge-overtime:
    backgroundColor: "{colors.overtime-soft}"
    textColor: "{colors.overtime-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-new:
    backgroundColor: "{colors.status-new-bg}"
    textColor: "{colors.status-new-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-assign:
    backgroundColor: "{colors.status-assign-bg}"
    textColor: "{colors.status-assign-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-receiving:
    backgroundColor: "{colors.status-receiving-bg}"
    textColor: "{colors.status-receiving-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-startoff:
    backgroundColor: "{colors.status-startoff-bg}"
    textColor: "{colors.status-startoff-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-arrived:
    backgroundColor: "{colors.status-arrived-bg}"
    textColor: "{colors.status-arrived-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-solving:
    backgroundColor: "{colors.status-solving-bg}"
    textColor: "{colors.status-solving-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-solved:
    backgroundColor: "{colors.status-solved-bg}"
    textColor: "{colors.status-solved-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-approval:
    backgroundColor: "{colors.status-approval-bg}"
    textColor: "{colors.status-approval-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-rejected:
    backgroundColor: "{colors.status-rejected-bg}"
    textColor: "{colors.status-rejected-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-success:
    backgroundColor: "{colors.status-success-bg}"
    textColor: "{colors.status-success-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  badge-status-discard:
    backgroundColor: "{colors.status-discard-bg}"
    textColor: "{colors.status-discard-text}"
    typography: "{typography.label-sm}"
    rounded: "{rounded.full}"
  chart-series-1:
    backgroundColor: "{colors.chart-1}"
  chart-series-2:
    backgroundColor: "{colors.chart-2}"
  chart-series-3:
    backgroundColor: "{colors.chart-3}"
  chart-series-4:
    backgroundColor: "{colors.chart-4}"
  chart-series-5:
    backgroundColor: "{colors.chart-5}"
  chart-series-6:
    backgroundColor: "{colors.chart-6}"
  signature-pad:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.text}"
    rounded: "{rounded.lg}"
    height: 240px
---

# VPM Service – hệ thống giao diện

Tệp này là nguồn duy nhất của màu, chữ, khoảng cách, bo góc và kiểu thành phần. Theme Mantine của `apps/web` sinh từ khối YAML đầu tệp (`apps/web/scripts/gen-theme.ts`), không ghi giá trị ở nơi khác. Thiết kế chung: [ung-dung-web.md](ung-dung-web.md). Kiểm bằng `pnpm design:lint` (linter `@google/design.md` 0.5.0, không cho phép cả lỗi lẫn cảnh báo). Khi sinh theme, mọi tham chiếu `{nhóm.tên}` được thay bằng giá trị đích (kể cả cả đối tượng `typography`), không giữ nguyên chuỗi.

## Overview

VPM Service là công cụ làm việc hằng ngày của điều phối viên, KTV hiện trường và người ký phía ngân hàng. Giao diện phải **rõ, gọn, đáng tin**: người dùng đọc nhanh trạng thái hàng chục ticket, thao tác ít bước, không bị phân tâm.

- Nền trắng và xám trung tính chiếm phần lớn; xanh `primary` là màu thao tác duy nhất.
- Đỏ của logo VPM chỉ dùng cho logo, luôn đặt trên nền trắng hoặc xám rất nhạt.
- Màn điều phối và quản trị (từ 1280px) dày thông tin: bảng, bộ lọc, ô số liệu.
- Màn KTV (360–390px, trên máy tính là một cột rộng tối đa 720px) thưa và to: chữ 16px, nút chính cao 52px ghim ở đáy, vùng bấm tối thiểu 48px, thao tác được bằng một tay.
- Người xem đầu tiên là ban giám đốc tự dùng thử bản mẫu: mọi màn phải tự giải thích được (tiêu đề rõ, trạng thái rỗng có hướng dẫn).

## Colors

- **Primary (#2563eb):** nút chính, link, mục menu đang chọn, viền tiêu điểm. `primary-strong` khi rê chuột hoặc nhấn; `primary-soft` làm nền mục đang chọn và dòng bảng khi rê chuột.
- **Nền (`background` #f6f7f9) và mặt (`surface` #ffffff):** trang nền xám rất nhạt, thẻ và bảng nền trắng.
- **Chữ (`text` #111827, `muted` #5f6b7a):** `muted` cho chữ phụ, nhãn cột, giờ giấc; cả hai đạt tương phản AA trên cả `surface` và `background`.
- **Viền (`border` #e4e7ec):** đường kẻ bảng, viền thẻ, đường chia.
- **Logo (`logo` #e8232a):** màu đỏ của ảnh `logo-vpm.png` (PNG nền trong suốt), ghi để kiểm tương phản; giao diện dùng ảnh, không tự tô màu này. Không dùng làm màu chữ, nền hay nút.
- **Trạng thái hệ thống:** `danger`, `warning`, `success`, `info` là màu chữ, mỗi màu có nền nhạt `*-soft` đi kèm. `danger` cho lỗi và nút nguy hiểm (chữ đỏ trên nền trắng, không tô mảng đỏ lớn); `warning`, `success`, `info` chỉ ở thông báo (alert) và huy hiệu nhỏ.
- **Quá hạn (`overtime-*`):** huy hiệu riêng, luôn kèm biểu tượng đồng hồ và chữ "Quá hạn", không chỉ dựa vào màu.
- **11 trạng thái ticket:** mỗi trạng thái một cặp nền nhạt + chữ đậm cùng sắc độ, đều đạt tương phản ≥ 4,5:1. Tên hiển thị lấy từ tệp ngôn ngữ (`ticket:status.<CODE>`):

  | Mã | Tên tiếng Việt | Sắc độ | Token |
  |---|---|---|---|
  | `NEW` | Mới tạo | xanh trời | `status-new-*` |
  | `ASSIGN` | Đã giao | chàm | `status-assign-*` |
  | `RECEIVING` | Đã nhận | xanh ngọc | `status-receiving-*` |
  | `STARTOFF` | Đang đi | tím | `status-startoff-*` |
  | `ARRIVED` | Đã đến | lục lam | `status-arrived-*` |
  | `SOLVING` | Đang xử lý | cam | `status-solving-*` |
  | `SOLVED` | Đã xử lý | tím hồng | `status-solved-*` |
  | `APPROVAL` | Chờ duyệt | hổ phách | `status-approval-*` |
  | `REJECTED` | Bị trả lại | đỏ hồng | `status-rejected-*` |
  | `SUCCESS` | Hoàn thành | lục | `status-success-*` |
  | `DISCARD` | Đã hủy | xám | `status-discard-*` |

  `SOLVED` (tím hồng) và `SUCCESS` (lục) cố ý khác hẳn nhau; `ASSIGN` (chàm) và `RECEIVING` (xanh ngọc) cũng vậy.
- **Biểu đồ (`chart-1` … `chart-6`):** bảng màu phân loại theo thứ tự cố định xanh, cam, xanh ngọc, vàng, hồng, lục (đã kiểm phân biệt được với người mù màu ở các cặp liền kề). Gán màu theo thứ tự, không xoay vòng; quá 6 nhóm thì gộp vào "Khác". Bốn màu 2–5 dưới 3:1 trên nền trắng nên biểu đồ luôn có nhãn trực tiếp hoặc bảng số đi kèm. Màu biểu đồ không dùng cho chữ; số và nhãn dùng `text`, `muted`.
- Bảng "ticket theo trạm × trạng thái" trên trang chủ là bảng số (ô tô nhạt theo `primary-soft`), không vẽ cột chồng 11 màu.

## Typography

Dùng font hệ thống (`system-ui` …) để hiện đúng tiếng Việt có dấu, không tải font ngoài.

- **Tiêu đề:** `headline-lg` 24px cho tiêu đề trang, `headline-md` 20px cho tiêu đề khối, `title-md` 16px cho tiêu đề thẻ và hộp thoại.
- **Nội dung:** `body-md` 14px trên máy tính; `body-lg` 16px cho mọi màn KTV và ký xác nhận (tránh trình duyệt điện thoại tự phóng to ô nhập).
- **Nhãn:** `label-md` cho nút và menu; `label-sm` 12px cho huy hiệu, tên cột bảng.
- **Số liệu:** `data-md` cho cột số, giờ, mã ticket (chữ số đều độ rộng); `data-xl` 32px cho ô số liệu trang chủ.
- **Mã kỹ thuật:** `code-sm` cho mã lỗi, mã terminal khi cần phân biệt ký tự.

## Layout

- **Khoảng cách:** thang `xs` 4 · `sm` 8 · `md` 12 · `lg` 16 · `xl` 24 · `2xl` 32 (px). Trong thẻ dùng `lg`; giữa các khối dùng `xl`.
- **Máy tính:** `AppShell` gồm thanh đầu trang cao 56px nền trắng (logo, tên "VPM Service", người dùng) và menu trái nền trắng rộng 240px. Nội dung rộng tối đa 1440px. Bảng chiếm hết chiều ngang nội dung, dòng tiêu đề ghim khi cuộn.
- **Dưới 768px:** menu trái thành ngăn kéo.
- **KTV:** một cột `width: 100%`, rộng tối đa `ktv-column` 720px (`max-width`), căn giữa; thanh điều hướng đáy cao 64px; nút chính ghim phía trên thanh đáy, chừa `env(safe-area-inset-bottom)`.
- **Vùng bấm:** tối thiểu `touch-target` 48×48px trên khổ điện thoại.
- Không cuộn ngang ở 360, 390, 1280, 1440px.

## Elevation & Depth

- Phẳng là chính. Thẻ trên nền xám phân tách bằng viền `border` 1px, không đổ bóng.
- Bóng nhẹ chỉ cho lớp nổi: menu thả, hộp thoại, thông báo (`0 8px 24px rgba(16, 24, 40, .10)`).
- Thanh đầu trang và thanh đáy KTV phân tách bằng viền 1px, không đổ bóng.

## Shapes

- Bo `lg` 14px cho thẻ, hộp thoại, ô ký, nút chính KTV; `md` 10px cho nút, ô nhập, mục menu; `sm` 6px cho mã trong dòng chữ; `full` cho huy hiệu.
- Không trộn góc vuông và góc bo trong cùng một màn.

## Motion & Micro-interaction

- `fast` 150ms cho rê chuột, nhấn, đổi màu nền.
- `standard` 200ms cho mở ngăn kéo, hộp thoại, thông báo.
- Không dùng chuyển động trang trí; tôn trọng `prefers-reduced-motion` (tắt chuyển động khi người dùng chọn).
- Mọi nút có trạng thái rê chuột (`*-hover`) và trạng thái đang lưu (khóa nút, hiện vòng quay nhỏ).

## Voice & Content Strategy

- Tiếng Việt có dấu, câu ngắn, xưng hô trung tính; thuật ngữ nghiệp vụ giữ như đặc tả (ticket, KTV, SLA, terminal).
- Nút là động từ: "Giao việc", "Nhận việc", "Gửi duyệt", "Trả lại", "Ký xác nhận".
- Trạng thái rỗng nói việc tiếp theo, ví dụ "Chưa có việc nào được giao cho bạn."
- Thông báo lỗi nói chuyện gì xảy ra và làm gì tiếp, dịch từ mã lỗi API (khóa `errors:<code>`, thiếu bản dịch thì `errors:UNKNOWN`); không hiện mã kỹ thuật cho người dùng.
- Giờ hiển thị dạng `dd/MM/yyyy HH:mm` theo giờ Việt Nam.
- Bản mẫu: mọi dữ liệu là tự dựng ("Ngân hàng A/B/C", số điện thoại che `09xx xxx 123`).

## Components

- **Nút:** `button-primary` (một nút chính mỗi vùng), `button-secondary` (viền, chữ xanh), `button-danger` (viền và chữ đỏ, dùng cho Trả lại, Hủy; rê chuột nền `danger-soft`). Đệm 16px là đệm ngang; nút cao 40px trên máy tính. Trên điện thoại mọi nút, kể cả nút phụ và Trả lại, có vùng bấm tối thiểu 48×48px. Nút chính màn KTV dùng `button-ktv-primary` cao 52px, rộng hết cột, rê chuột và nhấn như `button-primary`.
- **Ô nhập:** `input` cao 40px trên máy tính, `input-ktv` cao 48px chữ 16px trên điện thoại. Nhãn luôn hiện phía trên ô; lỗi hiện dưới ô bằng `text-danger`.
- **Thẻ:** `card` nền trắng, bo 14px, đệm 16px, viền `border`.
- **Bảng:** `table-header` nền xám nhạt chữ `muted`; `table-row` cao 44px; `table-row-hover` nền `primary-soft`. Cột số căn phải, dùng `data-md`.
- **Huy hiệu trạng thái:** `badge-status-<mã>` bo tròn, chữ 12px; luôn có chữ, không chỉ chấm màu.
- **Huy hiệu quá hạn:** `badge-overtime` kèm biểu tượng đồng hồ.
- **Thông báo:** `alert-info`, `alert-success`, `alert-warning`, `alert-danger`.
- **Ô số liệu:** `stat-tile` số lớn `data-xl`, nhãn `muted` phía trên, cả ô bấm được để mở danh sách.
- **Biểu đồ:** `chart-series-1` … `6` theo thứ tự; trục và lưới màu `border`, chữ `muted`; có chú giải khi từ 2 nhóm; có tooltip khi rê chuột.
- **Ô ký:** `signature-pad` nền trắng, viền `border`, cao hiển thị 240px (mở toàn màn hình khi ký trên điện thoại); hệ tọa độ nét ký cố định `viewBox="0 0 600 240"`, co giãn theo khung. Nét ký màu `text`. Luôn hiện dòng "Dữ liệu mẫu, chỉ vẽ nét thử", kể cả khi toàn màn hình.
- **Logo:** `logo` cao 32px ở thanh đầu trang, ảnh `apps/web/public/logo-vpm.png`, chỉ đặt trên nền trắng hoặc `background`.

## Do's and Don'ts

- **Nên:** dùng token của tệp này cho mọi màu, chữ, khoảng cách, bo góc.
- **Nên:** mỗi trạng thái ticket hiện bằng huy hiệu có chữ, đúng cặp màu ở bảng trên.
- **Nên:** đủ trạng thái đang tải (khung xương), rỗng (lời hướng dẫn), lỗi (nút "Thử lại").
- **Nên:** kiểm tương phản AA cho mọi cặp chữ/nền mới trước khi dùng.
- **Không:** đặt logo đỏ trên nền xanh hoặc nền màu đậm.
- **Không:** tô mảng lớn bằng màu đỏ hoặc màu trạng thái; màu trạng thái chỉ ở huy hiệu và chữ nhỏ.
- **Không:** dùng màu biểu đồ cho trạng thái ticket hay ngược lại.
- **Không:** viết mã màu, cỡ chữ, bo góc trực tiếp trong component.
- **Không:** dùng chữ nhỏ hơn 16px trong ô nhập trên điện thoại.
