import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const readerHtml = readFileSync(new URL('../book-reader.html', import.meta.url), 'utf8');
const practiceHtml = readFileSync(new URL('../practice.html', import.meta.url), 'utf8');
const cacheCleanupSource = readFileSync(new URL('../clear-book-content-cache.js', import.meta.url), 'utf8');
const loaderStart = readerHtml.indexOf('async function loadLocalBook(book) {');
const loaderEnd = readerHtml.indexOf('\nfunction openLibraryModal()', loaderStart);
assert.notEqual(loaderStart, -1);
assert.notEqual(loaderEnd, -1);
const loaderSource = readerHtml.slice(loaderStart, loaderEnd);

test('local PDF loading extracts every page directly and falls back to raw text items', async () => {
  const pageReads = [];
  let fetchedUrl = '';
  let fetchOptions = null;
  const doc = {
    numPages: 3,
    async getPage(pageNumber) {
      pageReads.push(pageNumber);
      return {
        async getTextContent() {
          return {
            items: [
              { str: `Extracted raw text for page ${pageNumber}.`, hasEOL: true }
            ]
          };
        }
      };
    }
  };
  const context = {
    console,
    Uint8Array,
    pdfState: { doc: null, currentPage: 1, totalPages: 0, pageText: [], title: '', bookId: '' },
    pdfjsLib: { getDocument: () => ({ promise: Promise.resolve(doc) }) },
    fetch: async (url, options) => {
      fetchedUrl = url;
      fetchOptions = options;
      return {
        ok: true,
        headers: { get: () => null },
        arrayBuffer: async () => new ArrayBuffer(4)
      };
    },
    extractPdfParagraphs: () => [],
    getBookIntroductionId: async () => 'test-book-id',
    notifyReaderParent() {},
    setBookLoading() {},
    showToast() {},
    bookTitleDisplay: { textContent: '' },
    $: () => ({ hidden: false }),
    landingPage: { style: { display: '' } },
    readerMode: { classList: { add() {} } },
    document: { body: { classList: { remove() {} } } },
    window: { restoreReadingPosition() {} },
    currentChapter: 1,
    currentDisplayPage: 1,
    fullText: [],
    syncChaptersFromBook() {},
    renderPages() {},
    initSpine() {},
    initChapterList() {},
    closeLibraryModal() {}
  };
  runInNewContext(loaderSource, context);

  await context.loadLocalBook({ title: 'Test Book', url: '/api/files/test.pdf' });

  assert.equal(fetchedUrl, '/api/files/test.pdf');
  assert.equal(fetchOptions.cache, 'no-store');
  assert.deepEqual(pageReads, [1, 2, 3]);
  assert.deepEqual(Array.from(context.pdfState.pageText), [
    'Extracted raw text for page 1.',
    'Extracted raw text for page 2.',
    'Extracted raw text for page 3.'
  ]);
});

test('book content is not cached or preloaded', () => {
  const librarySource = readFileSync(new URL('../book-library.js', import.meta.url), 'utf8');

  assert.doesNotMatch(readerHtml, /BookContentCache|cacheBookPages|getCachedBookPages|book-cache\.js/);
  assert.doesNotMatch(librarySource, /BookContentCache|queueBookPreload|scheduleInitialBookPreload/);
});

test('Reader startup clears old book CacheStorage entries', () => {
  assert.match(readerHtml, /<script src="\/clear-book-content-cache\.js"><\/script>/);
  assert.match(practiceHtml, /<script src="\/clear-book-content-cache\.js" defer><\/script>/);
  assert.match(cacheCleanupSource, /name\.startsWith\('eloquence-book-'\)/);
  assert.match(cacheCleanupSource, /window\.caches\.delete/);
});
