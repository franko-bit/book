import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const rulesSource = readFileSync(new URL('../ai-rules/open-book-voice.js', import.meta.url), 'utf8');
const voiceSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const source = `${rulesSource}\n${voiceSource}`;

test('prepares the next reading chunk while the current chunk is queued', async () => {
  const requests = [];
  const signals = [];
  const context = {
    AbortController,
    AbortSignal,
    console,
    performance,
    fetch: async () => ({})
  };
  runInNewContext(source, context);
  context.cleanForSpeech = text => String(text || '').trim();
  context.fetchVoiceAudio = (text, signal) => {
    requests.push(text);
    signals.push(signal);
    return Promise.resolve({ blob: {}, engine: 'piper' });
  };
  context.updateVoiceConversationControls = () => {};
  const voice = {
    enabled: true,
    outputGeneration: 0,
    outputError: false,
    speechPending: 0,
    ttsControllers: new Set(),
    userSpeaking: true,
    ttsQueue: Promise.resolve()
  };
  context.voice = voice;
  runInNewContext('voiceConversation = voice;', context);

  context.queueVoiceConversationChunk(voice, 'First paragraph.', 0, {
    prefetchText: 'Second paragraph.'
  });
  assert.deepEqual(requests, ['First paragraph.', 'Second paragraph.']);
  assert.equal(voice.prefetchedVoiceAudio.spoken, 'Second paragraph.');

  context.queueVoiceConversationChunk(voice, 'Second paragraph.', 0, {
    prefetchText: 'Third paragraph.'
  });
  assert.deepEqual(requests, ['First paragraph.', 'Second paragraph.', 'Third paragraph.']);
  assert.equal(voice.prefetchedVoiceAudio.spoken, 'Third paragraph.');

  runInNewContext('voiceConversation = null;', context);
  await voice.ttsQueue;
  context.stopVoiceAudio(voice);

  assert.ok(signals.every(signal => signal.aborted));
  assert.equal(voice.prefetchedVoiceAudio, null);
});

test('on-device reading neither reuses nor prefetches network speech audio', async () => {
  const requests = [];
  const context = {
    AbortController,
    AbortSignal,
    console,
    performance
  };
  runInNewContext(source, context);
  context.cleanForSpeech = text => String(text || '').trim();
  context.fetchVoiceAudio = async (_voice, text) => {
    requests.push(text);
    return { blob: {}, engine: 'piper' };
  };
  const prefetchedController = new AbortController();
  const voice = {
    enabled: false,
    outputGeneration: 0,
    outputError: false,
    speechPending: 0,
    ttsControllers: new Set([prefetchedController]),
    prefetchedVoiceAudio: {
      spoken: 'Current paragraph.',
      generation: 0,
      controller: prefetchedController,
      audioPromise: Promise.resolve({ blob: {}, engine: 'piper' })
    },
    ttsQueue: Promise.resolve()
  };
  context.voice = voice;
  runInNewContext('voiceConversation = voice;', context);

  context.queueVoiceConversationChunk(voice, 'Current paragraph.', 0, {
    onDevice: true,
    prefetchText: 'Next paragraph.'
  });
  await voice.ttsQueue;

  assert.equal(prefetchedController.signal.aborted, true);
  assert.equal(voice.prefetchedVoiceAudio, null);
  assert.deepEqual(requests, []);
});

test('requests ElevenLabs for standard speech and forces Piper for accent fallback', async () => {
  const requests = [];
  const context = {
    AbortController,
    AbortSignal,
    console,
    fetch: async (url, options) => {
      requests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, blob: async () => ({}) };
    },
    navigator: { language: 'en-US' },
    performance
  };
  runInNewContext(source, context);

  await context.fetchVoiceAudio('Hello there.');
  assert.equal(requests[0].body.provider, 'elevenlabs');

  runInNewContext("voiceAccent = 'nigerian'; accentTtsState = 'unavailable';", context);
  await context.fetchVoiceAudio('Hello there.');
  assert.equal(requests[1].body.provider, 'piper');
});

test('language-specific voice conversation uses browser TTS when ElevenLabs fails', async () => {
  const context = {
    AbortController,
    AbortSignal,
    console,
    fetch: async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'ElevenLabs unavailable.' })
    }),
    localStorage: { getItem: () => 'fi-FI' },
    window: { YourBookBrowserTTS: { speak() {} } }
  };
  runInNewContext(source, context);

  const result = await context.fetchVoiceAudio('Hei.', new AbortController().signal);

  assert.equal(result.engine, 'browser');
  assert.equal(result.language, 'fi-FI');
});

test('book-opening welcome invites an introduction without asking for language or opening the microphone', async () => {
  let playCount = 0;
  let pauseCount = 0;
  let microphoneRequests = 0;
  const revokedUrls = [];
  class MockAudio {
    constructor(url) { this.url = url; }
    async play() { playCount += 1; }
    pause() { pauseCount += 1; }
    removeAttribute() {}
    load() {}
  }
  const context = {
    AbortController,
    AbortSignal,
    Audio: MockAudio,
    URL: {
      createObjectURL: () => 'blob:book-welcome',
      revokeObjectURL: url => revokedUrls.push(url)
    },
    console,
    fetch: async () => ({}),
    performance,
    pdfState: { title: 'The Emerald City of Oz' },
    showToast() {},
    window: {
      navigator: {
        mediaDevices: {
          getUserMedia() {
            microphoneRequests += 1;
            throw new Error('Unexpected microphone access');
          }
        }
      }
    }
  };
  runInNewContext(source, context);
  context.getVoicePersona = () => ({
    bookGreeting: title => `Amani here. ${title} and I are about to become friends.`,
    rate: 1.05
  });
  const requests = [];
  context.fetchVoiceAudio = async (text, signal) => {
    requests.push({ text, signal });
    return { blob: {}, engine: 'server' };
  };

  const played = await context.speakBookOpeningWelcome('The Emerald City of Oz');
  assert.equal(played, true);
  assert.equal(requests.length, 1);
  assert.match(requests[0].text, /What should I call you/);
  assert.doesNotMatch(requests[0].text, /which language/i);
  assert.equal(playCount, 1);
  assert.equal(microphoneRequests, 0);

  context.cancelBookOpeningWelcome();
  assert.equal(pauseCount, 1);
  assert.deepEqual(revokedUrls, ['blob:book-welcome']);
});

test('book-opening welcome resumes the saved conversation and uses the reader name', async () => {
  let groqRequests = 0;
  const speechRequests = [];
  class MockAudio {
    async play() {}
    pause() {}
    removeAttribute() {}
    load() {}
  }
  const context = {
    AbortController,
    AbortSignal,
    Audio: MockAudio,
    URL: { createObjectURL: () => 'blob:localized-welcome', revokeObjectURL() {} },
    console,
    fetch: async () => {
      groqRequests += 1;
      throw new Error('A book-opening welcome should not call Groq.');
    },
    localStorage: {
      getItem: key => {
        if (key === 'yourbookVoiceLanguage') return 'fr-FR';
        if (key === 'readerName') return 'Alex';
        if (key === 'yourbookAmaniConversation') return JSON.stringify([
          { role: 'user', content: 'I like mysteries.' },
          { role: 'assistant', content: 'Good choice. What are you reading?' }
        ]);
        return null;
      }
    },
    performance,
    pdfState: { title: 'The Emerald City of Oz' },
    showToast() {},
    window: {}
  };
  runInNewContext(source, context);
  context.fetchVoiceAudio = async text => {
    speechRequests.push(text);
    return { blob: {}, engine: 'server' };
  };

  assert.equal(await context.speakBookOpeningWelcome('The Emerald City of Oz'), true);
  assert.equal(groqRequests, 0);
  assert.match(speechRequests[0], /Welcome back, Alex/);
  assert.match(speechRequests[0], /pick up our chat/);
  assert.doesNotMatch(speechRequests[0], /What should I call you|which language/i);
});

test('book-opening welcome uses browser speech fallback in the saved language', async () => {
  const browserSpeech = [];
  const context = {
    AbortController,
    AbortSignal,
    console,
    fetch: async () => { throw new Error('ElevenLabs unavailable.'); },
    localStorage: { getItem: key => key === 'yourbookVoiceLanguage' ? 'fi-FI' : null },
    performance,
    pdfState: { title: 'The Emerald City of Oz' },
    showToast() {},
    window: {
      YourBookBrowserTTS: {
        async speak(text, options) {
          browserSpeech.push({ text, language: options.language });
        }
      }
    }
  };
  runInNewContext(source, context);
  context.fetchVoiceAudio = async text => ({ engine: 'browser', language: 'fi-FI', text });

  assert.equal(await context.speakBookOpeningWelcome('The Emerald City of Oz'), true);
  assert.equal(browserSpeech[0].language, 'fi-FI');
  assert.match(browserSpeech[0].text, /Hi, I’m Amani/);
  assert.doesNotMatch(browserSpeech[0].text, /which language/i);
});

test('animates the book voice wave while AI audio plays, even when the microphone is muted', () => {
  const context = {};
  runInNewContext(source, context);

  const speakingVolume = context.getBookVoiceWaveTargetVolume({
    enabled: true,
    muted: true,
    activeAudio: { paused: false, currentTime: 0.8 }
  }, false, 0);
  const idleVolume = context.getBookVoiceWaveTargetVolume({
    enabled: true,
    muted: true,
    activeAudio: { paused: true, currentTime: 0.8 }
  }, false, 0);

  assert.ok(speakingVolume > 0);
  assert.equal(idleVolume, 0);
});
