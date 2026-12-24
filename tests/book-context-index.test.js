import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../book-context-index.js', import.meta.url), 'utf8');

function createIndex(pages, chapters) {
  const context = {};
  runInNewContext(source, context);
  return context.BookContextIndex.create(pages, chapters);
}

test('book-wide passage search retrieves a named event from a late page', () => {
  const pages = Array.from({ length: 60 }, (_, index) =>
    `Page ${index + 1}. Ordinary events unfold in the town.`
  );
  pages[47] = 'Mara hid the silver key beneath the old clock before the storm arrived.';
  const index = createIndex(pages, []);
  assert.equal(index.pageCount, 60);
  assert.equal(index.passageCount, 60);

  const results = index.search('Where did Mara hide the silver key?', {
    currentPage: 2,
    limit: 3
  });

  assert.ok(results.some(result => /Page 48(?:\s|—)/.test(result)));
  assert.ok(results.some(result => result.includes('beneath the old clock')));
});

test('chapter digest covers the beginning, middle, and ending chapters', () => {
  const pages = [
    'Chapter 1: Departure\nNadia leaves the harbor to search for her missing brother.',
    'The family discovers that the captain has secretly changed the route.',
    'Nadia finds a letter revealing why the captain changed course.',
    'Chapter 2: Return\nThe captain admits he was protecting Nadia from the truth.',
    'Nadia and her brother reunite after the ship reaches the northern island.',
    'Chapter 3: Home\nThe family returns to the harbor and repairs the damaged lighthouse.'
  ];
  const chapters = [
    { title: 'Departure', page: 1 },
    { title: 'Return', page: 4 },
    { title: 'Home', page: 6 }
  ];
  const index = createIndex(pages, chapters);

  const digest = index.summarizeChapters();

  assert.equal(index.chapterCount, 3);
  assert.match(digest, /Departure/);
  assert.match(digest, /Return/);
  assert.match(digest, /Home/);
  assert.match(digest, /damaged lighthouse/);
});
