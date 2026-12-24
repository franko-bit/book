import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const rulesSource = readFileSync(new URL('../ai-rules/open-book-voice.js', import.meta.url), 'utf8');
const voiceSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const source = `${rulesSource}\n${voiceSource}`;

test('voice rules expose editable companion, accent, and persona declarations', () => {
  const context = {};
  runInNewContext(rulesSource, context);

  const configured = runInNewContext(`({
    name: COMPANION_NAME,
    accents: Object.keys(voiceAccents),
    personas: Object.keys(voicePersonas),
    promptRules: OPEN_BOOK_VOICE_RULES.systemPromptRules.length
  })`, context);

  assert.equal(configured.name, 'Amani');
  assert.deepEqual(Array.from(configured.accents), ['english']);
  assert.deepEqual(Array.from(configured.personas), ['buddy']);
  assert.ok(configured.promptRules > 0);
});

test('the default persona builds its prompt and book greeting with the configured accent', () => {
  const context = {
    AbortController,
    AbortSignal,
    console,
    fetch: async () => ({}),
    performance,
    pdfState: { title: 'A Test Book' }
  };

  runInNewContext(source, context);

  const prompt = context.buildPersonaPromptBlock(context.getVoicePersona());
  assert.match(prompt, /original, bold, charismatic stand-up comedian/);
  assert.match(prompt, /Humour calibration:/);
  assert.ok(prompt.length < 10000);
  assert.match(context.voiceGreetingLine({ bookDiscussion: true }), /A Test Book/);

  runInNewContext("voiceAccent = 'nigerian';", context);
  assert.equal(context.getVoiceAccent().tts.endpoint, '/api/tts/accent');
});

test('saved patience settings load and adjust the voice turn-end delay', () => {
  const context = {
    AbortController,
    AbortSignal,
    console,
    fetch: async () => ({}),
    localStorage: {
      getItem: key => key === 'voiceConversationPatience' ? 'patient' : null
    },
    performance
  };

  runInNewContext(source, context);

  assert.equal(context.getEndOfTurnDelay('This is a statement.'), 1170);
});
