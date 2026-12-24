import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const voiceRulesSource = readFileSync(new URL('../ai-rules/open-book-voice.js', import.meta.url), 'utf8');
const assistantRulesSource = readFileSync(new URL('../ai-rules/open-book-assistant.js', import.meta.url), 'utf8');
const voiceSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const conversationSource = `${voiceRulesSource}\n${voiceSource}`;
const readerSource = readFileSync(new URL('../voice-reader-control.js', import.meta.url), 'utf8');

function createReadingFlow(transcript, pageCount = 10) {
  const pages = Array.from({ length: pageCount }, (_, index) =>
    `Page ${index + 1}. ${'This is readable text from the book. '.repeat(8)}`
  );
  const calls = { chat: [], queued: [], scrolled: [], localReplies: [], handoffs: [] };
  const voice = {
    enabled: true,
    bookDiscussion: true,
    carry: transcript,
    outputError: false,
    lastResultCount: 0,
    turnStartIndex: 0,
    pageTrail: []
  };
  const context = {
    AbortController,
    AbortSignal,
    console,
    performance: { now: () => 1000 },
    setTimeout: () => 1,
    clearTimeout() {},
    localStorage: { getItem: () => '{}', setItem() {} },
    pdfState: { bookId: 'test-book', title: 'Test Book', doc: null, currentPage: 5, pageText: pages },
    currentDisplayPage: 5,
    fullText: pages,
    chapters: [],
    chatConversation: [],
    window: {
      scrollBookReaderToPosition(page, offset) {
        calls.scrolled.push({ page, offset });
        return true;
      },
      prepareBookUnderstandingHandoff(options) {
        calls.handoffs.push(options);
      }
    }
  };

  runInNewContext(conversationSource, context);
  runInNewContext(assistantRulesSource, context);
  runInNewContext(readerSource, context);
  context.voiceFixture = voice;
  context.queueVoiceConversationChunk = (_voice, text) => calls.queued.push(text);
  context.answerVoiceLocally = (...args) => calls.localReplies.push(args);
  context.appendChatMessage = () => {};
  context.setVoiceCaption = () => {};
  context.updateVoiceConversationControls = () => {};
  context.submitChatPrompt = (...args) => calls.chat.push(args);
  runInNewContext('voiceConversation = voiceFixture;', context);

  return { context, voice, pages, calls };
}

test('read this book extracts local text and bypasses the AI completion path', () => {
  const { context, voice, pages, calls } = createReadingFlow('Read this book');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 1);
  assert.equal(calls.scrolled[0].page, 1);
  assert.ok(calls.queued[0].includes(pages[0].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
});

test('read the book from a requested page queues that page locally and continues forward', () => {
  const { context, voice, pages, calls } = createReadingFlow('Read this book and start from page 7.');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 7);
  assert.equal(voice.reader.stopAfterPage, null);
  assert.equal(calls.scrolled[0].page, 7);
  assert.ok(calls.queued[0].includes(pages[6].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
});

test('a polite request to read the visible page uses the local reader without an AI request', () => {
  const { context, voice, pages, calls } = createReadingFlow('Can you read this page for me');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 5);
  assert.equal(voice.reader.stopAfterPage, 5);
  assert.deepEqual(calls.scrolled, [{ page: 5, offset: 0 }]);
  assert.ok(calls.queued[0].includes(pages[4].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
});

test('a speech-recognition page request is normalized and read locally', () => {
  const { context, voice, pages, calls } = createReadingFlow('Is with page five for me');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 5);
  assert.ok(calls.queued[0].includes(pages[4].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
  assert.equal(calls.handoffs.length, 0);
});

test('I want you to read it starts the visible page locally instead of handing it to AI', () => {
  const { context, voice, pages, calls } = createReadingFlow('I want you to read it');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 5);
  assert.equal(voice.reader.stopAfterPage, 5);
  assert.ok(calls.queued[0].includes(pages[4].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
  assert.equal(calls.handoffs.length, 0);
});

test('read from here starts at the visible reader position without an AI request', () => {
  const { context, voice, pages, calls } = createReadingFlow('Read from here');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 5);
  assert.equal(voice.reader.stopAfterPage, null);
  assert.deepEqual(calls.scrolled, [{ page: 5, offset: 0 }]);
  assert.ok(calls.queued[0].includes(pages[4].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
});

test('start reading uses the local reader without an AI request', () => {
  const { context, voice, pages, calls } = createReadingFlow('Start reading');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 1);
  assert.ok(calls.queued[0].includes(pages[0].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
});

test('continue reading resumes locally even without a prior reading session', () => {
  const { context, voice, pages, calls } = createReadingFlow('Continue reading');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 1);
  assert.ok(calls.queued[0].includes(pages[0].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
});

test('continue reading from here resumes the saved original-text cursor locally', () => {
  const { context, voice, pages, calls } = createReadingFlow('Continue reading from here');
  const reader = context.ensureVoiceReader(voice);
  Object.assign(reader, {
    session: true,
    paused: true,
    pos: { page: 5, offset: 18 },
    skipKinds: new Set(),
    skipRanges: []
  });

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 5);
  assert.ok(calls.queued[0].includes('readable text from the book'));
  assert.equal(calls.chat.length, 0);
  assert.equal(calls.handoffs.length, 0);
});

test('read the next paragraph uses original page text before any AI or Understanding handoff', () => {
  const { context, voice, pages, calls } = createReadingFlow('Read the next paragraph');
  pages[4] = [
    'First paragraph. It remains unread.',
    'Second paragraph. The reader stopped here.',
    'Third paragraph is read. It contains original text. It ends here.'
  ].join('\n\n');
  const reader = context.ensureVoiceReader(voice);
  const offset = pages[4].indexOf('Second paragraph');
  Object.assign(reader, {
    session: true,
    paused: true,
    pos: { page: 5, offset },
    stoppedAt: { page: 5, offset: offset + 12 },
    skipKinds: new Set(),
    skipRanges: []
  });

  context.submitVoiceTurn(voice);

  assert.ok(calls.queued[0].includes('Third paragraph is read.'));
  assert.ok(!calls.queued[0].includes('First paragraph.'));
  assert.ok(!calls.queued[0].includes('Second paragraph.'));
  assert.equal(calls.chat.length, 0);
  assert.equal(calls.handoffs.length, 0);
});

test('go to a chapter and read navigates and speaks locally', () => {
  const { context, voice, pages, calls } = createReadingFlow('Go to chapter five and read');
  pages[4] = `Chapter 5: The Main Text\n${'Chapter five passage. '.repeat(12)}`;
  pages[5] = `Chapter 6: The Next Text\n${'Chapter six passage. '.repeat(12)}`;

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 5);
  assert.equal(voice.reader.stopAt.page, 6);
  assert.ok(calls.queued[0].includes('Chapter five passage.'));
  assert.equal(calls.chat.length, 0);
});

test('stop reading is handled locally without an AI request', () => {
  const { context, voice, calls } = createReadingFlow('Stop reading');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, false);
  assert.equal(calls.chat.length, 0);
});

test('a direct question about the page is handed to Understanding without an AI request in Reader', () => {
  const { context, voice, calls } = createReadingFlow('What is this page about?');

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, false);
  assert.equal(calls.chat.length, 0);
  assert.equal(calls.handoffs.length, 1);
  assert.equal(calls.handoffs[0].prompt, 'What is this page about?');
  assert.equal(calls.handoffs[0].includePage, true);
});

test('Reader voice remains local if the Understanding handoff is unavailable', () => {
  const { context, voice, calls } = createReadingFlow('What is this page about?');
  context.window.location = { pathname: '/book-reader.html' };
  delete context.window.prepareBookUnderstandingHandoff;

  context.submitVoiceTurn(voice);

  assert.equal(calls.chat.length, 0);
  assert.equal(calls.handoffs.length, 0);
  assert.match(calls.localReplies[0][2], /Understanding page is unavailable/);
});

test('an explicit paragraph explanation hands only the prepared passage to Understanding', () => {
  const { context, voice, pages, calls } = createReadingFlow('Explain this paragraph');
  voice.reader = {
    active: false,
    pausedAt: 900,
    pos: { page: 5, offset: 100 },
    stoppedAt: null
  };

  context.submitVoiceTurn(voice);

  assert.equal(calls.chat.length, 0);
  assert.equal(calls.handoffs.length, 1);
  assert.ok(calls.handoffs[0].passage);
  assert.ok(calls.handoffs[0].passage.length < pages[4].length);
  assert.equal(calls.handoffs[0].includePage, undefined);
  assert.equal(voice.reader.explain, null);
});

test('a question during read-aloud pauses local reading before handing off to Understanding', () => {
  const { context, voice, calls } = createReadingFlow('What is this page about?');
  let audioPaused = false;
  voice.reader = {
    active: true,
    paused: false,
    pausedAt: 0,
    pos: { page: 5, offset: 10 },
    current: { page: 5, start: 0, end: 60, spoken: 'A spoken passage from the current page.' },
    skipKinds: new Set(),
    skipRanges: []
  };
  voice.readingTurn = true;
  voice.spokenCharacters = 12;
  voice.activeAudio = { pause() { audioPaused = true; } };
  context.recordVoiceConversationTurn = () => {};
  context.saveVoiceMemory = () => {};
  context.interruptVoiceConversation = currentVoice => {
    currentVoice.activeAudio?.pause();
    currentVoice.reader.active = false;
    currentVoice.readingTurn = false;
    return true;
  };

  context.submitVoiceTurn(voice);

  assert.equal(audioPaused, true);
  assert.equal(voice.reader.active, false);
  assert.equal(voice.reader.paused, true);
  assert.equal(voice.readingTurn, false);
  assert.equal(calls.chat.length, 0);
  assert.equal(calls.handoffs.length, 1);
});

test('which page am I on is answered from reader state without loading book text or calling AI', () => {
  const { context, voice, calls } = createReadingFlow('Which page am I on?');
  let pageTextAccesses = 0;
  context.getVoiceBookPages = () => {
    pageTextAccesses += 1;
    throw new Error('Current-page lookup must not load book text.');
  };

  context.submitVoiceTurn(voice);

  assert.equal(pageTextAccesses, 0);
  assert.equal(calls.chat.length, 0);
  assert.equal(calls.localReplies[0][2], 'You’re on page 5.');
});

test('go to page 20 navigates locally without loading page text or starting read-aloud', () => {
  const { context, voice, calls } = createReadingFlow('Go to page 20', 20);
  context.getVoiceBookPages = () => {
    throw new Error('Page navigation must not load book text.');
  };

  context.submitVoiceTurn(voice);

  assert.deepEqual(calls.scrolled, [{ page: 20, offset: 0 }]);
  assert.equal(voice.reader.pos.page, 20);
  assert.equal(voice.reader.active, false);
  assert.equal(voice.reader.paused, true);
  assert.equal(calls.queued.length, 0);
  assert.equal(calls.chat.length, 0);
});

test('scrolling by a clear number of pages is relative to the visible Reader page', () => {
  const { context, voice, calls } = createReadingFlow('Scroll down by two pages');

  context.submitVoiceTurn(voice);

  assert.deepEqual(calls.scrolled, [{ page: 7, offset: 0 }]);
  assert.equal(voice.reader.active, false);
  assert.equal(voice.reader.pos.page, 7);
  assert.equal(calls.chat.length, 0);
});

test('relative scroll followed by read starts original text at the relative destination', () => {
  const { context, voice, pages, calls } = createReadingFlow('Scroll down by two pages and read it');

  context.submitVoiceTurn(voice);

  assert.deepEqual(calls.scrolled, [{ page: 7, offset: 0 }]);
  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 7);
  assert.ok(calls.queued[0].includes(pages[6].slice(0, 40)));
  assert.equal(calls.chat.length, 0);
});

test('duplicate Reader voice commands execute only once within the deduplication window', () => {
  const { context, voice, calls } = createReadingFlow('Read page 2');

  assert.equal(context.handleReadingCommand(voice, 'Read page 2', 3), true);
  assert.equal(context.handleReadingCommand(voice, 'Read page two.', 3), true);

  assert.equal(calls.scrolled.length, 1);
  assert.equal(calls.queued.length, 1);
});

test('reading commands on the Reader page execute even when voice is not in book-discussion mode', () => {
  const { context, voice, calls } = createReadingFlow('Read page 3');
  voice.bookDiscussion = false;
  context.window.location = { pathname: '/book-reader.html' };

  context.submitVoiceTurn(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 3);
  assert.deepEqual(calls.scrolled, [{ page: 3, offset: 0 }]);
  assert.ok(calls.queued[0].includes('Page 3.'));
  assert.equal(calls.chat.length, 0);
});

test('ambiguous decimal scrolling is clarified locally instead of reaching AI generation', () => {
  const { context, voice, calls } = createReadingFlow('Scroll 2.5 and read it');
  voice.bookDiscussion = false;
  context.window.location = { pathname: '/book-reader.html' };

  context.submitVoiceTurn(voice);

  assert.equal(calls.chat.length, 0);
  assert.match(calls.localReplies[0][2], /Do you mean a page number, or a distance to scroll/i);
  assert.equal(voice.reader.active, false);
});
