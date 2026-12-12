import { parentPort, workerData } from 'node:worker_threads';
import { createSqliteRepository } from '../src/repositories/sqlite.js';

const repository = createSqliteRepository({ path: workerData.path });
parentPort.postMessage({ type: 'ready' });

parentPort.once('message', async () => {
  let response;
  try {
    const result = await repository.checkInBooking(
      workerData.reference,
      workerData.eventId,
      workerData.checkedInAt,
    );
    response = {
      type: 'result',
      result: {
        checkedIn: result.checkedIn,
        status: result.booking?.status,
        checkedInAt: result.booking?.checkedInAt,
      },
    };
  } catch (error) {
    response = { type: 'error', message: error.message };
  } finally {
    repository.close();
    parentPort.postMessage(response);
    parentPort.close();
  }
});
