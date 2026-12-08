export class ApiError extends Error {
  constructor(status, code, message, details) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export async function requestJson(fetchImpl, path, {
  method = 'GET',
  token,
  body,
  onUnauthorized,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new ApiError(0, 'NETWORK_ERROR', 'The server could not be reached.');
  }

  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers['content-type'] = 'application/json';

  let response;
  try {
    response = await fetchImpl(path, {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  } catch {
    throw new ApiError(0, 'NETWORK_ERROR', 'Could not connect to the server. Check your connection.');
  }

  if (response.status === 401 && token) onUnauthorized?.();

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'The server returned an invalid response.');
  }

  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ApiError(response.status, 'INVALID_RESPONSE', 'The server returned an invalid response.');
  }

  if (!response.ok) {
    const error = payload.error;
    throw new ApiError(
      response.status,
      typeof error?.code === 'string' ? error.code : 'HTTP_ERROR',
      typeof error?.message === 'string' ? error.message : 'The request failed.',
      error && typeof error === 'object' ? error : undefined,
    );
  }

  return payload;
}
