(() => {
  const READER_ASSISTANT_RULES = globalThis.BookAiRules.openBookAssistant;
  const COMMAND_PATTERNS = READER_ASSISTANT_RULES.commandPatterns;
  const READER_ASSISTANT_CONFIG = Object.freeze({
    chatEndpoint: '/api/groq',
    maxTokens: 180,
    temperature: 0.6,
    maxHistoryMessages: 10,
    contextTimeoutMs: 12000,
    canvasSize: 72,
    waveColors: ['#c5ecff', '#65b9f1', '#1d527f'],
    ttsProvider: READER_ASSISTANT_RULES.readerAssistant.ttsProvider,
    systemPrompt: READER_ASSISTANT_RULES.readerAssistant.systemPrompt
  });
  const AMANI_HISTORY_KEY = 'yourbookAmaniConversation';
  const READER_NAME_KEY = 'readerName';
  const BOOK_FINDER_NAME_KEY = 'yourbookBookFinderName';
  const state = {
    viewActive: false,
    active: false,
    busy: false,
    listening: false,
    speaking: false,
    reading: false,
    readerStarting: false,
    readerSegment: null,
    interruptedReading: null,
    readerAwaitingPermission: false,
    readerRunId: 0,
    readingGuidanceSpoken: false,
    pendingReaderCommand: null,
    deferredReaderCommand: null,
    readerGuidanceToken: 0,
    bookLoaded: false,
    pageCount: 0,
    awaitingReadLocation: false,
    waitingForContinue: false,
    error: '',
    recognition: null,
    monitoring: false,
    requestController: null,
    speechController: null,
    audio: null,
    speechText: '',
    externalSpeechText: '',
    externalSpeechActive: false,
    lastExternalSpeechEndedAt: 0,
    lastSpeechEndedAt: 0,
    lastReaderSpeechEndedAt: 0,
    lastAssistantResponse: '',
    lastSpokenResponse: '',
    lastAssistantAudioBlob: null,
    readerText: '',
    contextRequests: new Map(),
    history: readAmaniConversationHistory(),
    lastReadingCommandKey: '',
    lastReadingCommandAt: 0,
    lastTranslationCommandKey: '',
    lastTranslationCommandAt: 0,
    activeTranslation: null,
    translationRequests: new Map(),
    phase: 0,
    volume: 0
  };
  const launcher = document.getElementById('bookReaderAssistantLauncher');
  const canvas = document.getElementById('bookReaderAssistantWaveCanvas');
  const widget = document.getElementById('bookReaderAssistantWidget');
  const recognitionConstructor = window.SpeechRecognition || window.webkitSpeechRecognition;
  const synthesis = window.speechSynthesis;
  const VOICE_LANGUAGE_KEY = 'yourbookVoiceLanguage';
  const voiceLanguages = READER_ASSISTANT_RULES.voiceLanguages || [];
  const READER_START_GUIDANCE = "I'm going to read this page for you. If you want me to stop, just say 'stop' or 'wait'. If you want to continue later, simply say 'continue'.";
  const EXTERNAL_SPEECH_ECHO_GRACE_MS = 10000;
  const READER_VOICE_ACTIVITY_MS = 120;
  let interruptionMonitor = null;
  let interruptionMonitorPromise = null;
  let interruptionMonitorGeneration = 0;
  let interruptionMonitorUnavailable = false;
  let onReaderSpeechDetected = null;
  let recognitionSwitching = false;

  function getVoiceLanguagePreference() {
    if (typeof localStorage === 'undefined') return 'auto';
    try {
      return localStorage.getItem(VOICE_LANGUAGE_KEY) || 'auto';
    } catch (error) {
      console.warn('Voice language preference could not be read:', error);
      return 'auto';
    }
  }

  function readAmaniConversationHistory() {
    if (typeof localStorage === 'undefined') return [];
    try {
      const history = JSON.parse(localStorage.getItem(AMANI_HISTORY_KEY) || '[]');
      if (!Array.isArray(history)) return [];
      return history
        .filter(message => ['user', 'assistant'].includes(message?.role)
          && typeof message.content === 'string'
          && message.content.trim())
        .map(message => ({ role: message.role, content: message.content.trim().slice(0, 4000) }))
        .slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
    } catch (error) {
      console.warn('Amani conversation history could not be loaded:', error);
      return [];
    }
  }

  function saveAmaniConversationHistory() {
    try {
      localStorage.setItem(
        AMANI_HISTORY_KEY,
        JSON.stringify(state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages))
      );
    } catch (error) {
      console.error('Amani conversation history could not be saved:', error);
    }
  }

  function getSavedReaderName() {
    if (typeof localStorage === 'undefined') return '';
    try {
      const savedName = localStorage.getItem(READER_NAME_KEY);
      if (savedName) return savedName.trim().slice(0, 40);
      const bookFinderName = JSON.parse(localStorage.getItem(BOOK_FINDER_NAME_KEY) || '""');
      return String(bookFinderName || '').trim().slice(0, 40);
    } catch (error) {
      console.warn('The saved reader name could not be loaded:', error);
      return '';
    }
  }

  function requestReaderTranslation(command) {
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    state.busy = true;
    state.error = '';
    updateLauncher();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        state.translationRequests.delete(requestId);
        state.busy = false;
        reject(new Error('The translation did not finish in time.'));
        updateLauncher();
      }, 1800000);
      state.translationRequests.set(requestId, { resolve, reject, timeout });
      if (!postToReader({
        type: 'yourbook:translate-book-passage',
        requestId,
        ...command
      })) {
        clearTimeout(timeout);
        state.translationRequests.delete(requestId);
        state.busy = false;
        reject(new Error(state.error || 'Could not retrieve text from the open book.'));
        updateLauncher();
      }
    });
  }

  async function handleTranslationCommand(transcript, command) {
    if (command.error) {
      state.error = command.error;
      updateLauncher();
      await speakReply(command.error);
      return;
    }
    const position = state.interruptedReading || state.readerSegment;
    const useReaderPosition = ['paragraph', 'sentence', 'selection', 'current-page', 'next-page'].includes(command.type);
    const payload = {
      scope: command.type,
      targetLanguage: command.targetLanguage,
      ...(command.pageNumber ? { pageNumber: command.pageNumber } : {}),
      ...(command.chapterNumber ? { chapterNumber: command.chapterNumber } : {}),
      ...(command.direction ? { direction: command.direction } : {}),
      ...(position && useReaderPosition ? {
        ...(Number.isSafeInteger(position.pageNumber) ? { pageNumber: position.pageNumber } : {}),
        ...(Number.isSafeInteger(position.segmentStart) ? { startOffset: position.segmentStart } : {}),
        ...(position.text ? { segmentText: position.text } : {})
      } : {})
    };
    const commandKey = JSON.stringify(payload);
    const now = Date.now();
    if (commandKey === state.lastTranslationCommandKey && now - state.lastTranslationCommandAt < 5000) return;
    state.lastTranslationCommandKey = commandKey;
    state.lastTranslationCommandAt = now;
    if (command.pageNumber && state.pageCount && command.pageNumber > state.pageCount) {
      state.error = `Choose a page from 1 to ${state.pageCount}.`;
      updateLauncher();
      await speakReply(state.error);
      return;
    }

    try {
      const result = await requestReaderTranslation(payload);
      const summary = result.scope === 'chapter'
        ? `Chapter ${result.chapterNumber || command.chapterNumber} is translated into ${result.targetLanguage} and ready in the Reader.`
        : result.scope === 'book'
          ? `The book is translated into ${result.targetLanguage} and ready in the Reader.`
          : result.scope === 'paragraph' || result.scope === 'selection'
            ? `That passage is translated into ${result.targetLanguage} and ready in the Reader.`
            : `Page ${result.pageNumber || command.pageNumber || 'current'} is translated into ${result.targetLanguage} and ready in the Reader.`;
      state.history.push({ role: 'user', content: String(transcript || '').trim() });
      state.history.push({ role: 'assistant', content: summary });
      state.history = state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
      saveAmaniConversationHistory();
      await speakReply(summary);
    } catch (error) {
      state.error = error.message;
      updateLauncher();
      await speakReply(`I couldn't translate that passage: ${error.message}`);
    }
  }

  function getVoiceLanguageLabel(code = getVoiceLanguagePreference()) {
    return voiceLanguages.find(language => language.code === code)?.label || code;
  }

  function getReaderFrame() {
    return document.querySelector('#bookReaderFrameMount iframe');
  }

  function updateLauncher() {
    if (!launcher) return;
    launcher.classList.toggle('speaking', state.speaking);
    launcher.classList.toggle('listening', state.listening);
    launcher.classList.toggle('thinking', state.busy);
    const label = state.error
      || (state.reading ? 'Book Reader is reading from the selected page'
        : state.readerStarting ? 'Book Reader is starting playback'
        : state.speaking ? 'Reader assistant is speaking'
          : state.busy ? 'Reader assistant is thinking'
            : state.listening ? 'Reader assistant is listening'
              : state.active ? 'Stop the Reader assistant'
                : 'Start the Reader assistant');
    launcher.setAttribute('aria-label', label);
    launcher.title = state.error || (state.readerStarting ? 'Waiting for Book Reader playback to start'
      : 'Ask about the open book, or say “go to page 12 and read it”');
  }

  function drawReaderWaveLayer(context, size, { baseline, amplitude, frequency, drift, color, opacity }) {
    context.beginPath();
    context.moveTo(0, size);
    for (let x = 0; x <= size; x += 1) {
      const y = baseline
        + Math.sin(x * frequency + state.phase * drift) * amplitude
        + Math.cos(x * frequency * 0.7 - state.phase * drift * 0.6) * amplitude * 0.35;
      context.lineTo(x, y);
    }
    context.lineTo(size, size);
    context.closePath();
    context.globalAlpha = opacity;
    context.fillStyle = color;
    context.fill();
    context.globalAlpha = 1;
  }

  function initializeReaderWave() {
    const context = canvas?.getContext('2d');
    if (!context) return;
    const size = READER_ASSISTANT_CONFIG.canvasSize;
    const pixelRatio = Math.min(window.devicePixelRatio || 1, 2);
    canvas.width = size * pixelRatio;
    canvas.height = size * pixelRatio;
    context.scale(pixelRatio, pixelRatio);
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    function renderFrame() {
      const target = reduceMotion ? 0
        : state.speaking ? 0.76
          : state.listening ? 0.46
            : state.busy ? 0.28 : 0.08;
      state.volume += (target - state.volume) * 0.12;
      if (!reduceMotion) state.phase += 0.035 + state.volume * 0.08;
      context.clearRect(0, 0, size, size);
      const [light, mid, deep] = READER_ASSISTANT_CONFIG.waveColors;
      drawReaderWaveLayer(context, size, {
        baseline: size * 0.66 - state.volume * 12,
        amplitude: 3 + state.volume * 9,
        frequency: 0.085,
        drift: 1.15,
        color: light,
        opacity: 0.56
      });
      drawReaderWaveLayer(context, size, {
        baseline: size * 0.75 - state.volume * 7,
        amplitude: 2 + state.volume * 7,
        frequency: 0.13,
        drift: -1.55,
        color: mid,
        opacity: 0.83
      });
      drawReaderWaveLayer(context, size, {
        baseline: size * 0.84 - state.volume * 4,
        amplitude: 1.5 + state.volume * 5,
        frequency: 0.17,
        drift: 1.9,
        color: deep,
        opacity: 0.94
      });
      if (!reduceMotion) window.requestAnimationFrame(renderFrame);
    }
    renderFrame();
  }

  function parsePageCommand(transcript) {
    const text = normalizeReadingRequest(transcript).toLowerCase();
    if (COMMAND_PATTERNS.stopReading.test(text)) {
      return { type: 'yourbook:pause-book-reading' };
    }
    const wantsRead = COMMAND_PATTERNS.readIntent.test(text);
    const wantsNavigate = COMMAND_PATTERNS.navigationIntent.test(text);
    const pageNumber = READER_ASSISTANT_RULES.parsePageReferenceNumber(text);
    if (pageNumber == null) {
      return wantsNavigate && /\bpages?\b/i.test(text)
        ? { type: 'yourbook:invalid-page-command' }
        : null;
    }
    const readCommand = COMMAND_PATTERNS.readRequestStart.test(text)
      || (wantsNavigate && /\b(?:and|then)\s+read\b/i.test(text));
    if (wantsRead && !readCommand) return null;
    if (!wantsRead && !wantsNavigate) return null;
    return {
      type: wantsRead ? 'yourbook:read-book-page' : 'yourbook:navigate-book-page',
      pageNumber
    };
  }

  function parseReadingCommand(transcript) {
    const text = normalizeReadingRequest(transcript);
    if (COMMAND_PATTERNS.stopReading.test(text)) {
      return { type: 'yourbook:pause-book-reading' };
    }

    const paragraph = text.match(COMMAND_PATTERNS.readParagraph);
    if (paragraph) {
      return {
        type: 'yourbook:read-book-paragraph',
        direction: paragraph[1].toLowerCase() === 'last'
          ? 'previous'
          : paragraph[1].toLowerCase(),
        ...(paragraph[2] ? { pageNumber: Number(paragraph[2]) } : {})
      };
    }

    const pageCommand = parsePageCommand(text);
    if (pageCommand?.type === 'yourbook:read-book-page'
      && COMMAND_PATTERNS.readingCommandStart.test(text)) return pageCommand;

    if (COMMAND_PATTERNS.repeatCurrentSegment.test(text)) {
      return { type: 'yourbook:repeat-book-section' };
    }
    if (COMMAND_PATTERNS.continueReading.test(text)) {
      return { type: 'yourbook:resume-book-reading' };
    }
    if (COMMAND_PATTERNS.readWholeBook.test(text)) {
      return { type: 'yourbook:start-book-reading' };
    }
    if (/^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:read|start reading|begin reading)\s+(?:it|this|that)(?:\s+(?:aloud|out loud))?[.!?,\s]*$/i
      .test(text)) {
      return { type: 'yourbook:read-current-book-page' };
    }
    if (COMMAND_PATTERNS.readCurrentPage.test(text)) {
      return { type: 'yourbook:read-current-book-page' };
    }
    if (COMMAND_PATTERNS.readFromHere.test(text)) {
      return { type: 'yourbook:read-current-book-page' };
    }
    if (COMMAND_PATTERNS.startReading.test(text)) {
      return { type: 'yourbook:start-book-reading' };
    }

    const relativePage = text.match(COMMAND_PATTERNS.readRelativePage);
    if (relativePage) {
      const direction = relativePage[1] || relativePage[2];
      return {
        type: 'yourbook:read-relative-book-page',
        direction: ['next', 'after'].includes(direction.toLowerCase()) ? 'next' : 'previous'
      };
    }

    if (parsePageQuestion(text)) return null;
    if (COMMAND_PATTERNS.readRequestStart.test(text)) {
      return { type: 'yourbook:read-current-book-page' };
    }
    return pageCommand;
  }

  function normalizeReadingRequest(transcript) {
    return String(transcript || '').trim()
      .replace(/^(?:i(?: just)? (?:want|need|would like) you to|i['’]d like you to)\s+/i, '');
  }

  function parseBarePageSelection(transcript) {
    const text = String(transcript || '').trim()
      .replace(/^(?:week|weak|is with)\s+(?=page\b)/i, '')
      .replace(/[.!?,]+$/g, '')
      .replace(/\s+(?:please|for me)$/i, '')
      .trim();
    if (!/^page(?:\s+number)?\s+[\da-z]+(?:[\s-]+(?:and[\s-]+)?[\da-z]+){0,3}$/i.test(text)) {
      return null;
    }
    const pageNumber = READER_ASSISTANT_RULES.parsePageReferenceNumber(text);
    return Number.isSafeInteger(pageNumber) ? pageNumber : null;
  }

  function isIncompleteReadRequest(transcript) {
    const text = String(transcript || '').trim()
      .replace(/[.!?,]+$/g, '')
      .replace(/\s+/g, ' ');
    return /^(?:(?:i(?: just)? (?:want|need|would like) you to|i['’]d like you to|want me to|can you|could you|would you|please)\s+)?read(?:\s+(?:aloud|out loud))?$/i.test(text);
  }

  function assistantAskedForReadLocation(reply) {
    const text = String(reply || '');
    return /\?/.test(text)
      && /\b(?:which|what)\b/i.test(text)
      && /\b(?:read|reading)\b/i.test(text)
      && /\b(?:page|chapter|part|section)\b/i.test(text);
  }

  function parseTranslationCommand(transcript) {
    return READER_ASSISTANT_RULES.parseTranslationCommand(transcript);
  }

  function parseTranslatedPlaybackCommand(transcript) {
    if (!state.activeTranslation) return null;
    const text = String(transcript || '').trim();
    if (/\b(?:original|original version|original text)\b/i.test(text)
      && /\b(?:back|switch|return|read|go)\b/i.test(text)) {
      return { original: true, playbackRate: 1 };
    }
    const isContinue = COMMAND_PATTERNS.continueReading.test(text);
    if (isContinue && !state.interruptedReading
      && state.readerSegment?.readerPath === 'translation') {
      return {
        translateNextPage: true,
        pageNumber: (Number(state.activeTranslation.pageNumber) || 0)
          + Math.max(1, Number(state.activeTranslation.segmentCount) || 1)
      };
    }
    const asksForTranslation = /\b(?:read|play|speak|continue|repeat|say)\b/i.test(text)
      && (/\b(?:translated|translation|in\s+(?:that|the)\s+language)\b/i.test(text)
        || /\b(?:that|the|this)\s+page\b/i.test(text)
        || COMMAND_PATTERNS.repeatCurrentSegment.test(text)
        || COMMAND_PATTERNS.continueReading.test(text));
    if (!asksForTranslation) return null;
    return {
      original: false,
      playbackRate: /\bslow(?:er|ly)?\b/i.test(text) ? 0.75 : 1,
      startSegment: isContinue
        ? Math.max(0, Number(state.interruptedReading?.segmentIndex ?? state.readerSegment?.segmentIndex) || 0)
        : 0,
      startPageIndex: isContinue
        ? Math.max(0, Number(state.interruptedReading?.translationIndex ?? state.readerSegment?.translationIndex) || 0)
        : 0
    };
  }

  function parseReaderPlaybackAction(transcript) {
    const text = String(transcript || '').trim();
    if (COMMAND_PATTERNS.repeatCurrentSegment.test(text)) return 'repeat';
    if (COMMAND_PATTERNS.continueReading.test(text)) return 'continue';
    return null;
  }

  function parseAssistantResponseRepeat(transcript) {
    const text = String(transcript || '').trim();
    if (COMMAND_PATTERNS.repeatAssistantLastSentence.test(text)) return 'last-sentence';
    if (COMMAND_PATTERNS.repeatAssistantLastSection.test(text)) return 'last-section';
    if (COMMAND_PATTERNS.repeatAssistantResponse.test(text)) return 'full';
    return null;
  }

  function getAssistantRepeatText(scope) {
    const response = state.lastAssistantResponse || state.lastSpokenResponse;
    if (!response) return '';
    if (scope === 'last-section') {
      const sections = response.split(/\n\s*\n/).filter(Boolean);
      return (sections[sections.length - 1] || response).trim();
    }
    if (scope === 'last-sentence') {
      const sentences = response.match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
      return (sentences[sentences.length - 1] || response).trim();
    }
    return response;
  }

  async function repeatLastAssistantResponse(scope = 'full') {
    const text = getAssistantRepeatText(scope);
    if (!text) {
      state.error = 'There is no recent spoken answer to repeat yet.';
      updateLauncher();
      if (state.active && state.viewActive) startListening();
      return false;
    }
    const response = state.lastAssistantResponse || state.lastSpokenResponse;
    const previousAssistantResponse = state.lastAssistantResponse;
    const previousSpokenResponse = state.lastSpokenResponse;
    state.error = '';
    const savedAudio = scope === 'full' ? state.lastAssistantAudioBlob : null;
    let completed = false;
    try {
      completed = await speakReply(text, {
        ...(savedAudio ? { savedAudio } : {}),
        browserOnly: !savedAudio
      });
    } finally {
      state.lastAssistantResponse = previousAssistantResponse;
      state.lastSpokenResponse = previousSpokenResponse || (completed ? response : '');
    }
    return completed;
  }

  function parsePageQuestion(transcript) {
    const text = String(transcript || '').trim();
    const pageNumber = READER_ASSISTANT_RULES.parsePageReferenceNumber(text);
    if (pageNumber == null || !COMMAND_PATTERNS.pageQuestionIntent.test(text)) {
      return null;
    }
    return Number.isSafeInteger(pageNumber) && pageNumber > 0
      ? { scope: 'page', pageNumber, navigate: true }
      : null;
  }

  function isBookOverviewRequest(transcript) {
    const text = String(transcript || '');
    return COMMAND_PATTERNS.bookOverviewIntent.test(text);
  }

  function postToReader(message) {
    const frame = getReaderFrame();
    if (!state.bookLoaded || !frame?.contentWindow) {
      state.error = 'The book is still loading. Try your page request again shortly.';
      updateLauncher();
      return false;
    }
    frame.contentWindow.postMessage(message, window.location.origin);
    return true;
  }

  function requestBookContext({ scope, prompt, pageNumber, navigate = false }) {
    const requestId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    state.busy = true;
    state.error = '';
    updateLauncher();
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(() => {
        state.contextRequests.delete(requestId);
        state.busy = false;
        reject(new Error('The open Reader did not return book text in time.'));
        updateLauncher();
      }, READER_ASSISTANT_CONFIG.contextTimeoutMs);
      state.contextRequests.set(requestId, {
        resolve,
        reject,
        timeout
      });
      if (!postToReader({
        type: 'yourbook:get-book-context',
        requestId,
        scope,
        prompt,
        pageNumber,
        navigate
      })) {
        clearTimeout(timeout);
        state.contextRequests.delete(requestId);
        state.busy = false;
        reject(new Error(state.error || 'Could not retrieve text from the open book.'));
        updateLauncher();
      }
    });
  }

  const ECHO_NUMBER_WORDS = new Map([
    ['zero', '0'], ['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'],
    ['five', '5'], ['six', '6'], ['seven', '7'], ['eight', '8'], ['nine', '9'],
    ['ten', '10'], ['eleven', '11'], ['twelve', '12']
  ]);

  function normalizeEchoText(value) {
    return String(value || '')
      .toLowerCase()
      .replace(/[^\p{L}\p{N}]+/gu, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .map(word => ECHO_NUMBER_WORDS.get(word) || word);
  }

  function isReaderPauseCommand(text) {
    const normalized = String(text || '').trim().replace(/\s+/g, ' ');
    return /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:stop|wait|pause)(?:\s+(?:(?:the\s+)?(?:book\s+)?reading|(?:a|one)\s+(?:moment|minute|second)))?[.!?,\s]*$/i
      .test(normalized);
  }

  function getRecentReaderPauseCommand(event) {
    const results = Array.from(event.results || []);
    if (!results.length) return null;
    const latestChangedIndex = Number.isSafeInteger(event.resultIndex)
      ? Math.max(0, Math.min(event.resultIndex, results.length - 1))
      : Math.max(0, results.length - 1);
    const earliestCandidateIndex = Math.max(latestChangedIndex, results.length - 3, 0);
    for (let startIndex = results.length - 1; startIndex >= earliestCandidateIndex; startIndex -= 1) {
      const text = results.slice(startIndex)
        .map(result => result[0]?.transcript || '')
        .join(' ')
        .trim();
      if (isReaderPauseCommand(text)) return { startIndex, text };
    }
    return null;
  }

  function isLikelyOutputEcho(text) {
    const heard = normalizeEchoText(text);
    if (heard.length < 2) return false;
    const recentAssistantSpeech = state.speaking
      || (state.lastSpeechEndedAt > 0 && Date.now() - state.lastSpeechEndedAt < 3000);
    const recentReaderSpeech = state.reading
      || (state.lastReaderSpeechEndedAt > 0 && Date.now() - state.lastReaderSpeechEndedAt < 3000);
    const recentExternalSpeech = state.externalSpeechActive
      || (state.lastExternalSpeechEndedAt > 0
        && Date.now() - state.lastExternalSpeechEndedAt < EXTERNAL_SPEECH_ECHO_GRACE_MS);
    if (recentExternalSpeech && state.externalSpeechText) {
      const externalSource = normalizeEchoText(state.externalSpeechText);
      const externalWords = new Set(externalSource);
      const heardWords = new Set(heard);
      const overlap = heard.filter(word => externalWords.has(word)).length;
      const sourceCoverage = externalSource.length
        ? externalSource.filter(word => heardWords.has(word)).length / externalSource.length
        : 0;
      if (overlap >= Math.max(3, Math.ceil(heard.length * 0.8)) && sourceCoverage >= 0.65) {
        return true;
      }
    }
    const sourceText = [
      recentAssistantSpeech ? state.speechText : '',
      recentReaderSpeech ? state.readerText : ''
    ].filter(Boolean).join(' ');
    const source = normalizeEchoText(sourceText);
    if (!source.length) return false;
    const phrase = heard.join(' ');
    if (source.join(' ').includes(phrase)) return true;
    if (heard.length < 3) return false;
    const sourceWords = new Set(source);
    const overlap = heard.filter(word => sourceWords.has(word)).length;
    return overlap >= Math.max(3, Math.ceil(heard.length * 0.8));
  }

  function isInterruptionSpeech(text) {
    const normalized = String(text || '').trim();
    if (!normalized) return false;
    if ((state.reading || state.readerStarting) && isReaderPauseCommand(normalized)) return true;
    if (isLikelyOutputEcho(normalized)) return false;
    return /^(?:please\s+)?(?:stop|wait|hold on|hang on|pause|no|nope|sorry|excuse me|enough|one second|one sec)\b/i.test(normalized)
      || normalized.split(/\s+/).filter(Boolean).length >= 2;
  }

  function resumeReaderFromPosition(position, action = 'continue') {
    if (!position || !Number.isSafeInteger(position.pageNumber) || position.pageNumber < 1) return false;
    if (action !== 'repeat' && ['book-tts', 'paragraph'].includes(position.readerPath)) {
      if (!postToReader({ type: 'yourbook:resume-book-reading' })) return false;
      state.interruptedReading = null;
      state.waitingForContinue = false;
      state.reading = false;
      state.readerStarting = true;
      state.error = '';
      ensureListeningForOutput();
      updateLauncher();
      return true;
    }
    if (position.readerPath === 'translation' || position.readerPath === 'translation-original') {
      if (!postToReader({
        type: position.readerPath === 'translation-original'
          ? 'yourbook:read-original-translation-content'
          : 'yourbook:read-translated-content',
        startPageIndex: Math.max(0, Number(position.translationIndex) || 0),
        startSegment: action === 'repeat'
          ? 0
          : Math.max(0, Number(position.segmentIndex) || 0),
        playbackRate: 1
      })) return false;
      state.interruptedReading = null;
      state.waitingForContinue = false;
      state.reading = false;
      state.readerStarting = true;
      state.error = '';
      ensureListeningForOutput();
      updateLauncher();
      return true;
    }
    const paragraphPath = position.readerPath === 'paragraph'
      || (action === 'repeat' && Number.isSafeInteger(position.segmentStart));
    const message = position.readerPath === 'voice-control'
      ? {
        type: action === 'repeat'
          ? 'yourbook:repeat-book-section'
          : 'yourbook:resume-book-reading'
      }
      : paragraphPath
        ? {
          type: 'yourbook:read-book-paragraph',
          pageNumber: position.pageNumber,
          startOffset: position.segmentStart,
          direction: 'current',
          segmentIndex: action === 'repeat' ? 0 : Math.max(0, Number(position.segmentIndex) || 0)
        }
      : {
        type: 'yourbook:read-book-page',
        pageNumber: position.pageNumber,
        segmentIndex: Math.max(0, Number(position.segmentIndex) || 0),
        readerPath: position.readerPath
      };
    if (!postToReader(message)) return false;
    state.interruptedReading = null;
    state.waitingForContinue = false;
    state.reading = false;
    state.readerStarting = true;
    state.error = '';
    ensureListeningForOutput();
    updateLauncher();
    return true;
  }

  function handleReadingCommand(command) {
    if (command.type === 'yourbook:invalid-page-command') {
      state.error = 'I couldn’t make out the page number. Please say “go to page 2.”';
      updateLauncher();
      if (state.active && state.viewActive) startListening();
      return;
    }
    if (command.type === 'yourbook:repeat-book-section' && state.interruptedReading) {
      resumeReaderFromPosition(state.interruptedReading, 'repeat');
      return;
    }
    if (command.type === 'yourbook:resume-book-reading' && state.deferredReaderCommand) {
      const deferredCommand = state.deferredReaderCommand;
      state.deferredReaderCommand = null;
      state.readingGuidanceSpoken = true;
      handleReadingCommand(deferredCommand);
      return;
    }
    if (command.type === 'yourbook:resume-book-reading' && state.interruptedReading) {
      resumeReaderFromPosition(state.interruptedReading);
      return;
    }
    if (command.type !== 'yourbook:resume-book-reading') state.deferredReaderCommand = null;
    if (['yourbook:pause-book-reading', 'yourbook:stop-book-reading'].includes(command.type)) {
      if (state.readerSegment) state.interruptedReading = { ...state.readerSegment };
      state.readerStarting = false;
      state.reading = false;
      postToReader({ type: 'yourbook:pause-book-reading' });
      if (state.active && state.viewActive) startListening();
      updateLauncher();
      return;
    }

    state.waitingForContinue = false;
    state.error = '';
    if (command.pageNumber != null
      && (!Number.isSafeInteger(command.pageNumber)
        || command.pageNumber < 1
        || (state.pageCount > 0 && command.pageNumber > state.pageCount))) {
      state.error = state.pageCount > 0
        ? `Choose a page from 1 to ${state.pageCount}.`
        : 'Choose a page number greater than 0.';
      updateLauncher();
      if (state.active && state.viewActive) startListening();
      return;
    }
    const commandKey = JSON.stringify(command);
    const now = Date.now();
    if (state.pendingReaderCommand) return;
    if (commandKey === state.lastReadingCommandKey && now - state.lastReadingCommandAt < 4000) {
      if (state.active && state.viewActive) startListening();
      return;
    }
    state.lastReadingCommandKey = commandKey;
    state.lastReadingCommandAt = now;
    const startsNewReading = [
      'yourbook:read-book-page',
      'yourbook:read-book-paragraph',
      'yourbook:read-current-book-page',
      'yourbook:read-relative-book-page',
      'yourbook:start-book-reading'
    ].includes(command.type);
    if (startsNewReading && !state.readingGuidanceSpoken) {
      state.pendingReaderCommand = command;
      const guidanceToken = ++state.readerGuidanceToken;
      void speakReply(READER_START_GUIDANCE, { transient: true }).then(spoken => {
        if (guidanceToken !== state.readerGuidanceToken) return;
        state.pendingReaderCommand = null;
        if (!spoken || !state.active || !state.viewActive) {
          state.lastReadingCommandKey = '';
          state.lastReadingCommandAt = 0;
          if (!spoken) {
            state.error = state.error || 'I couldn’t play the reading instructions. Please try again.';
            updateLauncher();
          }
          return;
        }
        state.readingGuidanceSpoken = true;
        state.lastReadingCommandKey = '';
        state.lastReadingCommandAt = 0;
        handleReadingCommand(command);
      }).catch(error => {
        if (guidanceToken !== state.readerGuidanceToken) return;
        state.pendingReaderCommand = null;
        state.lastReadingCommandKey = '';
        state.lastReadingCommandAt = 0;
        state.error = `Reading instructions failed: ${error.message}`;
        console.error('Reader guidance speech failed:', error);
        updateLauncher();
        if (state.active && state.viewActive) startListening();
      });
      return;
    }

    if (command.type === 'yourbook:read-book-paragraph') {
      const position = state.interruptedReading || state.readerSegment;
      command = {
        ...command,
        ...(command.pageNumber || !position ? {} : { pageNumber: position.pageNumber }),
        ...(command.startOffset !== undefined
          || !position
          || (command.pageNumber && command.pageNumber !== position.pageNumber)
          ? {}
          : { startOffset: position.segmentStart })
      };
      if (command.direction === 'current' && position && command.segmentIndex === undefined) {
        command.segmentIndex = Math.max(0, Number(position.segmentIndex) || 0);
      }
    } else if (command.type === 'yourbook:repeat-book-section' && state.readerSegment) {
      resumeReaderFromPosition(state.readerSegment, 'repeat');
      return;
    }

    if (![
      'yourbook:read-book-paragraph',
      'yourbook:resume-book-reading',
      'yourbook:repeat-book-section'
    ].includes(command.type)) {
      state.interruptedReading = null;
      state.readerSegment = null;
    }

    if (postToReader(command)) {
      const startsReading = [
        'yourbook:read-book-page',
        'yourbook:read-book-paragraph',
        'yourbook:read-current-book-page',
        'yourbook:read-relative-book-page',
        'yourbook:start-book-reading',
        'yourbook:resume-book-reading',
        'yourbook:repeat-book-section'
      ].includes(command.type);
      state.reading = false;
      state.readerStarting = startsReading;
      if (startsReading) ensureListeningForOutput();
      else if (state.active && state.viewActive) startListening();
    }
    updateLauncher();
  }

  function interruptCurrentOutput() {
    if (state.speaking) {
      state.speechController?.abort();
      state.audio?.pause();
      state.speaking = false;
      if (state.pendingReaderCommand) {
        state.deferredReaderCommand = state.pendingReaderCommand;
        state.pendingReaderCommand = null;
        state.readerGuidanceToken += 1;
        state.lastReadingCommandKey = '';
        state.lastReadingCommandAt = 0;
      }
    }
    if (state.reading) {
      if (state.readerSegment) state.interruptedReading = { ...state.readerSegment };
      state.reading = false;
      state.lastReaderSpeechEndedAt = Date.now();
      postToReader({ type: 'yourbook:pause-book-reading' });
    } else if (state.readerStarting) {
      state.readerStarting = false;
      postToReader({ type: 'yourbook:pause-book-reading' });
    }
    updateLauncher();
  }

  function isWaitRequest(transcript) {
    const text = String(transcript || '').trim().replace(/\s+/g, ' ');
    if (/^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:wait|hold on|hang on|pause|stop)(?:\s+(?:the\s+)?(?:book\s+)?reading)?[.!?,\s]*$/i.test(text)
      || /^(?:(?:can|could|would) you\s+)?(?:please\s+)?(?:give me (?:a )?(?:moment|minute|second)|one (?:moment|minute|second))[.!?,\s]*$/i.test(text)) {
      return true;
    }
    return /\bi(?:['’]m| am) doing something\b/i.test(text)
      && /\bi(?:['’]ll| will) tell you when to continue\b/i.test(text);
  }

  async function waitForReader(transcript) {
    state.waitingForContinue = true;
    state.error = '';
    const reply = /\bstop\b/i.test(String(transcript || ''))
      ? 'Okay, I’ve paused the reading. I’m listening.'
      : 'Of course. Take your time; I’ll wait until you tell me to continue.';
    state.lastAssistantResponse = reply;
    state.history.push(
      { role: 'user', content: String(transcript || '').trim() },
      { role: 'assistant', content: reply }
    );
    state.history = state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
    saveAmaniConversationHistory();
    updateLauncher();
    await speakReply(reply);
  }

  function finishOutputMonitoring() {
    if (!state.monitoring || !state.recognition) return;
    try {
      state.recognition.stop();
    } catch (error) {
      console.warn('Reader interruption monitor could not stop:', error);
    }
  }

  function stopInterruptionMonitor() {
    interruptionMonitorGeneration += 1;
    onReaderSpeechDetected = null;
    const monitor = interruptionMonitor;
    interruptionMonitor = null;
    if (!monitor) return;
    window.cancelAnimationFrame(monitor.frame);
    monitor.stream.getTracks().forEach(track => track.stop());
    if (monitor.context.state !== 'closed') {
      monitor.context.close().catch(error => {
        console.warn('Reader microphone monitor could not close:', error);
      });
    }
  }

  function reportInterruptionMonitorError(message, error) {
    interruptionMonitorUnavailable = true;
    state.error = message;
    if (error) console.warn(message, error);
    updateLauncher();
  }

  function ensureInterruptionMonitor() {
    if (interruptionMonitor || interruptionMonitorPromise || interruptionMonitorUnavailable) return;
    if (!state.active || !state.viewActive || !(state.reading || state.readerStarting)) return;

    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!navigator.mediaDevices?.getUserMedia || !AudioContextClass
      || typeof window.requestAnimationFrame !== 'function') {
      reportInterruptionMonitorError(
        'Live microphone interruption detection is unavailable; speech recognition will remain active.'
      );
      return;
    }

    const generation = ++interruptionMonitorGeneration;
    const start = async () => {
      let stream;
      let audioContext;
      try {
        stream = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
        });
        if (generation !== interruptionMonitorGeneration
          || !state.active || !state.viewActive || !(state.reading || state.readerStarting)) {
          stream.getTracks().forEach(track => track.stop());
          return;
        }

        audioContext = new AudioContextClass();
        if (audioContext.state === 'suspended') await audioContext.resume();
        if (generation !== interruptionMonitorGeneration
          || !state.active || !state.viewActive || !(state.reading || state.readerStarting)) {
          stream.getTracks().forEach(track => track.stop());
          await audioContext.close();
          return;
        }

        const analyser = audioContext.createAnalyser();
        if (typeof analyser.getFloatTimeDomainData !== 'function') {
          throw new Error('Microphone level analysis is unavailable.');
        }
        analyser.fftSize = 1024;
        analyser.smoothingTimeConstant = 0.2;
        audioContext.createMediaStreamSource(stream).connect(analyser);
        const samples = new Float32Array(analyser.fftSize);
        const monitor = {
          stream,
          context: audioContext,
          analyser,
          samples,
          frame: 0,
          noiseFloor: 0.008,
          voicedSince: 0,
          triggered: false
        };
        interruptionMonitor = monitor;

        const sampleMicrophone = () => {
          if (interruptionMonitor !== monitor || monitor.triggered) return;
          analyser.getFloatTimeDomainData(samples);
          let sum = 0;
          for (let index = 0; index < samples.length; index += 1) {
            sum += samples[index] * samples[index];
          }
          const rms = Math.sqrt(sum / samples.length);
          const threshold = Math.max(0.018, monitor.noiseFloor * 2.2 + 0.004);
          const now = Date.now();
          if (rms >= threshold) {
            if (!monitor.voicedSince) monitor.voicedSince = now;
            else if (now - monitor.voicedSince >= READER_VOICE_ACTIVITY_MS) {
              monitor.triggered = true;
              onReaderSpeechDetected?.();
              interruptCurrentOutput();
              stopInterruptionMonitor();
              return;
            }
          } else {
            monitor.voicedSince = 0;
            monitor.noiseFloor = monitor.noiseFloor * 0.97 + rms * 0.03;
          }
          monitor.frame = window.requestAnimationFrame(sampleMicrophone);
        };
        sampleMicrophone();
      } catch (error) {
        stream?.getTracks().forEach(track => track.stop());
        if (audioContext && audioContext.state !== 'closed') {
          await audioContext.close().catch(closeError => {
            console.warn('Reader microphone monitor could not close:', closeError);
          });
        }
        if (generation === interruptionMonitorGeneration
          && state.active && state.viewActive && (state.reading || state.readerStarting)) {
          reportInterruptionMonitorError(
            'Could not start live microphone interruption detection; speech recognition will remain active.',
            error
          );
        }
      }
    };
    const startPromise = start();
    interruptionMonitorPromise = startPromise;
    startPromise.finally(() => {
      if (interruptionMonitorPromise === startPromise) interruptionMonitorPromise = null;
      if (state.active && state.viewActive && (state.reading || state.readerStarting)) {
        ensureInterruptionMonitor();
      }
    });
  }

  function ensureListeningForOutput() {
    if (!state.active || !state.viewActive) return;
    ensureInterruptionMonitor();
    if (state.recognition && !state.monitoring) {
      if (recognitionSwitching) return;
      recognitionSwitching = true;
      try {
        state.recognition.stop();
      } catch (error) {
        recognitionSwitching = false;
        console.warn('Reader microphone could not switch to interruption monitoring:', error);
      }
      return;
    }
    startListening();
  }

  function startListening() {
    if (!state.active || !state.viewActive || state.busy || state.readerAwaitingPermission || state.recognition) return;
    if (!recognitionConstructor) {
      state.error = 'Voice recognition is unavailable in this browser.';
      state.active = false;
      updateLauncher();
      return;
    }

    try {
      const recognition = new recognitionConstructor();
      state.recognition = recognition;
      recognitionSwitching = false;
      state.listening = true;
      const monitoring = state.speaking || state.reading || state.readerStarting;
      state.monitoring = monitoring;
      let transcript = '';
      let interrupted = false;
      let pauseCommandStartIndex = null;
      let speechDetectedByMonitor = false;
      let speechResultStartIndex = 0;
      let latestFinalResultCount = 0;
      if (monitoring) {
        onReaderSpeechDetected = () => {
          if (state.recognition !== recognition || speechDetectedByMonitor) return;
          speechDetectedByMonitor = true;
          speechResultStartIndex = latestFinalResultCount;
          interrupted = true;
        };
      }
      const preferredLanguage = getVoiceLanguagePreference();
      recognition.lang = preferredLanguage === 'auto' ? (navigator.language || 'en-US') : preferredLanguage;
      recognition.continuous = monitoring;
      recognition.interimResults = monitoring;
      recognition.maxAlternatives = 1;
      recognition.onresult = event => {
        const results = Array.from(event.results || []);
        latestFinalResultCount = results.reduce(
          (finalCount, result, index) => result.isFinal && finalCount === index
            ? index + 1
            : finalCount,
          0
        );
        if (speechDetectedByMonitor) {
          transcript = results.slice(speechResultStartIndex)
            .map(result => result[0]?.transcript || '')
            .join(' ')
            .trim();
          return;
        }
        if (monitoring && !interrupted && (state.reading || state.readerStarting)) {
          const pauseCommand = getRecentReaderPauseCommand(event);
          if (pauseCommand) {
            pauseCommandStartIndex = pauseCommand.startIndex;
            transcript = pauseCommand.text;
            interrupted = true;
            interruptCurrentOutput();
            return;
          }
        }
        transcript = results.slice(pauseCommandStartIndex ?? 0)
          .map(result => result[0]?.transcript || '')
          .join(' ')
          .trim();
        if (monitoring && !interrupted && isInterruptionSpeech(transcript)) {
          interrupted = true;
          interruptCurrentOutput();
        }
      };
      recognition.onerror = event => {
        if (state.recognition !== recognition || ['no-speech', 'aborted'].includes(event.error)) return;
        recognitionSwitching = false;
        state.error = `Voice recognition failed (${event.error || 'unknown error'}).`;
        state.active = false;
        state.listening = false;
        stopInterruptionMonitor();
        updateLauncher();
      };
      recognition.onend = () => {
        if (state.recognition !== recognition) return;
        recognitionSwitching = false;
        if (onReaderSpeechDetected) onReaderSpeechDetected = null;
        state.recognition = null;
        state.listening = false;
        state.monitoring = false;
        recognitionSwitching = false;
        const outputStillActive = state.speaking || state.reading;
        const usableTranscript = pauseCommandStartIndex !== null || speechDetectedByMonitor
          || !isLikelyOutputEcho(transcript)
          ? transcript
          : '';
        if (usableTranscript && state.active && (!monitoring || interrupted || !outputStillActive)) {
          if (outputStillActive && !monitoring) interruptCurrentOutput();
          void handleTranscript(usableTranscript);
        } else if (state.active && state.viewActive) {
          startListening();
        }
        updateLauncher();
      };
      recognition.start();
      updateLauncher();
    } catch (error) {
      state.error = `Could not start voice recognition: ${error.message}`;
      state.active = false;
      state.listening = false;
      state.recognition = null;
      updateLauncher();
    }
  }

  function stopListening() {
    const recognition = state.recognition;
    state.recognition = null;
    state.listening = false;
    state.monitoring = false;
    if (!recognition) return;
    recognition.onend = null;
    recognition.onerror = null;
    recognition.onresult = null;
    try {
      recognition.abort();
    } catch (error) {
      console.warn('Reader assistant microphone could not stop:', error);
    }
  }

  function speakBrowserReply(text, signal) {
    if (!window.YourBookBrowserTTS?.speak) {
      return Promise.reject(new Error('Browser speech is unavailable.'));
    }
    const preferredLanguage = getVoiceLanguagePreference();
    return window.YourBookBrowserTTS.speak(text, {
      language: preferredLanguage === 'auto' ? (navigator.language || 'en-US') : preferredLanguage,
      signal
    });
  }

  async function speakReply(text, { savedAudio = null, browserOnly = false, transient = false } = {}) {
    const controller = new AbortController();
    let audioUrl = '';
    let spoken = false;
    if (!transient) state.lastAssistantResponse = text;
    if (!transient && !savedAudio && !browserOnly) state.lastAssistantAudioBlob = null;
    state.speechController = controller;
    state.speechText = text;
    state.speaking = true;
    updateLauncher();
    ensureListeningForOutput();
    try {
      const preferredLanguage = getVoiceLanguagePreference();
      const usePreferredLanguage = preferredLanguage !== 'auto';
      if (browserOnly) {
        try {
          await speakBrowserReply(text, controller.signal);
          spoken = true;
        } catch (error) {
          state.error = `Speech failed: ${error.message}`;
          console.error('Reader assistant browser speech failed:', error);
        }
      } else {
        try {
          let audioBlob = savedAudio;
          if (!audioBlob) {
            const response = await fetch('/api/tts', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                text,
                language: usePreferredLanguage ? preferredLanguage : (navigator.language || 'en-US'),
                provider: READER_ASSISTANT_CONFIG.ttsProvider
              }),
              signal: controller.signal
            });
            if (!response.ok) {
              let detail = '';
              try {
                const data = await response.json();
                detail = data.error || data.details || '';
              } catch {
                detail = '';
              }
              throw new Error(detail || `Speech service returned HTTP ${response.status}`);
            }
            audioBlob = await response.blob();
            if (!transient) state.lastAssistantAudioBlob = audioBlob;
          }
          if (controller.signal.aborted) return false;
          audioUrl = URL.createObjectURL(audioBlob);
          const audio = new Audio(audioUrl);
          state.audio = audio;
          await new Promise((resolve, reject) => {
            let settled = false;
            const finish = error => {
              if (settled) return;
              settled = true;
              controller.signal.removeEventListener('abort', onAbort);
              if (error) reject(error);
              else resolve();
            };
            const onAbort = () => finish();
            audio.onended = () => finish();
            audio.onerror = () => finish(new Error('ElevenLabs audio playback failed.'));
            controller.signal.addEventListener('abort', onAbort, { once: true });
            if (controller.signal.aborted) onAbort();
            else Promise.resolve(audio.play()).catch(finish);
          });
          spoken = true;
        } catch (error) {
          if (controller.signal.aborted) return false;
          if (usePreferredLanguage) {
            console.error('Reader assistant ElevenLabs speech failed; trying browser speech:', error);
          } else {
            console.error('ElevenLabs speech failed; trying browser speech:', error);
          }
          try {
            await speakBrowserReply(text, controller.signal);
            spoken = true;
          } catch (fallbackError) {
            if (fallbackError.name !== 'AbortError') {
              state.error = usePreferredLanguage
                ? `Amani could not speak ${getVoiceLanguageLabel(preferredLanguage)}: ${error.message}. Browser fallback: ${fallbackError.message}`
                : `Speech failed: ${fallbackError.message}`;
              console.error('Reader assistant speech fallback failed:', fallbackError);
            }
          }
        }
      }
    } finally {
      state.audio = null;
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      if (state.speechController === controller) state.speechController = null;
      if (spoken && !controller.signal.aborted) {
        state.lastSpeechEndedAt = Date.now();
        if (!transient) state.lastSpokenResponse = text;
      }
      state.speaking = false;
      updateLauncher();
      finishOutputMonitoring();
    }
    return spoken && !controller.signal.aborted;
  }

  async function readAssistantReply(response) {
    if (!response.ok) {
      let detail = '';
      try {
        const data = await response.json();
        detail = data.error?.message || data.error || data.details || '';
      } catch {
        detail = await response.text().catch(() => '');
      }
      const retryAfter = Number(response.headers.get('retry-after'));
      if (response.status === 429) {
        const wait = Number.isFinite(retryAfter) && retryAfter > 0
          ? ` Try again in about ${Math.ceil(retryAfter)} seconds.`
          : ' Please try again shortly.';
        throw new Error(`${detail || 'The AI service is rate limited.'}${wait}`);
      }
      throw new Error(detail || `AI service returned HTTP ${response.status}`);
    }

    const contentType = response.headers.get('content-type') || '';
    if (!contentType.includes('text/event-stream')) {
      const data = await response.json();
      return String(data.choices?.[0]?.message?.content || data.text || data.reply || '').trim();
    }

    if (!response.body) throw new Error('Streaming is unavailable in this browser.');
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    let answer = '';
    const consumeFrame = frame => {
      const data = frame.split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .join('\n');
      if (!data || data === '[DONE]') return;
      const event = JSON.parse(data);
      if (event.error) throw new Error(event.error.message || String(event.error));
      const delta = event.choices?.[0]?.delta?.content;
      if (typeof delta === 'string') answer += delta;
    };
    while (true) {
      const { value, done } = await reader.read();
      buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
      const frames = buffer.split(/\r?\n\r?\n/);
      buffer = frames.pop() || '';
      frames.forEach(consumeFrame);
      if (done) break;
    }
    if (buffer.trim()) consumeFrame(buffer);
    return answer.trim();
  }

  function buildReaderAssistantMessages(text, context) {
    let contextInstruction = context?.text
      ? formatReaderRule(READER_ASSISTANT_RULES.readerAssistant.bookEvidence, {
        title: context.title || 'Open book',
        text: context.text
      })
      : READER_ASSISTANT_RULES.readerAssistant.unavailableText;
    if (context?.interruptedReading) {
      contextInstruction += `\n\n${formatReaderRule(
        READER_ASSISTANT_RULES.readerAssistant.interruptedReadingEvidence,
        {
          pageNumber: context.interruptedReading.pageNumber,
          segmentText: context.interruptedReading.text || '',
          paragraphText: context.interruptedReading.paragraphText || context.interruptedReading.text || '',
          playbackPosition: formatPlaybackPosition(context.interruptedReading.playbackPosition)
        }
      )}`;
    }
    const preferredLanguage = getVoiceLanguagePreference();
    const languageInstruction = preferredLanguage === 'auto'
      ? 'Respond in the language used in the reader’s latest message, unless they request another language.'
      : `Respond in ${getVoiceLanguageLabel(preferredLanguage)} unless the reader explicitly requests a different language.`;
    const readerName = getSavedReaderName();
    const identityInstruction = readerName
      ? `The reader’s name is ${JSON.stringify(readerName)}. Use it naturally and do not ask for their name again.`
      : '';
    return [
      { role: 'system', content: [
        READER_ASSISTANT_CONFIG.systemPrompt,
        languageInstruction,
        identityInstruction,
        contextInstruction
      ].filter(Boolean).join('\n\n') },
      ...state.history.slice(0, -1).slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages),
      { role: 'user', content: text }
    ];
  }

  function formatReaderRule(template, values) {
    return template.replace(/\{(\w+)\}/g, (_match, key) => String(values[key] ?? ''));
  }

  function formatPlaybackPosition(position) {
    if (!position || !Number.isFinite(position.currentTime)) return 'unavailable';
    const currentTime = `${position.currentTime.toFixed(2)} seconds`;
    return Number.isFinite(position.duration)
      ? `${currentTime} of ${position.duration.toFixed(2)} seconds`
      : currentTime;
  }

  async function askReaderAssistant(text, context) {
    state.busy = true;
    state.error = '';
    state.history = readAmaniConversationHistory();
    state.history.push({ role: 'user', content: text });
    state.history = state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
    saveAmaniConversationHistory();
    updateLauncher();
    const controller = new AbortController();
    state.requestController = controller;
    try {
      const response = await fetch(READER_ASSISTANT_CONFIG.chatEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          messages: buildReaderAssistantMessages(text, context),
          max_tokens: READER_ASSISTANT_CONFIG.maxTokens,
          temperature: READER_ASSISTANT_CONFIG.temperature
        })
      });
      const reply = await readAssistantReply(response);
      if (!reply) throw new Error('The AI returned an empty reply.');
      state.lastAssistantResponse = reply;
      state.awaitingReadLocation = assistantAskedForReadLocation(reply);
      state.history.push({ role: 'assistant', content: reply });
      state.history = state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
      saveAmaniConversationHistory();
      state.busy = false;
      updateLauncher();
      await speakReply(reply);
    } catch (error) {
      if (error.name !== 'AbortError') {
        state.error = `Reader assistant failed: ${error.message}`;
        state.history.pop();
        saveAmaniConversationHistory();
        console.error('Reader assistant request failed:', error);
      }
    } finally {
      state.busy = false;
      if (state.requestController === controller) state.requestController = null;
      updateLauncher();
      if (state.active && state.viewActive && !state.reading) startListening();
    }
  }

  async function changeConversationLanguage(transcript, language) {
    const currentLanguage = getVoiceLanguagePreference();
    if (language.code === currentLanguage) {
      if (state.active && state.viewActive && !state.reading) startListening();
      return;
    }

    try {
      localStorage.setItem(VOICE_LANGUAGE_KEY, language.code);
    } catch (error) {
      state.error = `Could not save your ${language.label} preference: ${error.message}`;
      updateLauncher();
      return;
    }

    state.busy = true;
    state.error = '';
    state.history.push({ role: 'user', content: transcript });
    state.history = state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
    saveAmaniConversationHistory();
    updateLauncher();
    const controller = new AbortController();
    state.requestController = controller;
    try {
      const response = await fetch(READER_ASSISTANT_CONFIG.chatEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        signal: controller.signal,
        body: JSON.stringify({
          messages: [{
            role: 'system',
            content: `Reply with one short, friendly sentence in ${language.label} confirming that you will speak ${language.label} with the reader from now on. Do not include an English translation.`
          }, { role: 'user', content: transcript }],
          max_tokens: 100,
          temperature: 0.4
        })
      });
      const reply = await readAssistantReply(response);
      if (!reply) throw new Error('The AI returned an empty language-change reply.');
      state.history.push({ role: 'assistant', content: reply });
      state.history = state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
      saveAmaniConversationHistory();
      state.busy = false;
      updateLauncher();
      await speakReply(reply);
    } catch (error) {
      if (error.name !== 'AbortError') {
        state.error = `Could not switch to ${language.label}: ${error.message}`;
        state.history.pop();
        saveAmaniConversationHistory();
        console.error('Reader assistant language change failed:', error);
      }
    } finally {
      state.busy = false;
      if (state.requestController === controller) state.requestController = null;
      updateLauncher();
      if (state.active && state.viewActive && !state.reading) startListening();
    }
  }

  async function handleTranscript(transcript) {
    const wasAwaitingReadLocation = state.awaitingReadLocation;
    state.awaitingReadLocation = false;

    const languageRequest = READER_ASSISTANT_RULES.parseVoiceLanguage?.(transcript);
    if (languageRequest) {
      await changeConversationLanguage(transcript, languageRequest);
      return;
    }

    const translatedPlayback = parseTranslatedPlaybackCommand(transcript);
    if (translatedPlayback) {
      if (translatedPlayback.translateNextPage) {
        try {
          await requestReaderTranslation({
            scope: 'page',
            pageNumber: translatedPlayback.pageNumber,
            targetLanguage: state.activeTranslation.targetLanguage
          });
        } catch (error) {
          if (!state.active || !state.viewActive) return;
          state.error = error.message;
          updateLauncher();
          await speakReply(`I couldn't translate the next page: ${error.message}`);
          return;
        }
      }
      const sent = postToReader({
        type: translatedPlayback.original
          ? 'yourbook:read-original-translation-content'
          : 'yourbook:read-translated-content',
        playbackRate: translatedPlayback.playbackRate,
        startSegment: translatedPlayback.startSegment,
        startPageIndex: translatedPlayback.startPageIndex
      });
      if (sent) {
        state.readerStarting = true;
        state.reading = false;
        state.error = '';
        ensureListeningForOutput();
        updateLauncher();
      }
      return;
    }

    let translationCommand = parseTranslationCommand(transcript);
    if (translationCommand?.error === 'Which language should I translate it into?'
      && state.activeTranslation?.targetLanguage) {
      translationCommand = parseTranslationCommand(
        `${String(transcript || '').trim()} into ${state.activeTranslation.targetLanguage}`
      );
    }
    if (translationCommand) {
      await handleTranslationCommand(transcript, translationCommand);
      return;
    }

    if (isWaitRequest(transcript)) {
      await waitForReader(transcript);
      return;
    }

    if (wasAwaitingReadLocation) {
      const pageNumber = parseBarePageSelection(transcript);
      if (pageNumber != null) {
        state.history.push({ role: 'user', content: String(transcript || '').trim() });
        state.history = state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
        saveAmaniConversationHistory();
        handleReadingCommand({ type: 'yourbook:read-book-page', pageNumber });
        return;
      }
    }

    if (isIncompleteReadRequest(transcript)) {
      const reply = 'Which page or chapter should I read?';
      state.history.push(
        { role: 'user', content: String(transcript || '').trim() },
        { role: 'assistant', content: reply }
      );
      state.history = state.history.slice(-READER_ASSISTANT_CONFIG.maxHistoryMessages);
      saveAmaniConversationHistory();
      state.awaitingReadLocation = true;
      state.lastAssistantResponse = reply;
      state.error = '';
      updateLauncher();
      await speakReply(reply);
      return;
    }

    const readingCommand = parseReadingCommand(transcript);
    if (readingCommand) {
      handleReadingCommand(readingCommand);
      return;
    }

    const assistantRepeat = parseAssistantResponseRepeat(transcript);
    if (assistantRepeat) {
      await repeatLastAssistantResponse(assistantRepeat);
      return;
    }

    const playbackAction = state.interruptedReading
      ? parseReaderPlaybackAction(transcript)
      : null;
    if (playbackAction) {
      resumeReaderFromPosition(state.interruptedReading, playbackAction);
      return;
    }

    const pageQuestion = parsePageQuestion(transcript);
    const overviewRequest = isBookOverviewRequest(transcript);
    const interruptedReading = state.interruptedReading;
    const contextRequest = pageQuestion || {
      scope: overviewRequest ? 'overview' : interruptedReading ? 'page' : 'relevant',
      prompt: String(transcript || '').trim()
    };
    if (pageQuestion) {
      contextRequest.prompt = String(transcript || '').trim();
    }

    if (state.reading && !pageQuestion) {
      if (state.active && state.viewActive) startListening();
      return;
    }
    try {
      if (interruptedReading && !pageQuestion) {
        contextRequest.pageNumber = interruptedReading.pageNumber;
      }
      const recentUserContext = state.history
        .filter(message => message.role === 'user')
        .slice(-3)
        .map(message => message.content);
      contextRequest.prompt = [...recentUserContext, contextRequest.prompt].filter(Boolean).join('\n');
      const context = await requestBookContext(contextRequest);
      if (!context.text) throw new Error('No readable text is available for that book request.');
      const liveInterruptedReading = state.interruptedReading || interruptedReading;
      if (liveInterruptedReading) context.interruptedReading = liveInterruptedReading;
      await askReaderAssistant(String(transcript || '').trim(), context);
    } catch (error) {
      state.error = error.message;
      updateLauncher();
      if (state.active && state.viewActive && !state.reading) startListening();
    }
  }

  function stopAssistant({ keepViewState = true } = {}) {
    state.active = false;
    state.busy = false;
    stopListening();
    stopInterruptionMonitor();
    onReaderSpeechDetected = null;
    state.requestController?.abort();
    state.requestController = null;
    state.pendingReaderCommand = null;
    state.deferredReaderCommand = null;
    state.readerGuidanceToken += 1;
    state.speechController?.abort();
    state.speechController = null;
    state.audio?.pause();
    state.audio = null;
    for (const [requestId, request] of state.contextRequests) {
      clearTimeout(request.timeout);
      request.reject(new Error('The Reader assistant was paused.'));
      state.contextRequests.delete(requestId);
    }
    for (const [requestId, request] of state.translationRequests) {
      clearTimeout(request.timeout);
      request.reject(new Error('The Reader assistant was paused.'));
      state.translationRequests.delete(requestId);
    }
    if (state.speaking && !state.reading) synthesis?.cancel();
    state.speaking = false;
    if (!keepViewState) state.viewActive = false;
    updateLauncher();
  }

  function startAssistant() {
    if (!state.viewActive || state.active) return;
    state.active = true;
    state.error = '';
    interruptionMonitorUnavailable = false;
    updateLauncher();
    startListening();
  }

  function handleReaderMessage(event) {
    const frame = getReaderFrame();
    if (event.origin !== window.location.origin || event.source !== frame?.contentWindow) return;
    const message = event.data || {};
    if (message.type === 'yourbook:book-loading') {
      stopInterruptionMonitor();
      if (state.pendingReaderCommand) {
        state.speechController?.abort();
        state.audio?.pause();
      }
      state.bookLoaded = false;
      state.pageCount = 0;
      state.readerStarting = false;
      state.reading = false;
      state.readerRunId = 0;
      state.readingGuidanceSpoken = false;
      state.pendingReaderCommand = null;
      state.deferredReaderCommand = null;
      state.readerGuidanceToken += 1;
      state.readerSegment = null;
      state.interruptedReading = null;
      state.waitingForContinue = false;
      state.readerText = '';
      state.externalSpeechText = '';
      state.externalSpeechActive = false;
      state.lastExternalSpeechEndedAt = 0;
      state.lastReaderSpeechEndedAt = 0;
      state.lastAssistantResponse = '';
      state.lastSpokenResponse = '';
      state.lastAssistantAudioBlob = null;
      state.lastReadingCommandKey = '';
      state.lastReadingCommandAt = 0;
      state.activeTranslation = null;
      state.lastTranslationCommandKey = '';
      state.lastTranslationCommandAt = 0;
      for (const [requestId, request] of state.translationRequests) {
        clearTimeout(request.timeout);
        request.reject(new Error('The open book changed before translation finished.'));
        state.translationRequests.delete(requestId);
      }
      state.history = [];
    } else if (message.type === 'yourbook:book-ready') {
      state.bookLoaded = true;
      state.pageCount = Number(message.pageCount) || 0;
      state.error = '';
    } else if (message.type === 'yourbook:reader-navigation-state') {
      state.error = message.state === 'error'
        ? message.message || 'The Reader could not navigate to that page.'
        : '';
    } else if (message.type === 'yourbook:book-load-error') {
      state.bookLoaded = false;
      state.pageCount = 0;
      state.readerStarting = false;
      state.reading = false;
      state.error = 'The book did not finish loading.';
    } else if (message.type === 'yourbook:assistant-voice-state') {
      if (message.state === 'speaking') {
        state.externalSpeechText = String(message.text || '');
        state.externalSpeechActive = true;
        state.lastExternalSpeechEndedAt = 0;
      } else {
        state.externalSpeechActive = false;
        state.lastExternalSpeechEndedAt = Date.now();
      }
    } else if (message.type === 'yourbook:reader-tts-state') {
      if (Number.isSafeInteger(message.runId)) {
        if (message.runId < state.readerRunId) return;
        state.readerRunId = message.runId;
      }
      if (typeof message.pageText === 'string') state.readerText = message.pageText;
      if (typeof message.text === 'string') state.readerText = message.text;
      if (message.state === 'started') {
        state.waitingForContinue = false;
        state.readerText = '';
        state.lastReaderSpeechEndedAt = 0;
        state.readerStarting = true;
        state.reading = false;
        state.error = '';
        state.readerAwaitingPermission = false;
        state.readerSegment = null;
        state.interruptedReading = null;
      } else if (message.state === 'segment') {
        state.lastReaderSpeechEndedAt = 0;
        state.readerAwaitingPermission = false;
        state.interruptedReading = null;
        state.readerSegment = {
          pageNumber: Number(message.pageNumber),
          segmentIndex: Number(message.segmentIndex) || 0,
          segmentCount: Number(message.segmentCount) || 0,
          readerPath: message.readerPath || 'book-tts',
          translationIndex: Number.isSafeInteger(message.translationIndex)
            ? message.translationIndex
            : null,
          segmentStart: Number.isSafeInteger(message.segmentStart) ? message.segmentStart : null,
          segmentEnd: Number.isSafeInteger(message.segmentEnd) ? message.segmentEnd : null,
          text: String(message.text || ''),
          paragraphText: String(message.paragraphText || message.text || '')
        };
        state.readerText = state.readerSegment.text;
        state.readerStarting = true;
        state.reading = false;
      } else if (message.state === 'playing') {
        state.readerStarting = false;
        state.reading = true;
        state.error = '';
      } else if (message.state === 'error') {
        state.readerStarting = false;
        state.reading = false;
        state.error = message.message || 'The Reader could not start reading.';
      } else if (message.state === 'awaiting-permission') {
        state.readerStarting = false;
        state.readerAwaitingPermission = true;
        state.reading = false;
        state.lastReaderSpeechEndedAt = Date.now();
        stopListening();
      } else if (message.state === 'paused') {
        state.readerStarting = false;
        state.readerAwaitingPermission = false;
        state.lastReaderSpeechEndedAt = Date.now();
        if (state.readerSegment) {
          const position = message.playbackPosition;
          state.interruptedReading = {
            ...state.readerSegment,
            playbackPosition: position && Number.isFinite(position.currentTime)
              ? {
                currentTime: Math.max(0, position.currentTime),
                duration: Number.isFinite(position.duration)
                  ? Math.max(0, position.duration)
                  : null
              }
              : null
          };
        }
        state.reading = false;
      } else if (['completed', 'stopped', 'error'].includes(message.state)) {
        state.waitingForContinue = false;
        state.readerStarting = false;
        state.readerAwaitingPermission = false;
        state.lastReaderSpeechEndedAt = Date.now();
        state.reading = false;
        if (message.state !== 'error') state.interruptedReading = null;
      }
      if (state.reading || state.readerStarting) ensureListeningForOutput();
      else {
        stopInterruptionMonitor();
        finishOutputMonitoring();
        if (state.active && state.viewActive && !state.busy && !state.speaking) startListening();
      }
    } else if (message.type === 'yourbook:book-context') {
      const request = state.contextRequests.get(message.requestId);
      if (request) {
        clearTimeout(request.timeout);
        state.contextRequests.delete(message.requestId);
        state.busy = false;
        if (message.error) request.reject(new Error(message.error));
        else request.resolve(message);
      }
    } else if (message.type === 'yourbook:translation-result') {
      const request = state.translationRequests.get(message.requestId);
      if (!message.error) {
        state.activeTranslation = {
          targetLanguage: String(message.targetLanguage || ''),
          scope: String(message.scope || ''),
          ...(Number.isSafeInteger(Number(message.pageNumber)) ? { pageNumber: Number(message.pageNumber) } : {}),
          ...(Number.isSafeInteger(Number(message.chapterNumber)) ? { chapterNumber: Number(message.chapterNumber) } : {}),
          segmentCount: Number(message.segmentCount) || 0
        };
        if (state.readerSegment?.readerPath === 'translation') state.readerSegment = null;
        if (state.interruptedReading?.readerPath === 'translation') state.interruptedReading = null;
      }
      if (request) {
        clearTimeout(request.timeout);
        state.translationRequests.delete(message.requestId);
        state.busy = false;
        if (message.error) request.reject(new Error(message.error));
        else request.resolve(state.activeTranslation);
      }
    }
    updateLauncher();
  }

  function handleViewChange(event) {
    const readerView = event.detail?.view === 'book-reader';
    widget.hidden = !readerView;
    state.viewActive = readerView;
    if (readerView) {
      startAssistant();
    } else {
      stopAssistant();
    }
  }

  launcher?.addEventListener('click', () => {
    if (state.active) stopAssistant();
    else startAssistant();
  });
  window.addEventListener('storage', event => {
    if (event.key !== VOICE_LANGUAGE_KEY && event.key !== null) return;
    if (state.active) {
      stopListening();
      startListening();
    }
  });
  window.addEventListener('message', handleReaderMessage);
  window.addEventListener('yourbook:app-view-changed', handleViewChange);
  window.addEventListener('yourbook:reader-book-state', event => {
    state.bookLoaded = event.detail?.loaded === true;
    state.pageCount = state.bookLoaded ? Number(event.detail?.pageCount) || 0 : 0;
    updateLauncher();
  });
  initializeReaderWave();
  handleViewChange({ detail: { view: document.body.classList.contains('book-reading') ? 'book-reader' : 'library' } });

  window.BookReaderAssistant = Object.freeze({
    parsePageCommand,
    parseReadingCommand,
    parseTranslationCommand,
    parseTranslatedPlaybackCommand,
    parsePageQuestion,
    parseAssistantResponseRepeat,
    repeatLastAssistantResponse,
    parseReaderPlaybackAction,
    isBookOverviewRequest,
    buildReaderAssistantMessages,
    speakReply,
    getConversationHistory() {
      return state.history.map(({ role, content }) => ({ role, content }));
    },
    get state() {
      return Object.freeze({
        viewActive: state.viewActive,
        active: state.active,
        busy: state.busy,
        listening: state.listening,
        speaking: state.speaking,
        reading: state.reading,
        readerStarting: state.readerStarting,
        bookLoaded: state.bookLoaded,
        pageCount: state.pageCount,
        activeTranslation: state.activeTranslation ? { ...state.activeTranslation } : null,
        waitingForContinue: state.waitingForContinue
      });
    }
  });
})();
