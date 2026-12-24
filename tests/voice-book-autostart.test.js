import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const rulesSource = readFileSync(new URL('../ai-rules/open-book-voice.js', import.meta.url), 'utf8');
const voiceSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const source = `${rulesSource}\n${voiceSource}`;
const meterStart = source.indexOf('async function startVoiceMeter(');
const meterEnd = source.indexOf('function stopVoiceMeter(', meterStart);
const meterSource = source.slice(meterStart, meterEnd);

function createBookVoiceContext() {
  const opens = [];
  const context = {
    console,
    window: {
      openBookUnderstanding(options) {
        opens.push(options);
      }
    },
    clearTimeout,
    clearInterval,
    pdfState: { title: 'Test Book', bookId: 'book-1', totalPages: 12 },
    chatConversation: [],
    chatConversationScope: 'general',
    hasActiveBook: () => true,
    showToast: () => {}
  };
  runInNewContext(source, context);
  return {
    context,
    opens,
    setActiveVoice(voice) {
      context.window.__activeVoice = voice;
      runInNewContext('voiceConversation = window.__activeVoice;', context);
    }
  };
}

test('opening book understanding hands the current page off without starting a voice model session', () => {
  const { context, opens } = createBookVoiceContext();

  context.window.startBookVoiceConversation();

  assert.deepEqual(JSON.parse(JSON.stringify(opens[0])), {
    includePage: true,
    source: 'reader-book-button',
    prompt: ''
  });
});

test('opening book understanding does not toggle an unrelated active voice session', () => {
  const { context, opens, setActiveVoice } = createBookVoiceContext();
  setActiveVoice({ enabled: true, bookDiscussion: true });

  context.window.startBookVoiceConversation();

  assert.equal(opens.length, 1);
});

test('book understanding reports when its separate page is not wired', () => {
  const { context, opens } = createBookVoiceContext();
  delete context.window.openBookUnderstanding;

  context.window.startBookVoiceConversation();

  assert.equal(opens.length, 0);
});

test('embedded book voice meters an echo-cancelled microphone stream for reliable barge-in', async () => {
  let constraints;
  const stream = { getTracks: () => [{ stop() {} }] };
  const analyser = {
    getByteTimeDomainData(data) { data.fill(128); }
  };
  class MockAudioContext {
    state = 'running';
    createAnalyser() { return analyser; }
    createMediaStreamSource() { return { connect() {} }; }
    close() { return Promise.resolve(); }
  }
  const context = {
    console: { warn() {} },
    performance: { now: () => 1000 },
    isMobileVoiceDevice: false,
    isEmbeddedReader: true,
    navigator: {
      mediaDevices: {
        getUserMedia(options) {
          constraints = options;
          return Promise.resolve(stream);
        }
      }
    },
    window: { AudioContext: MockAudioContext },
    requestAnimationFrame: () => 1,
    voiceConversationPage: { style: { setProperty() {}, removeProperty() {} } }
  };
  runInNewContext(meterSource, context);

  const voice = { enabled: true };
  context.voiceFixture = voice;
  runInNewContext('voiceConversation = voiceFixture;', context);
  await context.startVoiceMeter(voice);

  assert.deepEqual(JSON.parse(JSON.stringify(constraints.audio)), {
    echoCancellation: true,
    noiseSuppression: true,
    autoGainControl: true
  });
  assert.equal(voice.meter.stream, stream);
});
