import test from 'node:test';
import assert from 'node:assert/strict';
import { createElevenLabsTtsRequest } from '../elevenlabs-language-support.js';

test('uses the configured voice and sends only reply text, model, and voice settings', () => {
  const request = createElevenLabsTtsRequest({
    text: 'Hablemos en español.',
    voiceId: 'selected-english-voice',
    modelId: 'eleven_multilingual_v2',
    languageCode: 'es-ES',
    isDialogueModel: true
  });

  assert.equal(
    request.url,
    'https://api.elevenlabs.io/v1/text-to-speech/selected-english-voice'
  );
  assert.deepEqual(request.body, {
    text: 'Hablemos en español.',
    model_id: 'eleven_multilingual_v2',
    voice_settings: {
      stability: 0.5,
      similarity_boost: 0.75
    }
  });
});
