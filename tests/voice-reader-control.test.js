import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../voice-reader-control.js', import.meta.url), 'utf8');
const rulesSource = readFileSync(new URL('../ai-rules/open-book-assistant.js', import.meta.url), 'utf8');

function createReaderContext({ useRealChunking = false } = {}) {
  const pages = Array.from({ length: 10 }, (_, index) => `Page ${index + 1} has readable book text.`);
  const scrolled = [];
  const scrollOptions = [];
  const answers = [];
  const readerMessages = [];
  const context = {
    performance: { now: () => 1000 },
    console: { warn() {}, error() {} },
    localStorage: { getItem: () => '{}', setItem() {} },
    pdfState: { bookId: 'test-book', title: 'Test Book', doc: null, pageText: pages },
    fullText: pages,
    chapters: [],
    isReadableVoicePassage: () => true,
    parseVoiceChapterNumber(token) {
      const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
      return /^\d+$/.test(token) ? Number(token) : Math.max(0, words.indexOf(String(token).toLowerCase()));
    },
    voiceMemoryScope: () => 'test-book',
    getVoiceBookPages: () => pages,
    readCurrentBookPage: () => 5,
    noteVoicePage() {},
    setVoiceCaption() {},
    setListeningStatus(voice) { voice.listening = true; },
    appendChatMessage() {},
    logLocalAssistantLine() {},
    speakVoiceSystemLine(voice, text) { voice.systemLine = text; },
    answerVoiceLocally(voice, transcript, text, options) { answers.push({ transcript, text, options }); },
    window: {
      scrollBookReaderToPosition(page, offset, options) {
        scrolled.push({ page, offset });
        scrollOptions.push(options);
        return true;
      }
    },
    notifyReaderParent(type, details) {
      readerMessages.push({ type, ...details });
    }
  };
  runInNewContext(rulesSource, context);
  runInNewContext(source, context);
  context.queueVoiceConversationChunk = (voice, text, start, options = {}) => {
    voice.readChunks = [...(voice.readChunks || []), text];
    voice.prefetchTexts = [...(voice.prefetchTexts || []), options.prefetchText || ''];
    voice.readOptions = [...(voice.readOptions || []), options];
  };
  if (useRealChunking) {
    context.cleanForSpeech = text => String(text || '').replace(/\s+/g, ' ').trim();
  } else {
    context.nextReadingChunk = () => ({
      page: 6,
      start: 12,
      end: 42,
      spoken: 'The next page begins here.'
    });
  }
  return { context, pages, scrolled, scrollOptions, answers, readerMessages };
}

function voiceAtEndOfPageFive() {
  return {
    bookDiscussion: true,
    outputError: false,
    lastResultCount: 0,
    reader: {
      active: true,
      paused: false,
      pos: { page: 5, offset: 0 },
      cursor: null,
      current: { page: 5, start: 0, end: 80, spoken: 'Page five.' },
      lastApprovedPage: 5,
      skipKinds: new Set(),
      skipRanges: []
    }
  };
}

test('asks permission before advancing to a new page and scrolls only after consent', () => {
  const { context, scrolled, answers, readerMessages } = createReaderContext();
  const voice = voiceAtEndOfPageFive();

  context.advanceReading(voice);

  assert.equal(voice.reader.active, false);
  assert.equal(voice.reader.awaitingPagePermission, 6);
  assert.equal(readerMessages.at(-1).state, 'awaiting-permission');
  assert.match(voice.systemLine, /Can I continue to page 6\?/);
  assert.deepEqual(scrolled, []);
  assert.equal(context.handleReaderPagePermission(voice, 'Yes'), true);

  assert.deepEqual(scrolled, [{ page: 6, offset: 12 }]);
  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.lastApprovedPage, 6);
  assert.ok(!voice.reader.awaitingPagePermission);
  assert.equal(answers.at(-1).text, 'Okay, page 6. Continuing.');
});

test('continue to the next page is accepted as permission to resume', () => {
  const { context, scrolled, answers } = createReaderContext();
  const voice = voiceAtEndOfPageFive();
  context.advanceReading(voice);

  assert.equal(voice.reader.awaitingPagePermission, 6);
  assert.equal(context.handleReaderPagePermission(voice, 'continue to the next page'), true);
  assert.deepEqual(scrolled, [{ page: 6, offset: 12 }]);
  assert.equal(voice.reader.active, true);
  assert.equal(answers.at(-1).text, 'Okay, page 6. Continuing.');
});

test('continue to the next page navigates locally when reading is paused', () => {
  const { context, pages, scrolled } = createReaderContext({ useRealChunking: true });
  pages[5] = 'Page 6 has readable book text. '.repeat(3).trim();
  const voice = voiceAtEndOfPageFive();
  Object.assign(voice.reader, {
    active: false,
    paused: true,
    pausedAt: 1000,
    current: null,
    cursor: null,
    pos: { page: 5, offset: 0 }
  });

  assert.equal(context.handleReadingCommand(voice, 'Continue to the next page', 5), true);

  assert.deepEqual(scrolled, [{ page: 6, offset: 0 }]);
  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 6);
  assert.equal(voice.readChunks[0], pages[5]);
});

test('declining page continuation keeps the reader on the approved page', () => {
  const { context, scrolled, answers } = createReaderContext();
  const voice = voiceAtEndOfPageFive();
  context.advanceReading(voice);

  assert.equal(context.handleReaderPagePermission(voice, 'No, not yet'), true);

  assert.deepEqual(scrolled, []);
  assert.equal(voice.reader.active, false);
  assert.equal(voice.reader.paused, true);
  assert.ok(!voice.reader.awaitingPagePermission);
  assert.equal(voice.reader.pos.page, 5);
  assert.match(answers.at(-1).text, /stay on page 5/);
});

test('parses paragraph navigation and finds the requested text in loaded pages', () => {
  const { context } = createReaderContext();
  const parsed = context.parseReadingCommands(
    'go to the paragraph beginning with "page 6 and the old river"',
    { pausedAt: 0, heardChunk: null, paused: false, session: false },
    []
  );

  assert.equal(parsed[0].type, 'gotoParagraph');
  assert.equal(parsed[0].query, 'page 6 and the old river');
  const found = context.findReadingPassage(parsed[0].query, [
    'An unrelated opening passage.',
    'Page 6 and the old river mark the requested paragraph in this book.'
  ]);
  assert.equal(found.page, 2);
  assert.equal(found.offset, 0);
});

test('a page-navigation command moves the reader without starting read-aloud', () => {
  const { context, scrolled, scrollOptions, answers } = createReaderContext();
  context.advanceReading = voice => { voice.readingStarted = true; };
  context.getVoiceBookPages = () => { throw new Error('Page navigation must not load book text.'); };
  const voice = { bookDiscussion: true };

  assert.equal(context.handleReadingCommand(voice, 'go to page 6', 4), true);

  assert.deepEqual(scrolled, [{ page: 6, offset: 0 }]);
  assert.equal(scrollOptions[0].persistProgress, false);
  assert.equal(voice.reader.active, false);
  assert.equal(voice.reader.paused, true);
  assert.equal(voice.reader.pos.page, 6);
  assert.equal(voice.reader.lastApprovedPage, 6);
  assert.equal(voice.reader.stopAfterPage, null);
  assert.equal(voice.readingStarted, undefined);
  assert.match(answers.at(-1).text, /Page 6/);
});

test('in-reader voice control parses spoken page numbers and number-before-page phrasing', () => {
  const { context } = createReaderContext();
  const reader = { pausedAt: 0, heardChunk: null, paused: false, session: false };

  assert.deepEqual(
    JSON.parse(JSON.stringify(context.parseReadingCommands('go two page', reader, []))),
    [{ type: 'navigatePage', page: 2 }]
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(context.parseReadingCommands('go to page two two', reader, []))),
    [{ type: 'navigatePage', page: 2 }]
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(context.parseReadingCommands('go to page twenty two', reader, []))),
    [{ type: 'navigatePage', page: 22 }]
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(context.parseReadingCommands('go to page', reader, []))),
    [{ type: 'invalidPage' }]
  );
});

test('in-reader voice control clarifies incomplete page commands locally', () => {
  const { context, answers } = createReaderContext();
  const voice = { bookDiscussion: true };

  assert.equal(context.handleReadingCommand(voice, 'go to page', 3), true);
  assert.match(answers[0].text, /couldn’t make out the page number/i);
});

test('reads every chunk of a requested page then stops without advancing', () => {
  const { context, pages, scrolled, scrollOptions, answers } = createReaderContext({ useRealChunking: true });
  pages[4] = `${'First paragraph on page five. '.repeat(16)}\n\n${'Second paragraph on page five. '.repeat(16)}`;
  pages[5] = 'Page six should not be read as part of this request. '.repeat(20);
  const voice = { bookDiscussion: true, outputError: false, lastResultCount: 0 };

  assert.equal(context.handleReadingCommand(voice, 'Go to page 5 and read it.', 7), true);
  assert.deepEqual(scrolled, [{ page: 5, offset: 0 }]);
  assert.equal(voice.reader.continuous, false, JSON.stringify({
    continuous: voice.reader.continuous,
    stopAfterPage: voice.reader.stopAfterPage,
    stopAt: voice.reader.stopAt,
    pos: voice.reader.pos
  }));
  assert.equal(scrollOptions[0].persistProgress, false);
  assert.equal(answers.at(-1).options.speak, false);
  assert.equal(voice.readChunks.length, 1);
  assert.ok(voice.prefetchTexts[0]);
  assert.ok(!voice.prefetchTexts[0].includes('Page six'));
  assert.equal(voice.systemLine, undefined);
  for (let i = 0; voice.reader.active && i < 30; i += 1) context.advanceReading(voice);

  assert.equal(voice.reader.active, false);
  assert.equal(voice.reader.paused, true);
  assert.equal(voice.reader.finished, false);
  assert.equal(voice.reader.continuous, false);
  assert.ok(!voice.reader.awaitingPagePermission);
  assert.equal(voice.reader.stoppedAt.page, 5);
  assert.equal(voice.reader.pos.page, 6);
  assert.equal(voice.listening, true);
  assert.ok(voice.readChunks.length > 1);
  assert.equal(
    voice.readChunks.join(' ').replace(/\s+/g, ' ').trim(),
    pages[4].replace(/\s+/g, ' ').trim()
  );
  assert.ok(voice.readChunks.every(chunk => !chunk.includes('Page six')));
});

test('reads only the requested paragraph on its page', () => {
  const { context, pages, scrolled, answers } = createReaderContext();
  context.advanceReading = voice => { voice.readingStarted = true; };
  pages[5] = [
    'First paragraph: this text must not be read. '.repeat(3),
    'Second paragraph: this is the requested text. '.repeat(3),
    'Third paragraph: this text must also not be read. '.repeat(3)
  ].join('\n\n');
  const voice = { bookDiscussion: true };

  assert.equal(context.handleReadingCommand(voice, 'Read the second paragraph on page 6.', 7), true);

  const expectedOffset = pages[5].indexOf('Second paragraph');
  const expectedEnd = pages[5].indexOf('\n\n', expectedOffset) - 1;
  assert.deepEqual(scrolled, [{ page: 6, offset: expectedOffset }]);
  assert.equal(voice.reader.stopAt.page, 6);
  assert.equal(voice.reader.stopAt.offset, expectedEnd);
  assert.equal(voice.readingStarted, true);
  assert.equal(answers.at(-1).options.speak, false);
});

test('reads the next paragraph directly from the current Reader position', () => {
  const { context, pages, scrolled } = createReaderContext();
  const pageText = [
    'First paragraph. '.repeat(3),
    'Second paragraph. '.repeat(3),
    'Third paragraph. '.repeat(3)
  ].join('\n\n');
  pages[4] = pageText;
  context.advanceReading = voice => { voice.readingStarted = true; };
  const voice = voiceAtEndOfPageFive();
  Object.assign(voice.reader, {
    active: false,
    session: true,
    paused: true,
    current: null,
    pos: { page: 5, offset: pageText.indexOf('Second paragraph') },
    stoppedAt: { page: 5, offset: pageText.indexOf('Second paragraph') + 10 }
  });

  assert.equal(context.handleReadingCommand(voice, 'Read the next paragraph', 4), true);

  assert.deepEqual(scrolled, [{
    page: 5,
    offset: pageText.indexOf('Third paragraph')
  }]);
  assert.equal(voice.reader.stopAt.page, 5);
  assert.equal(voice.reader.stopAt.offset, pageText.trimEnd().length);
  assert.equal(voice.readingStarted, true);
});

test('reads a named section through its detected section boundary', () => {
  const { context, pages, scrolled } = createReaderContext();
  pages[0] = `Introduction\n${'Opening section text. '.repeat(8)}`;
  pages[1] = 'More introduction text. '.repeat(8);
  pages[2] = `Chapter 1: The Main Text\n${'Main chapter text. '.repeat(8)}`;
  context.advanceReading = voice => { voice.readingStarted = true; };
  const voice = { bookDiscussion: true };

  assert.equal(context.handleReadingCommand(voice, 'Read the section about introduction.', 6), true);

  assert.deepEqual(scrolled, [{ page: 1, offset: 0 }]);
  assert.equal(voice.reader.stopAfterPage, 2);
  assert.equal(voice.readingStarted, true);
});

test('a spoken scroll-down command advances the visible page', () => {
  const { context, scrolled } = createReaderContext();
  const voice = { bookDiscussion: true };

  assert.equal(context.handleReadingCommand(voice, 'scroll down', 2), true);

  assert.deepEqual(scrolled, [{ page: 6, offset: 0 }]);
  assert.equal(voice.reader.pos.page, 6);
});

test('a spoken page number navigates locally without waiting for the model', () => {
  const { context, scrolled, answers } = createReaderContext();
  context.advanceReading = voice => { voice.readingStarted = true; };
  const voice = { bookDiscussion: true };

  assert.equal(context.handleReadingCommand(voice, 'read page seven', 3), true);

  assert.deepEqual(scrolled, [{ page: 7, offset: 0 }]);
  assert.equal(voice.reader.active, true);
  assert.match(answers.at(-1).text, /Page 7/);
});

test('a combined page-navigation and read request stays on the local reader path', () => {
  const { context, scrolled, answers } = createReaderContext();
  context.advanceReading = voice => { voice.readingStarted = true; };
  const voice = { bookDiscussion: true };

  assert.equal(context.handleReadingCommand(voice, 'Go to page 7 and read it for me.', 9), true);

  assert.deepEqual(scrolled, [{ page: 7, offset: 0 }]);
  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.pos.page, 7);
  assert.match(answers.at(-1).text, /Page 7/);
});

test('saying read this book starts reading its local text from the first page', () => {
  const { context, pages, scrolled, answers } = createReaderContext({ useRealChunking: true });
  pages[0] = 'Page 1 has readable book text. '.repeat(3).trim();
  const voice = { bookDiscussion: true, outputError: false, lastResultCount: 0 };

  assert.equal(context.getVoiceBookPages().length, pages.length);
  assert.equal(context.parseReadingCommands('Read this book', {
    pausedAt: 0,
    paused: false,
    session: false
  }, context.getVoiceStructure(pages).entries)[0]?.type, 'start');
  const handled = context.handleReadingCommand(voice, 'Read this book', 3);
  assert.equal(handled, true, JSON.stringify({ voice, scrolled, answers }));

  assert.deepEqual(scrolled, [{ page: 1, offset: 0 }]);
  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.continuous, true);
  assert.equal(voice.reader.current.page, 1);
  assert.equal(voice.readingTurn, true);
  assert.equal(voice.readChunks[0], pages[0]);
  assert.equal(answers.at(-1).options.speak, false);
});

test('starting from a page reads forward instead of stopping after that page', () => {
  const { context, pages, scrolled } = createReaderContext({ useRealChunking: true });
  pages[6] = 'Page 7 has readable book text. '.repeat(3).trim();
  const voice = { bookDiscussion: true, outputError: false, lastResultCount: 0 };

  assert.equal(context.handleReadingCommand(voice, 'Start reading from page 7', 5), true);

  assert.deepEqual(scrolled, [{ page: 7, offset: 0 }]);
  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.continuous, true);
  assert.equal(voice.reader.current.page, 7);
  assert.equal(voice.reader.stopAfterPage, null);
  assert.equal(voice.readChunks[0], pages[6]);
});

test('explanation and discussion requests continue to the AI instead of starting local reading', () => {
  const { context, scrolled, answers } = createReaderContext();
  const voice = { bookDiscussion: true };

  assert.equal(context.handleReadingCommand(voice, 'Explain page 7 to me.', 5), false);
  assert.equal(context.handleReadingCommand(voice, 'Tell me more about this page.', 6), false);
  assert.equal(context.handleReadingCommand(voice, 'Let’s discuss the ideas on page 7.', 8), false);

  assert.deepEqual(scrolled, []);
  assert.deepEqual(answers, []);
});

test('real chapter headings take precedence over contents-page mappings', () => {
  const { context } = createReaderContext();
  const pages = [
    'Contents\nChapter 1: First Steps ........ 2\nChapter 2: Further Along ........ 3',
    `Chapter 1: First Steps\n${'The first chapter text explains the subject in detail. '.repeat(5)}`,
    `Chapter 2: Further Along\n${'The next chapter text develops the subject further. '.repeat(5)}`
  ];
  context.pdfState.pageText = pages;
  context.fullText = pages;
  context.chapters = [
    { num: 1, title: 'First Steps', page: 1 },
    { num: 2, title: 'Further Along', page: 1 }
  ];

  const { entries } = context.getVoiceStructure(pages);

  assert.equal(entries.length, 2);
  assert.equal(entries[0].num, 1);
  assert.equal(entries[0].page, 2);
  assert.equal(entries[1].num, 2);
  assert.equal(entries[1].page, 3);
});

test('short non-empty pages are not skipped during read-aloud', () => {
  const { context, pages } = createReaderContext({ useRealChunking: true });
  pages[0] = 'A short page.';
  const voice = { bookDiscussion: true, outputError: false, lastResultCount: 0 };

  assert.equal(context.handleReadingCommand(voice, 'Read this book', 3), true);

  assert.equal(voice.reader.current.page, 1);
  assert.equal(voice.readChunks[0], 'A short page.');
});

test('chapter index accepts long punctuated headings and does not mistake prose for a contents page', () => {
  const { context } = createReaderContext();
  const title = 'A'.repeat(90);
  const pages = [
    'The narrative mentions chapter 1, chapter 2, and chapter 3 without listing them.',
    `Chapter 1: ${title}.\n${'Substantive chapter prose. '.repeat(8)}`
  ];
  context.isReadableVoicePassage = text => /narrative mentions|Substantive chapter prose/.test(text);

  const { kinds, entries } = context.getVoiceStructure(pages);

  assert.notEqual(kinds[0], 'toc');
  assert.equal(entries[0].page, 2);
  assert.equal(entries[0].title, title);
});

test('continuous reading crosses page boundaries without prompting for each page', () => {
  const { context, pages } = createReaderContext();
  pages[5] = 'A short next page.';
  const voice = voiceAtEndOfPageFive();
  voice.reader.continuous = true;

  context.advanceReading(voice);

  assert.equal(voice.reader.active, true);
  assert.equal(Boolean(voice.reader.awaitingPagePermission), false);
  assert.equal(voice.reader.current.page, 6);
  assert.equal(voice.readingTurn, true);
});

test('continuous intent is persisted for a paused reading session', () => {
  const { context } = createReaderContext();
  let stored = '{}';
  context.localStorage = {
    getItem: () => stored,
    setItem: (_key, value) => { stored = value; }
  };
  const voice = voiceAtEndOfPageFive();
  voice.reader.continuous = true;

  context.saveReadingState(voice);

  assert.equal(JSON.parse(stored)['test-book'].continuous, true);
  const restored = {};
  context.ensureVoiceReader(restored);
  assert.equal(restored.reader.continuous, true);
});

test('reading prefetch includes a next-page chunk and uses the network voice path', () => {
  const { context, readerMessages } = createReaderContext();
  context.nextReadingChunk = () => ({ page: 6, spoken: 'Next page text.' });
  const voice = { reader: {}, readingTurn: false };

  context.speakReadingChunk(voice, {
    page: 5,
    start: 0,
    end: 15,
    spoken: 'Current page text.'
  });

  assert.equal(voice.readingTurn, true);
  assert.equal(voice.prefetchTexts[0], 'Next page text.');
  assert.notEqual(voice.readOptions[0].onDevice, true);
  assert.equal(readerMessages[0].state, 'segment');
  assert.equal(readerMessages[0].readerPath, 'voice-control');
  assert.equal(readerMessages[0].pageNumber, 5);
  assert.equal(readerMessages[0].text, 'Current page text.');
});

test('Reader assistant can resume the saved in-frame voice-reading position', () => {
  const { context } = createReaderContext();
  const voice = voiceAtEndOfPageFive();
  Object.assign(voice.reader, {
    active: false,
    paused: true,
    session: true,
    current: null,
    stoppedAt: { page: 5, offset: 10 },
    pos: { page: 5, offset: 0 },
    continuous: true
  });
  context.voiceConversation = voice;

  assert.equal(context.resumeVoiceBookReading(), true);
  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 6);
  assert.equal(voice.readChunks[0], 'The next page begins here.');
});

test('Reader assistant can repeat the most recently spoken in-frame chunk', () => {
  const { context } = createReaderContext();
  const voice = voiceAtEndOfPageFive();
  Object.assign(voice.reader, {
    active: false,
    paused: true,
    session: true,
    current: null,
    heardChunk: { page: 5, start: 0, end: 10, spoken: 'Page five.' },
    continuous: true
  });
  context.voiceConversation = voice;
  context.nextReadingChunk = currentVoice => ({
    page: currentVoice.reader.pos.page,
    start: currentVoice.reader.pos.offset,
    end: currentVoice.reader.pos.offset + 10,
    spoken: 'Page five.'
  });

  assert.equal(context.repeatVoiceBookSection(), true);
  assert.equal(voice.reader.active, true);
  assert.equal(voice.reader.current.page, 5);
  assert.equal(voice.readChunks[0], 'Page five.');
});

test('three short chapter entries are treated as a contents list', () => {
  const { context } = createReaderContext();
  const pages = [
    'Chapter 1: Opening ........ 2\nChapter 2: Middle ........ 5\nChapter 3: End ........ 9',
    `Chapter 1: Actual body heading.\n${'Substantive text. '.repeat(5)}`
  ];
  context.isReadableVoicePassage = text => text.includes('Substantive text.');

  const { kinds, entries } = context.getVoiceStructure(pages);

  assert.equal(kinds[0], 'toc');
  assert.deepEqual(Array.from(entries, entry => entry.page), [2]);
});

test('mapped chapter pages begin the body before front-matter labels are considered', () => {
  const { context } = createReaderContext();
  const pages = [
    'Opening text.',
    `Introduction\n${'Mapped chapter body text. '.repeat(5)}`
  ];
  context.chapters = [{ num: 1, title: 'Introduction', page: 2 }];

  const kinds = context.computeVoicePageKinds(pages);

  assert.notEqual(kinds[1], 'introduction');
});
