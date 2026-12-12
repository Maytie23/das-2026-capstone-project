import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, isAbsolute, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DomainError } from '../domain/errors.js';
import { Router } from './router.js';
import { DOCS_SECURITY_HEADERS, SECURITY_HEADERS } from './securityHeaders.js';

const DEFAULT_PUBLIC_DIRECTORY = fileURLToPath(new URL('../../public/', import.meta.url));
const CONTENT_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.ico': 'image/x-icon',
  '.jpeg': 'image/jpeg',
  '.jpg': 'image/jpeg',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.txt': 'text/plain; charset=utf-8',
  '.webp': 'image/webp',
};

// The one place where an error code becomes an HTTP status.
// Any DomainError code not listed here is a 400.
const STATUS_BY_CODE = {
  VALIDATION: 400,
  INVALID: 400,
  INVALID_JSON: 400,
  INVALID_PATH: 400,
  UNAUTHENTICATED: 401,
  INVALID_CREDENTIALS: 401,
  PAYMENT_DECLINED: 402,
  REFUND_FAILED: 502,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  EVENT_STARTED: 409,
  EMAIL_TAKEN: 409,
  SOLD_OUT: 409,
  INVALID_STATE: 409,
  INVALID_TRANSITION: 409,
  BOOKING_EXPIRED: 409,
  REFUND_AMOUNT_CHANGED: 409,
  NOT_SOLD_OUT: 409,
  ALREADY_ON_WAITLIST: 409,
  ALREADY_ASSIGNED: 409,
  OFFER_EXPIRED: 409,
  RATE_LIMITED: 429,
  ALREADY_CHECKED_IN: 409,
};

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    ...headers,
    ...SECURITY_HEADERS,
  });
  response.end(JSON.stringify(body));
}

function sendError(response, status, code, message, headers, details) {
  const error = { code, message };
  if (code === 'REFUND_AMOUNT_CHANGED' && Number.isSafeInteger(details?.refundAmountCents)) {
    error.refundAmountCents = details.refundAmountCents;
  }
  if (code === 'ALREADY_CHECKED_IN' && typeof details?.checkedInAt === 'string') {
    error.checkedInAt = details.checkedInAt;
  }
  sendJson(response, status, { error }, headers);
}

async function readJsonBody(request) {
  const contentType = request.headers['content-type']?.split(';', 1)[0].trim().toLowerCase();
  if (contentType !== 'application/json') return undefined;

  let text = '';
  for await (const chunk of request) text += chunk;
  if (!text) return undefined;

  try {
    return JSON.parse(text);
  } catch {
    throw new DomainError('INVALID_JSON', 'Request body must contain valid JSON');
  }
}

async function servePublicFile(response, pathname, publicDirectory, method) {
  let decodedPath;
  try {
    decodedPath = decodeURIComponent(pathname);
  } catch {
    sendError(response, 400, 'INVALID_PATH', 'The request path is invalid');
    return;
  }

  const root = resolve(publicDirectory);
  // "/" is index.html, and a path with no extension is an .html page: /docs -> docs.html.
  const filePath = decodedPath === '/' ? '/index.html' : extname(decodedPath) ? decodedPath : `${decodedPath}.html`;
  const requestedPath = resolve(root, `.${filePath}`);
  const relativePath = relative(root, requestedPath);
  if (isAbsolute(relativePath) || relativePath === '..' || relativePath.startsWith(`..${sep}`)) {
    sendError(response, 404, 'NOT_FOUND', 'File not found');
    return;
  }

  try {
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(requestedPath)]);
    const actualRelativePath = relative(realRoot, realFile);
    if (
      isAbsolute(actualRelativePath) ||
      actualRelativePath === '..' ||
      actualRelativePath.startsWith(`..${sep}`)
    ) {
      sendError(response, 404, 'NOT_FOUND', 'File not found');
      return;
    }

    const fileStats = await stat(realFile);
    if (!fileStats.isFile()) {
      sendError(response, 404, 'NOT_FOUND', 'File not found');
      return;
    }
    response.writeHead(200, {
      'content-length': fileStats.size,
      'content-type': CONTENT_TYPES[extname(realFile).toLowerCase()] ?? 'application/octet-stream',
      ...(actualRelativePath.toLowerCase() === 'docs.html' ? DOCS_SECURITY_HEADERS : SECURITY_HEADERS),
    });
    if (method === 'HEAD') {
      response.end();
      return;
    }
    const stream = createReadStream(realFile);
    stream.on('error', () => {
      if (response.headersSent) response.destroy();
      else sendError(response, 500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    });
    stream.pipe(response);
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') {
      sendError(response, 404, 'NOT_FOUND', 'File not found');
      return;
    }
    throw error;
  }
}

export function createAppServer({ router = new Router(), publicDirectory = DEFAULT_PUBLIC_DIRECTORY } = {}) {
  if (!router.match('GET', '/health')) {
    router.get('/health', () => ({ status: 200, body: { status: 'ok' } }));
  }

  return createServer(async (request, response) => {
    try {
      const url = new URL(request.url, 'http://localhost');
      const method = request.method ?? 'GET';
      const route = router.match(method, url.pathname);
      const isApiPath = url.pathname === '/api' || url.pathname.startsWith('/api/');
      if (!route && !isApiPath) {
        const allowedMethods = router.allowedMethods(url.pathname);
        if (allowedMethods.length > 0) {
          sendError(response, 405, 'METHOD_NOT_ALLOWED', 'Method not allowed', {
            allow: allowedMethods.join(', '),
          });
          return;
        }
      }

      const body = await readJsonBody(request);

      if (route) {
        const query = Object.fromEntries(url.searchParams);
        const result = await route.handler({ request, params: route.params, query, body });
        sendJson(response, result?.status ?? 200, result?.body ?? result ?? null, result?.headers);
      } else if (isApiPath) {
        sendError(response, 404, 'NOT_FOUND', 'API route not found');
      } else if (request.method === 'GET' || request.method === 'HEAD') {
        await servePublicFile(response, url.pathname, publicDirectory, request.method);
      } else {
        sendError(response, 404, 'NOT_FOUND', 'Route not found');
      }
    } catch (error) {
      if (response.headersSent) {
        response.destroy(error);
        return;
      }
      if (error instanceof DomainError) {
        const headers = error.code === 'RATE_LIMITED' && Number.isSafeInteger(error.details?.retryAfterSeconds)
          ? { 'retry-after': String(error.details.retryAfterSeconds) }
          : undefined;
        sendError(response, STATUS_BY_CODE[error.code] ?? 400, error.code, error.message, headers, error.details);
        return;
      }
      sendError(response, 500, 'INTERNAL_ERROR', 'An unexpected error occurred');
    }
  });
}
