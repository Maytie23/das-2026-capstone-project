import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { createLatestRequestRunner } from '../public/js/latestRequest.js';

describe('latest request runner', () => {
  it('does not let an older, slower response overwrite the latest result', async () => {
    const runLatestRequest = createLatestRequestRunner();
    let resolveOlderRequest;
    const olderResponse = new Promise((resolve) => {
      resolveOlderRequest = resolve;
    });
    const renderedEvents = [];
    const render = ({ events }) => renderedEvents.push(...events);
    const onError = (error) => {
      throw error;
    };

    const olderLoad = runLatestRequest(() => olderResponse, render, onError);
    await runLatestRequest(
      async () => ({ events: ['latest result'] }),
      render,
      onError,
    );

    resolveOlderRequest({ events: ['stale result'] });
    await olderLoad;

    assert.deepEqual(renderedEvents, ['latest result']);
  });
});
