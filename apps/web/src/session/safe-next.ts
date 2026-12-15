function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export function safeNext(
  raw: string | null,
  fallback: string,
  origin: string = typeof window !== 'undefined' ? window.location.origin : 'http://localhost',
): string {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//')) {
    return fallback;
  }
  if (raw.includes('\\') || hasControlChar(raw)) {
    return fallback;
  }

  let parsed: URL;
  try {
    parsed = new URL(raw, origin);
  } catch {
    return fallback;
  }

  if (parsed.origin !== origin) {
    return fallback;
  }
  if (parsed.pathname.startsWith('//')) {
    return fallback;
  }
  if (parsed.pathname === '/dang-nhap' || parsed.pathname.startsWith('/dang-nhap/')) {
    return fallback;
  }

  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}
