import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';

async function listen(server) {
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return server.address().port;
}

async function close(server) {
  if (!server.listening) return;
  await new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
    server.closeAllConnections?.();
  });
}

async function waitForBackend(url, child) {
  const deadline = Date.now() + 30000;
  while (Date.now() < deadline) {
    if (child.exitCode !== null) throw new Error(`Backend exited early with code ${child.exitCode}.`);
    try {
      const response = await fetch(url);
      if (response.ok) return;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 150));
  }
  throw new Error('Backend did not start in time.');
}

test('vision 503 retries once without putting ordinary NVIDIA chat into cooldown', { timeout: 60000 }, async t => {
  let visionAttempts = 0;
  const upstream = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const hasImage = body.messages.some(message =>
      Array.isArray(message.content) && message.content.some(part => part.type === 'image_url')
    );
    if (hasImage) {
      visionAttempts += 1;
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'content safety screening is temporarily unavailable' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"Text chat is available."}}]}\n\ndata: [DONE]\n\n');
  });
  const upstreamPort = await listen(upstream);
  const portReservation = createServer();
  const backendPort = await listen(portReservation);
  await close(portReservation);

  const backend = spawn(process.execPath, ['backend.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(backendPort),
      NVIDIA_API_KEY: 'test-key',
      NVIDIA_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
      GROQ_API_KEY: '',
      GROQ_API_KEY_BACKUP: ''
    },
    stdio: 'ignore'
  });
  t.after(async () => {
    if (backend.exitCode === null) {
      backend.kill();
      await new Promise(resolve => backend.once('exit', resolve));
    }
    await close(upstream);
  });

  const baseUrl = `http://127.0.0.1:${backendPort}`;
  await waitForBackend(`${baseUrl}/book-reader.html`, backend);
  const legacyLibrary = await fetch(`${baseUrl}/indx.html?library=1`, { redirect: 'manual' });
  assert.equal(legacyLibrary.status, 302);
  assert.equal(legacyLibrary.headers.get('location'), '/practice.html?library=1');
  const legacyEmbeddedReader = await fetch(`${baseUrl}/indx.html?embeddedReader=1&warmReader=1`, { redirect: 'manual' });
  assert.equal(legacyEmbeddedReader.status, 302);
  assert.equal(legacyEmbeddedReader.headers.get('location'), '/book-reader.html?embeddedReader=1&warmReader=1');
  const imageMessages = [{
    role: 'user',
    content: [
      { type: 'text', text: 'Describe this page.' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }
    ]
  }];
  const imageRequest = () => fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: imageMessages })
  });

  const failedVision = await imageRequest();
  assert.equal(failedVision.status, 503);
  assert.match(await failedVision.text(), /content safety screening/i);
  assert.equal(visionAttempts, 2, 'a transient vision 5xx should be retried exactly once');

  const textResponse = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Hello.' }] })
  });
  assert.equal(textResponse.status, 200, 'vision cooldown must not block regular chat');

  const cooledVision = await imageRequest();
  assert.equal(cooledVision.status, 503);
  assert.match(cooledVision.headers.get('retry-after'), /^\d+$/);
  assert.equal(visionAttempts, 2, 'vision cooldown should prevent immediate repeated provider requests');
});

test('opted-in screen images fall back to Groq when NVIDIA vision is unavailable', { timeout: 60000 }, async t => {
  let nvidiaVisionAttempts = 0;
  let groqRequests = 0;
  let groqBody;
  let groqUnavailable = false;
  const nvidia = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const hasImage = body.messages.some(message =>
      Array.isArray(message.content) && message.content.some(part => part.type === 'image_url')
    );
    if (hasImage) {
      nvidiaVisionAttempts += 1;
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'vision unavailable' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"Unexpected NVIDIA text response."}}]}\n\ndata: [DONE]\n\n');
  });
  const groq = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    groqRequests += 1;
    groqBody = JSON.parse(raw);
    if (groqUnavailable) {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Groq vision unavailable' }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"Groq vision fallback."}}]}\n\ndata: [DONE]\n\n');
  });
  const nvidiaPort = await listen(nvidia);
  const groqPort = await listen(groq);
  const portReservation = createServer();
  const backendPort = await listen(portReservation);
  await close(portReservation);

  const backend = spawn(process.execPath, ['backend.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(backendPort),
      NVIDIA_API_KEY: 'test-nvidia-key',
      NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`,
      GROQ_URL: `http://127.0.0.1:${groqPort}/chat/completions`,
      GROQ_API_KEY: 'test-groq-key',
      GROQ_API_KEY_BACKUP: ''
    },
    stdio: 'ignore'
  });
  t.after(async () => {
    if (backend.exitCode === null) {
      backend.kill();
      await new Promise(resolve => backend.once('exit', resolve));
    }
    await close(nvidia);
    await close(groq);
  });

  const baseUrl = `http://127.0.0.1:${backendPort}`;
  await waitForBackend(`${baseUrl}/book-reader.html`, backend);
  const messages = [{
    role: 'user',
    content: [
      { type: 'text', text: 'Describe this shared reader page.' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }
    ]
  }];
  const fallbackResponse = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      max_tokens: 110,
      allow_groq_vision_fallback: true
    })
  });

  assert.equal(fallbackResponse.status, 200);
  assert.match(await fallbackResponse.text(), /Groq vision fallback/);
  assert.equal(nvidiaVisionAttempts, 2);
  assert.equal(groqRequests, 1);
  assert.equal(groqBody.model, 'qwen/qwen3.8-27b', 'the available documented vision model is the default');
  assert.equal(groqBody.reasoning_effort, 'none');
  assert.equal(groqBody.max_tokens, 110);
  assert.equal(groqBody.stream, true);
  assert.deepEqual(groqBody.messages, messages);

  const ordinaryImageResponse = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages })
  });
  assert.equal(ordinaryImageResponse.status, 503);
  assert.equal(groqRequests, 1, 'image requests without explicit screen-share fallback permission stay NVIDIA-only');

  groqUnavailable = true;
  const unavailableFallback = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages,
      allow_groq_vision_fallback: true
    })
  });
  assert.equal(unavailableFallback.status, 503, 'failed Groq fallback remains eligible for the client text-only retry');
  assert.equal(groqRequests, 2);
});

test('empty successful AI streams fall back to the alternate provider', { timeout: 60000 }, async t => {
  const groqBodies = [];
  const nvidiaBodies = [];
  const upstream = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    const hasImage = body.messages.some(message =>
      Array.isArray(message.content) && message.content.some(part => part.type === 'image_url')
    );

    if (req.url === '/chat/completions') {
      groqBodies.push(body);
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      res.end(hasImage
        ? 'data: {"choices":[{"delta":{"content":"Screen fallback answer."}}]}\n\ndata: [DONE]\n\n'
        : 'data: [DONE]\n\n');
      return;
    }

    nvidiaBodies.push(body);
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end(hasImage
      ? 'data: [DONE]\n\n'
      : 'data: {"choices":[{"delta":{"content":"Voice fallback answer."}}]}\n\ndata: [DONE]\n\n');
  });
  const upstreamPort = await listen(upstream);
  const portReservation = createServer();
  const backendPort = await listen(portReservation);
  await close(portReservation);

  const backend = spawn(process.execPath, ['backend.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(backendPort),
      GROQ_URL: `http://127.0.0.1:${upstreamPort}/chat/completions`,
      GROQ_API_KEY: 'test-groq-key',
      GROQ_API_KEY_BACKUP: '',
      GROQ_MODEL: 'openai/gpt-oss-20b',
      NVIDIA_BASE_URL: `http://127.0.0.1:${upstreamPort}/v1`,
      NVIDIA_API_KEY: 'test-nvidia-key'
    },
    stdio: 'ignore'
  });
  t.after(async () => {
    if (backend.exitCode === null) {
      backend.kill();
      await new Promise(resolve => backend.once('exit', resolve));
    }
    await close(upstream);
  });

  const baseUrl = `http://127.0.0.1:${backendPort}`;
  await waitForBackend(`${baseUrl}/book-reader.html`, backend);
  const voiceResponse = await fetch(`${baseUrl}/api/chat/voice`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ messages: [{ role: 'user', content: 'Say hello.' }], max_tokens: 320 })
  });
  assert.equal(voiceResponse.status, 200);
  assert.match(await voiceResponse.text(), /Voice fallback answer/);
  assert.equal(groqBodies[0].max_tokens, 320);
  assert.equal(nvidiaBodies[0].max_tokens, 320);

  const imageMessages = [{
    role: 'user',
    content: [
      { type: 'text', text: 'Describe this page.' },
      { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }
    ]
  }];
  const screenResponse = await fetch(`${baseUrl}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: imageMessages,
      max_tokens: 120,
      allow_groq_vision_fallback: true
    })
  });
  assert.equal(screenResponse.status, 200);
  assert.match(await screenResponse.text(), /Screen fallback answer/);
  assert.equal(groqBodies[1].model, 'qwen/qwen3.8-27b');
  assert.equal(nvidiaBodies[1].max_tokens, 120);
});
