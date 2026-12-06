import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createSession } from '../public/js/session.js';

function createStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
    values,
  };
}

function jsonResponse(body, status = 200) {
  return { ok: status >= 200 && status < 300, status, json: async () => body };
}

describe('browser session foundation', () => {
  it('saves, retrieves, and clears only the token', () => {
    const storage = createStorage();
    const session = createSession({ storage, fetchImpl: async () => jsonResponse({}) });

    session.save('signed-token');
    assert.equal(session.getToken(), 'signed-token');
    assert.deepEqual([...storage.values.values()], ['signed-token']);
    session.clear();
    assert.equal(session.getToken(), null);
    assert.equal(storage.values.size, 0);
  });

  it('returns no current user and makes no request when the session is missing', async () => {
    let calls = 0;
    const session = createSession({
      storage: createStorage(),
      fetchImpl: async () => {
        calls += 1;
        return jsonResponse({});
      },
    });

    assert.equal(await session.getCurrentUser(), null);
    assert.equal(calls, 0);
  });

  it('retrieves the user from the backend using the saved bearer token', async () => {
    const storage = createStorage();
    const user = { id: 'user-1', name: 'Ada', email: 'ada@example.test', role: 'organizer' };
    const session = createSession({
      storage,
      fetchImpl: async (url, options) => {
        assert.equal(url, '/api/auth/me');
        assert.equal(options.headers.Authorization, 'Bearer signed-token');
        return jsonResponse(user);
      },
    });
    session.save('signed-token');

    assert.deepEqual(await session.getCurrentUser(), user);
  });

  it('clears invalid or expired sessions and returns to the anonymous state', async () => {
    const storage = createStorage();
    const session = createSession({
      storage,
      fetchImpl: async () => jsonResponse(
        { error: { code: 'UNAUTHENTICATED', message: 'Session expired.' } },
        401,
      ),
    });
    session.save('expired-token');

    assert.equal(await session.getCurrentUser(), null);
    assert.equal(session.getToken(), null);
  });

  it('does not silently clear a session when current-user retrieval has a network failure', async () => {
    const storage = createStorage();
    const session = createSession({
      storage,
      fetchImpl: async () => { throw new Error('offline'); },
    });
    session.save('signed-token');

    await assert.rejects(
      session.getCurrentUser(),
      (error) => error.status === 0 && error.code === 'NETWORK_ERROR',
    );
    assert.equal(session.getToken(), 'signed-token');
  });
});
