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

test('GPT-OSS requests use concise reasoning and provider failures fall back to a content-validated NVIDIA answer', { timeout: 60000 }, async t => {
  let groqMode = 'rate-limit';
  let groqRequests = 0;
  let nvidiaRequests = 0;
  const groqBodies = [];
  const groq = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = JSON.parse(raw);
    groqBodies.push(body);
    groqRequests += 1;
    if (groqMode === 'answer') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { content: 'Groq answer.' } }] }));
      return;
    }
    if (groqMode === 'rate-limit') {
      res.writeHead(429, {
        'Content-Type': 'application/json',
        'Retry-After': '4'
      });
      res.end(JSON.stringify({ error: { message: 'Groq is busy.' } }));
      return;
    }
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{}}]}\n\ndata: [DONE]\n\n');
  });
  const nvidia = createServer(async (_req, res) => {
    nvidiaRequests += 1;
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: {"choices":[{"delta":{"content":"NVIDIA fallback answer."}}]}\n\ndata: [DONE]\n\n');
  });
  const groqPort = await listen(groq);
  const nvidiaPort = await listen(nvidia);
  const reservation = createServer();
  const backendPort = await listen(reservation);
  await close(reservation);

  const backend = spawn(process.execPath, ['backend.js'], {
    cwd: process.cwd(),
    env: {
      ...process.env,
      PORT: String(backendPort),
      GROQ_URL: `http://127.0.0.1:${groqPort}/chat/completions`,
      GROQ_API_KEY: 'test-groq-key',
      GROQ_API_KEY_BACKUP: '',
      GROQ_MODEL: 'openai/gpt-oss-20b',
      NVIDIA_API_KEY: 'test-nvidia-key',
      NVIDIA_BASE_URL: `http://127.0.0.1:${nvidiaPort}/v1`
    },
    stdio: 'ignore'
  });
  t.after(async () => {
    if (backend.exitCode === null) {
      backend.kill();
      await new Promise(resolve => backend.once('exit', resolve));
    }
    await close(groq);
    await close(nvidia);
  });

  const baseUrl = `http://127.0.0.1:${backendPort}`;
  await waitForBackend(`${baseUrl}/book-reader.html`, backend);
  const request = () => fetch(`${baseUrl}/api/groq`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      messages: [{ role: 'user', content: 'Explain the book passage.' }],
      max_tokens: 120
    })
  });

  const rateLimited = await request();
  assert.equal(rateLimited.status, 200);
  assert.match(await rateLimited.text(), /NVIDIA fallback answer/);

  groqMode = 'empty';
  const emptyStream = await request();
  assert.equal(emptyStream.status, 200);
  assert.match(await emptyStream.text(), /NVIDIA fallback answer/);
  assert.equal(groqRequests, 2);
  assert.equal(nvidiaRequests, 2);
  assert.equal(groqBodies[0].reasoning_effort, 'low');
  assert.equal(groqBodies[0].reasoning_format, 'hidden');
  assert.equal(groqBodies[0].max_completion_tokens, 120);
  assert.equal(Object.hasOwn(groqBodies[0], 'max_tokens'), false);

  groqMode = 'answer';
  const completedAnswer = await request();
  assert.equal(completedAnswer.status, 200);
  assert.match(await completedAnswer.text(), /Groq answer/);
  assert.equal(groqBodies[2].reasoning_effort, 'low');
  assert.equal(nvidiaRequests, 2);
});
