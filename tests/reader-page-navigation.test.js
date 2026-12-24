import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const html = readFileSync(new URL('../book-reader.html', import.meta.url), 'utf8');
const progress = readFileSync(new URL('../reader-progress.js', import.meta.url), 'utf8');
const renderStart = html.indexOf('function createBookPageBlock(');
const renderEnd = html.indexOf('\nfunction updatePageIndicator()', renderStart);
assert.notEqual(renderStart, -1);
assert.notEqual(renderEnd, -1);
const readerRenderingSource = html.slice(renderStart, renderEnd);
const savePositionStart = progress.indexOf('function saveReadingPosition()');
const savePositionEnd = progress.indexOf('\nfunction restoreReadingPosition()', savePositionStart);
assert.notEqual(savePositionStart, -1);
assert.notEqual(savePositionEnd, -1);
const savePositionSource = progress.slice(savePositionStart, savePositionEnd);
const restorePositionStart = progress.indexOf('function restoreReadingPosition()');
const restorePositionEnd = progress.indexOf('\nwindow.saveReadingPosition =', restorePositionStart);
assert.notEqual(restorePositionStart, -1);
assert.notEqual(restorePositionEnd, -1);
const restorePositionSource = progress.slice(restorePositionStart, restorePositionEnd);

function createPageBlock(page, text, scrolls) {
  const paragraph = {
    textContent: text,
    scrollIntoView(options) {
      scrolls.push({ page, options });
    }
  };
  return {
    dataset: { page: String(page) },
    scrollIntoView(options) {
      scrolls.push({ page, options });
    },
    querySelectorAll(selector) {
      return selector === '.page-body > p' ? [paragraph] : [];
    }
  };
}

function createReaderContext(startPage, endPage) {
  const fullText = Array.from({ length: 120 }, (_, index) => `Page ${index + 1} text.`);
  const scrolls = [];
  const children = [];
  for (let page = startPage; page <= endPage; page += 1) {
    children.push(createPageBlock(page, fullText[page - 1], scrolls));
  }
  const textContent = {
    children,
    set innerHTML(value) {
      if (value === '') this.children.length = 0;
    },
    appendChild(pageBlock) {
      this.children.push(pageBlock);
    },
    insertBefore(fragment) {
      this.children.unshift(...fragment.children);
    },
    querySelector(selector) {
      const match = selector.match(/data-page="(\d+)"/);
      return match
        ? this.children.find(page => page.dataset.page === match[1]) || null
        : null;
    },
    querySelectorAll() {
      return [];
    },
    get firstChild() {
      return this.children[0] || null;
    }
  };
  const pageCount = { textContent: '' };
  const savedPositions = [];
  const context = {
    currentDisplayPage: startPage,
    renderedPageStart: startPage,
    renderedPageEnd: endPage,
    RENDER_PAGE_BATCH_SIZE: 5,
    fullText,
    pdfState: { doc: null, totalPages: fullText.length, pageText: fullText },
    textContent,
    bookTitleDisplay: { textContent: 'Test Book' },
    readerArea: null,
    sentenceElements: [],
    window: {
      readerProgressSaveSuppressed: false,
      saveReadingPosition() { savedPositions.push(true); }
    },
    document: {
      createDocumentFragment() {
        return {
          children: [],
          appendChild(pageBlock) {
            this.children.push(pageBlock);
          }
        };
      }
    },
    isMobileDevice: () => false,
    buildPageShell: (text, page) => createPageBlock(page, text, scrolls),
    updatePageIndicator() {},
    updateSpineActive() {},
    $: id => id === 'pageCount' ? pageCount : null
  };
  runInNewContext(readerRenderingSource, context);
  return { context, textContent, pageCount, scrolls, savedPositions };
}

test('jumping to page 100 appends intervening pages without removing earlier pages', () => {
  const { context, textContent, pageCount, scrolls } = createReaderContext(1, 5);

  assert.equal(context.window.scrollBookReaderToPosition(100), true);

  assert.deepEqual(
    textContent.children.map(page => Number(page.dataset.page)),
    Array.from({ length: 100 }, (_, index) => index + 1)
  );
  assert.equal(context.renderedPageStart, 1);
  assert.equal(context.renderedPageEnd, 100);
  assert.equal(pageCount.textContent, '100 / 120');
  assert.equal(scrolls[0].page, 100);
  assert.deepEqual(
    JSON.parse(JSON.stringify(scrolls[0].options)),
    { block: 'start', behavior: 'smooth' }
  );
});

test('jumping backward restores missing earlier pages before the existing page window', () => {
  const { context, textContent } = createReaderContext(100, 104);

  assert.equal(context.window.scrollBookReaderToPosition(20), true);

  assert.deepEqual(
    textContent.children.map(page => Number(page.dataset.page)),
    Array.from({ length: 104 }, (_, index) => index + 1)
  );
  assert.equal(context.renderedPageStart, 1);
  assert.equal(context.renderedPageEnd, 104);
});

test('rendering an AI-requested page retains earlier pages and original book text', () => {
  const { context, textContent } = createReaderContext(1, 5);
  const originalPages = [...context.fullText];

  context.window.renderBookPageWindow(50);
  context.window.scrollBookReaderToPosition(50, 0, {
    persistProgress: false,
    behavior: 'auto'
  });

  assert.deepEqual(
    textContent.children.map(page => Number(page.dataset.page)),
    Array.from({ length: 50 }, (_, index) => index + 1)
  );
  assert.deepEqual(context.fullText, originalPages);
  assert.equal(context.renderedPageStart, 1);
  assert.equal(context.renderedPageEnd, 50);
});

test('AI reader navigation does not persist its target page', () => {
  const { context, savedPositions } = createReaderContext(1, 5);

  assert.equal(context.window.scrollBookReaderToPosition(80, 0, { persistProgress: false }), true);
  assert.equal(context.window.readerProgressSaveSuppressed, true);
  assert.equal(savedPositions.length, 0);

  assert.equal(context.window.scrollBookReaderToPosition(81), true);
  assert.equal(context.window.readerProgressSaveSuppressed, false);
  assert.equal(savedPositions.length, 1);
});

test('progress saving rechecks suppression before writing a delayed save', () => {
  const scheduled = [];
  const saved = [];
  const context = {
    window: { readerProgressSaveSuppressed: true },
    READING_PROGRESS_PREFIX: 'readerPosition:',
    progressSaveTimer: null,
    readingSaveErrorShown: false,
    hasActiveBook: () => true,
    pdfState: { doc: null, totalPages: 120, title: 'Test Book' },
    currentDisplayPage: 80,
    bookTitleDisplay: { textContent: 'Test Book' },
    clearTimeout() {},
    setTimeout(callback) {
      scheduled.push(callback);
      return scheduled.length;
    },
    localStorage: { setItem: (key, value) => saved.push({ key, value }) },
    console,
    showToast() {}
  };
  runInNewContext(savePositionSource, context);

  context.saveReadingPosition();
  assert.equal(scheduled.length, 0);

  context.window.readerProgressSaveSuppressed = false;
  context.saveReadingPosition();
  context.window.readerProgressSaveSuppressed = true;
  scheduled[0]();
  assert.equal(saved.length, 0);

  context.window.readerProgressSaveSuppressed = false;
  context.saveReadingPosition();
  scheduled[1]();
  assert.equal(JSON.parse(saved[0].value).page, 80);
});

test('refresh ignores a saved page last moved by voice reading', () => {
  const scrolls = [];
  const target = { scrollIntoView: options => scrolls.push(options) };
  const progress = { page: 80, totalPages: 120, updatedAt: 100 };
  const voice = { pos: { page: 81 }, stoppedAt: { page: 80 }, at: 200 };
  const context = {
    window: { renderBookPageWindow() {} },
    READING_PROGRESS_PREFIX: 'readerPosition:',
    hasActiveBook: () => true,
    pdfState: { doc: null, currentPage: 1, totalPages: 120, title: 'Test Book', bookId: 'book-hash' },
    bookTitleDisplay: { textContent: 'Test Book' },
    localStorage: {
      getItem(key) {
        return key === 'voiceReadingState' ? JSON.stringify({ 'book:book-hash': voice }) : JSON.stringify(progress);
      }
    },
    safeParseJson(value, fallback) {
      try { return JSON.parse(value); } catch { return fallback; }
    },
    document: { querySelector: () => target },
    currentDisplayPage: 1,
    updatePageIndicator() {},
    console,
    showToast() {}
  };
  runInNewContext(restorePositionSource, context);

  context.restoreReadingPosition();

  assert.equal(context.currentDisplayPage, 1);
  assert.deepEqual(scrolls, []);
});

test('refresh still restores manual progress newer than voice reading', () => {
  const scrolls = [];
  const target = { scrollIntoView: options => scrolls.push(options) };
  const progress = { page: 80, totalPages: 120, updatedAt: 300 };
  const voice = { pos: { page: 81 }, stoppedAt: { page: 80 }, at: 200 };
  const context = {
    window: { renderBookPageWindow() {} },
    READING_PROGRESS_PREFIX: 'readerPosition:',
    hasActiveBook: () => true,
    pdfState: { doc: null, currentPage: 1, totalPages: 120, title: 'Test Book', bookId: 'book-hash' },
    bookTitleDisplay: { textContent: 'Test Book' },
    localStorage: {
      getItem(key) {
        return key === 'voiceReadingState' ? JSON.stringify({ 'book:book-hash': voice }) : JSON.stringify(progress);
      }
    },
    safeParseJson(value, fallback) {
      try { return JSON.parse(value); } catch { return fallback; }
    },
    document: { querySelector: () => target },
    currentDisplayPage: 1,
    updatePageIndicator() {},
    console,
    showToast() {}
  };
  runInNewContext(restorePositionSource, context);

  context.restoreReadingPosition();

  assert.equal(context.currentDisplayPage, 80);
  assert.equal(scrolls.length, 1);
});

test('refreshing at a saved page preserves the whole book and its original page order', () => {
  const { context, textContent } = createReaderContext(1, 5);
  const originalPages = [...context.fullText];
  context.pdfState.title = 'Test Book';
  context.pdfState.bookId = 'book-hash';
  context.READING_PROGRESS_PREFIX = 'readerPosition:';
  context.hasActiveBook = () => true;
  context.localStorage = {
    getItem(key) {
      return key === 'voiceReadingState'
        ? '{}'
        : JSON.stringify({ page: 50, totalPages: 120, updatedAt: 300 });
    }
  };
  context.safeParseJson = (value, fallback) => {
    try { return JSON.parse(value); } catch { return fallback; }
  };
  context.document = {
    querySelector(selector) {
      return textContent.querySelector(selector);
    }
  };
  context.updatePageIndicator = () => {};
  context.console = console;
  context.showToast = () => {};
  runInNewContext(restorePositionSource, context);

  context.restoreReadingPosition();
  assert.equal(context.currentDisplayPage, 50);
  context.window.renderBookPageWindow(120);

  assert.equal(context.currentDisplayPage, 120);
  assert.deepEqual(
    textContent.children.map(page => Number(page.dataset.page)),
    Array.from({ length: 120 }, (_, index) => index + 1)
  );
  assert.deepEqual(context.fullText, originalPages);
});
