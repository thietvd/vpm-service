/** Mã và bước không bị ngắt giữa từ trong bảng. Chuỗi dài quá bề rộng này vẫn xuống dòng. */
export function WholeWords({ children }: { children: string }) {
  return (
    <span style={{ display: 'inline-block', maxWidth: 180, overflowWrap: 'break-word' }}>
      {children}
    </span>
  );
}
