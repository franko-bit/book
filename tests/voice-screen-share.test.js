import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const rulesSource = readFileSync(new URL('../ai-rules/open-book-voice.js', import.meta.url), 'utf8');
const voiceSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const source = `${rulesSource}\n${voiceSource}`;

function createVoiceContext(fetch) {
  const context = {
    AbortController,
    AbortSignal,
    console,
    fetch,
    performance
  };
  runInNewContext(source, context);
  context.consumeChatStream = async response => response;
  return context;
}

test('screen-image voice turns use the vision endpoint and disable model reasoning', async () => {
  const requests = [];
  const context = createVoiceContext(async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return { text: 'I can see the page.' };
  });

  await context.requestVoiceStream([
    {
      role: 'user',
      content: [
        { type: 'text', text: 'Read this page.' },
        { type: 'image_url', image_url: { url: 'data:image/jpeg;base64,AAAA' } }
      ]
    }
  ], { visionImage: true }, 120);

  assert.equal(requests[0].url, '/api/chat');
  assert.equal(requests[0].body.chat_template_kwargs.enable_thinking, false);
  assert.equal(requests[0].body.allow_groq_vision_fallback, true);
  assert.equal(requests[0].body.max_tokens, 120);
});

test('vision HTTP 503 is surfaced as a recoverable image-analysis failure', async () => {
  const context = createVoiceContext(async () => ({ status: 503 }));
  await assert.rejects(
    context.requestVoiceStream([], { visionImage: true }, 120),
    error => error.code === 'VISION_UNAVAILABLE'
  );
});

test('requestVoiceStream refuses reading turns before contacting an AI endpoint', async () => {
  let requests = 0;
  const context = createVoiceContext(async () => {
    requests += 1;
    return {};
  });

  await assert.rejects(
    context.requestVoiceStream([], { readingTurn: true }, 120),
    /Refusing to send a reading turn to the AI API/
  );
  assert.equal(requests, 0);
});

test('screen capture takes a resized still image only from an active shared video track', async () => {
  const drawn = [];
  const canvas = {
    width: 0,
    height: 0,
    getContext() {
      return { drawImage: (...args) => drawn.push(args) };
    },
    toDataURL: () => 'data:image/jpeg;base64,AAAA'
  };
  const context = createVoiceContext(async () => ({}));
  context.document = { createElement: name => name === 'canvas' ? canvas : null };
  context.fakeStream = { getVideoTracks: () => [{ readyState: 'live' }] };
  context.fakeVideo = { readyState: 2, videoWidth: 2560, videoHeight: 1440 };
  runInNewContext('readerScreenStream = fakeStream; readerScreenVideo = fakeVideo;', context);

  const image = await context.captureSharedReaderScreen();

  assert.equal(image, 'data:image/jpeg;base64,AAAA');
  assert.equal(canvas.width, 1280);
  assert.equal(canvas.height, 720);
  assert.equal(drawn.length, 1);
});

test('a shared-screen capture failure does not discard the spoken book question', async () => {
  const context = createVoiceContext(async () => ({}));
  const requests = [];
  const statuses = [];
  runInNewContext('readerScreenStream = { active: true };', context);
  context.captureSharedReaderScreen = async () => {
    throw new Error('The shared screen did not produce a readable frame.');
  };
  context.buildVoiceBookContext = () => 'Readable passage from the open book.';
  context.buildVoiceSystemPrompt = () => 'Discuss the open book.';
  context.updateReaderScreenShareControl = (...args) => statuses.push(args);
  context.requestVoiceStream = async (messages, options) => {
    requests.push({ messages, options });
    return { text: 'I can answer from the book text and your question.', truncated: false };
  };
  context.chatConversation = [];

  const answer = await context.requestVoiceCompletion(
    'Why does the author describe the cougar this way?',
    { bookDiscussion: true }
  );

  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.visionImage, undefined);
  assert.equal(requests[0].messages.at(-1).content, 'Why does the author describe the cougar this way?');
  assert.match(requests[0].messages[0].content, /Readable passage from the open book/);
  assert.match(answer, /answer from the book text/);
  assert.match(statuses[0][1], /Continuing with your words and book text/);
});

test('a shared page image is sent only for an explicit analysis request', async () => {
  const context = createVoiceContext(async () => ({}));
  const captured = [];
  const image = 'data:image/jpeg;base64,AAAA';
  runInNewContext('readerScreenStream = { active: true };', context);
  context.captureSharedReaderScreen = async () => image;
  context.buildVoiceBookContext = () => 'Evidence from the requested book page.';
  context.buildVoiceSystemPrompt = (currentVoice, options) => {
    assert.equal(options.visionImage, true);
    return 'Use the shared page image.';
  };
  context.chatConversation = [];
  context.requestVoiceStream = async (messages, options) => {
    captured.push({ messages, options });
    return { text: 'I can see the page. It is about cougar behavior.', truncated: false };
  };

  await context.requestVoiceCompletion('Explain this page.', { bookDiscussion: true });

  const userMessage = captured[0].messages.at(-1);
  assert.equal(captured[0].options.visionImage, true);
  assert.equal(userMessage.content[1].image_url.url, image);
  assert.match(captured[0].messages[0].content, /Evidence from the requested book page/);
});

test('ordinary voice turns do not attach a shared page or book text', async () => {
  const context = createVoiceContext(async () => ({}));
  let captureCount = 0;
  let requestedMessages;
  runInNewContext('readerScreenStream = { active: true };', context);
  context.captureSharedReaderScreen = async () => {
    captureCount += 1;
    return 'data:image/jpeg;base64,AAAA';
  };
  context.buildVoiceBookContext = () => 'Private book-page text.';
  context.buildVoiceSystemPrompt = () => 'Reader companion instructions.';
  context.requestVoiceStream = async messages => {
    requestedMessages = messages;
    return { text: 'I’m doing well, thanks.', truncated: false };
  };
  context.chatConversation = [];

  await context.requestVoiceCompletion('How are you?', { bookDiscussion: true });

  assert.equal(captureCount, 0);
  assert.doesNotMatch(requestedMessages[0].content, /Private book-page text|Evidence from the book/);
  assert.equal(requestedMessages.at(-1).content, 'How are you?');
});

test('a vision-service failure retries the voice turn without the image or screen-reading claim', async () => {
  const context = createVoiceContext(async () => ({}));
  const image = 'data:image/jpeg;base64,AAAA';
  const requests = [];
  const shareStatuses = [];
  runInNewContext('readerScreenStream = { active: true };', context);
  context.captureSharedReaderScreen = async () => image;
  context.buildVoiceBookContext = () => 'Readable book passage.';
  context.buildVoiceSystemPrompt = (voice, options) => options.visionImage
    ? 'Vision prompt.'
    : 'Book discussion prompt.';
  context.updateReaderScreenShareControl = (...args) => shareStatuses.push(args);
  context.chatConversation = [];
  context.requestVoiceStream = async (messages, options) => {
    requests.push({ messages: structuredClone(messages), options: { ...options } });
    if (options.visionImage) {
      const error = new Error('Vision service returned HTTP 502.');
      error.status = 502;
      throw error;
    }
    return { text: 'I cannot inspect the screen right now, but I can discuss the supplied book passage.', truncated: false };
  };

  const answer = await context.requestVoiceCompletion('Explain this page.', { bookDiscussion: true });

  assert.equal(requests.length, 2);
  assert.equal(requests[0].options.visionImage, true);
  assert.equal(requests[0].messages.at(-1).content[1].image_url.url, image);
  assert.equal(requests[1].options.visionImage, false);
  assert.equal(typeof requests[1].messages.at(-1).content, 'string');
  assert.equal(requests[1].messages.at(-1).content, 'Explain this page.');
  assert.match(requests[1].messages[0].content, /cannot see it/i);
  assert.match(requests[1].messages[0].content, /Readable book passage/);
  assert.match(answer, /cannot inspect the screen/i);
  assert.match(shareStatuses.at(-1)[1], /without the screen image/i);
});
