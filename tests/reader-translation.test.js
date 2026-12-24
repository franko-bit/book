import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../reader-translation.js', import.meta.url), 'utf8');
const readerHtml = readFileSync(new URL('../book-reader.html', import.meta.url), 'utf8');

function loadTranslationApi() {
  const window = {};
  runInNewContext(source, { window, TextDecoder, Uint8Array });
  return window.ReaderTranslation;
}

function loadTranslationReader() {
  const elements = new Map();
  const makeElement = () => ({
    classList: { add() {}, remove() {} },
    attributes: {},
    children: [],
    listeners: {},
    hidden: false,
    textContent: '',
    isConnected: true,
    setAttribute(name, value) { this.attributes[name] = value; },
    addEventListener(name, callback) { this.listeners[name] = callback; },
    append(child) { this.children.push(child); },
    focus() {}
  });
  [
    'translationPicker', 'translationLanguage', 'translationStatus',
    'translationShowOriginalBtn', 'translationShowTranslatedBtn',
    'translationReadBtn', 'translationReadOriginalBtn', 'translationCloseBtn'
  ].forEach(id => elements.set(id, makeElement()));
  Object.defineProperty(elements.get('translationLanguage'), 'options', {
    get() { return this.children; }
  });

  const ttsCalls = [];
  const messages = [];
  const window = {
    AbortController,
    document: {
      readyState: 'complete',
      activeElement: makeElement(),
      getElementById: id => elements.get(id),
      createElement: makeElement,
      addEventListener() {}
    },
    location: { origin: 'https://yourbook.test' },
    parent: { postMessage: message => messages.push(message) },
    fetch: async () => new Response(JSON.stringify({
      choices: [{ message: { content: 'Texte traduit.' } }]
    }), { headers: { 'content-type': 'application/json' } }),
    BookReaderTTS: {
      start: async (...args) => {
        ttsCalls.push(args);
        return 'completed';
      }
    }
  };
  runInNewContext(source, { window, TextDecoder, Uint8Array, AbortController, Response });
  return { api: window.ReaderTranslation, ttsCalls, messages };
}

test('translation sends only the selected passage to the existing AI endpoint', async () => {
  const api = loadTranslationApi();
  const requests = [];
  const result = await api.translateText('A short selected passage.', 'Spanish', async (url, options) => {
    requests.push({ url, options, body: JSON.parse(options.body) });
    return new Response(JSON.stringify({
      choices: [{ message: { content: 'Un breve pasaje seleccionado.' } }]
    }), { headers: { 'content-type': 'application/json' } });
  });

  assert.equal(result, 'Un breve pasaje seleccionado.');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/groq');
  assert.equal(requests[0].body.messages[1].content, 'A short selected passage.');
  assert.match(requests[0].body.messages[0].content, /Spanish/);
  assert.equal(requests[0].body.temperature, 0.1);
});

test('translation reads streamed responses from the AI endpoint', async () => {
  const api = loadTranslationApi();
  const response = new Response(
    'data: {"choices":[{"delta":{"content":"Bonjour "}}]}\n\n' +
    'data: {"choices":[{"delta":{"content":"le monde."}}]}\n\n' +
    'data: [DONE]\n\n',
    { headers: { 'content-type': 'text/event-stream' } }
  );

  assert.equal(await api.readTranslationResponse(response), 'Bonjour le monde.');
});

test('translation reports rate limits and rejects missing selections or unsupported languages', async () => {
  const api = loadTranslationApi();
  const rateLimited = new Response(JSON.stringify({ error: 'Provider busy' }), {
    status: 429,
    headers: { 'content-type': 'application/json', 'retry-after': '5' }
  });

  await assert.rejects(api.readTranslationResponse(rateLimited), /Provider busy.*5 seconds/);
  await assert.rejects(api.translateText('', 'Spanish', async () => {}), /Select text/);
  await assert.rejects(api.translateText('Hello', 'Klingon', async () => {}), /supported translation language/);
});

test('translation language options include browser speech fallback codes', () => {
  const api = loadTranslationApi();
  assert.ok(api.languages.includes('Kinyarwanda'));
  assert.ok(api.languages.includes('English (Nigeria)'));
  assert.equal(api.languageOptions.find(item => item.name === 'Kinyarwanda').code, 'rw');
  assert.equal(api.languageOptions.find(item => item.name === 'English (Nigeria)').code, 'en-NG');
});

test('translated passages stay separate and preserve target language for speech fallback', async () => {
  const { api, ttsCalls, messages } = loadTranslationReader();
  await api.translateAndDisplay([
    { text: 'Original page five.', context: { pageNumber: 5 } },
    { text: 'Original page six.', context: { pageNumber: 6 } }
  ], 'French', { scope: 'chapter', pageNumber: 5, chapterNumber: 2 });

  assert.equal(api.getLastTranslation().segments[0].originalText, 'Original page five.');
  assert.equal(api.getLastTranslation().segments[0].translatedText, 'Texte traduit.');
  assert.equal(api.getLastTranslation().segments[1].context.pageNumber, 6);
  assert.equal(api.getHistory().length, 1);
  assert.equal(messages[0].type, 'yourbook:translation-result');
  assert.equal(messages[0].segmentCount, 2);

  await api.readLastTranslation({ playbackRate: 0.75 });
  assert.deepEqual(Array.from(ttsCalls[0][0]), ['Texte traduit.', 'Texte traduit.']);
  assert.equal(ttsCalls[0][2].languageCode, 'fr');
  assert.equal(ttsCalls[0][2].requireLanguage, true);
  assert.equal(ttsCalls[0][2].playbackRate, 0.75);

  await api.readLastOriginal();
  assert.deepEqual(Array.from(ttsCalls[1][0]), ['Original page five.', 'Original page six.']);
  assert.equal(ttsCalls[1][2].requireLanguage, false);
});

test('desktop and mobile selection actions open translation for their selected text', () => {
  assert.match(readerHtml, /id="translateSelectionBtn"/);
  assert.match(readerHtml, /id="mobileParagraphTranslate"[^>]+handleMobileParagraphAction\('translate'\)/);
  assert.match(readerHtml, /window\.openReaderTranslation\?\.\(\s*mobileSelectedParagraphNode\?\.textContent\?\.trim\(\)\s*\|\|\s*mobileSelectedParagraphText/);
  assert.match(readerHtml, /class="translation-picker" id="translationPicker"/);
  assert.doesNotMatch(readerHtml, /id="translationModal"/);
  assert.match(source, /className = 'translation-translated'/);
});
