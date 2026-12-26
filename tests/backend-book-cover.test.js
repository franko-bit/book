import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const backendSource = readFileSync(new URL('../backend.js', import.meta.url), 'utf8');
const retryStart = backendSource.indexOf('async function fetchPublicCatalog(');
const retryEnd = backendSource.indexOf('\nfunction getBookCategories(', retryStart);
const retrySource = backendSource.slice(retryStart, retryEnd);
const routeStart = backendSource.indexOf("app.get('/api/book-cover'");
const routeEnd = backendSource.indexOf('\nasync function proxyBookText', routeStart);
const routeSource = backendSource.slice(routeStart, routeEnd);

function createCoverHandler(fetch) {
  const context = {
    AbortSignal,
    Buffer,
    URL,
    clearTimeout,
    console: { warn() {} },
    fetch,
    setTimeout(callback) {
      callback();
      return 1;
    },
    app: {
      get(_path, handler) {
        context.handler = handler;
      }
    }
  };
  runInNewContext(`${retrySource}\n${routeSource}`, context);
  return context.handler;
}

function createResponseRecorder() {
  return {
    headers: {},
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.payload = payload;
      return this;
    },
    set(name, value) {
      this.headers[name] = value;
      return this;
    },
    end(body) {
      this.body = body;
      return this;
    }
  };
}

test('book cover proxy retries a transient upstream gateway error and caches success', async () => {
  let requests = 0;
  const handler = createCoverHandler(async () => {
    requests += 1;
    if (requests === 1) return { ok: false, status: 502 };
    return {
      ok: true,
      headers: { get: () => 'image/jpeg' },
      arrayBuffer: async () => Uint8Array.from([1, 2, 3]).buffer
    };
  });
  const response = createResponseRecorder();

  await handler({
    query: {
      url: 'https://standardebooks.org/ebooks/henry-wade/the-duke-of-yorks-steps/downloads/cover-thumbnail.jpg'
    }
  }, response);

  assert.equal(requests, 2);
  assert.equal(response.statusCode, 200);
  assert.equal(response.headers['Cache-Control'], 'public, max-age=86400, stale-while-revalidate=604800');
  assert.deepEqual([...response.body], [1, 2, 3]);
});
