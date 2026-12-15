/**
 * Jest manual mock for @kesha-antonov/react-native-background-downloader.
 *
 * Auto-used for this node_modules package (root `__mocks__/`): the package ships TypeScript
 * source and needs its native module. `createDownloadTask` returns a task whose handlers are
 * recorded; a test finishes it with `task.__done()` or fails it with `task.__fail(error, code)`.
 */

function createMockTask({ id, metadata = {}, state = 'PENDING' }) {
  const handlers = {};
  const task = {
    id,
    metadata,
    state,
    bytesDownloaded: 0,
    bytesTotal: 0,
    progress: jest.fn((fn) => { handlers.progress = fn; return task; }),
    done: jest.fn((fn) => { handlers.done = fn; return task; }),
    error: jest.fn((fn) => { handlers.error = fn; return task; }),
    start: jest.fn(() => { task.state = 'DOWNLOADING'; }),
    stop: jest.fn(() => { task.state = 'STOPPED'; return Promise.resolve(); }),
    __progress(bytesDownloaded, bytesTotal) {
      handlers.progress?.({ bytesDownloaded, bytesTotal });
    },
    __done(bytes = 0) {
      task.state = 'DONE';
      handlers.done?.({ location: '', bytesDownloaded: bytes, bytesTotal: bytes });
    },
    __fail(error = 'failed', errorCode = -1) {
      task.state = 'FAILED';
      handlers.error?.({ error, errorCode });
    },
  };
  return task;
}

module.exports = {
  __createMockTask: createMockTask,
  createDownloadTask: jest.fn((params) => createMockTask({ id: params.id, metadata: params.metadata })),
  getExistingDownloadTasks: jest.fn(() => Promise.resolve([])),
  completeHandler: jest.fn(() => Promise.resolve()),
  setConfig: jest.fn(),
};
