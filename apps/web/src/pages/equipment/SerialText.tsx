/**
 * Số S/N trong bảng. Bề rộng tối thiểu theo cỡ phông đang dùng, vì ô bảng cho ngắt dòng ở mọi chỗ
 * nên cột bị bóp còn vài ký tự khi phông rộng. Số dài hơn vẫn xuống dòng.
 */
export function SerialText({ value }: { value: string }) {
  return (
    <span style={{ display: 'inline-block', minWidth: '22ch', maxWidth: '100%' }}>{value}</span>
  );
}
