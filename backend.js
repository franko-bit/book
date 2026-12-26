import './load-env.js';
import express from 'express';
import path from 'path';
import fs from 'fs';
import { fileURLToPath } from 'url';
import { Readable } from 'node:stream';
import { handleAccentTts } from './voice-accent-tts.js';
import { preserveVoiceSystemPrompt } from './voice-message-window.js';
import { createElevenLabsTtsRequest } from './elevenlabs-language-support.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const localBooksDir = path.join(__dirname, 'uploads');
fs.mkdirSync(localBooksDir, { recursive: true });

const app = express();
// Parse JSON bodies from the frontend
app.use(express.json({ limit: '5mb' }));

// Groq API endpoint (proxied)
const GROQ_URL = process.env.GROQ_URL || 'https://api.groq.com/openai/v1/chat/completions';
const DEFAULT_GROQ_MODEL = 'openai/gpt-oss-20b';
const DEFAULT_NVIDIA_BASE_URL = 'https://integrate.api.nvidia.com/v1';
const DEFAULT_NVIDIA_MODEL = 'nvidia/nemotron-3.5-super-vl-120b-a12b';
const MAX_VISION_IMAGE_BYTES = 2 * 1024 * 1024;
const NVIDIA_CHAT_TIMEOUT_MS = 60000;
const NVIDIA_VOICE_TIMEOUT_MS = 20000;
const GROQ_VOICE_TIMEOUT_MS = 15000;
const NVIDIA_COOLDOWN_MS = 60000;
const NVIDIA_VISION_COOLDOWN_MS = 15000;
let nvidiaUnavailableUntil = 0;
let nvidiaVisionUnavailableUntil = 0;

// API key rotation for rate limiting
let currentApiKeyIndex = 0;
function getGroqApiKeys() {
  const primary = process.env.GROQ_API_KEY;
  const backup = process.env.GROQ_API_KEY_BACKUP;
  return [primary, backup].filter(Boolean);
}

function rotateGroqApiKey() {
  const keys = getGroqApiKeys();
  currentApiKeyIndex = (currentApiKeyIndex + 1) % keys.length;
  return keys[currentApiKeyIndex];
}

function getCurrentGroqApiKey() {
  const keys = getGroqApiKeys();
  return keys[currentApiKeyIndex] || keys[0];
}

function getVisionImageParts(messages) {
  const imageParts = [];
  for (const message of messages) {
    if (!Array.isArray(message?.content)) continue;
    for (const part of message.content) {
      if (part?.type === 'image_url') imageParts.push(part);
    }
  }
  return imageParts;
}

function validateVisionImageParts(imageParts) {
  for (const part of imageParts) {
    const imageUrl = part.image_url?.url;
    const match = typeof imageUrl === 'string'
      ? imageUrl.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/i)
      : null;
    if (!match || match[2].length % 4 !== 0) {
      return 'Images must be JPEG, PNG, or WebP data URLs.';
    }
    const imageBytes = Buffer.from(match[2], 'base64');
    if (imageBytes.length > MAX_VISION_IMAGE_BYTES) {
      return 'Each resized image must be 2 MB or smaller.';
    }
  }
  return '';
}

async function requestNvidiaChat(body, { timeoutMs = NVIDIA_CHAT_TIMEOUT_MS, signal } = {}) {
  const baseUrl = (process.env.NVIDIA_BASE_URL || DEFAULT_NVIDIA_BASE_URL).replace(/\/+$/, '');
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
  const abortFromCaller = () => controller.abort();
  if (signal?.aborted) controller.abort();
  else signal?.addEventListener('abort', abortFromCaller, { once: true });
  try {
    const requestBody = { ...body };
    const usesVision = getVisionImageParts(requestBody.messages).length > 0;
    delete requestBody.taskType;
    const response = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${process.env.NVIDIA_API_KEY}`
      },
      body: JSON.stringify({
        ...requestBody,
        model: usesVision
          ? process.env.NVIDIA_VISION_MODEL || DEFAULT_NVIDIA_MODEL
          : process.env.NVIDIA_MODEL || DEFAULT_NVIDIA_MODEL,
        top_p: requestBody.top_p ?? 0.95,
        seed: requestBody.seed ?? 42,
        chat_template_kwargs: requestBody.chat_template_kwargs ?? { enable_thinking: true },
        stream: true
      }),
      signal: controller.signal
    });
    return {
      response,
      controller,
      timeoutId,
      release: () => signal?.removeEventListener('abort', abortFromCaller)
    };
  } catch (error) {
    clearTimeout(timeoutId);
    signal?.removeEventListener('abort', abortFromCaller);
    throw error;
  }
}

async function pipeSseResponse(upstream, res, { requireContent = false } = {}) {
  const contentType = upstream.headers.get('content-type') || '';
  if (!contentType.includes('text/event-stream')) {
    const text = await upstream.text();
    if (requireContent) {
      let content = '';
      try {
        const data = JSON.parse(text);
        content = data.choices?.[0]?.message?.content || '';
      } catch {
        content = '';
      }
      if (typeof content !== 'string' || !content.trim()) return false;
    }
    res.status(upstream.status).type(contentType || 'application/json').send(text);
    return true;
  }

  const reader = upstream.body?.getReader();
  if (!reader) return !requireContent;
  const decoder = new TextDecoder();
  const bufferedChunks = [];
  let pending = '';
  let hasContent = false;
  let streamEnded = false;
  const inspectLine = line => {
    if (!line.startsWith('data:')) return;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') return;
    try {
      const event = JSON.parse(data);
      const choice = event.choices?.[0];
      const content = choice?.delta?.content ?? choice?.message?.content;
      if (typeof content === 'string' && content.trim()) hasContent = true;
    } catch {
      // Ignore non-JSON SSE data; the client applies the same validation.
    }
  };

  while (requireContent && !hasContent && !streamEnded) {
    const { done, value } = await reader.read();
    if (value) {
      bufferedChunks.push(value);
      pending += decoder.decode(value, { stream: !done });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      for (const line of lines) inspectLine(line);
    }
    if (done) {
      if (pending) inspectLine(pending);
      streamEnded = true;
    }
  }
  if (requireContent && !hasContent) {
    reader.releaseLock();
    return false;
  }

  res.status(200).set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'Cache-Control': 'no-cache, no-transform',
    'Connection': 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();
  const writeChunk = async chunk => {
    if (res.destroyed) return;
    if (!res.write(chunk)) {
      await new Promise((resolve, reject) => {
        const onDrain = () => {
          cleanup();
          resolve();
        };
        const onClose = () => {
          cleanup();
          reject(new Error('The chat client disconnected.'));
        };
        const cleanup = () => {
          res.off('drain', onDrain);
          res.off('close', onClose);
        };
        res.once('drain', onDrain);
        res.once('close', onClose);
      });
    }
  };
  for (const chunk of bufferedChunks) await writeChunk(chunk);
  while (!streamEnded && !res.destroyed) {
    const { done, value } = await reader.read();
    if (done) {
      streamEnded = true;
      break;
    }
    if (value) await writeChunk(value);
  }
  reader.releaseLock();
  if (!res.destroyed) res.end();
  return true;
}

function hasAssistantContent(contentType, text) {
  if (contentType.includes('text/event-stream')) {
    return String(text || '').split(/\r?\n\r?\n/).some(frame => {
      const data = frame.split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .join('\n');
      if (!data || data === '[DONE]') return false;
      try {
        const event = JSON.parse(data);
        const content = event.choices?.[0]?.delta?.content
          ?? event.choices?.[0]?.message?.content;
        return typeof content === 'string' && Boolean(content.trim());
      } catch {
        return false;
      }
    });
  }

  try {
    const data = JSON.parse(String(text || ''));
    const content = data.choices?.[0]?.message?.content ?? data.text ?? data.reply;
    return typeof content === 'string' && Boolean(content.trim());
  } catch {
    return false;
  }
}

async function tryNvidiaChatFallback(body, res) {
  if (!process.env.NVIDIA_API_KEY || res.destroyed) return false;
  const controller = new AbortController();
  const abortOnDisconnect = () => controller.abort();
  let upstreamRequest;
  res.once('close', abortOnDisconnect);
  try {
    upstreamRequest = await requestNvidiaChat(body, { signal: controller.signal });
    if (!upstreamRequest.response.ok) {
      const errorText = await upstreamRequest.response.text();
      console.warn(
        `NVIDIA chat fallback returned HTTP ${upstreamRequest.response.status}: ${errorText.slice(0, 200)}`
      );
      return false;
    }
    if (await pipeSseResponse(upstreamRequest.response, res, { requireContent: true })) return true;
    console.warn('NVIDIA chat fallback returned a successful response with no answer content.');
    return false;
  } catch (error) {
    if (res.headersSent && !res.destroyed) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: 'The AI response was interrupted. Please try again.' })}\n\n`);
      res.end();
      return true;
    }
    if (!res.destroyed) console.warn(`NVIDIA chat fallback failed: ${error.message}`);
    return false;
  } finally {
    res.off('close', abortOnDisconnect);
    if (upstreamRequest) {
      clearTimeout(upstreamRequest.timeoutId);
      upstreamRequest.release?.();
    }
  }
}

async function tryGroqVision(body, res) {
  if (!getGroqApiKeys().length || res.destroyed) return false;
  try {
    const response = await fetch(GROQ_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${getCurrentGroqApiKey()}`
      },
      body: JSON.stringify({
        model: process.env.GROQ_VISION_MODEL || 'qwen/qwen3.8-27b',
        messages: body.messages,
        max_tokens: body.max_tokens || 320,
        reasoning_effort: 'none',
        stream: true
      }),
      signal: AbortSignal.timeout(15000)
    });
    if (!response.ok) {
      console.warn(`Groq vision returned HTTP ${response.status}: ${(await response.text()).slice(0, 300)}`);
      return false;
    }
    if (await pipeSseResponse(response, res, { requireContent: true })) return true;
    console.warn('Groq vision returned a successful stream with no answer content.');
    return false;
  } catch (error) {
    console.warn('Groq vision failed:', error.message);
    return res.headersSent;
  }
}

app.post('/api/chat', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!Array.isArray(body.messages) || !body.messages.length) {
    return res.status(400).json({ error: 'A non-empty messages array is required' });
  }

  const imageParts = getVisionImageParts(body.messages);
  const imageValidationError = validateVisionImageParts(imageParts);
  if (imageValidationError) return res.status(400).json({ error: imageValidationError });
  const hasImages = imageParts.length > 0;
  if (!process.env.NVIDIA_API_KEY) {
    if (hasImages && body.allow_groq_vision_fallback === true && await tryGroqVision(body, res)) return;
    return res.status(503).json({ error: 'Chat requires NVIDIA_API_KEY to be configured on the server.' });
  }
  const unavailableUntil = hasImages ? nvidiaVisionUnavailableUntil : nvidiaUnavailableUntil;
  if (Date.now() < unavailableUntil) {
    if (hasImages && body.allow_groq_vision_fallback === true && await tryGroqVision(body, res)) return;
    const retryAfterSeconds = Math.ceil((unavailableUntil - Date.now()) / 1000);
    res.set('Retry-After', String(retryAfterSeconds));
    const error = hasImages
      ? 'NVIDIA screen analysis is temporarily unavailable. Please try again shortly.'
      : 'NVIDIA chat is temporarily unavailable. Please try again shortly.';
    return res.status(503).json({ error });
  }

  let upstreamRequest;
  let clientDisconnected = false;
  const abortOnDisconnect = () => {
    if (!res.writableEnded) {
      clientDisconnected = true;
      upstreamRequest?.controller.abort();
    }
  };
  res.on('close', abortOnDisconnect);
  try {
    let response;
    for (let attempt = 0; ; attempt += 1) {
      upstreamRequest = await requestNvidiaChat(body);
      response = upstreamRequest.response;
      if (response.ok || !hasImages || attempt > 0 || response.status < 500) break;

      console.warn(`NVIDIA screen analysis returned HTTP ${response.status}; retrying once.`);
      await response.text();
      clearTimeout(upstreamRequest.timeoutId);
      upstreamRequest.release?.();
      upstreamRequest = null;
      await new Promise(resolve => setTimeout(resolve, 300));
      if (clientDisconnected) return;
    }

    if (!response.ok) {
      if (response.status === 429 || response.status >= 500) {
        const cooldown = hasImages
          ? response.status === 429 ? NVIDIA_COOLDOWN_MS : NVIDIA_VISION_COOLDOWN_MS
          : NVIDIA_COOLDOWN_MS;
        if (hasImages) nvidiaVisionUnavailableUntil = Date.now() + cooldown;
        else nvidiaUnavailableUntil = Date.now() + cooldown;
      }
      const errorText = await response.text();
      const canUseGroqFallback = hasImages
        && body.allow_groq_vision_fallback === true
        && (response.status === 429 || response.status >= 500);
      if (canUseGroqFallback && await tryGroqVision(body, res)) return;
      const status = canUseGroqFallback ? 503 : response.status;
      return res.status(status).type(response.headers.get('content-type') || 'application/json').send(errorText);
    }

    if (hasImages) nvidiaVisionUnavailableUntil = 0;
    else nvidiaUnavailableUntil = 0;
    if (await pipeSseResponse(response, res, { requireContent: true })) return;
    console.warn('NVIDIA chat returned a successful stream with no answer content.');
    if (hasImages && body.allow_groq_vision_fallback === true && await tryGroqVision(body, res)) return;
    return res.status(502).json({ error: 'The AI provider returned an empty answer. Please try again.' });
  } catch (error) {
    if (clientDisconnected) {
      console.debug('Chat client aborted (normal barge-in).');
      return;
    }
    if (!res.destroyed) {
      if (hasImages) nvidiaVisionUnavailableUntil = Date.now() + NVIDIA_VISION_COOLDOWN_MS;
      else nvidiaUnavailableUntil = Date.now() + NVIDIA_COOLDOWN_MS;
    }
    console.error(hasImages ? 'NVIDIA screen analysis failed:' : 'NVIDIA chat request failed:', error.message);
    if (res.destroyed) return;
    if (res.headersSent) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: 'The NVIDIA chat stream was interrupted. Please try again.' })}\n\n`);
      return res.end();
    }
    if (hasImages && body.allow_groq_vision_fallback === true) {
      if (await tryGroqVision(body, res)) return;
      return res.status(503).json({ error: 'NVIDIA and Groq screen analysis are temporarily unavailable.' });
    }
    return res.status(502).json({ error: 'The NVIDIA chat service is unavailable. Please try again later.' });
  } finally {
    res.off('close', abortOnDisconnect);
    if (upstreamRequest) {
      clearTimeout(upstreamRequest.timeoutId);
      upstreamRequest.release?.();
    }
  }
});

app.post('/api/chat/voice', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!Array.isArray(body.messages) || !body.messages.length) {
    return res.status(400).json({ error: 'A non-empty messages array is required' });
  }

  const voiceBody = {
    messages: preserveVoiceSystemPrompt(body.messages),
    temperature: typeof body.temperature === 'number' ? body.temperature : 0.85,
    max_tokens: Math.min(Math.max(Number(body.max_tokens) || 80, 1), 320),
    stream: true
  };
  const clientController = new AbortController();
  let clientDisconnected = false;
  let upstreamRequest = null;
  const abortOnDisconnect = () => {
    if (!res.writableEnded) {
      clientDisconnected = true;
      clientController.abort();
    }
  };
  res.on('close', abortOnDisconnect);

  try {
    const groqApiKeys = getGroqApiKeys();
    if (groqApiKeys.length) {
      const groqController = new AbortController();
      const abortGroqForClient = () => groqController.abort();
      clientController.signal.addEventListener('abort', abortGroqForClient, { once: true });
      const groqTimeout = setTimeout(() => groqController.abort(), GROQ_VOICE_TIMEOUT_MS);
      try {
        const groqResponse = await fetch(GROQ_URL, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Authorization': `Bearer ${getCurrentGroqApiKey()}`
          },
          body: JSON.stringify({
            ...voiceBody,
            model: getGroqModelCandidates(process.env.GROQ_MODEL)[0]
          }),
          signal: groqController.signal
        });
        if (groqResponse.ok) {
          if (await pipeSseResponse(groqResponse, res, { requireContent: true })) return;
          console.warn('Groq voice returned a successful stream with no answer; trying NVIDIA.');
        } else {
          const errorText = await groqResponse.text();
          console.warn(`Groq voice returned ${groqResponse.status}: ${errorText.slice(0, 200)}`);
        }
      } catch (error) {
        if (clientDisconnected || res.destroyed) return;
        if (res.headersSent) {
          res.write(`event: error\ndata: ${JSON.stringify({ error: 'Voice chat interrupted. Please try again.' })}\n\n`);
          return res.end();
        }
        console.warn(`Groq voice path failed; trying NVIDIA: ${error.message}`);
      } finally {
        clearTimeout(groqTimeout);
        clientController.signal.removeEventListener('abort', abortGroqForClient);
      }
    }

    if (!process.env.NVIDIA_API_KEY) {
      return res.status(503).json({ error: 'Voice chat requires NVIDIA_API_KEY or GROQ_API_KEY.' });
    }
    if (Date.now() < nvidiaUnavailableUntil) {
      const retryAfterSeconds = Math.ceil((nvidiaUnavailableUntil - Date.now()) / 1000);
      res.set('Retry-After', String(retryAfterSeconds));
      return res.status(503).json({ error: 'NVIDIA chat is temporarily unavailable. Please try again shortly.' });
    }

    upstreamRequest = await requestNvidiaChat({
      ...voiceBody,
      top_p: typeof body.top_p === 'number' ? body.top_p : 0.95,
      seed: Number.isInteger(body.seed) ? body.seed : 42,
      chat_template_kwargs: { enable_thinking: false }
    }, {
      timeoutMs: NVIDIA_VOICE_TIMEOUT_MS,
      signal: clientController.signal
    });
    if (!upstreamRequest.response.ok) {
      if (upstreamRequest.response.status === 429 || upstreamRequest.response.status >= 500) {
        nvidiaUnavailableUntil = Date.now() + NVIDIA_COOLDOWN_MS;
      }
      const errorText = await upstreamRequest.response.text();
      return res.status(upstreamRequest.response.status)
        .type(upstreamRequest.response.headers.get('content-type') || 'application/json')
        .send(errorText);
    }
    nvidiaUnavailableUntil = 0;
    if (await pipeSseResponse(upstreamRequest.response, res, { requireContent: true })) return;
    return res.status(502).json({ error: 'The voice AI provider returned an empty answer. Please try again.' });
  } catch (error) {
    if (clientDisconnected || res.destroyed || error.name === 'AbortError') return;
    console.error('Voice chat request failed:', error.message);
    if (res.headersSent) {
      res.write(`event: error\ndata: ${JSON.stringify({ error: 'Voice chat interrupted. Please try again.' })}\n\n`);
      return res.end();
    }
    return res.status(502).json({ error: 'Voice chat service unavailable. Please try again.' });
  } finally {
    res.off('close', abortOnDisconnect);
    if (upstreamRequest) {
      clearTimeout(upstreamRequest.timeoutId);
      upstreamRequest.release?.();
    }
  }
});

const UNSUPPORTED_GROQ_MODELS = new Set([
  'llama-3.3-70b-versatile',
  'llama-3.1-8b-instant',
  'llama-3.1-70b-versatile',
  'mixtral-8x7b-32768',
  'llama-3.3-70b-specdec',
  'meta-llama/llama-3.3-70b-versatile',
  'meta-llama/llama-4-scout-17b-16e-instruct',
  'meta-llama/llama-4-maverick-17b-128e-instruct',
  'deepseek-r1-distill-llama-70b'
]);

function getGroqModelCandidates(requestedModel) {
  const normalized = String(requestedModel || '').trim();
  const placeholderValues = ['replace_with_supported_model', 'REPLACE_WITH_SUPPORTED_MODEL'];
  const candidates = [];

  if (normalized && !placeholderValues.includes(normalized)) {
    candidates.push(normalized);
  }

  if (!candidates.length || UNSUPPORTED_GROQ_MODELS.has(normalized)) {
    candidates.push(DEFAULT_GROQ_MODEL);
  } else if (normalized !== DEFAULT_GROQ_MODEL) {
    candidates.push(DEFAULT_GROQ_MODEL);
  }

  return [...new Set(candidates)];
}

async function researchBookOnline(title, author) {
  if (!title || !author) return null;
  const titleNeedle = title.toLowerCase();
  const authorNeedle = author.toLowerCase();
  const authorTokens = authorNeedle.split(/[^a-z0-9]+/i).filter(token => token.length > 2);
  const authorMatches = candidate => {
    const normalizedCandidate = String(candidate || '').toLowerCase();
    return normalizedCandidate.includes(authorNeedle)
      || authorNeedle.includes(normalizedCandidate)
      || (authorTokens.length > 0 && authorTokens.every(token => normalizedCandidate.includes(token)));
  };

  try {
    const googleQuery = encodeURIComponent(`intitle:${title} inauthor:${author}`);
    const googleResponse = await fetch(`https://www.googleapis.com/books/v1/volumes?q=${googleQuery}&maxResults=10`, {
      headers: { 'User-Agent': 'BookReader/1.0 (book metadata research)' }
    });
    if (googleResponse.ok) {
      const googleResult = await googleResponse.json();
      const googleMatch = (googleResult.items || []).map(item => item.volumeInfo || {}).find(info =>
        String(info.title || '').toLowerCase().includes(titleNeedle)
        && (info.authors || []).some(authorMatches)
      );
      if (googleMatch) {
        return {
          source: 'Google Books',
          title: googleMatch.title,
          authors: googleMatch.authors?.slice(0, 3) || [],
          published_date: googleMatch.publishedDate || null,
          description: String(googleMatch.description || '').slice(0, 1200),
          categories: googleMatch.categories?.slice(0, 8) || [],
          url: googleMatch.infoLink || 'https://books.google.com/'
        };
      }
    }

    const query = new URLSearchParams({ title, author }).toString();
    const response = await fetch(`https://openlibrary.org/search.json?${query}&limit=5`, {
      headers: { 'User-Agent': 'BookReader/1.0 (book metadata research)' }
    });
    if (!response.ok) return null;
    const result = await response.json();
    const match = (result.docs || []).find(doc =>
      String(doc.title || '').toLowerCase().includes(titleNeedle)
      && (doc.author_name || []).some(authorMatches)
    );
    if (!match) return null;
    return {
      source: 'Open Library',
      title: match.title,
      authors: match.author_name?.slice(0, 3) || [],
      first_publish_year: match.first_publish_year || null,
      subjects: match.subject?.slice(0, 8) || [],
      description: Array.isArray(match.first_sentence) ? String(match.first_sentence[0] || '') : String(match.first_sentence || ''),
      edition_count: match.edition_count || null,
      url: match.key ? `https://openlibrary.org${match.key}` : 'https://openlibrary.org/'
    };
  } catch (error) {
    console.warn('Online book research unavailable:', error.message);
    return null;
  }
}

app.get('/api/book-research', async (req, res) => {
  const title = String(req.query.title || '').trim();
  const author = String(req.query.author || '').trim();
  if (!title || !author) {
    return res.status(400).json({ error: 'title and author are required' });
  }

  const research = await researchBookOnline(title, author);
  res.json({
    query: { title, author },
    google_url: `https://www.google.com/search?q=${encodeURIComponent(`"${title}" "${author}"`)}`,
    research
  });
});

app.post('/api/groq', async (req, res) => {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  if (!Array.isArray(body.messages) || !body.messages.length) {
    return res.status(400).json({ error: 'A non-empty messages array is required' });
  }

  const imageParts = getVisionImageParts(body.messages);
  const imageValidationError = validateVisionImageParts(imageParts);
  if (imageValidationError) return res.status(400).json({ error: imageValidationError });

  const hasImages = imageParts.length > 0;
  const estimatedTokens = Buffer.byteLength(JSON.stringify(body.messages), 'utf8') / 4;
  const useNvidia = hasImages || body.taskType === 'deep_analysis' || estimatedTokens > 6000;
  if (hasImages && !process.env.NVIDIA_API_KEY) {
    return res.status(503).json({ error: 'Image questions require NVIDIA_API_KEY to be configured on the server.' });
  }
  let nvidiaAttempted = false;
  if (useNvidia && process.env.NVIDIA_API_KEY) {
    let upstreamRequest;
    nvidiaAttempted = true;
    try {
      upstreamRequest = await requestNvidiaChat(body);
      const { response } = upstreamRequest;
      if (!response.ok) {
        const errorText = await response.text();
        console.warn(`NVIDIA request returned HTTP ${response.status}; trying Groq fallback.`);
        if (hasImages) {
          if (body.allow_groq_vision_fallback === true && await tryGroqVision(body, res)) return;
          return res.status(response.status)
            .type(response.headers.get('content-type') || 'application/json')
            .send(errorText);
        }
      } else if (await pipeSseResponse(response, res, { requireContent: true })) {
        return;
      } else {
        console.warn('NVIDIA returned a successful response with no answer content; trying Groq fallback.');
        if (hasImages) {
          if (body.allow_groq_vision_fallback === true && await tryGroqVision(body, res)) return;
          return res.status(502).json({ error: 'The NVIDIA vision service returned an empty answer.' });
        }
      }
    } catch (error) {
      console.warn(`NVIDIA text request failed; trying Groq fallback: ${error.message}`);
      if (hasImages) {
        if (res.headersSent) return;
        return res.status(502).json({ error: 'The image analysis service is unavailable. Please try again later.' });
      }
      if (res.headersSent) {
        if (!res.destroyed) {
          res.write(`event: error\ndata: ${JSON.stringify({ error: 'The AI response was interrupted. Please try again.' })}\n\n`);
          res.end();
        }
        return;
      }
    } finally {
      if (upstreamRequest) {
        clearTimeout(upstreamRequest.timeoutId);
        upstreamRequest.release?.();
      }
    }
  }

  const apiKeys = getGroqApiKeys();
  if (!apiKeys.length) {
    if (!nvidiaAttempted && await tryNvidiaChatFallback(body, res)) return;
    const status = nvidiaAttempted || process.env.NVIDIA_API_KEY ? 503 : 500;
    const error = status === 503
      ? 'The configured AI provider is unavailable and no Groq fallback key is configured.'
      : 'No GROQ_API_KEY configured on server';
    return res.status(status).json({ error });
  }

  const groqBody = { ...body };
  delete groqBody.taskType;
  const modelCandidates = getGroqModelCandidates(groqBody.model);
  let lastError = null;
  let lastStatus = null;
  let lastResponseBody = '';
  let lastContentType = 'application/json';
  let lastRetryAfter = '';
  const maxRetries = Math.min(3, modelCandidates.length);
  const timeoutMs = 20000;
  let apiKeyAttempts = 0;
  const maxApiKeyAttempts = apiKeys.length;
  let groqExhausted = false;

  while (apiKeyAttempts < maxApiKeyAttempts && !groqExhausted) {
    apiKeyAttempts++;
    const currentApiKey = getCurrentGroqApiKey();
    const modelCandidatesCopy = [...modelCandidates];

    console.log(`🔑 Using Groq API key index: ${currentApiKeyIndex} (attempt ${apiKeyAttempts}/${maxApiKeyAttempts})`);

    for (let attempt = 1; attempt <= maxRetries; attempt++) {
      const currentModel = modelCandidatesCopy.shift();
      if (!currentModel) break;

      const payload = { ...groqBody, model: currentModel };
      if (/^openai\/gpt-oss-(20b|120b)$/i.test(currentModel)) {
        payload.reasoning_effort ??= 'low';
        if (payload.reasoning_format === undefined && payload.include_reasoning === undefined) {
          payload.reasoning_format = 'hidden';
        }
        if (payload.max_completion_tokens === undefined && payload.max_tokens !== undefined) {
          payload.max_completion_tokens = payload.max_tokens;
          delete payload.max_tokens;
        }
      }

      try {
        console.log(`📤 Proxying to Groq (attempt ${attempt}/${maxRetries}): model=${currentModel}, messages=${payload.messages?.length || 0}`);

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
        let resp;
        let text;
        try {
          resp = await fetch(GROQ_URL, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${currentApiKey}`
            },
            body: JSON.stringify(payload),
            signal: controller.signal
          });
          text = await resp.text();
        } finally {
          clearTimeout(timeoutId);
        }
        console.log(`📥 Groq response: ${resp.status}`);

        const contentType = resp.headers.get('content-type') || 'application/json';

        if (!resp.ok) {
          lastStatus = resp.status;
          lastResponseBody = text;
          lastContentType = contentType;
          lastRetryAfter = resp.headers.get('retry-after') || '';
          const errorText = text.substring(0, 200);
          console.error(`❌ Groq error (${resp.status}):`, errorText);

          if (resp.status === 429 && apiKeyAttempts < maxApiKeyAttempts) {
            console.warn(`⚠️ Rate limited (429). Rotating to backup API key...`);
            rotateGroqApiKey();
            break;
          }

          if ((resp.status === 400 || resp.status === 404) && modelCandidatesCopy.length > 0) {
            console.warn(`🔁 Retrying with Groq fallback model: ${modelCandidatesCopy[0]}`);
            continue;
          }
          if (resp.status === 429 || resp.status >= 500) {
            groqExhausted = true;
            break;
          }
          return res.status(resp.status).type(contentType).send(text);
        }

        if (!hasAssistantContent(contentType, text)) {
          lastStatus = 502;
          lastContentType = 'application/json';
          lastResponseBody = JSON.stringify({ error: 'Groq returned an empty answer.' });
          console.warn(`Groq model ${currentModel} returned a successful response with no answer content.`);
          if (modelCandidatesCopy.length > 0) continue;
          groqExhausted = true;
          break;
        }

        res.status(resp.status).type(contentType).send(text);
        return;

      } catch (err) {
        lastError = err;
        lastStatus = 502;
        lastResponseBody = '';
        lastContentType = 'application/json';
        console.error(`⚠️ Attempt ${attempt} failed:`, err.message);

        if (attempt < maxRetries && modelCandidatesCopy.length > 0) {
          const delay = attempt * 1000;
          console.log(`⏳ Waiting ${delay}ms before retry...`);
          await new Promise(resolve => setTimeout(resolve, delay));
        }
      }
    }
  }

  if (!nvidiaAttempted && await tryNvidiaChatFallback(body, res)) return;
  if (res.destroyed || res.headersSent) return;

  console.error('💥 Groq proxy failed after all retries and API key rotations');
  if (lastStatus === 429) {
    if (lastRetryAfter) res.set('Retry-After', lastRetryAfter);
    return res.status(429).json({
      error: 'The AI service is rate limited. Please try again shortly.',
      details: lastError?.message || 'All configured Groq API keys are currently rate limited.'
    });
  }
  if (lastResponseBody) {
    return res.status(lastStatus || 502).type(lastContentType).send(lastResponseBody);
  }
  return res.status(lastStatus || 502).json({
    error: lastStatus === 502 && !lastError
      ? 'The AI providers returned no answer. Please try again.'
      : 'Unable to reach the AI service.',
    details: lastError?.message || 'All configured providers failed or returned an empty answer.'
  });
});

// ElevenLabs is the default TTS provider; local Piper is the fallback unless Piper is explicitly preferred.
const LOCAL_TTS_URL = process.env.LOCAL_TTS_URL
  || ((process.env.PIPER_HOSTPORT || (process.env.PIPER_HOST
    ? `${process.env.PIPER_HOST}:${process.env.PIPER_PORT || '10000'}`
    : ''))
    ? `http://${process.env.PIPER_HOSTPORT || `${process.env.PIPER_HOST}:${process.env.PIPER_PORT || '10000'}`}/api/tts`
    : '');
const DEFAULT_LOCAL_SAMPLE_PATH = process.env.LOCAL_TTS_VOICE_SAMPLE || '';

async function tryLocalTtsFallback({ text, language = 'en-US' }) {
  const localUrl = LOCAL_TTS_URL || 'http://localhost:8000/api/tts';
  if (!localUrl) return null;

  try {
    const sampleVoicePath = process.env.LOCAL_TTS_VOICE_SAMPLE || DEFAULT_LOCAL_SAMPLE_PATH;
    const response = await fetch(localUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        text,
        language,
        voice_sample: sampleVoicePath,
        use_sample_voice: fs.existsSync(sampleVoicePath)
      })
    });

    if (!response.ok) {
      const textBody = await response.text();
      throw new Error(`Local TTS fallback failed: ${response.status} ${textBody.slice(0, 150)}`);
    }

    const contentType = response.headers.get('content-type') || 'audio/wav';
    if (contentType.includes('application/json')) {
      const data = await response.json();
      if (data?.audio && typeof data.audio === 'string') {
        const match = data.audio.match(/^data:(audio\/[a-z0-9.+-]+);base64,(.*)$/i);
        if (!match) throw new Error('Local TTS response did not include a valid audio/data URL');
        return {
          contentType: match[1] || 'audio/wav',
          audioBuffer: Buffer.from(match[2], 'base64')
        };
      }
      throw new Error('Local TTS returned JSON but no audio payload');
    }

    return {
      contentType,
      audioBuffer: Buffer.from(await response.arrayBuffer())
    };
  } catch (err) {
    console.warn('⚠️ Local TTS fallback unavailable:', err.message);
    return null;
  }
}

app.post('/api/tts', async (req, res) => {
  const apiKey = process.env.ELEVENLABS_API;
  const {
    text,
    voice_id,
    language = 'en-US',
    provider
  } = req.body;
  const requestedProvider = String(provider || '').toLowerCase();
  const ttsProvider = requestedProvider === 'elevenlabs'
    ? 'elevenlabs'
    : String(process.env.TTS_PROVIDER || 'elevenlabs').toLowerCase();
  const isElevenLabsPaused = !apiKey || String(apiKey).trim() === '' || String(apiKey).toLowerCase() === 'paused';
  if (!text) return res.status(400).json({ error: 'text is required' });

  if (provider === 'piper') {
    const localAudio = await tryLocalTtsFallback({ text, language });
    if (!localAudio) return res.status(503).json({ error: 'Piper TTS is unavailable' });
    res.setHeader('Content-Type', localAudio.contentType || 'audio/wav');
    res.send(localAudio.audioBuffer);
    return;
  }

  if (ttsProvider === 'piper' || ttsProvider === 'local') {
    const localAudio = await tryLocalTtsFallback({ text, language });
    if (localAudio) {
      res.setHeader('Content-Type', localAudio.contentType || 'audio/wav');
      res.send(localAudio.audioBuffer);
      return;
    }
    console.warn(`Piper unavailable for ${language}; trying ElevenLabs fallback.`);
  }

  if (isElevenLabsPaused) {
    console.warn('⚠️ ELEVENLABS_API paused/blank; using local TTS fallback.');
    const fallbackAudio = await tryLocalTtsFallback({ text, language });
    if (fallbackAudio) {
      res.setHeader('Content-Type', fallbackAudio.contentType || 'audio/wav');
      res.send(fallbackAudio.audioBuffer);
      return;
    }
    return res.status(503).json({ error: 'ElevenLabs is paused and local TTS fallback unavailable' });
  } else {
    const selectedVoiceId = voice_id || process.env.ELEVENLABS_VOICE_ID || 'EXAVITQu4vr4xnSDxMaL';
    const request = createElevenLabsTtsRequest({
      text,
      voiceId: selectedVoiceId,
      modelId: process.env.ELEVENLABS_MODEL_ID || 'eleven_multilingual_v2'
    });

    let lastError = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        console.log(`🔊 TTS (${selectedVoiceId}) attempt ${attempt}/2: "${text.slice(0, 50)}..."`);
        
        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 30000);
        
        const response = await fetch(request.url, {
          method: 'POST',
          headers: {
            'xi-api-key': apiKey,
            'Content-Type': 'application/json'
          },
          body: JSON.stringify(request.body),
          signal: controller.signal
        });

        clearTimeout(timeoutId);
        
        if (!response.ok) {
          const errorText = await response.text();
          if (response.status === 401 && errorText.includes('quota_exceeded')) {
            throw new Error('ElevenLabs quota exceeded; using local TTS fallback');
          }
          throw new Error(`HTTP ${response.status}: ${errorText.slice(0, 100)}`);
        }

        res.setHeader('Content-Type', 'audio/mpeg');
        res.setHeader('Transfer-Encoding', 'chunked');
        Readable.fromWeb(response.body).pipe(res);
        return;
      } catch (err) {
        lastError = err;
        console.error(`⚠️ TTS attempt ${attempt} failed:`, err.message);

        if (attempt < 2) {
          await new Promise(resolve => setTimeout(resolve, 1000));
        }
      }
    }

    console.warn('⚠️ ElevenLabs failed; trying local TTS fallback...');
    const fallbackAudio = await tryLocalTtsFallback({ text, language });
    if (fallbackAudio) {
      res.setHeader('Content-Type', fallbackAudio.contentType || 'audio/wav');
      res.send(fallbackAudio.audioBuffer);
      return;
    }

    console.error('💥 TTS failed:', lastError?.message);
    return res.status(502).json({ error: 'Text-to-speech failed', details: lastError?.message || 'ElevenLabs and local fallback unavailable' });
  }

  const fallbackAudio = await tryLocalTtsFallback({ text, language });
  if (fallbackAudio) {
    res.setHeader('Content-Type', fallbackAudio.contentType || 'audio/wav');
    res.send(fallbackAudio.audioBuffer);
    return;
  }

  res.status(500).json({ error: 'ELEVENLABS_API not set and local TTS fallback unavailable' });
});

app.get('/api/tts/accent', handleAccentTts);
app.post('/api/tts/accent', handleAccentTts);

// Translation endpoint
app.use('/api/files', express.static(localBooksDir));

const PORT = process.env.PORT || 3000;

app.get('/indx.html', (req, res) => {
  res.set('Cache-Control', 'no-store');
  const query = req.originalUrl.includes('?')
    ? req.originalUrl.slice(req.originalUrl.indexOf('?'))
    : '';
  const target = req.query.embeddedReader === '1'
    ? `/book-reader.html${query}`
    : `/practice.html${req.query.library === '1' ? '?library=1' : ''}`;
  res.redirect(302, target);
});

app.get('/favicon.ico', (_req, res) => {
  res.setHeader('Content-Type', 'image/svg+xml');
  res.setHeader('Cache-Control', 'public, max-age=86400');
  res.send(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">
  <rect width="64" height="64" rx="12" fill="#244b42"/>
  <path d="M18 15h19c7 0 12 5 12 12v22H30c-7 0-12-5-12-12V15z" fill="#fff"/>
  <path d="M24 15v34M31 24h11M31 31h11" fill="none" stroke="#244b42" stroke-width="3"/>
</svg>`);
});

// Serve static frontend files from project root
app.use(express.static(path.join(__dirname)));

// Route the old reader URL into the unified learning app. The standalone reader
// remains available at /book-reader.html when a learner opens a selected book.
app.get('/reader', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.redirect(302, '/');
});

app.get('/', (req, res) => {
  res.set('Cache-Control', 'no-store');
  res.sendFile(path.join(__dirname, 'practice.html'));
});

// Simple health check
app.get('/api/health', (req, res) => {
  res.json({ status: 'ok' });
});

// ===== LOCAL BOOKS LIST =====
function getLocalBooks() {
  try {
    return fs.readdirSync(localBooksDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.pdf$/i.test(entry.name))
      .map((entry) => ({
        title: entry.name.replace(/^\d+-/, '').replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ') || 'Untitled',
        author: 'Local library',
        resource_type: 'local',
        format: 'pdf',
        url: `/api/files/${encodeURIComponent(entry.name)}`
      }));
  } catch (err) {
    console.warn('Could not read local book library:', err.message);
    return [];
  }
}

function decodeXmlText(value) {
  return String(value || '')
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)));
}

let standardEbooksCatalogCache = { expiresAt: 0, books: [], loading: false };
let gutenbergCatalogCache = { expiresAt: 0, books: [] };
let standardEbooksCatalogLoad = null;
let gutenbergCatalogLoad = null;

async function fetchPublicCatalog(url, options = {}, attempts = 3, timeoutMs = 20000) {
  let lastError;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      const response = await fetch(url, {
        ...options,
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (response.ok || (response.status < 500 && response.status !== 429)) return response;
      lastError = new Error(`Catalog returned ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    if (attempt < attempts) await new Promise(resolve => setTimeout(resolve, attempt * 1000));
  }
  throw lastError || new Error('Catalog request failed');
}

function getBookCategories(title, tags = [], source = '') {
  const text = `${title} ${tags.join(' ')}`.toLowerCase();
  const categories = [];
  const rules = [
    ['Biography', /biograph|memoir|life of/],
    ['Autobiography', /autobiograph|my life|confession/],
    ['Romance', /romance|love story|courtship/],
    ['Mystery', /detective|mystery|crime fiction|whodunit/],
    ['Fantasy', /fantasy|fairy|magic|wizard|mytholog/],
    ['Science Fiction', /science fiction|sci-fi|space opera|dystopia/],
    ['Adventure', /adventure|exploration|voyage|western/],
    ['History', /history|historical|ancient|war and conflict/],
    ['Philosophy', /philosoph|ethic|metaphysic/],
    ['Psychology', /psycholog|psychiatr|mind and behavior/],
    ['Self-Help', /self-help|personal development|success|improvement/],
    ['Business', /business|commerce|management|leadership|finance/],
    ['Religion & Spirituality', /religion|spiritual|bible|christian|theology/],
    ['Poetry', /poetry|poems|verse/],
    ['Drama', /drama|plays|theater|theatre/],
    ['Essays', /essay|criticism/],
    ['Short Stories', /short stor|tales|antholog/],
    ['Children', /children|juvenile|nursery|young readers/],
    ['Education', /education|school|teaching|textbook/],
    ['Science', /science|biology|chemistry|physics|mathematics|nature/],
    ['Technology', /technology|engineering|computer/],
    ['Travel', /travel|tour|guidebook/],
    ['Health & Wellness', /health|medicine|wellness|diet/],
    ['Politics', /politic|government|democracy/],
    ['Sociology', /sociolog|society|social conditions/],
    ['Art & Culture', /art|music|culture|architecture/],
    ['Thriller', /thriller|suspense|horror/],
    ['Fiction', /fiction|novel|literature/]
  ];
  rules.forEach(([category, pattern]) => {
    if (pattern.test(text)) categories.push(category);
  });
  const nonfictionCategories = ['Biography', 'Autobiography', 'History', 'Philosophy', 'Psychology', 'Self-Help', 'Business', 'Religion & Spirituality', 'Essays', 'Education', 'Science', 'Technology', 'Travel', 'Health & Wellness', 'Politics', 'Sociology', 'Art & Culture'];
  if (categories.some(category => nonfictionCategories.includes(category)) && !categories.includes('Fiction')) {
    categories.push('Non-Fiction');
  }
  if (!categories.length && source === 'Standard Ebooks') categories.push('Classics');
  return categories.length ? categories : ['Other'];
}

async function getStandardEbooksBooks() {
  if (standardEbooksCatalogCache.loading || standardEbooksCatalogCache.expiresAt > Date.now()) {
    return standardEbooksCatalogCache.books;
  }
  if (!standardEbooksCatalogLoad) {
    standardEbooksCatalogLoad = loadStandardEbooksBooks().finally(() => {
      standardEbooksCatalogLoad = null;
    });
  }
  return standardEbooksCatalogLoad;
}

function parseStandardEbooksBooks(pages) {
  const books = pages.flatMap(page => [...page.matchAll(/<li[^>]+typeof="schema:Book"[\s\S]*?<\/li>/g)].map(match => {
    const card = match[0];
    const pathName = card.match(/about="(\/ebooks\/[^"]+)"/)?.[1] || '';
    const title = decodeXmlText(card.match(/property="schema:name">([\s\S]*?)<\/span>/)?.[1]).replace(/<[^>]+>/g, '').trim();
    const author = decodeXmlText(card.match(/property="schema:author"[\s\S]*?property="schema:name">([\s\S]*?)<\/span>/)?.[1]).replace(/<[^>]+>/g, '').trim();
    if (!pathName || !title) return null;
    const textUrl = `https://standardebooks.org${pathName}/text/single-page`;
    return {
      title,
      author: author || 'Standard Ebooks',
      source: 'Standard Ebooks',
      format: 'xhtml',
      categories: getBookCategories(title, [], 'Standard Ebooks'),
      source_url: `https://standardebooks.org${pathName}`,
      cover_url: `https://standardebooks.org${pathName}/downloads/cover-thumbnail.jpg`,
      url: `/api/standardebooks-file?url=${encodeURIComponent(textUrl)}`
    };
  }).filter(Boolean));

  return [...new Map(books.map(book => [book.source_url, book])).values()];
}

async function loadRemainingStandardEbooksBooks(firstPage, lastPage) {
  const pages = [firstPage];
  for (let pageNumber = 2; pageNumber <= lastPage; pageNumber += 8) {
    const responses = await Promise.all(Array.from({ length: Math.min(8, lastPage - pageNumber + 1) }, (_, index) =>
      fetchPublicCatalog(`https://standardebooks.org/ebooks?per-page=48&page=${pageNumber + index}`, {
        headers: { 'User-Agent': 'BookReader/1.0 (public catalog)' }
      }, 1, 8000).catch(error => {
        console.warn(`⚠️ Standard Ebooks page ${pageNumber + index} unavailable:`, error.message);
        return null;
      })
    ));
    for (const response of responses) {
      if (response?.ok) pages.push(await response.text());
    }
  }

  const uniqueBooks = parseStandardEbooksBooks(pages);
  standardEbooksCatalogCache = { expiresAt: Date.now() + 15 * 60 * 1000, books: uniqueBooks, loading: false };
  console.log(`📚 Loaded ${uniqueBooks.length} books from Standard Ebooks`);
}

async function loadStandardEbooksBooks() {
  const firstPageResponse = await fetchPublicCatalog('https://standardebooks.org/ebooks?per-page=48&page=1', {
    headers: { 'User-Agent': 'BookReader/1.0 (public catalog)' }
  }, 2, 8000);
  if (!firstPageResponse.ok) throw new Error(`Standard Ebooks returned ${firstPageResponse.status}`);
  const firstPage = await firstPageResponse.text();
  const pageNumbers = [...firstPage.matchAll(/\/ebooks\?[^"']*page=(\d+)/g)].map(match => Number(match[1]));
  const lastPage = Math.min(32, Math.max(1, ...pageNumbers));
  const firstPageBooks = parseStandardEbooksBooks([firstPage]);

  if (lastPage > 1) {
    standardEbooksCatalogCache = { expiresAt: 0, books: firstPageBooks, loading: true };
    void loadRemainingStandardEbooksBooks(firstPage, lastPage).catch(error => {
      standardEbooksCatalogCache = {
        expiresAt: Date.now() + 60 * 1000,
        books: firstPageBooks,
        loading: false
      };
      console.warn('⚠️ Standard Ebooks background catalog load incomplete:', error.message);
    });
    return firstPageBooks;
  }

  standardEbooksCatalogCache = { expiresAt: Date.now() + 15 * 60 * 1000, books: firstPageBooks, loading: false };
  console.log(`📚 Loaded ${firstPageBooks.length} books from Standard Ebooks`);
  return firstPageBooks;
}

async function getGutenbergBooks() {
  if (gutenbergCatalogCache.expiresAt > Date.now()) return gutenbergCatalogCache.books;
  if (!gutenbergCatalogLoad) {
    gutenbergCatalogLoad = loadGutenbergBooks().finally(() => {
      gutenbergCatalogLoad = null;
    });
  }
  return gutenbergCatalogLoad;
}

async function loadGutenbergBooks() {
  const responses = await Promise.all([1, 2, 3].map(page =>
    fetchPublicCatalog(`https://gutendex.com/books/?page=${page}`, {
      headers: { 'User-Agent': 'BookReader/1.0 (public catalog)' }
    }, 1, 8000).catch(error => {
      console.warn(`⚠️ Project Gutenberg page ${page} unavailable:`, error.message);
      return null;
    })
  ));
  if (!responses.some(response => response?.ok)) {
    throw new Error('Project Gutenberg catalog is unavailable');
  }
  const books = [];
  for (const response of responses) {
    if (!response?.ok) continue;
    const data = await response.json();
    for (const book of data.results || []) {
      const textUrl = book.formats?.['text/plain; charset=utf-8'] || book.formats?.['text/plain'];
      if (!textUrl || !book.id || !book.title) continue;
      books.push({
        title: book.title,
        author: book.authors?.[0]?.name || 'Project Gutenberg',
        summary: book.summaries?.[0] || '',
        source: 'Project Gutenberg',
        format: 'text',
        categories: getBookCategories(book.title, [...(book.bookshelves || []), ...(book.subjects || [])], 'Project Gutenberg'),
        source_url: `https://www.gutenberg.org/ebooks/${book.id}`,
        cover_url: book.formats?.['image/jpeg'] || `https://www.gutenberg.org/cache/epub/${book.id}/pg${book.id}.cover.medium.jpg`,
        url: `/api/gutenberg-file?url=${encodeURIComponent(textUrl)}`
      });
    }
  }

  gutenbergCatalogCache = {
    expiresAt: Date.now() + 15 * 60 * 1000,
    books: [...new Map(books.map(book => [book.source_url, book])).values()]
  };
  console.log(`📚 Loaded ${gutenbergCatalogCache.books.length} books from Project Gutenberg`);
  return gutenbergCatalogCache.books;
}

async function getExternalBooks() {
  const gutenbergPromise = getGutenbergBooks().catch(error => {
    console.warn('⚠️ Project Gutenberg unavailable:', error.message);
    return [];
  });
  const standardEbooks = await getStandardEbooksBooks().catch(error => {
    console.warn('⚠️ Standard Ebooks unavailable:', error.message);
    return [];
  });
  const gutenberg = gutenbergCatalogCache.expiresAt > Date.now()
    ? gutenbergCatalogCache.books
    : [];
  void gutenbergPromise;
  return {
    books: [...standardEbooks, ...gutenberg],
    loading: standardEbooksCatalogCache.loading
      || standardEbooksCatalogCache.expiresAt <= Date.now()
      || gutenbergCatalogCache.expiresAt <= Date.now()
  };
}

app.get('/api/cloudinary-books', async (req, res) => {
  if (req.query.includeCatalog === 'false') {
    return res.json({ books: getLocalBooks(), loading: false });
  }
  const external = await getExternalBooks();
  res.json({ ...external, books: [...external.books, ...getLocalBooks()] });
});

app.get('/api/public-books', async (_req, res) => {
  const external = await getExternalBooks();
  res.json({ books: external.books });
});

app.get('/api/book-cover', async (req, res) => {
  const rawUrl = typeof req.query.url === 'string' ? req.query.url : '';
  let coverUrl;
  try {
    coverUrl = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: 'A valid cover URL is required.' });
  }

  if (coverUrl.protocol !== 'https:' || ![
    'standardebooks.org',
    'www.gutenberg.org',
    'gutendex.com'
  ].includes(coverUrl.hostname)) {
    return res.status(400).json({ error: 'Cover host is not allowed.' });
  }

  try {
    const response = await fetchPublicCatalog(coverUrl, {
      headers: {
        'User-Agent': 'BookReader/1.0 (book cover)',
        'Cache-Control': 'no-cache'
      }
    }, 3, 8000);
    if (!response.ok) return res.status(404).json({ error: 'Cover not found.' });
    const contentType = response.headers.get('content-type') || '';
    if (!contentType.startsWith('image/')) return res.status(404).json({ error: 'Cover not available.' });
    res.set('Cache-Control', 'public, max-age=86400, stale-while-revalidate=604800');
    res.set('Content-Type', contentType);
    res.end(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    console.warn('Cover proxy failed:', error.message);
    res.status(502).json({ error: 'Cover could not be loaded.' });
  }
});

async function proxyBookText(req, res, { name, hosts, contentType }) {
  try {
    const targetUrl = new URL(String(req.query.url || ''));
    if (targetUrl.protocol !== 'https:' || !hosts.includes(targetUrl.hostname)) {
      return res.status(400).json({ error: `Only ${name} URLs are allowed` });
    }
    const requestHeaders = {
      'User-Agent': 'BookReader/1.0',
      'Cache-Control': 'no-cache'
    };
    const response = await fetch(targetUrl, { headers: requestHeaders });
    if (!response.ok) return res.status(response.status).json({ error: `${name} returned ${response.status}` });
    res.set('Cache-Control', 'no-store');
    res.type(contentType).send(await response.text());
  } catch (error) {
    res.status(502).json({ error: `Unable to fetch ${name} text`, details: error.message });
  }
}

app.get('/api/standardebooks-file', (req, res) => proxyBookText(req, res, {
  name: 'Standard Ebooks',
  hosts: ['standardebooks.org'],
  contentType: 'application/xhtml+xml'
}));

app.get('/api/gutenberg-file', (req, res) => proxyBookText(req, res, {
  name: 'Project Gutenberg',
  hosts: ['gutenberg.org', 'www.gutenberg.org'],
  contentType: 'text/plain'
}));

app.listen(PORT, () => {
  console.log(`\n🚀 Server listening on http://localhost:${PORT}`);
  console.log(`\n✅ Configuration Check:`);
  console.log(`   - GROQ_API_KEY: ${process.env.GROQ_API_KEY ? '✓ Set' : '✗ Not set'}`);
  console.log(`   - NVIDIA_API_KEY: ${process.env.NVIDIA_API_KEY ? '✓ Set' : '✗ Not set'}`);
  console.log(`   - Cloudinary: DISABLED\n`);
});
