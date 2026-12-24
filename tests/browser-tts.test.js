import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../browser-tts.js', import.meta.url), 'utf8');

function createBrowserTts(voices, playback = utterance => {
  queueMicrotask(() => {
    utterance.onstart?.();
    utterance.onend?.();
  });
}) {
  const utterances = [];
  const synthesisListeners = new Map();
  class MockUtterance {
    constructor(text) {
      this.text = text;
    }
  }
  const synthesis = {
    getVoices: () => voices,
    addEventListener(type, listener) {
      synthesisListeners.set(type, listener);
    },
    removeEventListener(type) {
      synthesisListeners.delete(type);
    },
    speak(utterance) {
      utterances.push(utterance);
      playback(utterance);
    },
    cancel() {},
    pause() {},
    resume() {}
  };
  const window = {
    navigator: { language: 'en-US' },
    speechSynthesis: synthesis,
    SpeechSynthesisUtterance: MockUtterance
  };
  runInNewContext(source, {
    window,
    setTimeout,
    clearTimeout,
    Promise,
    Error,
    String,
    Number,
    Math
  });
  return { browserTts: window.YourBookBrowserTTS, utterances };
}

test('browser TTS uses an installed voice matching the requested language', async () => {
  const { browserTts, utterances } = createBrowserTts([
    { lang: 'en-US', name: 'English' },
    { lang: 'fi-FI', name: 'Finnish' }
  ]);
  const starts = [];

  await browserTts.speak('Hei.', {
    language: 'fi-FI',
    onStart: () => starts.push('started')
  });

  assert.equal(utterances[0].lang, 'fi-FI');
  assert.equal(utterances[0].voice.name, 'Finnish');
  assert.deepEqual(starts, ['started']);
});

test('browser TTS may match the language while keeping strict Nigerian English locale-specific', async () => {
  const { browserTts } = createBrowserTts([
    { lang: 'fi', name: 'Finnish' },
    { lang: 'en-US', name: 'English' }
  ]);

  await browserTts.speak('Hei.', { language: 'fi-FI' });
  await assert.rejects(browserTts.speak('Hello.', { language: 'en-NG' }), /No browser voice is available/);
});

test('browser TTS treats externally interrupted speech as cancellation', async () => {
  const { browserTts } = createBrowserTts(
    [{ lang: 'en-US', name: 'English' }],
    utterance => queueMicrotask(() => utterance.onerror?.({ error: 'interrupted' }))
  );

  await assert.rejects(browserTts.speak('Welcome.'), error => error.name === 'AbortError');
});
