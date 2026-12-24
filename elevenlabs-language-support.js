const ELEVENLABS_API_BASE = 'https://api.elevenlabs.io/v1';

export function createElevenLabsTtsRequest({ text, voiceId, modelId }) {
  return {
    url: `${ELEVENLABS_API_BASE}/text-to-speech/${encodeURIComponent(voiceId)}`,
    body: {
      text,
      model_id: modelId,
      voice_settings: {
        stability: 0.5,
        similarity_boost: 0.75
      }
    }
  };
}
