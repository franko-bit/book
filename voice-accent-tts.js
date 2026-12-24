const MAX_CHARS = 1200;
const REQUEST_TIMEOUT_MS = 15000;

function accentTtsConfig(env = process.env) {
  const isVoiceId = value => Boolean(value && !/your_.*voice_id|replace|placeholder/i.test(value));
  const elevenLabsVoiceId = isVoiceId(env.ELEVENLABS_VOICE_ID) ? env.ELEVENLABS_VOICE_ID : '';
  const configured = Boolean(
    env.ELEVENLABS_API
    && env.ELEVENLABS_API.trim()
    && env.ELEVENLABS_API.toLowerCase() !== 'paused'
    && elevenLabsVoiceId
  );
  return {
    provider: 'elevenlabs',
    key: configured ? env.ELEVENLABS_API : '',
    elevenLabsVoiceId,
    configured
  };
}

async function handleAccentTts(req, res) {
  const config = accentTtsConfig();
  if (req.method === 'GET' || req.method === 'HEAD') {
    res.status(200).json({
      available: config.configured,
      accent: 'nigerian',
      voice: config.configured ? config.elevenLabsVoiceId : null
    });
    return;
  }
  if (req.method !== 'POST') {
    res.set('Allow', 'GET, HEAD, POST').status(405).json({ error: 'method_not_allowed' });
    return;
  }
  if (!config.configured) {
    res.status(501).json({
      error: 'not_configured',
      message: 'Set ELEVENLABS_API and ELEVENLABS_VOICE_ID to enable Nigerian English audio.'
    });
    return;
  }

  const text = String(req.body?.text || '').replace(/\s+/g, ' ').trim().slice(0, MAX_CHARS);
  if (!text) {
    res.status(400).json({ error: 'empty_text' });
    return;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  let clientGone = false;
  res.on('close', () => {
    clientGone = true;
    controller.abort();
  });
  try {
    const upstream = await fetch(
      `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(config.elevenLabsVoiceId)}`, {
      method: 'POST',
      headers: {
        'xi-api-key': config.key,
        'Content-Type': 'application/json',
        'Accept': 'audio/mpeg'
      },
      body: JSON.stringify({
        text,
        model_id: process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2',
        voice_settings: { stability: 0.45, similarity_boost: 0.8, use_speaker_boost: true }
      }),
      signal: controller.signal
    });
    if (!upstream.ok) {
      console.error('[voice-tts] ElevenLabs returned', upstream.status, (await upstream.text().catch(() => '')).slice(0, 200));
      const status = upstream.status === 401 || upstream.status === 403
        ? 401
        : upstream.status === 402
          ? 402
          : 503;
      res.status(status).json({ error: 'upstream_error' });
      return;
    }
    const audio = Buffer.from(await upstream.arrayBuffer());
    const contentType = upstream.headers.get('content-type');
    res.set({
      'Content-Type': contentType?.startsWith('audio/') ? contentType : 'audio/mpeg',
      'Cache-Control': 'no-store'
    });
    res.send(audio);
  } catch (error) {
    if (!clientGone) console.error('[voice-tts] request failed:', error.message);
    if (!res.headersSent) res.status(503).json({ error: 'upstream_unreachable' });
  } finally {
    clearTimeout(timeout);
  }
}

export { accentTtsConfig, handleAccentTts };
