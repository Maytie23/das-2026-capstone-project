export function createLatestRequestRunner() {
  let latestRequestId = 0;

  return async function runLatestRequest(operation, onSuccess, onError) {
    const requestId = ++latestRequestId;
    try {
      const result = await operation();
      if (requestId !== latestRequestId) return;
      onSuccess(result);
    } catch (error) {
      if (requestId !== latestRequestId) return;
      onError(error);
    }
  };
}
