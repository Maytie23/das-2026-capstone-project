export const SECURITY_HEADERS = Object.freeze({
  'content-security-policy': [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
    "object-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "manifest-src 'self'",
  ].join('; '),
  'referrer-policy': 'strict-origin-when-cross-origin',
  'x-content-type-options': 'nosniff',
});

export const DOCS_SECURITY_HEADERS = Object.freeze({
  ...SECURITY_HEADERS,
  // Scalar generates style attributes and inline style blocks for its reference UI.
  'content-security-policy': SECURITY_HEADERS['content-security-policy']
    .replace("script-src 'self'", "script-src 'self' https://cdn.jsdelivr.net")
    .replace("style-src 'self'", "style-src 'self' https://cdn.jsdelivr.net 'unsafe-inline'")
    .replace("font-src 'self' data:", "font-src 'self' data: https://fonts.scalar.com")
});
