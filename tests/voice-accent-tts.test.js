import test from 'node:test';
import assert from 'node:assert/strict';
import { accentTtsConfig, handleAccentTts } from '../voice-accent-tts.js';

test('uses ElevenLabs for Nigerian speech when credentials are configured', () => {
  const config = accentTtsConfig({
    ELEVENLABS_API: 'test-key',
    ELEVENLABS_VOICE_ID: 'nigerian-voice-id',
    AZURE_SPEECH_KEY: 'azure-key',
    AZURE_SPEECH_REGION: 'westeurope'
  });

  assert.equal(config.provider, 'elevenlabs');
  assert.equal(config.configured, true);
  assert.equal(config.elevenLabsVoiceId, 'nigerian-voice-id');
});

test('does not enable Azure Speech when ElevenLabs credentials are missing', () => {
  const config = accentTtsConfig({
    AZURE_SPEECH_KEY: 'azure-key',
    AZURE_SPEECH_REGION: 'westeurope'
  });

  assert.equal(config.provider, 'elevenlabs');
  assert.equal(config.configured, false);
});

test('preserves ElevenLabs plan-limit responses so the client can fall back immediately', async () => {
  const previousKey = process.env.ELEVENLABS_API;
  const previousVoiceId = process.env.ELEVENLABS_VOICE_ID;
  const originalFetch = globalThis.fetch;
  const originalConsoleError = console.error;
  process.env.ELEVENLABS_API = 'test-key';
  process.env.ELEVENLABS_VOICE_ID = 'nigerian-voice-id';
  globalThis.fetch = async () => new Response('paid plan required', { status: 402 });
  console.error = () => {};

  const res = {
    statusCode: 200,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
    on() {}
  };

  try {
    await handleAccentTts({ method: 'POST', body: { text: 'Test speech.' } }, res);
    assert.equal(res.statusCode, 402);
    assert.equal(res.body.error, 'upstream_error');
  } finally {
    globalThis.fetch = originalFetch;
    console.error = originalConsoleError;
    if (previousKey === undefined) delete process.env.ELEVENLABS_API;
    else process.env.ELEVENLABS_API = previousKey;
    if (previousVoiceId === undefined) delete process.env.ELEVENLABS_VOICE_ID;
    else process.env.ELEVENLABS_VOICE_ID = previousVoiceId;
  }
});
