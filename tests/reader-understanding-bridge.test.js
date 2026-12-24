import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../reader-understanding-bridge.js', import.meta.url), 'utf8');

test('Understanding commands reach the Reader over the handoff-scoped channel', () => {
  const channels = [];
  const commands = [];
  const responses = [];
  const listeners = {};
  const storage = { setItem() {} };
  class MockBroadcastChannel {
    constructor(name) {
      this.name = name;
      channels.push(this);
    }
    close() {
      this.closed = true;
    }
    postMessage(message) {
      responses.push(message);
    }
  }
  const context = {
    crypto: { randomUUID: () => 'handoff-token' },
    document: { getElementById: () => null },
    localStorage: storage,
    window: {
      BroadcastChannel: MockBroadcastChannel,
      location: { origin: 'http://localhost:3000' },
      open: () => ({}),
      addEventListener: (type, handler) => { listeners[type] = handler; },
      handleBookReaderCommand: command => {
        commands.push(command);
        return true;
      },
      getBookUnderstandingContext: request => ({
        title: 'Test Book',
        pageNumber: request.pageNumber,
        scope: request.scope,
        text: 'Page five text.'
      })
    }
  };
  runInNewContext(source, context);

  assert.equal(context.window.openBookUnderstanding({ prompt: 'Go to page 5 and read it.' }), true);
  assert.equal(channels[0].name, 'book-understanding-command:handoff-token');
  channels[0].onmessage({
    data: { type: 'yourbook:read-book-page', pageNumber: 5, requestId: 'read-1' }
  });

  channels[0].onmessage({
    data: { type: 'unexpected-command', pageNumber: 9 }
  });
  channels[0].onmessage({
    data: {
      type: 'yourbook:get-book-context',
      requestId: 'request-1',
      scope: 'page',
      pageNumber: 5,
      navigate: true
    }
  });
  listeners['yourbook:reader-message']({
    detail: {
      type: 'yourbook:reader-tts-state',
      state: 'playing',
      requestId: 'read-1',
      pageNumber: 5
    }
  });
  listeners['yourbook:reader-message']({
    detail: {
      type: 'yourbook:reader-tts-state',
      state: 'error',
      requestId: 'read-error',
      message: 'ElevenLabs could not start.'
    }
  });

  assert.deepEqual(JSON.parse(JSON.stringify(commands)), [
    { type: 'yourbook:read-book-page', pageNumber: 5, requestId: 'read-1' },
    { type: 'yourbook:navigate-book-page', pageNumber: 5 }
  ]);
  assert.deepEqual(JSON.parse(JSON.stringify(responses)), [
    {
      type: 'yourbook:book-context',
      requestId: 'request-1',
      title: 'Test Book',
      pageNumber: 5,
      scope: 'page',
      text: 'Page five text.'
    },
    {
      type: 'yourbook:reader-command-result',
      requestId: 'read-1',
      success: true,
      message: 'The Reader is now reading page 5.'
    },
    {
      type: 'yourbook:reader-command-result',
      requestId: 'read-error',
      success: false,
      message: 'ElevenLabs could not start.'
    }
  ]);
});
