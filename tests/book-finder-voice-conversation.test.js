import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../book-library.js', import.meta.url), 'utf8');
const visibilityStart = source.indexOf('function syncBookFinderVisibility()');
const visibilityEnd = source.indexOf('\nfunction getBookFinderGreeting()', visibilityStart);
const visibilitySource = source.slice(visibilityStart, visibilityEnd);
const readerAssistantSource = readFileSync(new URL('../book-reader-assistant.js', import.meta.url), 'utf8');
const landingRulesSource = readFileSync(new URL('../ai-rules/landing-book-finder.js', import.meta.url), 'utf8');
const assistantRulesSource = readFileSync(new URL('../ai-rules/open-book-assistant.js', import.meta.url), 'utf8');
const voiceConversationSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const voiceGreetingStart = voiceConversationSource.indexOf('function voiceGreetingLine(');
const voiceGreetingEnd = voiceConversationSource.indexOf('\nfunction ', voiceGreetingStart + 1);
const voiceGreetingSource = voiceConversationSource.slice(voiceGreetingStart, voiceGreetingEnd);
const browserSpeechStart = source.indexOf('async function speakBookFinderText(');
const browserSpeechEnd = source.indexOf('\nfunction playBookFinderAudio(', browserSpeechStart);
const browserSpeechSource = source.slice(browserSpeechStart, browserSpeechEnd);
const audioPlaybackStart = source.indexOf('function playBookFinderAudio()');
const audioPlaybackEnd = source.indexOf('\nfunction startBookFinderListening()', audioPlaybackStart);
const audioPlaybackSource = source.slice(audioPlaybackStart, audioPlaybackEnd);
const bookFinderSpeechStart = source.indexOf('async function speakBookFinderReply(');
const bookFinderSpeechEnd = source.indexOf('\nfunction playBookFinderAudio()', bookFinderSpeechStart);
const bookFinderSpeechSource = source.slice(bookFinderSpeechStart, bookFinderSpeechEnd);
const languageHelperStart = source.indexOf('function getBookFinderVoiceLanguage(');
const languageHelperEnd = source.indexOf('window.addEventListener', languageHelperStart);
const languageHelpers = source.slice(languageHelperStart, languageHelperEnd);
const helperStart = source.indexOf('function normalizeBookFinderName(');
const helperEnd = source.indexOf('\nasync function startBookFinderConversation()', helperStart);
const finderHelpers = source.slice(helperStart, helperEnd);
const storageHelpersStart = source.indexOf('function readStorage(');
const storageHelpersEnd = source.indexOf('\nconst savedBookFinderName', storageHelpersStart);
const storageHelpers = source.slice(storageHelpersStart, storageHelpersEnd);
const greetingHelperStart = source.indexOf('async function getBookFinderGreeting()');
const greetingHelperEnd = source.indexOf('\nasync function startBookFinderConversation()', greetingHelperStart);
const greetingHelper = source.slice(greetingHelperStart, greetingHelperEnd);
const start = source.indexOf('async function startBookFinderConversation()');
const end = source.indexOf('function drawBookFinderWaveLayer(', start);
const conversationCode = `const BOOK_FINDER_NAME_KEY = 'yourbookBookFinderName';\nconst BOOK_FINDER_VOICE_LANGUAGE_KEY = 'yourbookVoiceLanguage';\nconst READER_NAME_KEY = 'readerName';\nconst AMANI_HISTORY_KEY = 'yourbookAmaniConversation';\n${storageHelpers}\n${languageHelpers}\n${finderHelpers}\n${greetingHelper}\n${source.slice(start, end)}`;
const submitStart = source.indexOf('async function submitBookFinderTurn(');
const submitEnd = source.indexOf('\nfunction updateBookFinderOrbState(', submitStart);
const submitCode = `const BOOK_FINDER_NAME_KEY = 'yourbookBookFinderName';\nconst BOOK_FINDER_VOICE_LANGUAGE_KEY = 'yourbookVoiceLanguage';\nconst READER_NAME_KEY = 'readerName';\nconst AMANI_HISTORY_KEY = 'yourbookAmaniConversation';\nconst bookFinderLanguageSelect = null;\n${languageHelpers}\n${finderHelpers}\n${source.slice(submitStart, submitEnd)}`;
const practiceHtml = readFileSync(new URL('../practice.html', import.meta.url), 'utf8');
const readerViewStart = source.indexOf('function renderBookReader(book)');
const readerViewEnd = source.indexOf('\nfunction updateBookReaderButton()', readerViewStart);
const readerViewSource = source.slice(readerViewStart, readerViewEnd);

test('showing the library automatically starts the voice conversation', () => {
  let starts = 0;
  const widget = { hidden: true };
  const context = {
    bookFinder: { active: false, started: false, pausedForNavigation: false },
    currentView: { name: 'library' },
    document: { getElementById: id => id === 'bookFinderWidget' ? widget : null },
    startBookFinderConversation: () => { starts += 1; },
    stopBookFinderConversation() {},
    updateBookFinderOrbState() {}
  };
  runInNewContext(visibilitySource, context);

  context.syncBookFinderVisibility();

  assert.equal(widget.hidden, false);
  assert.equal(context.bookFinder.started, true);
  assert.equal(starts, 1);

  context.bookFinder.pausedForNavigation = true;
  context.syncBookFinderVisibility();
  assert.equal(context.bookFinder.pausedForNavigation, false);
  assert.equal(starts, 2);
});

test('a blocked automatic welcome still starts microphone listening', async () => {
  let listeningStarts = 0;
  const context = {
    AbortController,
    bookFinder: {
      active: false,
      audio: {},
      audioPurpose: 'greeting',
      error: '',
      history: [],
      listening: false,
      name: 'Alex',
      nameRequested: false,
      pendingSpeechPurpose: 'greeting',
      pendingSpeechText: 'Hi Alex.'
    },
    document: {
      getElementById: id => id === 'bookFinderLauncher'
        ? { title: '', classList: { toggle() {} }, setAttribute() {} }
        : null
    },
    localStorage: { getItem: () => null, setItem() {} },
    readAmaniConversationHistory: () => [],
    readSavedBookFinderName: () => 'Alex',
    playBookFinderAudio: async () => {
      context.bookFinder.playbackBlocked = true;
      return false;
    },
    startBookFinderListening() { listeningStarts += 1; },
    updateBookFinderOrbState() {}
  };
  runInNewContext(conversationCode, context);
  context.playBookFinderAudio = async () => {
    context.bookFinder.playbackBlocked = true;
    return false;
  };
  context.startBookFinderListening = () => { listeningStarts += 1; };

  await context.startBookFinderConversation();

  assert.equal(context.bookFinder.active, true);
  assert.equal(listeningStarts, 1);
});

test('a returning library conversation resumes listening without repeating its introduction', async () => {
  const history = [
    { role: 'assistant', content: 'Hi, I’m Amani. What should I call you?' },
    { role: 'user', content: 'My name is Alex.' },
    { role: 'assistant', content: 'Nice to meet you, Alex.' }
  ];
  let listeningStarts = 0;
  const context = {
    AbortController,
    bookFinder: {
      active: false,
      audio: null,
      greeted: false,
      history: [],
      listening: false,
      name: '',
      nameRequested: true,
      pendingSpeechText: ''
    },
    document: {
      getElementById: id => id === 'bookFinderLauncher'
        ? { title: '', classList: { toggle() {} }, setAttribute() {} }
        : null
    },
    localStorage: {
      getItem: key => {
        if (key === 'readerName') return 'Alex';
        if (key === 'yourbookAmaniConversation') return JSON.stringify(history);
        return null;
      },
      setItem() {}
    },
    startBookFinderListening() { listeningStarts += 1; },
    updateBookFinderOrbState() {}
  };
  runInNewContext(conversationCode, context);
  context.startBookFinderListening = () => { listeningStarts += 1; };

  await context.startBookFinderConversation();

  assert.equal(context.bookFinder.name, 'Alex');
  assert.equal(context.bookFinder.greeted, true);
  assert.equal(context.bookFinder.history.length, history.length);
  assert.equal(listeningStarts, 1);
});

test('landing Book Finder keeps listening when a reply is blocked by autoplay', async () => {
  const events = [];
  const ttsRequests = [];
  const chatRequests = [];
  const stored = new Map();
  const revokedUrls = [];
  const launcher = {
    attributes: {},
    classList: { toggle() {} },
    setAttribute(name, value) { this.attributes[name] = value; }
  };
  let audioId = 0;
  class MockAudio {
    constructor(url) {
      this.url = url;
      this.onended = null;
      this.onerror = null;
    }
    play() {
      events.push('speaking');
      if (this.url.endsWith('2')) {
        return Promise.reject(Object.assign(new Error('User gesture required'), {
          name: 'NotAllowedError'
        }));
      }
      return new Promise(resolve => setTimeout(() => {
        events.push('speech-ended');
        this.onended?.();
        resolve();
      }, 0));
    }
    pause() {}
  }
  class MockRecognition {
    start() { events.push('listening'); }
    abort() {}
  }

  const context = {
    AbortController,
    Audio: MockAudio,
    bookFinder: {
      active: false,
      greeted: false,
      greetingSpoken: false,
      name: '',
      nameRequested: false,
      busy: false,
      listening: false,
      speaking: false,
      recognition: null,
      restartTimer: null,
      requestController: null,
      ttsController: null,
      error: '',
      audio: null,
      audioUrl: '',
      audioPurpose: '',
      finishPlayback: null,
      history: []
    },
    clearTimeout,
    console,
    document: { getElementById: id => id === 'bookFinderLauncher' ? launcher : null },
    fetch: async (url, options) => {
      ttsRequests.push({ url, body: JSON.parse(options.body) });
      return { ok: true, blob: async () => ({}) };
    },
    navigator: { language: 'en-US' },
    localStorage: {
      getItem: key => stored.get(key) || null,
      setItem: (key, value) => stored.set(key, value)
    },
    requestChat: async messages => {
      chatRequests.push(JSON.parse(JSON.stringify(messages)));
      return 'Mysteries are excellent. Do you prefer cozy clues or high-stakes twists?';
    },
    releaseBookFinderAudio() {},
    setTimeout,
    speechRecognition: MockRecognition,
    window: {
      YourBookBrowserTTS: {
        speak: async () => {
          throw Object.assign(new Error('User gesture required'), {
            name: 'NotAllowedError'
          });
        }
      }
    },
    URL: {
      createObjectURL: () => `blob:welcome-${++audioId}`,
      revokeObjectURL: url => revokedUrls.push(url)
    },
    updateBookFinderOrbState: () => {}
  };
  runInNewContext(landingRulesSource, context);
  runInNewContext(conversationCode, context);

  await context.startBookFinderConversation();
  assert.deepEqual(events.slice(0, 3), ['speaking', 'speech-ended', 'listening']);
  assert.equal(ttsRequests[0].body.provider, 'elevenlabs');
  assert.match(ttsRequests[0].body.text, /(?:call you|name|who am i talking to|and you are|what.s yours)/i);
  assert.doesNotMatch(ttsRequests[0].body.text, /which language/i);
  assert.equal(context.bookFinder.nameRequested, true);
  assert.equal(context.bookFinder.listening, true);
  assert.match(
    JSON.parse(stored.get('yourbookAmaniConversation'))[0].content,
    /(?:call you|name|who am i talking to|and you are|what.s yours)/i
  );

  const recognition = context.bookFinder.recognition;
  recognition.onresult({ results: [[{ transcript: 'I like mysteries.' }]] });
  recognition.onend();
  await new Promise((resolve, reject) => {
    const deadline = Date.now() + 1000;
    const waitForReply = () => {
      if (chatRequests.length === 1 && ttsRequests.length === 2
        && context.bookFinder.listening && context.bookFinder.playbackBlocked) {
        resolve();
      } else if (Date.now() >= deadline) {
        reject(new Error('The landing-page voice reply did not complete.'));
      } else {
        setTimeout(waitForReply, 10);
      }
    };
    waitForReply();
  });

  assert.equal(chatRequests.length, 1);
  assert.match(chatRequests[0][0].content, new RegExp(
    context.BookAiRules.landingBookFinder.systemPrompt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  ));
  assert.match(chatRequests[0][0].content, /Respond in the language used in the visitor/);
  assert.equal(chatRequests[0].find(message => message.role === 'user').content, 'I like mysteries.');
  assert.deepEqual(ttsRequests.map(request => request.body.provider), ['elevenlabs', 'elevenlabs']);
  assert.equal(context.bookFinder.listening, true);
  assert.equal(context.bookFinder.active, true);
  assert.equal(context.bookFinder.playbackBlocked, true);
  const savedHistory = JSON.parse(stored.get('yourbookAmaniConversation'));
  assert.ok(savedHistory.some(message => message.role === 'user' && message.content === 'I like mysteries.'));
  assert.ok(savedHistory.some(message => message.role === 'assistant'
    && message.content === 'Mysteries are excellent. Do you prefer cozy clues or high-stakes twists?'));
  assert.equal(events.filter(event => event === 'listening').length, 2);
  assert.deepEqual(revokedUrls, ['blob:welcome-1']);
});

test('new and returning readers get English greetings that invite an introduction', () => {
  const context = {};
  runInNewContext(landingRulesSource, context);
  const greetings = [
    runInNewContext("BookAiRules.landingBookFinder.greeting('')", context),
    runInNewContext("BookAiRules.landingBookFinder.greeting('')", context),
    runInNewContext("BookAiRules.landingBookFinder.greeting('')", context)
  ];
  assert.ok(greetings.every(greeting => /(?:call you|name|who am i talking to|and you are|what.s yours)/i.test(greeting)));
  assert.ok(greetings.every(greeting => !/which language/i.test(greeting)));

  const returningContext = {
    localStorage: {
      getItem: key => key === 'yourbookVoiceLanguage' ? 'fr-FR' : null,
      setItem() {}
    }
  };
  runInNewContext(landingRulesSource, returningContext);
  const returningGreeting = runInNewContext(
    "BookAiRules.landingBookFinder.greeting('Alex')",
    returningContext
  );

  assert.ok(new Set(greetings).size > 1);
  assert.match(returningGreeting, /Alex/);
  assert.doesNotMatch(returningGreeting, /which language would you prefer/i);
});

test('a shared name is saved locally and supplied to the AI on later turns', async () => {
  const stored = new Map();
  const requests = [];
  const context = {
    AbortController,
    bookFinder: {
      active: true,
      busy: false,
      history: [],
      name: '',
      nameRequested: true
    },
    console,
    localStorage: {
      getItem: key => stored.get(key) || null,
      setItem: (key, value) => stored.set(key, value)
    },
    requestChat: async messages => {
      requests.push(messages);
      return 'Nice to meet you, Alex.';
    },
    speakBookFinderReply: async () => true,
    startBookFinderListening() {},
    updateBookFinderOrbState() {}
  };
  runInNewContext(landingRulesSource, context);
  runInNewContext(submitCode, context);

  await context.submitBookFinderTurn('My name is Alex.');

  assert.equal(context.bookFinder.name, 'Alex');
  assert.equal(JSON.parse(stored.get('yourbookBookFinderName')), 'Alex');
  assert.equal(stored.get('readerName'), 'Alex');
  assert.match(requests[0][0].content, /preferred name is "Alex"/);
  assert.equal(requests[0].find(message => message.role === 'user').content, 'My name is Alex.');
});

test('a spoken language choice is saved and confirmed in that language', async () => {
  const stored = new Map();
  const requests = [];
  const replies = [];
  let listeningStarts = 0;
  const context = {
    AbortController,
    bookFinder: {
      active: true,
      busy: false,
      history: [],
      name: '',
      nameRequested: false
    },
    console,
    localStorage: {
      getItem: key => stored.get(key) || null,
      setItem: (key, value) => stored.set(key, value)
    },
    requestChat: async messages => {
      requests.push(messages);
      return 'D’accord, parlons français.';
    },
    speakBookFinderReply: async reply => {
      replies.push(reply);
      return true;
    },
    startBookFinderListening: () => { listeningStarts += 1; },
    updateBookFinderOrbState() {}
  };
  runInNewContext(assistantRulesSource, context);
  runInNewContext(landingRulesSource, context);
  runInNewContext(submitCode, context);

  await context.submitBookFinderTurn('French');

  assert.equal(stored.get('yourbookVoiceLanguage'), 'fr-FR');
  assert.equal(context.getBookFinderVoiceLanguage(), 'fr-FR');
  assert.match(requests[0][0].content, /one short, friendly sentence in French/);
  assert.deepEqual(replies, ['D’accord, parlons français.']);
  assert.equal(listeningStarts, 1);
});

test('returning Book Finder welcomes use English despite a saved language preference', () => {
  const context = {
    AbortController,
    bookFinder: { name: 'Alex', requestController: null },
    console,
    localStorage: { getItem: key => key === 'yourbookVoiceLanguage' ? 'fr-FR' : null },
    requestChat: () => { throw new Error('A welcome should not call Groq.'); }
  };
  runInNewContext(assistantRulesSource, context);
  runInNewContext(landingRulesSource, context);
  runInNewContext(conversationCode, context);

  const greeting = context.getBookFinderGreeting();

  assert.match(greeting, /Alex/);
  assert.doesNotMatch(greeting, /Salut|Ravie/);
});

test('Finnish language preferences do not change the English opening greetings', () => {
  const context = {
    AbortController,
    bookFinder: { name: 'Alex', requestController: null },
    console,
    localStorage: { getItem: key => key === 'yourbookVoiceLanguage' ? 'fi-FI' : null },
    requestChat: () => { throw new Error('A welcome should not call Groq.'); }
  };
  runInNewContext(assistantRulesSource, context);
  runInNewContext(landingRulesSource, context);
  runInNewContext(conversationCode, context);

  const finderGreeting = context.getBookFinderGreeting();
  assert.match(finderGreeting, /Alex/);

  const readerContext = {
    getPreferredVoiceLanguage: () => 'fi-FI',
    pdfState: { title: 'The Book' },
    readVoiceName: () => '',
    readAmaniConversationHistory: () => []
  };
  runInNewContext(voiceGreetingSource, readerContext);
  const readerGreeting = readerContext.voiceGreetingLine({ bookDiscussion: true });
  assert.match(readerGreeting, /Hi, I’m Amani/);
  assert.match(readerGreeting, /What should I call you/);
  assert.doesNotMatch(readerGreeting, /which language/i);

  const returningReaderContext = {
    pdfState: { title: 'The Book' },
    readVoiceName: () => 'Alex',
    readAmaniConversationHistory: () => []
  };
  runInNewContext(voiceGreetingSource, returningReaderContext);
  assert.match(returningReaderContext.voiceGreetingLine({ bookDiscussion: true }), /^Hi Alex,/);
});

test('landing page loads the Book Finder and library without transcript-fixture tooling', () => {
  assert.match(practiceHtml, /<script src="\/browser-tts\.js" defer><\/script>/);
  assert.match(practiceHtml, /<script src="\/book-library\.js" defer><\/script>/);
  assert.match(practiceHtml, /<script src="\/ai-rules\/landing-book-finder\.js" defer><\/script>/);
  assert.ok(practiceHtml.indexOf('/ai-rules/landing-book-finder.js')
    < practiceHtml.indexOf('/book-library.js'));
  assert.ok(practiceHtml.indexOf('/ai-rules/open-book-assistant.js')
    < practiceHtml.indexOf('/book-reader-assistant.js'));
  assert.ok(practiceHtml.indexOf('/ai-rules/open-book-voice.js')
    < practiceHtml.indexOf('/book-reader-assistant.js'));
  assert.doesNotMatch(practiceHtml, /book-cache\.js/);
  assert.doesNotMatch(practiceHtml, /bookFinderLanguage|readerAssistantLanguage/);
  assert.doesNotMatch(practiceHtml, /voice-conversation-recorder|bookFinderDownload|uploadBook/i);
  assert.doesNotMatch(source, /VoiceConversationRecorder|recordBookFinderTurn|downloadBookFinderScript/);
});

test('Book Finder falls back to browser speech in the saved language', async () => {
  const spoken = [];
  const context = {
    AbortController,
    BookAiRules: { landingBookFinder: { ttsProvider: 'elevenlabs' } },
    bookFinder: { active: true, pendingSpeechText: '', pendingSpeechPurpose: '' },
    clearTimeout,
    console,
    fetch: async () => ({
      ok: false,
      status: 503,
      json: async () => ({ error: 'ElevenLabs unavailable.' })
    }),
    getBookFinderVoiceLanguage: () => 'fi-FI',
    getBookFinderVoiceLanguageLabel: () => 'Finnish',
    navigator: { language: 'en-US' },
    releaseBookFinderAudio() {},
    setTimeout,
    updateBookFinderOrbState() {},
    window: {
      YourBookBrowserTTS: {
        async speak(text, options) {
          spoken.push({ text, language: options.language });
        }
      }
    }
  };
  runInNewContext(browserSpeechSource, context);

  assert.equal(await context.speakBookFinderReply('Tervetuloa!', 'greeting'), true);
  assert.deepEqual(spoken, [{ text: 'Tervetuloa!', language: 'fi-FI' }]);
});

test('Book Finder falls back to browser speech when downloaded audio is blocked by autoplay', async () => {
  const spoken = [];
  const context = {
    AbortController,
    BookAiRules: { landingBookFinder: { ttsProvider: 'elevenlabs' } },
    Audio: class {},
    bookFinder: {
      active: true,
      pendingSpeechText: '',
      pendingSpeechPurpose: '',
      error: 'Audio could not play. Click the orb to retry'
    },
    clearTimeout,
    console: { error() {}, warn() {} },
    fetch: async () => ({ ok: true, blob: async () => ({}) }),
    getBookFinderVoiceLanguage: () => 'auto',
    navigator: { language: 'en-US' },
    releaseBookFinderAudio() {},
    setTimeout,
    speakBookFinderText: async text => {
      spoken.push(text);
      return true;
    },
    playBookFinderAudio: async () => false,
    updateBookFinderOrbState() {},
    URL: { createObjectURL: () => 'blob:blocked-audio', revokeObjectURL() {} }
  };
  runInNewContext(bookFinderSpeechSource, context);

  assert.equal(await context.speakBookFinderReply('A short greeting.'), true);
  assert.deepEqual(spoken, ['A short greeting.']);
  assert.equal(context.bookFinder.pendingSpeechText, '');
});

test('Book Finder automatically tries browser speech after fetched audio autoplay is denied', async () => {
  const spoken = [];
  const revokedUrls = [];
  class MockAudio {
    constructor(url) {
      this.url = url;
      this.currentTime = 0;
    }
    play() {
      return Promise.reject(Object.assign(new Error('User gesture required'), {
        name: 'NotAllowedError'
      }));
    }
  }
  const context = {
    AbortController,
    Audio: MockAudio,
    BookAiRules: { landingBookFinder: { ttsProvider: 'elevenlabs' } },
    bookFinder: {
      active: true,
      audio: null,
      audioPurpose: '',
      audioUrl: '',
      error: '',
      finishPlayback: null,
      pendingSpeechPurpose: '',
      pendingSpeechText: '',
      playbackBlocked: false,
      speaking: false
    },
    clearTimeout,
    console: { error() {}, warn() {} },
    fetch: async () => ({ ok: true, blob: async () => ({}) }),
    getBookFinderVoiceLanguage: () => 'auto',
    navigator: { language: 'en-US' },
    releaseBookFinderAudio() {
      if (context.bookFinder.audioUrl) revokedUrls.push(context.bookFinder.audioUrl);
      context.bookFinder.audio = null;
      context.bookFinder.audioUrl = '';
      context.bookFinder.audioPurpose = '';
      context.bookFinder.finishPlayback = null;
    },
    setTimeout,
    updateBookFinderOrbState() {},
    URL: {
      createObjectURL: () => 'blob:greeting',
      revokeObjectURL: url => revokedUrls.push(url)
    },
    window: {
      YourBookBrowserTTS: {
        async speak(text) {
          spoken.push(text);
        }
      }
    }
  };
  runInNewContext(`${browserSpeechSource}\n${audioPlaybackSource}`, context);

  assert.equal(await context.speakBookFinderReply('Hi, I’m Amani.', 'greeting'), true);
  assert.deepEqual(spoken, ['Hi, I’m Amani.']);
  assert.equal(context.bookFinder.playbackBlocked, false);
  assert.equal(context.bookFinder.pendingSpeechText, '');
  assert.equal(context.bookFinder.audio, null);
  assert.deepEqual(revokedUrls, ['blob:greeting']);
});

test('Book Finder keeps fetched audio available for a click after autoplay is denied', async () => {
  let playCount = 0;
  let releases = 0;
  const audio = {
    currentTime: 0,
    onended: null,
    onerror: null,
    play() {
      playCount += 1;
      if (playCount === 1) {
        return Promise.reject(Object.assign(new Error('User gesture required'), {
          name: 'NotAllowedError'
        }));
      }
      this.onended?.();
      return Promise.resolve();
    }
  };
  const context = {
    bookFinder: {
      active: true,
      audio,
      audioUrl: 'blob:ready-audio',
      error: '',
      finishPlayback: null,
      playbackBlocked: false,
      speaking: false
    },
    console: { warn() {} },
    releaseBookFinderAudio() {
      releases += 1;
      context.bookFinder.audio = null;
      context.bookFinder.audioUrl = '';
    },
    updateBookFinderOrbState() {}
  };
  runInNewContext(audioPlaybackSource, context);

  assert.equal(await context.playBookFinderAudio(), false);
  assert.equal(context.bookFinder.playbackBlocked, true);
  assert.match(context.bookFinder.error, /click the orb/i);
  assert.equal(context.bookFinder.audio, audio);
  assert.equal(releases, 0);

  assert.equal(await context.playBookFinderAudio(), true);
  assert.equal(context.bookFinder.audio, null);
  assert.equal(releases, 1);
});

function createReaderAssistantContext({
  browserSpeech = false,
  readerView = false,
  voiceLanguage = 'auto',
  savedName = '',
  conversationHistory = []
} = {}) {
  const listeners = {};
  const recognitions = [];
  const readerMessages = [];
  const spokenReplies = [];
  let aiRequests = 0;
  const readerFrame = {
    contentWindow: {
      postMessage(message, origin) {
        readerMessages.push({ message, origin });
      }
    }
  };
  const canvasContext = {
    scale() {},
    clearRect() {},
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {}
  };
  const launcher = {
    classList: { toggle() {} },
    setAttribute() {},
    addEventListener() {}
  };
  const elements = {
    bookReaderAssistantLauncher: launcher,
    bookReaderAssistantWaveCanvas: {
      getContext: () => canvasContext,
      width: 0,
      height: 0
    },
    bookReaderAssistantWidget: { hidden: true }
  };
  class MockRecognition {
    constructor() { recognitions.push(this); }
    start() {}
    stop() { this.stopCount = (this.stopCount || 0) + 1; }
    abort() {}
  }
  class MockUtterance {
    constructor(text) { this.text = text; }
  }
  const speechSynthesis = {
    speak(utterance) {
      spokenReplies.push(utterance.text);
      queueMicrotask(() => utterance.onend?.());
    },
    cancel() {}
  };
  const window = {
    devicePixelRatio: 1,
    location: { origin: 'http://localhost:3000' },
    SpeechRecognition: MockRecognition,
    SpeechSynthesisUtterance: browserSpeech ? MockUtterance : undefined,
    speechSynthesis: browserSpeech ? speechSynthesis : undefined,
    YourBookBrowserTTS: browserSpeech ? {
      async speak(text, options) {
        spokenReplies.push(text);
        options.onStart?.();
      },
      cancel() { speechSynthesis.cancel(); }
    } : undefined,
    matchMedia: () => ({ matches: true }),
    addEventListener: (type, listener) => { listeners[type] = listener; },
    requestAnimationFrame() {}
  };
  const document = {
    body: { classList: { contains: name => readerView && name === 'book-reading' } },
    getElementById: id => elements[id] || null,
    querySelector: () => readerFrame
  };
  const context = {
    AbortController,
    console,
    document,
    fetch: async url => {
      if (url === '/api/groq') aiRequests += 1;
    },
    navigator: { language: 'en-US' },
    localStorage: {
      getItem: key => {
        if (key === 'yourbookVoiceLanguage') return voiceLanguage;
        if (key === 'readerName') return savedName || null;
        if (key === 'yourbookAmaniConversation') return JSON.stringify(conversationHistory);
        return null;
      },
      setItem() {}
    },
    setTimeout,
    clearTimeout,
    window
  };
  runInNewContext(assistantRulesSource, context);
  runInNewContext(readerAssistantSource, context);
  return {
    assistant: window.BookReaderAssistant,
    context,
    elements,
    listeners,
    recognitions,
    readerFrame,
    readerMessages,
    spokenReplies,
    aiRequests: () => aiRequests
  };
}

test('Reader assistant parses page commands independently of the landing Book Finder', () => {
  const { assistant } = createReaderAssistantContext();

  assert.deepEqual(
    JSON.parse(JSON.stringify(assistant.parsePageCommand('Go to page 45 and read it aloud'))),
    { type: 'yourbook:read-book-page', pageNumber: 45 }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(assistant.parsePageCommand('Take me to page 12'))),
    { type: 'yourbook:navigate-book-page', pageNumber: 12 }
  );
  for (const [transcript, pageNumber] of [
    ['Can you go two page?', 2],
    ['Go to page two two', 2],
    ['Go to page twenty two', 22],
    ['Read page fifty', 50],
    ['Go to page one hundred and twenty-two', 122]
  ]) {
    const command = assistant.parseReadingCommand(transcript);
    assert.equal(command.pageNumber, pageNumber, transcript);
  }
  assert.deepEqual(
    JSON.parse(JSON.stringify(assistant.parseReadingCommand('Go to page'))),
    { type: 'yourbook:invalid-page-command' }
  );
  assert.deepEqual(
    JSON.parse(JSON.stringify(assistant.parsePageCommand('Stop reading'))),
    { type: 'yourbook:pause-book-reading' }
  );
  assert.equal(assistant.parsePageCommand('What does page 12 mean?'), null);
  assert.equal(assistant.isBookOverviewRequest('Discuss the topics'), true);
  assert.equal(assistant.parseAssistantResponseRepeat('Can you repeat what you said?'), 'full');
  assert.equal(
    assistant.parseAssistantResponseRepeat('Repeat the last sentence of your answer'),
    'last-sentence'
  );
  assert.equal(
    assistant.parseAssistantResponseRepeat('Repeat the last section of your response'),
    'last-section'
  );
});

test('Reader assistant gives reading requests priority over book-context questions', () => {
  const { assistant } = createReaderAssistantContext();

  for (const [transcript, expected] of [
    ['Can you read this page for me?', { type: 'yourbook:read-current-book-page' }],
    ['Can you read it?', { type: 'yourbook:read-current-book-page' }],
    ['I want you to read it', { type: 'yourbook:read-current-book-page' }],
    ['Read this page and explain it', { type: 'yourbook:read-current-book-page' }],
    ['Page before for me', { type: 'yourbook:read-relative-book-page', direction: 'previous' }],
    ['Read the page after for me', { type: 'yourbook:read-relative-book-page', direction: 'next' }],
    ['I want you to read page three', { type: 'yourbook:read-book-page', pageNumber: 3 }],
    ['I would like you to read page three', { type: 'yourbook:read-book-page', pageNumber: 3 }],
    ['Read page five for me', { type: 'yourbook:read-book-page', pageNumber: 5 }],
    ['Start reading', { type: 'yourbook:start-book-reading' }],
    ['Start reading from here', { type: 'yourbook:read-current-book-page' }],
    ['Read the next paragraph', { type: 'yourbook:read-book-paragraph', direction: 'next' }],
    ['Read the previous paragraph on page 8', {
      type: 'yourbook:read-book-paragraph',
      direction: 'previous',
      pageNumber: 8
    }],
    ['Go to page 50 and read it', { type: 'yourbook:read-book-page', pageNumber: 50 }],
    ['Continue reading from here', { type: 'yourbook:resume-book-reading' }],
    ['Okay, continue reading', { type: 'yourbook:resume-book-reading' }],
    ['Stop', { type: 'yourbook:pause-book-reading' }],
    ['Go back and read that section again', { type: 'yourbook:repeat-book-section' }]
  ]) {
    assert.deepEqual(
      JSON.parse(JSON.stringify(assistant.parseReadingCommand(transcript))),
      expected,
      transcript
    );
  }
  assert.equal(assistant.parseReadingCommand('Explain what is happening on page 8.'), null);
  assert.equal(assistant.parseReadingCommand('What did I read on page 8?'), null);
  assert.equal(assistant.parsePageCommand('What did I read on page 8?'), null);
  assert.deepEqual(
    JSON.parse(JSON.stringify(assistant.parsePageQuestion('What did I read on page 8?'))),
    { scope: 'page', pageNumber: 8, navigate: true }
  );
});

test('Reader assistant recognizes page explanations and whole-book overviews', () => {
  const { assistant } = createReaderAssistantContext();

  assert.deepEqual(
    JSON.parse(JSON.stringify(assistant.parsePageQuestion('Go to page 12 and tell me what it is about'))),
    { scope: 'page', pageNumber: 12, navigate: true }
  );
  assert.equal(assistant.isBookOverviewRequest('Tell me what this book is about'), true);
  const messages = assistant.buildReaderAssistantMessages('Summarize this page.', {
    title: 'Test Book',
    scope: 'page',
    text: 'Page text about a journey.'
  });
  assert.match(messages[0].content, /Test Book/);
  assert.match(messages[0].content, /Page text about a journey/);
});

test('Reader assistant continues the saved library conversation and uses the reader name', () => {
  const history = [
    { role: 'assistant', content: 'Hi, I’m Amani. What should I call you?' },
    { role: 'user', content: 'My name is Alex.' },
    { role: 'assistant', content: 'Nice to meet you, Alex.' },
    { role: 'user', content: 'I enjoy mysteries.' },
    { role: 'assistant', content: 'Good choice. What are you reading today?' },
    { role: 'user', content: 'What is happening on this page?' }
  ];
  const { assistant } = createReaderAssistantContext({
    savedName: 'Alex',
    conversationHistory: history
  });
  const messages = assistant.buildReaderAssistantMessages('What is happening on this page?', {
    title: 'Test Book',
    scope: 'page',
    text: 'A traveler reaches a bridge.'
  });

  assert.match(messages[0].content, /reader’s name is "Alex"/);
  assert.deepEqual(
    JSON.parse(JSON.stringify(messages.slice(1, -1))),
    history.slice(0, -1)
  );
  assert.equal(messages.at(-1).content, 'What is happening on this page?');
});

test('Reader assistant understands repeat and continue requests from an interrupted passage', () => {
  const { assistant } = createReaderAssistantContext();

  assert.equal(assistant.parseReaderPlaybackAction('Can you repeat that again?'), 'repeat');
  assert.equal(assistant.parseReaderPlaybackAction('Can you go back and read that part again?'), 'repeat');
  assert.equal(assistant.parseReaderPlaybackAction('Can you continue reading?'), 'continue');
  const messages = assistant.buildReaderAssistantMessages('What did you just say?', {
    title: 'Test Book',
    text: 'The page describes a long journey.',
    interruptedReading: {
      pageNumber: 8,
      text: 'The traveler reached the bridge.',
      paragraphText: 'After a long journey, the traveler reached the bridge.'
    }
  });
  assert.match(messages[0].content, /The traveler reached the bridge/);
  assert.match(messages[0].content, /After a long journey/);
  assert.match(messages[0].content, /Do not ask what “that” refers to/);
});

test('Reader assistant routes repeat and continue requests to the in-frame reader cursor', () => {
  for (const [transcript, expectedCommand] of [
    ['Repeat that', 'yourbook:repeat-book-section'],
    ['Continue reading', 'yourbook:resume-book-reading']
  ]) {
    const { listeners, readerFrame, readerMessages, recognitions, context } =
      createReaderAssistantContext({ readerView: true });
    listeners.message({
      origin: 'http://localhost:3000',
      source: readerFrame.contentWindow,
      data: { type: 'yourbook:book-ready', pageCount: 10 }
    });
    const event = {
      origin: 'http://localhost:3000',
      source: readerFrame.contentWindow,
      data: { type: 'yourbook:reader-tts-state', state: 'segment', runId: 1,
        readerPath: 'voice-control', pageNumber: 5, text: 'The current spoken passage.' }
    };
    listeners.message(event);
    recognitions[0].onend();
    const monitor = recognitions[1];
    monitor.onresult({ results: [[{ transcript }]] });
    monitor.onend();

    assert.ok(
      readerMessages.some(({ message }) => message.type === expectedCommand),
      `${transcript}: ${JSON.stringify(readerMessages)}`
    );
    assert.equal(context.window.BookReaderAssistant.state.reading, false);
    assert.equal(context.window.BookReaderAssistant.state.readerStarting, true);
  }
});

test('Reader assistant uses ElevenLabs for spoken replies', async () => {
  const { assistant, context } = createReaderAssistantContext();
  const requests = [];
  const revokedUrls = [];
  class MockAudio {
    constructor(url) {
      this.url = url;
    }
    play() {
      queueMicrotask(() => this.onended?.());
      return Promise.resolve();
    }
    pause() {}
  }
  context.Audio = MockAudio;
  context.URL = {
    createObjectURL: () => 'blob:reader-assistant',
    revokeObjectURL: url => revokedUrls.push(url)
  };
  context.fetch = async (url, options) => {
    requests.push({ url, body: JSON.parse(options.body) });
    return { ok: true, blob: async () => ({}) };
  };

  assert.equal(await assistant.speakReply('A short spoken answer.'), true);

  assert.equal(requests[0].url, '/api/tts');
  assert.equal(requests[0].body.provider, 'elevenlabs');
  assert.equal(requests[0].body.text, 'A short spoken answer.');
  assert.deepEqual(revokedUrls, ['blob:reader-assistant']);
});

test('Reader assistant falls back to browser speech when ElevenLabs fails', async () => {
  const { assistant, context, spokenReplies } = createReaderAssistantContext({ browserSpeech: true });
  context.fetch = async () => ({ ok: false, status: 503 });

  assert.equal(await assistant.speakReply('A short spoken answer.'), true);

  assert.deepEqual(spokenReplies, ['A short spoken answer.']);
});

test('Reader assistant browser fallback preserves the saved language', async () => {
  const { assistant, context, spokenReplies } = createReaderAssistantContext({
    browserSpeech: true,
    voiceLanguage: 'fi-FI'
  });
  let browserLanguage = '';
  context.window.YourBookBrowserTTS.speak = async (text, options) => {
    spokenReplies.push(text);
    browserLanguage = options.language;
    options.onStart?.();
  };
  context.fetch = async () => ({ ok: false, status: 503 });

  assert.equal(await assistant.speakReply('Hei!'), true);

  assert.deepEqual(spokenReplies, ['Hei!']);
  assert.equal(browserLanguage, 'fi-FI');
});

test('Reader assistant keeps an interruption listener active and stops book reading on speech', async () => {
  const { assistant, listeners, readerFrame, recognitions, readerMessages } =
    createReaderAssistantContext({ browserSpeech: true });
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 120 }
  });

  const initialRecognition = recognitions[0];
  initialRecognition.onresult({
    results: [[{ transcript: 'Go to page 12 and read it aloud' }]]
  });
  initialRecognition.onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(assistant.state.reading, false);
  assert.equal(assistant.state.readerStarting, true);
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'playing', runId: 1 }
  });
  recognitions[1].onend();
  const interruptionRecognition = recognitions[2];
  assert.equal(interruptionRecognition.continuous, true);
  assert.equal(interruptionRecognition.interimResults, true);
  interruptionRecognition.onresult({
    results: [[{ transcript: 'Stop reading' }]]
  });

  assert.equal(assistant.state.reading, false);
  assert.ok(readerMessages.some(({ message }) => message.type === 'yourbook:pause-book-reading'));
});

test('Reader assistant listens for interruptions while its reply is speaking', async () => {
  const { assistant, context, listeners, readerFrame, readerMessages, recognitions } =
    createReaderAssistantContext();
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 120 }
  });

  const initialRecognition = recognitions[0];
  initialRecognition.onresult({
    results: [[{ transcript: 'Tell me what this book is about' }]]
  });
  initialRecognition.onend();
  const contextRequest = readerMessages.find(({ message }) => message.type === 'yourbook:get-book-context').message;
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:book-context',
      requestId: contextRequest.requestId,
      title: 'Test Book',
      scope: 'overview',
      text: 'A short excerpt.'
    }
  });

  const audios = [];
  class MockAudio {
    constructor(url) {
      this.url = url;
      audios.push(this);
    }
    play() {
      return new Promise(() => {});
    }
    pause() {
      this.paused = true;
    }
  }
  context.Audio = MockAudio;
  context.URL = {
    createObjectURL: () => 'blob:assistant-interrupt',
    revokeObjectURL() {}
  };
  context.fetch = async url => {
    if (url === '/api/groq') {
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ choices: [{ message: { content: 'Here is the book overview.' } }] })
      };
    }
    return { ok: true, blob: async () => ({}) };
  };

  await new Promise(resolve => setImmediate(resolve));
  assert.equal(assistant.state.speaking, true);
  const interruptionRecognition = recognitions[recognitions.length - 1];
  assert.equal(interruptionRecognition.continuous, true);
  assert.equal(interruptionRecognition.interimResults, true);

  interruptionRecognition.onresult({
    results: [[{ transcript: 'I have another question' }]]
  });

  assert.equal(assistant.state.speaking, false);
  assert.equal(audios[0].paused, true);
});

test('Reader assistant ignores a delayed transcript echo after speech ends', async () => {
  const { assistant, context, recognitions, readerMessages } =
    createReaderAssistantContext({ browserSpeech: true, readerView: true });
  context.fetch = async () => ({ ok: false, status: 503 });
  const recognition = recognitions[0];

  assert.equal(await assistant.speakReply('Sure, navigating to page 2.'), true);
  recognition.onresult({
    results: [[{ transcript: 'Sure navigating to page two two' }]]
  });
  recognition.onend();

  assert.equal(readerMessages.some(({ message }) => message.type === 'yourbook:get-book-context'), false);
});

test('Reader assistant suppresses live Reader echo but does not treat stale book text as echo', () => {
  const { assistant, context, listeners, readerFrame, readerMessages, recognitions } =
    createReaderAssistantContext();
  let now = 1000;
  context.Date = class MockDate extends Date {
    static now() { return now; }
  };
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 40 }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'started', runId: 1 }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:reader-tts-state',
      state: 'segment',
      runId: 1,
      pageNumber: 8,
      text: 'She tested the bridge with a careful step.'
    }
  });

  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'playing', runId: 1 }
  });
  recognitions[0].onend();
  const outputRecognition = recognitions[1];
  outputRecognition.onresult({
    results: [[{ transcript: 'She tested the bridge with a careful step.' }]]
  });
  outputRecognition.onend();
  assert.equal(assistant.state.reading, true);
  assert.equal(readerMessages.some(({ message }) =>
    message.type === 'yourbook:pause-book-reading'
  ), false);

  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'completed', runId: 1 }
  });
  recognitions[2].onend();
  now += 4000;
  recognitions[3].onresult({
    results: [[{ transcript: 'She tested the bridge with a careful step.' }]]
  });
  recognitions[3].onend();

  assert.ok(readerMessages.some(({ message }) => message.type === 'yourbook:get-book-context'));
});

test('Reader assistant ignores delayed Amani echo but accepts a short reply', async () => {
  const { assistant, context, listeners, readerFrame, recognitions, readerMessages, aiRequests } =
    createReaderAssistantContext({ readerView: true });
  const welcome = 'Hi, I see you have opened Nemesis at Raynham Parva. Want me to read or shall we talk about it first?';
  let now = 1000;
  const recordRequest = context.fetch;
  context.fetch = async (url, options) => {
    if (url === '/api/groq') {
      await recordRequest(url, options);
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ reply: 'Sure, we can talk about the mystery.' })
      };
    }
    return {
      ok: false,
      status: 503,
      headers: { get: () => '' },
      json: async () => ({ error: 'Test speech fallback.' })
    };
  };
  context.Date = class MockDate extends Date {
    static now() { return now; }
  };

  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 40 }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:assistant-voice-state', state: 'speaking', text: welcome }
  });
  recognitions[0].onresult({
    results: [[{
      transcript: 'Hi I see you have opened Nemesis at random parva want me to read or shall we talk about it first'
    }]]
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:assistant-voice-state', state: 'ended', text: welcome }
  });
  now += 5000;
  recognitions[0].onend();

  assert.equal(aiRequests(), 0);
  assert.equal(readerMessages.some(({ message }) => message.type === 'yourbook:get-book-context'), false);

  recognitions[1].onresult({
    results: [[{ transcript: 'Can we talk about it?' }]]
  });
  recognitions[1].onend();
  await new Promise(resolve => setImmediate(resolve));
  const contextRequest = readerMessages.find(({ message }) =>
    message.type === 'yourbook:get-book-context'
  ).message;
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:book-context',
      requestId: contextRequest.requestId,
      title: 'Test Book',
      scope: 'relevant',
      text: 'The book explores a mystery in an English village.'
    }
  });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(aiRequests(), 1);
});

test('stop, wait, and pause interrupt active Reader audio despite echoed book text', async () => {
  const echoedBookText = 'The narrator says wait, stop, and pause before reading.';
  for (const command of ['stop', 'wait', 'pause']) {
    const {
      assistant,
      context,
      listeners,
      readerFrame,
      readerMessages,
      recognitions,
      aiRequests
    } = createReaderAssistantContext({ browserSpeech: true, readerView: true });
    context.fetch = async url => url === '/api/tts'
      ? {
        ok: false,
        status: 503,
        json: async () => ({ error: 'Test speech fallback.' })
      }
      : undefined;
    listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
    listeners.message({
      origin: 'http://localhost:3000',
      source: readerFrame.contentWindow,
      data: { type: 'yourbook:book-ready', pageCount: 40 }
    });
    listeners.message({
      origin: 'http://localhost:3000',
      source: readerFrame.contentWindow,
      data: { type: 'yourbook:reader-tts-state', state: 'started', runId: 1 }
    });
    listeners.message({
      origin: 'http://localhost:3000',
      source: readerFrame.contentWindow,
      data: {
        type: 'yourbook:reader-tts-state',
        state: 'segment',
        runId: 1,
        readerPath: 'book-tts',
        pageNumber: 8,
        segmentIndex: 2,
        text: echoedBookText,
        paragraphText: echoedBookText
      }
    });
    listeners.message({
      origin: 'http://localhost:3000',
      source: readerFrame.contentWindow,
      data: { type: 'yourbook:reader-tts-state', state: 'playing', runId: 1 }
    });
    recognitions[0].onend();

    const readingRecognition = recognitions[1];
    assert.equal(readingRecognition.continuous, true);
    assert.equal(readingRecognition.interimResults, true);
    readingRecognition.onresult({
      resultIndex: 1,
      results: [
        [{ transcript: 'The narrator says wait stop and pause before reading' }],
        [{ transcript: command }]
      ]
    });

    assert.equal(assistant.state.reading, false, command);
    assert.ok(readerMessages.some(({ message }) =>
      message.type === 'yourbook:pause-book-reading'
    ), command);
    readingRecognition.onend();
    await new Promise(resolve => setTimeout(resolve, 5));

    assert.equal(aiRequests(), 0, command);
    assert.equal(readerMessages.some(({ message }) =>
      message.type === 'yourbook:get-book-context'
    ), false, command);
  }
});

test('echo-cancelled microphone activity pauses active reading and passes the question to Amani', async () => {
  const { assistant, context, listeners, readerFrame, readerMessages, recognitions } =
    createReaderAssistantContext({ readerView: true });
  let now = 1000;
  let userSpeaking = false;
  let microphoneFrame;
  const constraints = [];
  const track = { stopped: false, stop() { this.stopped = true; } };
  const stream = { getTracks: () => [track] };
  const analyser = {
    fftSize: 1024,
    getFloatTimeDomainData(samples) {
      samples.fill(userSpeaking ? 0.08 : 0);
    }
  };
  class MockAudioContext {
    state = 'running';
    createAnalyser() { return analyser; }
    createMediaStreamSource() { return { connect() {} }; }
    async close() { this.state = 'closed'; }
  }
  context.Date = class MockDate extends Date {
    static now() { return now; }
  };
  context.navigator.mediaDevices = {
    async getUserMedia(options) {
      constraints.push(options);
      return stream;
    }
  };
  context.window.AudioContext = MockAudioContext;
  context.window.requestAnimationFrame = callback => {
    microphoneFrame = callback;
    return 1;
  };
  context.window.cancelAnimationFrame = () => {};
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 40 }
  });
  for (const state of ['started', 'segment', 'playing']) {
    listeners.message({
      origin: 'http://localhost:3000',
      source: readerFrame.contentWindow,
      data: {
        type: 'yourbook:reader-tts-state',
        state,
        runId: 1,
        pageNumber: 8,
        segmentIndex: 2,
        text: 'She tested the bridge with a careful step.'
      }
    });
  }
  recognitions[0].onend();
  await new Promise(resolve => setImmediate(resolve));

  const readingRecognition = recognitions[1];
  assert.equal(recognitions[0].stopCount, 1);
  assert.equal(readingRecognition.continuous, true);
  assert.equal(readingRecognition.interimResults, true);
  assert.equal(constraints[0].audio.echoCancellation, true);
  assert.equal(constraints[0].audio.noiseSuppression, true);
  assert.equal(typeof microphoneFrame, 'function');

  const echoedResult = [{ transcript: 'She tested the bridge with a careful step.' }];
  echoedResult.isFinal = true;
  readingRecognition.onresult({ results: [echoedResult] });
  userSpeaking = true;
  for (let frame = 0; frame < 10; frame += 1) {
    now += 20;
    const sampleFrame = microphoneFrame;
    sampleFrame();
  }
  assert.equal(assistant.state.reading, false);
  assert.ok(readerMessages.some(({ message }) =>
    message.type === 'yourbook:pause-book-reading'
  ));

  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:reader-tts-state',
      state: 'paused',
      runId: 1,
      playbackPosition: { currentTime: 3.25, duration: 8.5 }
    }
  });
  assert.equal(track.stopped, true);

  readingRecognition.onresult({
    resultIndex: 1,
    results: [
      echoedResult,
      Object.assign([{ transcript: 'What does that word mean?' }], { isFinal: true })
    ]
  });
  readingRecognition.onend();
  await new Promise(resolve => setImmediate(resolve));
  const contextRequest = readerMessages.find(({ message }) =>
    message.type === 'yourbook:get-book-context'
  ).message;
  assert.equal(contextRequest.prompt, 'What does that word mean?');
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:book-context',
      requestId: contextRequest.requestId,
      error: 'Test cleanup.'
    }
  });
});

test('Amani gives the short reading guidance before starting the Reader locally', async () => {
  const { assistant, context, listeners, readerFrame, readerMessages, recognitions, spokenReplies, aiRequests } =
    createReaderAssistantContext({ browserSpeech: true, readerView: true });
  const events = [];
  context.window.YourBookBrowserTTS.speak = async (text, options) => {
    spokenReplies.push(text);
    events.push('guidance-started');
    options.onStart?.();
    await Promise.resolve();
    events.push('guidance-finished');
  };
  readerFrame.contentWindow.postMessage = (message, origin) => {
    events.push(message.type);
    readerMessages.push({ message, origin });
  };
  context.fetch = async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Test speech fallback.' })
  });
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 40 }
  });

  recognitions[0].onresult({ results: [[{ transcript: 'Read page five for me' }]] });
  recognitions[0].onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(spokenReplies[0],
    "I'm going to read this page for you. If you want me to stop, just say 'stop' or 'wait'. If you want to continue later, simply say 'continue'.");
  assert.deepEqual(events.slice(0, 3), [
    'guidance-started',
    'guidance-finished',
    'yourbook:read-book-page'
  ]);
  assert.ok(readerMessages.some(({ message }) =>
    message.type === 'yourbook:read-book-page' && message.pageNumber === 5
  ));
  assert.equal(aiRequests(), 0);
});

test('waiting during reading guidance delays its Reader start until continue', async () => {
  const { context, listeners, readerFrame, readerMessages, recognitions } =
    createReaderAssistantContext({ browserSpeech: true, readerView: true });
  context.fetch = async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Test speech fallback.' })
  });
  context.window.YourBookBrowserTTS.speak = (text, options) => {
    options.onStart?.();
    if (text.startsWith("I'm going to read")) {
      return new Promise(resolve => {
        options.signal.addEventListener('abort', () => resolve(), { once: true });
      });
    }
    return Promise.resolve();
  };
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 40 }
  });

  recognitions[0].onresult({ results: [[{ transcript: 'Read page five for me' }]] });
  recognitions[0].onend();
  await new Promise(resolve => setTimeout(resolve, 5));
  const guidanceRecognition = recognitions[recognitions.length - 1];
  guidanceRecognition.onresult({ results: [[{ transcript: 'Wait' }]] });
  guidanceRecognition.onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(readerMessages.some(({ message }) =>
    message.type === 'yourbook:read-book-page'
  ), false);
  assert.equal(readerMessages.some(({ message }) =>
    message.type === 'yourbook:get-book-context'
  ), false);
  const continuationRecognition = recognitions[recognitions.length - 1];
  continuationRecognition.onresult({ results: [[{ transcript: 'Continue' }]] });
  continuationRecognition.onend();

  assert.ok(readerMessages.some(({ message }) =>
    message.type === 'yourbook:read-book-page' && message.pageNumber === 5
  ));
  assert.equal(readerMessages.some(({ message }) =>
    message.type === 'yourbook:resume-book-reading'
  ), false);
});

test('Reader assistant waits locally and resumes only after an explicit continue request', async () => {
  const {
    assistant,
    context,
    listeners,
    readerFrame,
    readerMessages,
    recognitions,
    aiRequests,
    spokenReplies
  } = createReaderAssistantContext({ browserSpeech: true, readerView: true });
  context.fetch = async () => ({
    ok: false,
    status: 503,
    json: async () => ({ error: 'Test speech fallback.' })
  });

  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 40 }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'started', runId: 1 }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:reader-tts-state',
      state: 'segment',
      runId: 1,
      readerPath: 'book-tts',
      pageNumber: 8,
      segmentIndex: 2,
      text: 'The current sentence continues here.',
      paragraphText: 'The current sentence continues here.'
    }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'playing', runId: 1 }
  });
  recognitions[0].onend();
  const readingRecognition = recognitions[1];
  assert.equal(readingRecognition.continuous, true);

  readingRecognition.onresult({ results: [[{ transcript: 'Can you please wait?' }]] });
  assert.ok(readerMessages.some(({ message }) => message.type === 'yourbook:pause-book-reading'));
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:reader-tts-state',
      state: 'paused',
      runId: 1,
      playbackPosition: { currentTime: 3.25, duration: 8.5 }
    }
  });
  readingRecognition.onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.equal(assistant.state.waitingForContinue, true);
  assert.equal(assistant.state.reading, false);
  assert.match(spokenReplies[0], /I’ll wait until you tell me to continue/);
  assert.equal(readerMessages.some(({ message }) => message.type === 'yourbook:get-book-context'), false);
  assert.equal(aiRequests(), 0);
  assert.equal(readerMessages.some(({ message }) => message.type === 'yourbook:resume-book-reading'), false);

  const longWaitRecognition = recognitions[recognitions.length - 1];
  longWaitRecognition.onresult({
    results: [[{ transcript: "I'm doing something. I'll tell you when to continue." }]]
  });
  longWaitRecognition.onend();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(assistant.state.waitingForContinue, true);
  assert.equal(readerMessages.some(({ message }) => message.type === 'yourbook:resume-book-reading'), false);
  assert.match(spokenReplies[1], /I’ll wait until you tell me to continue/);

  const stopRecognition = recognitions[recognitions.length - 1];
  stopRecognition.onresult({ results: [[{ transcript: 'Stop' }]] });
  stopRecognition.onend();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal(assistant.state.waitingForContinue, true);
  assert.match(spokenReplies[2], /I’ve paused the reading. I’m listening/);
  assert.equal(readerMessages.some(({ message }) => message.type === 'yourbook:resume-book-reading'), false);

  const continuationRecognition = recognitions[recognitions.length - 1];
  continuationRecognition.onresult({
    results: [[{ transcript: 'Okay, continue reading' }]]
  });
  continuationRecognition.onend();

  assert.equal(assistant.state.waitingForContinue, false);
  assert.ok(readerMessages.some(({ message }) => message.type === 'yourbook:resume-book-reading'));
  assert.equal(aiRequests(), 0);
});

test('Reader assistant answers from the live passage and waits for an explicit resume', async () => {
  const { assistant, context, listeners, readerFrame, readerMessages, recognitions } =
    createReaderAssistantContext();
  const aiRequests = [];
  class MockAudio {
    play() {
      queueMicrotask(() => this.onended?.());
      return Promise.resolve();
    }
    pause() {}
  }
  context.Audio = MockAudio;
  context.URL = {
    createObjectURL: () => 'blob:reader-followup',
    revokeObjectURL() {}
  };
  context.fetch = async (url, options) => {
    if (url === '/api/groq') {
      aiRequests.push(JSON.parse(options.body));
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        json: async () => ({ choices: [{ message: { content: 'It means she was testing the other person.' } }] })
      };
    }
    return { ok: true, blob: async () => ({}) };
  };
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 40 }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'started', runId: 1 }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'playing', runId: 1 }
  });
  recognitions[0].onend();
  const readingRecognition = recognitions[1];
  assert.equal(readingRecognition.continuous, true);
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:reader-tts-state',
      state: 'segment',
      runId: 1,
      readerPath: 'book-tts',
      pageNumber: 8,
      segmentIndex: 2,
      segmentCount: 6,
      text: 'She tested the bridge with a careful step.',
      paragraphText: 'The traveler reached the bridge. She tested the bridge with a careful step.'
    }
  });
  readingRecognition.onresult({
    results: [[{ transcript: 'What does that word mean?' }]]
  });
  assert.ok(readerMessages.some(({ message }) => message.type === 'yourbook:pause-book-reading'));
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:reader-tts-state',
      state: 'paused',
      runId: 1,
      playbackPosition: { currentTime: 3.25, duration: 8.5 }
    }
  });
  readingRecognition.onend();

  const contextRequest = readerMessages.find(({ message }) => message.type === 'yourbook:get-book-context').message;
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:book-context',
      requestId: contextRequest.requestId,
      title: 'Test Book',
      scope: 'page',
      text: 'Page eight is about the traveler crossing a bridge.'
    }
  });

  await new Promise(resolve => setTimeout(resolve, 20));
  assert.match(aiRequests[0].messages[0].content, /She tested the bridge with a careful step/);
  assert.match(aiRequests[0].messages[0].content, /The traveler reached the bridge/);
  assert.match(aiRequests[0].messages[0].content, /3\.25 seconds of 8\.50 seconds/);
  assert.equal(readerMessages.some(({ message }) =>
    ['yourbook:read-book-page', 'yourbook:resume-book-reading'].includes(message.type)
  ), false);
  assert.equal(assistant.state.reading, false);
  assert.equal(assistant.state.readerStarting, false);

  const continuationRecognition = recognitions[recognitions.length - 1];
  continuationRecognition.onresult({
    results: [[{ transcript: 'Okay, continue reading' }]]
  });
  continuationRecognition.onend();
  assert.ok(readerMessages.some(({ message }) => message.type === 'yourbook:resume-book-reading'));
  assert.equal(assistant.state.readerStarting, true);
});

test('landing and Reader assistants keep separate widgets and runtime state', () => {
  const { assistant, elements, listeners } = createReaderAssistantContext();
  const otherInstance = createReaderAssistantContext().assistant;

  assert.match(practiceHtml, /<canvas id="bookFinderWaveCanvas"/);
  assert.match(practiceHtml, /<canvas id="bookReaderAssistantWaveCanvas"/);
  assert.doesNotMatch(readerAssistantSource, /\bbookFinder(?:WaveCanvas|WavePhase|WaveVolume)?\b/);
  const submitStart = source.indexOf('async function submitBookFinderTurn(');
  const submitEnd = source.indexOf('\nfunction updateBookFinderOrbState()', submitStart);
  assert.doesNotMatch(source.slice(submitStart, submitEnd), /currentView\.name === 'book-reader'/);
  assert.equal(assistant.state.active, false);
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  assert.equal(elements.bookReaderAssistantWidget.hidden, false);
  assert.equal(assistant.state.active, true);
  assert.equal(otherInstance.state.active, false);
});

test('Reader assistant confirms reading only after the Reader starts playback', async () => {
  const { assistant, elements, listeners, readerFrame, recognitions, readerMessages, aiRequests } =
    createReaderAssistantContext({ browserSpeech: true });

  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners['yourbook:reader-book-state']({ detail: { loaded: true, pageCount: 80 } });
  recognitions[0].onresult({ results: [[{ transcript: 'Go to page 45 and read it.' }]] });
  recognitions[0].onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.deepEqual(
    JSON.parse(JSON.stringify(readerMessages)),
    [{
      message: { type: 'yourbook:read-book-page', pageNumber: 45 },
      origin: 'http://localhost:3000'
    }]
  );
  assert.equal(assistant.state.reading, false);
  assert.equal(assistant.state.readerStarting, true);
  assert.equal(aiRequests(), 0);

  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'playing', runId: 1, pageNumber: 45 }
  });
  assert.equal(assistant.state.reading, true);
  assert.equal(assistant.state.readerStarting, false);

  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:reader-tts-state',
      state: 'error',
      runId: 2,
      message: 'ElevenLabs could not start.'
    }
  });
  assert.equal(assistant.state.reading, false);
  assert.match(elements.bookReaderAssistantLauncher.title, /ElevenLabs could not start/);
});

test('Reader assistant deduplicates repeated spoken page commands without losing listening', () => {
  const { assistant, listeners, recognitions, readerMessages, aiRequests } = createReaderAssistantContext();

  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners['yourbook:reader-book-state']({ detail: { loaded: true, pageCount: 80 } });
  recognitions[0].onresult({ results: [[{ transcript: 'Can you go two page?' }]] });
  recognitions[0].onend();
  recognitions[1].onresult({ results: [[{ transcript: 'Go to page 2' }]] });
  recognitions[1].onend();

  assert.deepEqual(
    JSON.parse(JSON.stringify(readerMessages)),
    [{
      message: { type: 'yourbook:navigate-book-page', pageNumber: 2 },
      origin: 'http://localhost:3000'
    }]
  );
  assert.equal(assistant.state.listening, true);
  assert.equal(aiRequests(), 0);
});

test('Reader assistant handles an unclear page-navigation request locally', () => {
  const { assistant, elements, listeners, recognitions, readerMessages, aiRequests } =
    createReaderAssistantContext();

  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners['yourbook:reader-book-state']({ detail: { loaded: true, pageCount: 80 } });
  recognitions[0].onresult({ results: [[{ transcript: 'Go to page' }]] });
  recognitions[0].onend();

  assert.deepEqual(readerMessages, []);
  assert.match(elements.bookReaderAssistantLauncher.title, /couldn’t make out the page number/i);
  assert.equal(assistant.state.listening, true);
  assert.equal(aiRequests(), 0);
});

test('Reader assistant replays its last spoken answer without AI or book retrieval', async () => {
  const { assistant, context, listeners, recognitions, readerMessages, spokenReplies } =
    createReaderAssistantContext({ browserSpeech: true });
  const requests = [];
  const playedAudio = [];
  let audioUrlId = 0;
  const answerAudio = { type: 'saved-answer-audio' };
  class MockAudio {
    constructor(url) { this.url = url; }
    play() {
      playedAudio.push(this.url);
      queueMicrotask(() => this.onended?.());
      return Promise.resolve();
    }
    pause() {}
  }
  context.Audio = MockAudio;
  context.URL = {
    createObjectURL: () => `blob:answer-${++audioUrlId}`,
    revokeObjectURL() {}
  };
  context.fetch = async url => {
    requests.push(url);
    return { ok: true, blob: async () => answerAudio };
  };
  const answer = 'The village hides several secrets. They slowly connect.\n\n'
    + 'The final clue changes everything. The ending reframes the whole story.';
  assert.equal(await assistant.speakReply(answer), true);

  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  recognitions[0].onresult({ results: [[{ transcript: 'Can you repeat what you said?' }]] });
  recognitions[0].onend();
  await new Promise(resolve => setImmediate(resolve));
  await assistant.repeatLastAssistantResponse('last-sentence');
  await assistant.repeatLastAssistantResponse('last-section');
  await assistant.repeatLastAssistantResponse('full');

  assert.deepEqual(spokenReplies, [
    'The ending reframes the whole story.',
    'The final clue changes everything. The ending reframes the whole story.'
  ]);
  assert.deepEqual(playedAudio, ['blob:answer-1', 'blob:answer-2', 'blob:answer-3']);
  assert.deepEqual(requests, ['/api/tts']);
  assert.equal(readerMessages.some(({ message }) =>
    message.type === 'yourbook:get-book-context'
  ), false);
});

test('Reader assistant routes “read this page” to the Reader without retrieving book context', async () => {
  const { assistant, listeners, recognitions, readerMessages, aiRequests } =
    createReaderAssistantContext({ browserSpeech: true });

  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners['yourbook:reader-book-state']({ detail: { loaded: true, pageCount: 80 } });
  recognitions[0].onresult({ results: [[{ transcript: 'Can you read this page for me?' }]] });
  recognitions[0].onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.deepEqual(
    JSON.parse(JSON.stringify(readerMessages)),
    [{
      message: { type: 'yourbook:read-current-book-page' },
      origin: 'http://localhost:3000'
    }]
  );
  assert.equal(assistant.state.reading, false);
  assert.equal(assistant.state.readerStarting, true);
  assert.equal(aiRequests(), 0);
});

test('Reader assistant sends “page before for me” directly to the Reader', async () => {
  const { assistant, listeners, recognitions, readerMessages, aiRequests } =
    createReaderAssistantContext({ browserSpeech: true });

  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners['yourbook:reader-book-state']({ detail: { loaded: true, pageCount: 80 } });
  recognitions[0].onresult({ results: [[{ transcript: 'Page before for me' }]] });
  recognitions[0].onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.deepEqual(
    JSON.parse(JSON.stringify(readerMessages)),
    [{
      message: { type: 'yourbook:read-relative-book-page', direction: 'previous' },
      origin: 'http://localhost:3000'
    }]
  );
  assert.equal(aiRequests(), 0);
  assert.equal(assistant.state.readerStarting, true);
});

test('Reader assistant sends a bare page selection to the Reader after asking where to read', async () => {
  const {
    assistant,
    listeners,
    recognitions,
    readerMessages,
    aiRequests,
    spokenReplies
  } = createReaderAssistantContext({ browserSpeech: true });

  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners['yourbook:reader-book-state']({ detail: { loaded: true, pageCount: 80 } });

  recognitions[0].onresult({ results: [[{ transcript: 'Want me to read' }]] });
  recognitions[0].onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.deepEqual(spokenReplies, ['Which page or chapter should I read?']);
  assert.equal(
    assistant.getConversationHistory().slice(-1)[0].content,
    'Which page or chapter should I read?'
  );
  assert.equal(aiRequests(), 0);
  assert.equal(readerMessages.some(({ message }) => message.type === 'yourbook:get-book-context'), false);

  recognitions[1].onresult({ results: [[{ transcript: 'Page three' }]] });
  recognitions[1].onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.deepEqual(
    JSON.parse(JSON.stringify(readerMessages)),
    [{
      message: { type: 'yourbook:read-book-page', pageNumber: 3 },
      origin: 'http://localhost:3000'
    }]
  );
  assert.equal(aiRequests(), 0);
  assert.equal(readerMessages.some(({ message }) => message.type === 'yourbook:get-book-context'), false);
  assert.equal(assistant.state.readerStarting, true);
});

test('Reader assistant routes a page choice from its reading-or-discussion offer to the Reader', async () => {
  const {
    assistant,
    context,
    listeners,
    recognitions,
    readerFrame,
    readerMessages,
    spokenReplies
  } = createReaderAssistantContext({ browserSpeech: true });
  const groqRequests = [];
  context.fetch = async (url, options = {}) => {
    if (url === '/api/groq') {
      groqRequests.push(JSON.parse(options.body));
      return {
        ok: true,
        headers: { get: () => 'application/json' },
        async json() {
          return {
            choices: [{
              message: {
                content: 'What would you like to do first—want me to read a section, or chat about it?'
              }
            }]
          };
        }
      };
    }
    if (url === '/api/tts') {
      return {
        ok: false,
        status: 503,
        headers: { get: () => null },
        async json() { return { error: 'TTS unavailable in this test.' }; }
      };
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  const waitFor = async predicate => {
    const deadline = Date.now() + 1000;
    while (!predicate() && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(predicate(), true, 'The expected Reader Assistant step did not complete.');
  };

  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners['yourbook:reader-book-state']({ detail: { loaded: true, pageCount: 80 } });
  recognitions[0].onresult({
    results: [[{ transcript: 'Want me to read or shall we talk about it first?' }]]
  });
  recognitions[0].onend();

  const contextRequest = readerMessages.find(({ message }) =>
    message.type === 'yourbook:get-book-context'
  ).message;
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:book-context',
      requestId: contextRequest.requestId,
      title: 'Test Book',
      scope: 'overview',
      text: 'A short description of the test book.'
    }
  });
  await waitFor(() => spokenReplies.length === 1);
  assert.match(spokenReplies[0], /read a section, or chat about it/i);
  assert.equal(groqRequests.length, 1);

  recognitions[1].onresult({ results: [[{ transcript: 'Week page five' }]] });
  recognitions[1].onend();
  await waitFor(() => readerMessages.some(({ message }) =>
    message.type === 'yourbook:read-book-page' && message.pageNumber === 5
  ));

  assert.equal(readerMessages.filter(({ message }) =>
    message.type === 'yourbook:read-book-page' && message.pageNumber === 5
  ).length, 1);
  assert.equal(readerMessages.filter(({ message }) =>
    message.type === 'yourbook:get-book-context'
  ).length, 1);
  assert.equal(groqRequests.length, 1);
  assert.equal(assistant.state.readerStarting, true);
});

test('Reader assistant routes next-paragraph requests with the actual Reader cursor', async () => {
  const { assistant, listeners, recognitions, readerFrame, readerMessages, aiRequests } =
    createReaderAssistantContext({ browserSpeech: true });
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 80 }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:reader-tts-state',
      state: 'segment',
      runId: 1,
      readerPath: 'book-tts',
      pageNumber: 12,
      segmentIndex: 2,
      segmentStart: 1400,
      text: 'The current text.',
      paragraphText: 'The complete current paragraph.'
    }
  });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'playing', runId: 1 }
  });
  recognitions[0].onend();
  await new Promise(resolve => setTimeout(resolve, 10));
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:reader-tts-state', state: 'playing', runId: 2 }
  });
  recognitions[recognitions.length - 1].onend();
  const readingRecognition = recognitions[recognitions.length - 1];
  readingRecognition.onresult({ results: [[{ transcript: 'Read the next paragraph.' }]] });
  readingRecognition.onend();
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.ok(readerMessages.some(({ message }) =>
    message.type === 'yourbook:pause-book-reading'
  ));
  assert.ok(readerMessages.some(({ message }) =>
    message.type === 'yourbook:read-book-paragraph'
      && message.direction === 'next'
      && message.pageNumber === 12
      && message.startOffset === 1400
  ));
  assert.equal(aiRequests(), 0);
});

test('Reader assistant explains rate limits and uses the retry-after delay', async () => {
  const { context, elements, listeners, readerFrame, readerMessages, recognitions } =
    createReaderAssistantContext();
  context.fetch = async () => ({
    ok: false,
    status: 429,
    headers: { get: name => name === 'retry-after' ? '6' : 'application/json' },
    json: async () => ({ error: 'The AI service is rate limited.' })
  });
  listeners['yourbook:app-view-changed']({ detail: { view: 'book-reader' } });
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: { type: 'yourbook:book-ready', pageCount: 20 }
  });
  recognitions[0].onresult({ results: [[{ transcript: 'Who are the main characters?' }]] });
  recognitions[0].onend();

  const contextRequest = readerMessages.find(({ message }) =>
    message.type === 'yourbook:get-book-context'
  ).message;
  listeners.message({
    origin: 'http://localhost:3000',
    source: readerFrame.contentWindow,
    data: {
      type: 'yourbook:book-context',
      requestId: contextRequest.requestId,
      title: 'Test Book',
      scope: 'relevant',
      text: 'Chapter notes and relevant passages.'
    }
  });
  await new Promise(resolve => setTimeout(resolve, 10));

  assert.match(elements.bookReaderAssistantLauncher.title, /rate limited.*6 seconds/i);
});

test('AI launchers are available only in their own views and the page-guide header action is absent', () => {
  const visibilityStart = source.indexOf('function syncBookFinderVisibility()');
  const visibilityEnd = source.indexOf('\nasync function startBookFinderConversation()', visibilityStart);
  assert.match(source.slice(visibilityStart, visibilityEnd), /currentView\.name === 'library'/);
  assert.match(practiceHtml, /<canvas id="bookFinderWaveCanvas"/);
  assert.match(practiceHtml, /<canvas id="bookReaderAssistantWaveCanvas"/);
  assert.doesNotMatch(readerViewSource, /bookPageAssistantAction|AI page guide/);
});
