import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../book-understanding.js', import.meta.url), 'utf8');
const rulesSource = readFileSync(new URL('../ai-rules/open-book-assistant.js', import.meta.url), 'utf8');
const understandingHtml = readFileSync(new URL('../book-understanding.html', import.meta.url), 'utf8');

function runUnderstanding(context) {
  runInNewContext(rulesSource, context);
  runInNewContext(source, context);
}

function createContext() {
  const removed = [];
  const storage = {
    getItem: key => key === 'book-understanding-handoff:token'
      ? JSON.stringify({
          version: 1,
          title: 'Test Book',
          page: 4,
          prompt: 'Explain this page.',
          passage: 'A supplied passage.',
          source: 'reader'
        })
      : null,
    removeItem: key => removed.push(key)
  };
  const context = {
    console,
    URLSearchParams,
    TextDecoder,
    setTimeout,
    clearTimeout,
    localStorage: storage,
    window: { location: { search: '?handoff=token' } },
    document: { readyState: 'loading', addEventListener() {} }
  };
  runUnderstanding(context);
  return { context, removed };
}

test('Understanding loads its editable response and command rules before its client', () => {
  assert.ok(understandingHtml.indexOf('/ai-rules/open-book-assistant.js')
    < understandingHtml.indexOf('/book-understanding.js'));
});

test('one-time Reader handoffs are consumed and validated', () => {
  const { context, removed } = createContext();

  const handoff = context.window.BookUnderstanding.readHandoff(context.localStorage, 'token');

  assert.equal(handoff.title, 'Test Book');
  assert.equal(handoff.page, 4);
  assert.equal(handoff.passage, 'A supplied passage.');
  assert.deepEqual(removed, ['book-understanding-handoff:token']);
});

test('book text is excluded unless the reader explicitly includes the passage', () => {
  const { context } = createContext();
  const { buildMessages } = context.window.BookUnderstanding;

  const general = buildMessages('What is this about?', [], 'Private page text.', false);
  const explicit = buildMessages('Explain this page.', [], 'Selected passage.', true);

  assert.doesNotMatch(general[0].content, /Private page text/);
  assert.match(explicit[0].content, /Selected passage\./);
});

test('Reader navigation commands are parsed separately from AI questions', () => {
  const { context } = createContext();
  const { parseReaderNavigationCommand } = context.window.BookUnderstanding;

  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Take me to page 45'))),
    { type: 'yourbook:navigate-book-page', pageNumber: 45 }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Go to page 12 and read it aloud'))),
    { type: 'yourbook:read-book-page', pageNumber: 12 }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Can you go two page?'))),
    { type: 'yourbook:navigate-book-page', pageNumber: 2 }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Go to page twenty two'))),
    { type: 'yourbook:navigate-book-page', pageNumber: 22 }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Read this page'))),
    { type: 'yourbook:read-current-book-page' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Go to page'))),
    { type: 'yourbook:invalid-page-command' }
  );
  assert.equal(parseReaderNavigationCommand('What does page 4 mean?'), null);
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Continue reading'))),
    { type: 'yourbook:resume-book-reading' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Read the next paragraph'))),
    { type: 'yourbook:read-book-paragraph', direction: 'next' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Scroll 2.5 and read it'))),
    { type: 'yourbook:ambiguous-reading-command' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Scroll down two pages'))),
    {
      type: 'yourbook:navigate-relative-book-page',
      direction: 'next',
      pageCount: 2,
      read: false
    }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderNavigationCommand('Scroll down 2 pages and read it'))),
    {
      type: 'yourbook:navigate-relative-book-page',
      direction: 'next',
      pageCount: 2,
      read: true
    }
  );
});

test('book questions distinguish whole-book overviews from page explanations', () => {
  const { context } = createContext();
  const { parseReaderBookQuestion } = context.window.BookUnderstanding;

  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderBookQuestion('Tell me what this book is about'))),
    { scope: 'overview', prompt: 'Tell me what this book is about' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(parseReaderBookQuestion('Go to page 12 and tell me what it is about'))),
    {
      scope: 'page',
      pageNumber: 12,
      navigate: true,
      prompt: 'Go to page 12 and tell me what it is about'
    }
  );
  assert.equal(parseReaderBookQuestion('Discuss the topics')?.scope, 'overview');
  assert.equal(parseReaderBookQuestion('Go to page 12'), null);
});

test('Reader page context is requested through the scoped channel', async () => {
  const { context } = createContext();
  const sent = [];
  const channel = {
    postMessage(message) {
      sent.push(message);
      queueMicrotask(() => this.onmessage({
        data: {
          type: 'yourbook:book-context',
          requestId: message.requestId,
          title: 'Test Book',
          scope: 'page',
          pageNumber: 12,
          text: 'Page twelve text.'
        }
      }));
    }
  };
  const request = context.window.BookUnderstanding.requestReaderContext(channel, {
    scope: 'page',
    pageNumber: 12,
    navigate: true
  });
  const result = await request;

  assert.deepEqual(JSON.parse(JSON.stringify(sent[0])), {
    type: 'yourbook:get-book-context',
    requestId: sent[0].requestId,
    scope: 'page',
    pageNumber: 12,
    navigate: true
  });
  assert.equal(result.text, 'Page twelve text.');
});

test('AI messages include extracted book text as evidence', () => {
  const { context } = createContext();
  const messages = context.window.BookUnderstanding.buildMessages(
    'What is page 12 about?',
    [],
    '',
    false,
    { title: 'Test Book', scope: 'page', text: 'The page describes a journey.' }
  );

  assert.match(messages[0].content, /Test Book/);
  assert.match(messages[0].content, /The page describes a journey/);
});

test('Reader page commands use the handoff-scoped channel without requiring window.opener', () => {
  const { context } = createContext();
  const sent = [];
  let channelName = '';
  class MockBroadcastChannel {
    constructor(name) {
      channelName = name;
    }
    postMessage(command) {
      sent.push(command);
    }
  }
  context.window.BroadcastChannel = MockBroadcastChannel;
  const channel = context.window.BookUnderstanding.createReaderCommandChannel('token');
  const command = context.window.BookUnderstanding.parseReaderNavigationCommand('Go to page 5 and read it.');

  assert.equal(channelName, 'book-understanding-command:token');
  assert.equal(context.window.BookUnderstanding.sendReaderNavigationCommand(command, channel), true);
  assert.deepEqual(JSON.parse(JSON.stringify(sent)), [
    { type: 'yourbook:read-book-page', pageNumber: 5 }
  ]);
});

test('Reader actions wait for a matching execution result before resolving', async () => {
  const { context } = createContext();
  const sent = [];
  const listeners = new Set();
  const channel = {
    postMessage(command) {
      sent.push(command);
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({
            data: {
              type: 'yourbook:reader-command-result',
              requestId: command.requestId,
              success: true,
              message: 'The Reader is now reading page 5.'
            }
          });
        }
      });
    },
    addEventListener(type, listener) {
      if (type === 'message') listeners.add(listener);
    },
    removeEventListener(type, listener) {
      if (type === 'message') listeners.delete(listener);
    }
  };

  const result = await context.window.BookUnderstanding.executeReaderCommand(
    { type: 'yourbook:read-book-page', pageNumber: 5 },
    channel
  );

  assert.equal(sent.length, 1);
  assert.equal(typeof sent[0].requestId, 'string');
  assert.equal(result.message, 'The Reader is now reading page 5.');
  assert.equal(listeners.size, 0);
});

test('Reader action execution rejects when the Reader reports a failure', async () => {
  const { context } = createContext();
  const listeners = new Set();
  const channel = {
    postMessage(command) {
      queueMicrotask(() => {
        for (const listener of listeners) {
          listener({
            data: {
              type: 'yourbook:reader-command-result',
              requestId: command.requestId,
              success: false,
              message: 'Page 20 is unavailable.'
            }
          });
        }
      });
    },
    addEventListener(_type, listener) {
      listeners.add(listener);
    },
    removeEventListener(_type, listener) {
      listeners.delete(listener);
    }
  };

  await assert.rejects(
    context.window.BookUnderstanding.executeReaderCommand(
      { type: 'yourbook:navigate-book-page', pageNumber: 20 },
      channel
    ),
    /Page 20 is unavailable/
  );
});

test('conversation history is preserved without exceeding the configured turn window', () => {
  const { context } = createContext();
  const history = Array.from({ length: 16 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `message ${index}`
  }));
  const messages = context.window.BookUnderstanding.buildMessages(
    'Next question',
    history,
    '',
    false
  );

  assert.equal(messages.length, 14);
  assert.equal(messages[1].content, 'message 4');
  assert.equal(messages.at(-1).content, 'Next question');
});

test('streamed response content is accumulated and returned', async () => {
  const { context } = createContext();
  const encoded = new TextEncoder();
  const events = [
    'data: {"choices":[{"delta":{"content":"A clear"}}]}\n\n',
    'data: {"choices":[{"delta":{"content":" explanation."}}]}\n\n',
    'data: [DONE]\n\n'
  ];
  const response = {
    ok: true,
    body: {
      getReader() {
        let index = 0;
        return {
          async read() {
            return index < events.length
              ? { value: encoded.encode(events[index++]), done: false }
              : { value: undefined, done: true };
          }
        };
      }
    }
  };
  const updates = [];

  const answer = await context.window.BookUnderstanding.readChatStream(response, text => updates.push(text));

  assert.equal(answer, 'A clear explanation.');
  assert.deepEqual(updates, ['A clear', 'A clear explanation.']);
});

test('opening the Understanding page makes no request until the learner submits a question', async () => {
  const listeners = {};
  const elements = {
    bookContext: { hidden: true },
    contextText: { textContent: '' },
    includeContext: { checked: false, disabled: false },
    question: { value: '', focus() {} },
    contextTitle: { textContent: '' },
    contextLocation: { textContent: '' },
    status: { textContent: '', dataset: {} },
    questionForm: { addEventListener: (type, listener) => { listeners.form = listener; } },
    sendQuestion: { disabled: false },
    messages: { append() {} },
    voiceQuestion: { addEventListener: (type, listener) => { listeners.voice = listener; } }
  };
  let requests = 0;
  const encoded = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"An answer."}}]}\n\n');
  const context = {
    console,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    fetch: async (_url, options) => {
      requests += 1;
      context.requestBody = JSON.parse(options.body);
      return {
        ok: true,
        body: {
          getReader() {
            let sent = false;
            return {
              async read() {
                if (sent) return { done: true };
                sent = true;
                return { done: false, value: encoded };
              }
            };
          }
        }
      };
    },
    localStorage: { getItem: () => null, removeItem() {} },
    window: {
      location: { search: '' },
      localStorage: { getItem: () => null, removeItem() {} }
    },
    document: {
      readyState: 'complete',
      getElementById: id => elements[id],
      createElement: () => ({ className: '', textContent: '', scrollIntoView() {}, remove() {} })
    }
  };
  runUnderstanding(context);

  assert.equal(requests, 0);
  elements.question.value = 'What does this idea mean?';
  await listeners.form({ preventDefault() {} });

  assert.equal(requests, 1);
  assert.equal(context.requestBody.messages.at(-1).content, 'What does this idea mean?');
  assert.doesNotMatch(context.requestBody.messages[0].content, /Passage:/);
});

test('page explanations navigate the Reader and include its extracted page text in the AI request', async () => {
  const listeners = {};
  const articles = [];
  const elements = {
    bookContext: { hidden: true },
    contextText: { textContent: '' },
    includeContext: { checked: false, disabled: false },
    question: { value: '', focus() {} },
    contextTitle: { textContent: '' },
    contextLocation: { textContent: '' },
    status: { textContent: '', dataset: {} },
    questionForm: { addEventListener: (_type, listener) => { listeners.form = listener; } },
    sendQuestion: { disabled: false },
    messages: { append: article => articles.push(article) }
  };
  const sentMessages = [];
  const channelListeners = new Set();
  class MockBroadcastChannel {
    addEventListener(_type, listener) {
      channelListeners.add(listener);
    }
    removeEventListener(_type, listener) {
      channelListeners.delete(listener);
    }
    postMessage(message) {
      sentMessages.push(message);
      if (message.type === 'yourbook:get-book-context') {
        for (const listener of channelListeners) {
          listener({
            data: {
              type: 'yourbook:book-context',
              requestId: message.requestId,
              title: 'Test Book',
              scope: 'page',
              pageNumber: 12,
              text: 'Page twelve describes a journey.'
            }
          });
        }
      }
    }
    close() {}
  }
  const encoded = new TextEncoder().encode('data: {"choices":[{"delta":{"content":"A journey."}}]}\n\n');
  let aiRequests = 0;
  const context = {
    console,
    URLSearchParams,
    TextDecoder,
    TextEncoder,
    setTimeout,
    clearTimeout,
    fetch: async (_url, options) => {
      aiRequests += 1;
      context.requestBody = JSON.parse(options.body);
      return {
        ok: true,
        body: {
          getReader() {
            let sent = false;
            return {
              async read() {
                if (sent) return { done: true };
                sent = true;
                return { done: false, value: encoded };
              }
            };
          }
        }
      };
    },
    localStorage: { getItem: () => null, removeItem() {} },
    window: {
      BroadcastChannel: MockBroadcastChannel,
      location: { search: '?handoff=token' },
      localStorage: { getItem: () => null, removeItem() {} },
      addEventListener() {}
    },
    document: {
      readyState: 'complete',
      getElementById: id => elements[id],
      createElement: () => {
        const article = { className: '', textContent: '', scrollIntoView() {}, remove() {} };
        articles.push(article);
        return article;
      }
    }
  };
  runUnderstanding(context);

  elements.question.value = 'Go to page 12 and tell me what it is about.';
  await listeners.form({ preventDefault() {} });

  assert.equal(sentMessages.length, 1);
  assert.equal(sentMessages[0].type, 'yourbook:get-book-context');
  assert.equal(sentMessages[0].scope, 'page');
  assert.equal(sentMessages[0].pageNumber, 12);
  assert.equal(sentMessages[0].navigate, true);
  assert.equal(aiRequests, 1);
  assert.match(context.requestBody.messages[0].content, /Page twelve describes a journey/);
  assert.equal(elements.status.textContent, 'Answered using text from Test Book.');
  assert.ok(articles.some(article => article.textContent === 'A journey.'));
});
