import { ApiError, requestJson } from './http.js';

const TOKEN_KEY = 'event-ticketing-token';

function browserSessionStorage() {
  try {
    return globalThis.sessionStorage ?? null;
  } catch {
    return null;
  }
}

export function createSession({ storage = browserSessionStorage(), fetchImpl = globalThis.fetch } = {}) {
  function getToken() {
    if (!storage) return null;
    try {
      return storage.getItem(TOKEN_KEY) || null;
    } catch {
      throw new ApiError(0, 'SESSION_UNAVAILABLE', 'The browser could not access the current session.');
    }
  }

  function save(token) {
    if (typeof token !== 'string' || token.trim() === '') {
      throw new ApiError(0, 'INVALID_SESSION', 'The server did not return a valid sign-in token.');
    }
    if (!storage) {
      throw new ApiError(0, 'SESSION_UNAVAILABLE', 'This browser cannot store a sign-in session.');
    }
    try {
      storage.setItem(TOKEN_KEY, token);
    } catch {
      throw new ApiError(0, 'SESSION_UNAVAILABLE', 'The browser could not save the sign-in session.');
    }
  }

  function clear() {
    if (!storage) return;
    try {
      storage.removeItem(TOKEN_KEY);
    } catch {
      throw new ApiError(0, 'SESSION_UNAVAILABLE', 'The browser could not clear the sign-in session.');
    }
  }

  async function getCurrentUser() {
    const token = getToken();
    if (!token) return null;

    try {
      const user = await requestJson(fetchImpl, '/api/auth/me', {
        token,
        onUnauthorized: clear,
      });
      if (
        typeof user.id !== 'string'
        || typeof user.name !== 'string'
        || typeof user.email !== 'string'
        || typeof user.role !== 'string'
      ) {
        throw new ApiError(200, 'INVALID_RESPONSE', 'The server returned an invalid user profile.');
      }
      return user;
    } catch (error) {
      if (error.status === 401) {
        clear();
        return null;
      }
      throw error;
    }
  }

  return { save, getToken, clear, getCurrentUser };
}

export const session = createSession();
export const saveSession = (token) => session.save(token);
export const getToken = () => session.getToken();
export const clearSession = () => session.clear();
export const getCurrentUser = () => session.getCurrentUser();
