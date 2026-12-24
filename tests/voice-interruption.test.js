import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const rulesSource = readFileSync(new URL('../ai-rules/open-book-voice.js', import.meta.url), 'utf8');
const voiceSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const source = `${rulesSource}\n${voiceSource}`;

function createVoice() {
  let interruptions = 0;
  let scheduledTurns = 0;
  const readerMessages = [];
  const context = {
    performance: { now: () => 1000 },
    setTimeout: () => 1,
    clearTimeout() {},
    notifyReaderParent: (type, details) => readerMessages.push({ type, details }),
    console
  };
  runInNewContext(source, context);
  context.setVoiceCaption = () => {};
  context.setVoiceConversationStatus = () => {};
  context.updateVoiceConversationControls = () => {};
  context.scheduleVoiceTurnEnd = () => { scheduledTurns += 1; };
  context.interruptVoiceConversation = () => { interruptions += 1; };

  const voice = {
    enabled: true,
    responsePending: false,
    speechPending: 1,
    userSpeaking: false,
    results: null,
    turnStartIndex: 0,
    lastResultCount: 0,
    bargeStartIndex: null,
    consumed: null,
    carry: '',
    lastHeard: '',
    responseText: '',
    readerEchoText: '',
    contentSpeechStarted: true,
    contentSpeechStartedAt: 500,
    turnTimer: null
  };
  context.voiceFixture = voice;
  runInNewContext('voiceConversation = voiceFixture;', context);

  return {
    context,
    voice,
    readerMessages,
    interruptionCount: () => interruptions,
    scheduledTurnCount: () => scheduledTurns
  };
}

function result(transcript, isFinal = true) {
  const item = [{ transcript }];
  item.isFinal = isFinal;
  return item;
}

test('split speech-recognition fragments of the AI reply do not interrupt it', () => {
  const { context, voice, interruptionCount } = createVoice();
  voice.responseText = 'Sure thing, let us dive right into the book.';

  context.handleVoiceRecognitionResult(voice, {
    resultIndex: 0,
    results: [result('right')]
  });
  context.handleVoiceRecognitionResult(voice, {
    resultIndex: 1,
    results: [result('right'), result('into the')]
  });

  assert.equal(interruptionCount(), 0);
  assert.equal(voice.bargeStartIndex, null);
});

test('an explicit hold-on command can still interrupt even if it matches the reply', () => {
  const { context, voice, interruptionCount } = createVoice();
  voice.responseText = 'Hold on, let me think about that.';

  context.handleVoiceRecognitionResult(voice, {
    resultIndex: 0,
    results: [result('hold on')]
  });

  assert.equal(interruptionCount(), 1);
});

test('an explicit stop command interrupts immediately after speech begins', () => {
  const { context, voice, interruptionCount } = createVoice();
  voice.contentSpeechStartedAt = 990;
  voice.responseText = 'I am still explaining the page.';

  context.handleVoiceRecognitionResult(voice, {
    resultIndex: 0,
    results: [result('stop')]
  });

  assert.equal(interruptionCount(), 1);
});

test('the opening welcome is not mistaken for the reader while Amani is speaking', () => {
  const { context, voice, interruptionCount, scheduledTurnCount } = createVoice();
  context.beginBookOpeningWelcomeSpeech('Before we get started, which language would you prefer us to speak?');
  voice.responseText = 'Hey there, ready to dive into the book?';

  context.handleVoiceRecognitionResult(voice, {
    resultIndex: 0,
    results: [result('Before we get started')]
  });

  assert.equal(interruptionCount(), 0);
  assert.equal(scheduledTurnCount(), 0);
  assert.equal(voice.bargeStartIndex, null);
});

test('the opening welcome shares Amani speech state with the parent Reader assistant', () => {
  const { context, readerMessages } = createVoice();
  const speech = context.beginBookOpeningWelcomeSpeech('Welcome to the book. What would you like to read?');
  context.finishBookOpeningWelcomeSpeech(speech);

  assert.deepEqual(
    JSON.parse(JSON.stringify(readerMessages)),
    [
      {
        type: 'yourbook:assistant-voice-state',
        details: { state: 'speaking', text: 'Welcome to the book. What would you like to read?' }
      },
      {
        type: 'yourbook:assistant-voice-state',
        details: { state: 'ended', text: 'Welcome to the book. What would you like to read?' }
      }
    ]
  );
});

test('speech-recognized echoes after Amani finishes are not submitted as reader turns', () => {
  const { context, voice, scheduledTurnCount } = createVoice();
  voice.speechPending = 0;
  voice.lastAiAt = 950;
  voice.lastAiText = 'Sure thing. Here are a few ways we can keep going.';

  context.handleVoiceRecognitionResult(voice, {
    resultIndex: 0,
    results: [result('Sure thing, here are a few ways we can keep going')]
  });

  assert.equal(scheduledTurnCount(), 0);
  assert.equal(voice.turnStartIndex, 1);
});

test('recent Book Reader text echoes are not submitted as reader turns', () => {
  const { context, voice, scheduledTurnCount } = createVoice();
  voice.speechPending = 0;
  voice.readerEchoText = 'Laboriously across the road with the theme of his';
  voice.readerEchoAt = 950;

  context.handleVoiceRecognitionResult(voice, {
    resultIndex: 0,
    results: [result('Laboriously across the road with the theme of his')]
  });

  assert.equal(scheduledTurnCount(), 0);
  assert.equal(voice.turnStartIndex, 1);
});

test('old Book Reader text does not hide a new reader turn', () => {
  const { context, voice, scheduledTurnCount } = createVoice();
  voice.speechPending = 0;
  voice.lastAiAt = 950;
  voice.lastAiText = 'That is a different answer from Amani.';
  voice.readerEchoText = 'Laboriously across the road with the theme of his';
  voice.readerEchoAt = -5000;

  context.handleVoiceRecognitionResult(voice, {
    resultIndex: 0,
    results: [result('Laboriously across the road with the theme of his')]
  });

  assert.equal(scheduledTurnCount(), 1);
});

test('spoken book explanations are prompted to stop after a short answer', () => {
  const context = {};
  runInNewContext(rulesSource, context);

  const explanationStyle = runInNewContext('BOOK_EXPLANATION_STYLE', context);
  const systemRules = runInNewContext('OPEN_BOOK_VOICE_RULES.systemPromptRules.join(" ")', context);

  assert.match(explanationStyle, /2 or 3 spoken sentences/);
  assert.match(systemRules, /1 to 3 short sentences, including explanations/);
  assert.doesNotMatch(`${explanationStyle} ${systemRules}`, /4 to 7/);
});
