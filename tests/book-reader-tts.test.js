import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const ttsSource = readFileSync(new URL('../book-reader-tts.js', import.meta.url), 'utf8');
const readerSource = readFileSync(new URL('../book-reader.html', import.meta.url), 'utf8');
const librarySource = readFileSync(new URL('../book-library.js', import.meta.url), 'utf8');
const bookIndexSource = readFileSync(new URL('../book-context-index.js', import.meta.url), 'utf8');

function createTtsContext({ autoEnd = true, responseOk = true } = {}) {
  const requests = [];
  const audios = [];
  const browserSpeeches = [];
  const revokedUrls = [];
  let nextUrl = 1;
  class MockAudio {
    constructor(url) {
      this.src = url;
    }
    play() {
      this.paused = false;
      audios.push(this);
      if (autoEnd) queueMicrotask(() => this.onended?.());
      return Promise.resolve();
    }
    pause() {
      this.paused = true;
    }
  }
  const window = {
    AbortController,
    Audio: MockAudio,
    URL: {
      createObjectURL: () => `blob:reader-${nextUrl++}`,
      revokeObjectURL: url => revokedUrls.push(url)
    },
    fetch: async (url, options) => {
      requests.push({ url, options, body: JSON.parse(options.body) });
      return {
        ok: responseOk,
        status: responseOk ? 200 : 503,
        blob: async () => ({})
      };
    },
    YourBookBrowserTTS: {
      async speak(text, options) {
        browserSpeeches.push({ text, ...options });
        options.onStart?.();
      },
      cancel() {}
    },
    BookAiRules: { openBookAssistant: { ttsProvider: 'elevenlabs' } }
  };
  const context = {
    window
  };
  runInNewContext(ttsSource, context);
  return {
    tts: window.BookReaderTTS,
    requests,
    audios,
    browserSpeeches,
    revokedUrls
  };
}

test('whole-book TTS visits every page and requests ElevenLabs audio in order', async () => {
  const { tts, requests, audios } = createTtsContext();
  const visitedPages = [];

  const result = await tts.start(['Opening page.', '', 'Final page.'], page => visitedPages.push(page));

  assert.equal(result, 'completed');
  assert.deepEqual(visitedPages, [1, 2, 3]);
  assert.deepEqual(requests.map(item => item.body.text), ['Opening page.', 'Final page.']);
  assert.ok(requests.every(item => item.url === '/api/tts' && item.body.provider === 'elevenlabs'));
  assert.equal(audios.length, 2);
});

test('Reader loads browser TTS before its ElevenLabs reader controller', () => {
  const browserTtsIndex = readerSource.indexOf('<script src="/browser-tts.js"></script>');
  const readerTtsIndex = readerSource.indexOf('<script src="/book-reader-tts.js"></script>');
  assert.notEqual(browserTtsIndex, -1);
  assert.ok(browserTtsIndex < readerTtsIndex);
});

test('long pages are split into contiguous ElevenLabs audio requests', async () => {
  const { tts, requests } = createTtsContext();
  const text = 'A complete sentence. '.repeat(100);

  await tts.start([text]);

  assert.ok(requests.length > 1);
  assert.ok(requests.every(item => item.body.text.length <= 800));
  assert.equal(requests.map(item => item.body.text).join(''), text);
});

test('Reader TTS reports its active segment and resumes from that segment index', async () => {
  const { tts, requests } = createTtsContext();
  const pageText = `${'a'.repeat(799)} ${'b'.repeat(100)}`;
  const segments = [];

  await tts.start([pageText], null, {
    startSegment: 1,
    onSegment: (...details) => segments.push(details)
  });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.text, 'b'.repeat(100));
  assert.equal(segments.length, 1);
  assert.deepEqual(segments[0], [1, 1, 'b'.repeat(100), 2, 800, 900]);
});

test('Reader TTS confirms playback only after audio play succeeds', async () => {
  const { tts } = createTtsContext();
  const starts = [];

  await tts.start(['Page text.'], null, {
    onPlaybackStarted: () => starts.push('playing')
  });

  assert.deepEqual(starts, ['playing']);
});

test('translated Reader TTS keeps the language for local fallback without sending TTS language metadata', async () => {
  const { tts, requests, audios } = createTtsContext();

  await tts.start(['Bonjour.'], null, {
    languageCode: 'fr',
    requireLanguage: true,
    playbackRate: 0.75
  });

  assert.equal(requests[0].body.language, 'fr');
  assert.equal('language_code' in requests[0].body, false);
  assert.equal('strict_language' in requests[0].body, false);
  assert.equal(audios[0].playbackRate, 0.75);
});

test('Reader falls back to browser speech in the requested language when ElevenLabs fails', async () => {
  const { tts, requests, audios, browserSpeeches } = createTtsContext({ responseOk: false });
  const starts = [];

  const result = await tts.start(['Page text.'], null, {
    languageCode: 'fi-FI',
    requireLanguage: true,
    onPlaybackStarted: () => starts.push('playing')
  });

  assert.equal(result, 'completed');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].body.language, 'fi-FI');
  assert.equal('language_code' in requests[0].body, false);
  assert.equal(audios.length, 0);
  assert.deepEqual(browserSpeeches.map(({ language, text }) => ({ language, text })), [
    { language: 'fi-FI', text: 'Page text.' }
  ]);
  assert.deepEqual(starts, ['playing']);
});

test('Reader page narration falls back to browser speech in the segment language', async () => {
  const browserSpeeches = [];
  let completed = 0;
  let started = 0;
  const start = readerSource.indexOf('async function speakNarration(');
  const end = readerSource.indexOf('\n// ===== READER-TO-UNDERSTANDING ACTIONS =====', start);
  const narrationSource = readerSource.slice(start, end);
  const context = {
    AbortController,
    fetch: async () => ({ ok: false, status: 503 }),
    getLanguageCodeForVoice: language => language,
    narrationAudioElement: null,
    narrationController: null,
    narrationPlaybackFailed: false,
    narrationStopPlayback: null,
    notifyReaderParent() {},
    showToast() {},
    updateNarrationControls() {},
    window: {
      YourBookBrowserTTS: {
        async speak(text, options) {
          browserSpeeches.push({ text, language: options.language });
          options.onStart?.();
        }
      }
    }
  };
  runInNewContext(narrationSource, context);

  await context.speakNarration('Bonjour.', () => { completed += 1; }, 'fr-FR', () => { started += 1; });

  assert.deepEqual(browserSpeeches, [{ text: 'Bonjour.', language: 'fr-FR' }]);
  assert.equal(started, 1);
  assert.equal(completed, 1);
  assert.equal(context.narrationPlaybackFailed, false);
});

test('stopping page audio cancels playback and releases the active run', async () => {
  const { tts, audios, revokedUrls } = createTtsContext({ autoEnd: false });

  const reading = tts.start(['Page text.']);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(tts.active, true);
  assert.equal(audios.length, 1);

  tts.stop();

  assert.equal(await reading, 'cancelled');
  assert.equal(tts.active, false);
  assert.equal(audios[0].paused, true);
  assert.deepEqual(revokedUrls, ['blob:reader-1']);
});

test('pausing Reader TTS resumes the same audio position without another synthesis request', async () => {
  const { tts, requests, audios } = createTtsContext({ autoEnd: false });
  const reading = tts.start(['The current sentence continues here.']);
  await new Promise(resolve => setImmediate(resolve));
  const audio = audios[0];
  audio.currentTime = 3.25;
  audio.duration = 8.5;

  assert.equal(tts.pause(), true);
  assert.equal(tts.paused, true);
  assert.equal(audio.paused, true);
  assert.equal(tts.active, true);
  assert.deepEqual(JSON.parse(JSON.stringify(tts.getPlaybackPosition())), {
    currentTime: 3.25,
    duration: 8.5
  });

  assert.equal(tts.resume(), true);
  assert.equal(tts.paused, false);
  assert.equal(audios.length, 2);
  assert.equal(audios[1], audio);
  assert.equal(audio.currentTime, 3.25);
  audio.onended();

  assert.equal(await reading, 'completed');
  assert.equal(requests.length, 1);
});

test('stopping a paused Reader TTS run releases its pending playback', async () => {
  const { tts, audios } = createTtsContext({ autoEnd: false });
  const reading = tts.start(['The current sentence.']);
  await new Promise(resolve => setImmediate(resolve));

  assert.equal(tts.pause(), true);
  tts.stop();

  assert.equal(await reading, 'cancelled');
  assert.equal(tts.paused, false);
  assert.equal(audios[0].paused, true);
});

test('Reader stop command cancels both ElevenLabs audio and direct narration', () => {
  const start = readerSource.indexOf('function stopWholeBookAloud()');
  const end = readerSource.indexOf('\nfunction openLibraryModal()', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const stopSource = readerSource.slice(start, end);
  const stopped = [];
  const context = {
    narrationSession: null,
    window: { BookReaderTTS: { stop: () => stopped.push('elevenlabs') } },
    stopNarrationPlayback: () => stopped.push('narration'),
    notifyReaderParent(type, details) {
      stopped.push({ type, ...details });
    }
  };
  runInNewContext(stopSource, context);

  context.stopWholeBookAloud();

  assert.deepEqual(stopped, [
    'elevenlabs',
    'narration',
    { type: 'yourbook:reader-tts-state', state: 'stopped', runId: 1 }
  ]);
});

test('Reader pause preserves a voice-controlled cursor while stopping all audio paths', () => {
  const start = readerSource.indexOf('function pauseWholeBookAloud()');
  const end = readerSource.indexOf('\nfunction stopWholeBookAloud()', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const pauseSource = readerSource.slice(start, end);
  const stopped = [];
  const context = {
    window: { readerPlaybackRun: 3, BookReaderTTS: { stop: () => stopped.push('elevenlabs') } },
    stopNarrationPlayback: () => stopped.push('narration'),
    voiceConversation: { reader: { active: true } },
    interruptVoiceConversation: () => stopped.push('voice-control'),
    notifyReaderParent(type, details) {
      stopped.push({ type, ...details });
    }
  };
  runInNewContext(pauseSource, context);

  context.pauseWholeBookAloud();

  assert.equal(context.window.readerPlaybackRun, 4);
  assert.deepEqual(stopped, [
    'elevenlabs',
    'narration',
    'voice-control',
    {
      type: 'yourbook:reader-tts-state',
      state: 'paused',
      runId: 4,
      playbackPosition: null
    }
  ]);
});

test('Reader pause preserves the active ElevenLabs run when its audio is resumable', () => {
  const start = readerSource.indexOf('function pauseWholeBookAloud()');
  const end = readerSource.indexOf('\nfunction stopWholeBookAloud()', start);
  const pauseSource = readerSource.slice(start, end);
  const events = [];
  const context = {
    window: {
      readerPlaybackRun: 3,
      BookReaderTTS: {
        getPlaybackPosition: () => ({ currentTime: 3.25, duration: 8.5 }),
        pause: () => true,
        stop: () => events.push('tts-stop')
      }
    },
    stopNarrationPlayback: () => events.push('narration-stop'),
    voiceConversation: { reader: { active: false } },
    notifyReaderParent(type, details) {
      events.push({ type, ...details });
    }
  };
  runInNewContext(pauseSource, context);

  context.pauseWholeBookAloud();

  assert.equal(context.window.readerPlaybackRun, 3);
  assert.deepEqual(events, [
    'narration-stop',
    {
      type: 'yourbook:reader-tts-state',
      state: 'paused',
      runId: 3,
      playbackPosition: { currentTime: 3.25, duration: 8.5 }
    }
  ]);
});

test('Reader pause command reaches active ElevenLabs audio and reports its exact time', () => {
  const pauseStart = readerSource.indexOf('function pauseWholeBookAloud()');
  const pauseEnd = readerSource.indexOf('\nfunction stopWholeBookAloud()', pauseStart);
  const handlerStart = readerSource.indexOf('function handleBookReaderCommand(message)');
  const handlerEnd = readerSource.indexOf('\nwindow.handleBookReaderCommand', handlerStart);
  const events = [];
  let audioPaused = false;
  const context = {
    window: {
      readerPlaybackRun: 3,
      BookReaderTTS: {
        getPlaybackPosition: () => ({ currentTime: 3.25, duration: 8.5 }),
        pause: () => { audioPaused = true; return true; }
      }
    },
    stopNarrationPlayback() {},
    voiceConversation: { reader: { active: false } },
    notifyReaderParent(type, details) {
      events.push({ type, ...details });
    }
  };
  assert.notEqual(pauseStart, -1);
  assert.notEqual(pauseEnd, -1);
  assert.notEqual(handlerStart, -1);
  assert.notEqual(handlerEnd, -1);
  runInNewContext(
    `${readerSource.slice(pauseStart, pauseEnd)}\n${readerSource.slice(handlerStart, handlerEnd)}`,
    context
  );

  assert.equal(context.handleBookReaderCommand({
    type: 'yourbook:pause-book-reading'
  }), true);
  assert.equal(audioPaused, true);
  assert.deepEqual(JSON.parse(JSON.stringify(events)), [{
    type: 'yourbook:reader-tts-state',
    state: 'paused',
    runId: 3,
    playbackPosition: { currentTime: 3.25, duration: 8.5 }
  }]);
});

test('resuming direct narration aborts the old playback before restarting at its saved segment', () => {
  const start = readerSource.indexOf('function resumeNarrationSession(');
  const end = readerSource.indexOf('\nasync function readWholeBookAloud()', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const resumeSource = readerSource.slice(start, end);
  const events = [];
  const session = {
    segments: [{ pageNumber: 8, text: 'First segment.' }, { pageNumber: 8, text: 'Next segment.' }],
    index: 0,
    runId: 3,
    onSegmentStart() {},
    onSegmentProgress() {}
  };
  const context = {
    currentDisplayPage: 8,
    narrationSession: session,
    window: {
      readerPlaybackRun: 3,
      BookReaderTTS: { stop: () => events.push('stop-tts') }
    },
    stopNarrationPlayback: () => events.push('abort-old-narration'),
    updateNarrationControls() {},
    notifyReaderParent(type, details) {
      events.push({ type, ...details });
    },
    readNarrationSegmentsSequentially(...args) {
      events.push(['resume-segments', ...args.slice(1)]);
    }
  };
  runInNewContext(resumeSource, context);

  assert.equal(context.resumeNarrationSession(8, 1), true);

  assert.equal(session.index, 1);
  assert.equal(session.runStartIndex, 1);
  assert.equal(session.runId, 4);
  assert.equal(context.window.readerPlaybackRun, 4);
  assert.deepEqual(events.slice(0, 2), ['abort-old-narration', 'stop-tts']);
  const resumed = events.at(-1);
  assert.equal(resumed[0], 'resume-segments');
  assert.equal(resumed[1], 1);
  assert.equal(resumed[2], session.onSegmentStart);
  assert.equal(resumed[3], session.onSegmentProgress);
  assert.equal(resumed[4], true);
});

test('Reader integration moves through each ordered page without making API requests', async () => {
  const start = readerSource.indexOf('function getWholeBookPages()');
  const end = readerSource.indexOf('\nfunction stopWholeBookAloud()', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const readerTtsSource = readerSource.slice(start, end);
  const pages = [];
  const pageTexts = ['Page one.', '', 'Page three.'];
  let requests = 0;
  const context = {
    narrationSession: null,
    pdfState: { totalPages: 3, pageText: pageTexts },
    fullText: [...pageTexts],
    stopNarrationPlayback() {},
    window: {
      BookReaderTTS: {
        async start(bookPages, onPage) {
          for (let page = 1; page <= bookPages.length; page += 1) await onPage(page);
          return 'completed';
        }
      },
      renderBookPageWindow() {},
      scrollBookReaderToPosition(page) {
        pages.push(page);
        return true;
      }
    },
    requestAnimationFrame(callback) {
      callback();
    },
    notifyReaderParent() {},
    showToast() {},
    console,
    fetch() {
      requests += 1;
    }
  };
  runInNewContext(readerTtsSource, context);

  await context.readWholeBookAloud();

  assert.deepEqual(pages, [1, 2, 3]);
  assert.equal(requests, 0);
});

test('page navigation starts ElevenLabs speech at the requested page and continues through the book', async () => {
  const start = readerSource.indexOf('async function readBookPageAloud(pageNumber, startSegment');
  const end = readerSource.indexOf('\nfunction stopWholeBookAloud()', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const pageReaderSource = readerSource.slice(start, end);
  const spokenPages = [];
  const navigatedPages = [];
  const states = [];
  let startOptions;
  let requests = 0;
  const context = {
    narrationSession: null,
    getWholeBookPages: () => ['First page.', 'Requested page.', 'Last page.'],
    stopNarrationPlayback() {},
    window: {
      BookReaderTTS: {
        stop() {},
        async start(pages, onPage, options) {
          startOptions = options;
          spokenPages.push(...pages);
          for (let page = 1; page <= pages.length; page += 1) await onPage(page);
          return 'completed';
        }
      },
      renderBookPageWindow(page) {
      },
      scrollBookReaderToPosition(page) {
        navigatedPages.push(page);
        return true;
      }
    },
    requestAnimationFrame(callback) {
      callback();
    },
    notifyReaderParent(type, details) {
      states.push({ type, ...details });
    },
    showToast() {},
    console,
    fetch() {
      requests += 1;
    }
  };
  runInNewContext(pageReaderSource, context);

  await context.readBookPageAloud(2, 1);

  assert.deepEqual(navigatedPages, [2, 3]);
  assert.deepEqual(spokenPages, ['Requested page.', 'Last page.']);
  assert.deepEqual(states.map(({ state }) => state), ['started', 'page', 'completed']);
  assert.equal(startOptions.startSegment, 1);
  assert.equal(requests, 0);
});

test('Reader reads the requested next paragraph from the original page text with ElevenLabs', async () => {
  const start = readerSource.indexOf('function getBookParagraphRanges(');
  const end = readerSource.indexOf('\nfunction navigateBookReaderToPage', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const paragraphReaderSource = readerSource.slice(start, end);
  const pageText = 'First paragraph stays unread.\n\nSecond paragraph is read from the book.\n\nThird paragraph stays unread.';
  const spoken = [];
  const navigated = [];
  const states = [];
  const context = {
    currentDisplayPage: 1,
    narrationSession: null,
    getWholeBookPages: () => [pageText],
    stopNarrationPlayback() {},
    requestAnimationFrame(callback) { callback(); },
    notifyReaderParent(type, details) { states.push({ type, ...details }); },
    showToast() {},
    window: {
      readerPlaybackRun: 0,
      BookReaderTTS: {
        stop() {},
        async start(pages, _onPage, options) {
          spoken.push(...pages);
          options.onSegment(1, 0, pages[0], 1, 0, pages[0].length);
          return 'completed';
        }
      },
      renderBookPageWindow() {},
      scrollBookReaderToPosition(page, offset, options) {
        navigated.push({ page, offset, options });
        return true;
      }
    }
  };
  runInNewContext(paragraphReaderSource, context);

  await context.readBookParagraphAloud(1, 0, 'next');

  const paragraphStart = pageText.indexOf('Second paragraph');
  assert.deepEqual(spoken, ['Second paragraph is read from the book.']);
  assert.deepEqual(JSON.parse(JSON.stringify(navigated)), [{
    page: 1,
    offset: paragraphStart,
    options: { persistProgress: false, behavior: 'auto' }
  }]);
  assert.equal(states.find(({ state }) => state === 'segment').readerPath, 'paragraph');
  assert.equal(states.find(({ state }) => state === 'segment').segmentStart, paragraphStart);
  assert.equal(states.at(-1).state, 'completed');
});

test('Reader page command directly invokes page navigation and book reading', () => {
  const start = readerSource.indexOf('function handleBookReaderCommand(message)');
  const end = readerSource.indexOf('\nwindow.handleBookReaderCommand', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const commandHandlerSource = readerSource.slice(start, end);
  const readPages = [];
  let resumed = 0;
  const context = {
    Number,
    window: { BookReaderTTS: { resume: () => { resumed += 1; return true; } } },
    readBookPageAloud(pageNumber) {
      readPages.push(pageNumber);
    },
    stopWholeBookAloud() {},
    navigateBookReaderToPage() {}
  };
  runInNewContext(commandHandlerSource, context);

  assert.equal(context.handleBookReaderCommand({
    type: 'yourbook:read-book-page',
    pageNumber: 5
  }), true);
  context.pauseWholeBookAloud = () => {};
  assert.equal(context.handleBookReaderCommand({
    type: 'yourbook:pause-book-reading'
  }), true);
  assert.equal(context.handleBookReaderCommand({
    type: 'yourbook:resume-book-reading'
  }), true);
  assert.equal(resumed, 1);
  assert.deepEqual(readPages, [5]);
});

test('Reader command bridge directs current-page and paragraph read requests locally', () => {
  const start = readerSource.indexOf('function handleBookReaderCommand(message)');
  const end = readerSource.indexOf('\nwindow.handleBookReaderCommand', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const commandHandlerSource = readerSource.slice(start, end);
  const calls = [];
  const context = {
    Number,
    currentDisplayPage: 9,
    paragraphNarrationSession: null,
    readBookPageAloud(...args) { calls.push(['page', ...args]); },
    readBookParagraphAloud(...args) { calls.push(['paragraph', ...args]); },
    readWholeBookAloud() { calls.push(['whole-book']); },
    stopWholeBookAloud() {},
    navigateBookReaderToPage() {}
  };
  runInNewContext(commandHandlerSource, context);

  assert.equal(context.handleBookReaderCommand({
    type: 'yourbook:read-current-book-page'
  }), true);
  assert.equal(context.handleBookReaderCommand({
    type: 'yourbook:read-book-paragraph',
    pageNumber: 8,
    startOffset: 120,
    direction: 'next'
  }), true);
  assert.deepEqual(calls, [
    ['page', 9, 0, 'book-tts', undefined],
    ['paragraph', 8, 120, 'next', 0, undefined]
  ]);
});

test('Reader bridge executes relative page movement and reading at the computed destination', () => {
  const start = readerSource.indexOf('function handleBookReaderCommand(message)');
  const end = readerSource.indexOf('\nwindow.handleBookReaderCommand', start);
  const calls = [];
  const context = {
    Number,
    currentDisplayPage: 9,
    readBookPageAloud(...args) { calls.push(['read', ...args]); },
    navigateBookReaderToPage(...args) {
      calls.push(['navigate', ...args]);
      return true;
    }
  };
  runInNewContext(readerSource.slice(start, end), context);

  assert.equal(context.handleBookReaderCommand({
    type: 'yourbook:navigate-relative-book-page',
    direction: 'next',
    pageCount: 2,
    requestId: 'move-1'
  }), true);
  assert.equal(context.handleBookReaderCommand({
    type: 'yourbook:navigate-relative-book-page',
    direction: 'previous',
    pageCount: 3,
    read: true,
    requestId: 'read-1'
  }), true);
  assert.deepEqual(calls, [
    ['navigate', 11, 'move-1'],
    ['read', 6, 0, 'book-tts', 'read-1']
  ]);
});

test('Reader page context includes exact page text and a digest covering all chapters', () => {
  const start = readerSource.indexOf('function getBookUnderstandingContext(');
  const end = readerSource.indexOf('\nwindow.getBookUnderstandingContext', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const contextSource = readerSource.slice(start, end);
  const pages = Array.from({ length: 10 }, (_, index) =>
    `Page ${index + 1} content. Each page contains readable book material.`
  );
  const context = {
    bookUnderstandingIndex: null,
    bookTitleDisplay: { textContent: 'Test Book' },
    chapters: [{ title: 'Opening', page: 1 }, { title: 'Ending', page: 6 }],
    currentDisplayPage: 1,
    pdfState: { doc: null, currentPage: 1, title: 'Test Book' },
    getWholeBookPages: () => pages
  };
  assert.ok(readerSource.indexOf('<script src="/book-context-index.js"></script>')
    < readerSource.indexOf('\n<script>\n// =============================='));
  runInNewContext(bookIndexSource, context);
  runInNewContext(contextSource, context);

  const pageContext = context.getBookUnderstandingContext({
    scope: 'page',
    pageNumber: 5
  });
  const overviewContext = context.getBookUnderstandingContext({ scope: 'overview' });
  const characterContext = context.getBookUnderstandingContext({
    scope: 'relevant',
    prompt: 'Who are the main characters and how do their relationships change?'
  });
  const broadContext = context.getBookUnderstandingContext({
    scope: 'relevant',
    prompt: 'What is it about?'
  });
  const topicContext = context.getBookUnderstandingContext({
    scope: 'relevant',
    prompt: 'Discuss the topics and themes.'
  });

  assert.equal(pageContext.pageNumber, 5);
  assert.match(pageContext.text, /Page 5 content/);
  assert.match(pageContext.text, /Surrounding page 4/);
  assert.match(overviewContext.text, /Opening/);
  assert.match(overviewContext.text, /Ending/);
  assert.match(overviewContext.text, /full text/);
  assert.equal(overviewContext.chapterCount, 2);
  assert.equal(overviewContext.indexedPages, 10);
  assert.ok(overviewContext.text.length <= 14000);
  assert.match(characterContext.text, /Chapter-by-chapter notes from across the full book/);
  assert.match(broadContext.text, /full-book chapter notes/);
  assert.match(topicContext.text, /Chapter-by-chapter notes from across the full book/);
});

test('page navigation rejects numbers outside the book without starting speech', async () => {
  const start = readerSource.indexOf('async function readBookPageAloud(pageNumber, startSegment');
  const end = readerSource.indexOf('\nfunction stopWholeBookAloud()', start);
  const pageReaderSource = readerSource.slice(start, end);
  let speechStarts = 0;
  const errors = [];
  const context = {
    getWholeBookPages: () => ['Only page.'],
    window: {
      BookReaderTTS: {
        stop() {},
        async start() {
          speechStarts += 1;
        }
      },
      renderBookPageWindow() {},
      scrollBookReaderToPosition() {
        return true;
      }
    },
    requestAnimationFrame(callback) {
      callback();
    },
    notifyReaderParent(type, details) {
      errors.push({ type, ...details });
    },
    showToast() {},
    console
  };
  runInNewContext(pageReaderSource, context);

  await context.readBookPageAloud(2);

  assert.equal(speechStarts, 0);
  assert.equal(errors[0].state, 'error');
});

test('the open-book shell omits its outer title and playback controls', () => {
  const start = librarySource.indexOf('function renderBookReader(book)');
  const end = librarySource.indexOf('\nfunction publishReaderBookState()', start);
  assert.notEqual(start, -1);
  assert.notEqual(end, -1);
  const openBookView = librarySource.slice(start, end);

  assert.match(openBookView, /id="closeBookReader"/);
  assert.doesNotMatch(openBookView, /bookReaderAction|<strong title=/);
  assert.doesNotMatch(openBookView, /bookPageAssistantAction|AI page guide/);
  assert.match(librarySource, /message\.type === 'yourbook:book-ready'/);
  assert.match(readerSource, /<script src="\/book-reader-tts\.js"><\/script>/);
  assert.doesNotMatch(librarySource.slice(librarySource.indexOf('function renderNav()'), librarySource.indexOf('\nfunction render()', librarySource.indexOf('function renderNav()'))), /data-view="home"/);
});
