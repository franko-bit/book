const voiceDom = id => (typeof document !== 'undefined' ? document.getElementById(id) : null);
var chatConversation = [];
var chatConversationScope = 'reader';
var chatInput = voiceDom('chatInput');
var chatVoiceStatus = voiceDom('chatVoiceStatus');
var chatVoiceButton = voiceDom('chatVoiceBtn');
var chatSendButton = voiceDom('chatSendBtn');
var chatImageButton = voiceDom('chatImageBtn');
const chatVoiceConversationButton = voiceDom('chatVoiceConversationBtn');
const voiceConversationPage = voiceDom('voiceConversationPage');
const voiceConversationPageStatus = voiceDom('voiceConversationPageStatus');
const voiceConversationMic = voiceDom('voiceConversationMic');
const voiceConversationEnd = voiceDom('voiceConversationEnd');
const voiceConversationExit = voiceDom('voiceConversationExit');
const voiceConversationSubtitleDownload = voiceDom('voiceConversationSubtitleDownload');
const voiceConversationSubtitleStatus = voiceDom('voiceConversationSubtitleStatus');
const bookVoiceConversationButton = voiceDom('bookVoiceConversationBtn');
const bookVoiceWaveCanvas = voiceDom('bookVoiceWaveCanvas');
const bookVoiceWaveContext = typeof bookVoiceWaveCanvas?.getContext === 'function'
  ? bookVoiceWaveCanvas.getContext('2d')
  : null;
const readerScreenShareButton = voiceDom('readerScreenShareBtn');
const readerScreenShareStatus = voiceDom('readerScreenShareStatus');
const readerPageConfirmation = voiceDom('readerPageConfirmation');
const readerPageConfirmationText = voiceDom('readerPageConfirmationText');
const readerPageConfirmYes = voiceDom('readerPageConfirmYes');
const readerPageConfirmNo = voiceDom('readerPageConfirmNo');
let voiceConversation = null;
let lastVoiceSubtitleEntries = [];
let lastBookOpeningWelcomeTitle = '';
let bookOpeningWelcomeSpeech = null;
let bookOpeningWelcomeController = null;
let bookOpeningWelcomeAudio = null;
let bookOpeningWelcomeUrl = '';
let readerScreenStream = null;
let readerScreenVideo = null;
let readerScreenShareRequestId = 0;
let bookVoiceWaveSize = 68;
let bookVoiceWavePhase = 0;
let bookVoiceWaveVolume = 0;

function resizeBookVoiceWave() {
  if (!bookVoiceWaveCanvas || !bookVoiceWaveContext) return;
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  bookVoiceWaveSize = bookVoiceWaveCanvas.getBoundingClientRect().width || 68;
  bookVoiceWaveCanvas.width = Math.round(bookVoiceWaveSize * scale);
  bookVoiceWaveCanvas.height = Math.round(bookVoiceWaveSize * scale);
  bookVoiceWaveContext.setTransform(scale, 0, 0, scale, 0, 0);
}

function drawBookVoiceWaveLayer({ baseY, amplitude, frequency, speed, topColor, bottomColor, blur }) {
  const context = bookVoiceWaveContext;
  const size = bookVoiceWaveSize;
  context.save();
  context.beginPath();
  context.moveTo(0, size);
  for (let x = 0; x <= size; x += 1) {
    const y = baseY
      + Math.sin(x * frequency + bookVoiceWavePhase * speed) * amplitude
      + Math.cos(x * frequency * 0.6 - bookVoiceWavePhase * speed * 0.7) * amplitude * 0.45;
    context.lineTo(x, y);
  }
  context.lineTo(size, size);
  context.closePath();

  const gradient = context.createLinearGradient(0, baseY - amplitude, 0, size);
  gradient.addColorStop(0, topColor);
  gradient.addColorStop(1, bottomColor);
  context.filter = blur ? `blur(${blur}px)` : 'none';
  context.fillStyle = gradient;
  context.fill();
  context.restore();
}

function getBookVoiceWaveTargetVolume(voice, prefersReducedMotion, phase) {
  if (prefersReducedMotion) return 0;
  const audio = voice?.activeAudio;
  if (audio && !audio.paused) {
    const time = Number.isFinite(audio.currentTime) ? audio.currentTime : 0;
    return 0.18
      + Math.abs(Math.sin(time * 5.2)) * 0.16
      + Math.abs(Math.sin(time * 11.7 + 1)) * 0.12;
  }
  if (!voice?.enabled || voice.muted) return 0;
  if (voice.meter && Number.isFinite(voice.level)) {
    return Math.min(1, Math.max(0, voice.level * 7));
  }
  return (Math.sin(phase * 1.8) * 0.5 + 0.5) * 0.45 + 0.15;
}

function renderBookVoiceWave() {
  if (!bookVoiceWaveContext) return;
  const context = bookVoiceWaveContext;
  const size = bookVoiceWaveSize;
  const voice = voiceConversation;
  const prefersReducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true;
  const targetVolume = getBookVoiceWaveTargetVolume(voice, prefersReducedMotion, bookVoiceWavePhase);

  bookVoiceWaveVolume += (targetVolume - bookVoiceWaveVolume) * 0.14;
  if (!prefersReducedMotion) bookVoiceWavePhase += 0.045 + bookVoiceWaveVolume * 0.09;
  context.clearRect(0, 0, size, size);

  const lift = bookVoiceWaveVolume * 14;
  drawBookVoiceWaveLayer({
    baseY: size * 0.66 - lift,
    amplitude: 2.5 + bookVoiceWaveVolume * 10,
    frequency: 0.09,
    speed: 1,
    topColor: 'rgba(255, 171, 35, 0.4)',
    bottomColor: 'rgba(147, 79, 0, 0.78)',
    blur: 3
  });
  drawBookVoiceWaveLayer({
    baseY: size * 0.72 - lift * 0.75,
    amplitude: 2 + bookVoiceWaveVolume * 8.5,
    frequency: 0.12,
    speed: -1.35,
    topColor: 'rgba(255, 222, 104, 0.82)',
    bottomColor: 'rgba(105, 62, 0, 0.9)',
    blur: 1.5
  });
  drawBookVoiceWaveLayer({
    baseY: size * 0.8 - lift * 0.45,
    amplitude: 1.5 + bookVoiceWaveVolume * 6,
    frequency: 0.15,
    speed: 1.7,
    topColor: 'rgba(75, 48, 0, 0.92)',
    bottomColor: 'rgba(67, 43, 0, 0.96)',
    blur: 0.75
  });
  window.requestAnimationFrame(renderBookVoiceWave);
}

function initializeBookVoiceWave() {
  if (!bookVoiceWaveCanvas || !bookVoiceWaveContext || typeof window.requestAnimationFrame !== 'function') return;
  resizeBookVoiceWave();
  window.addEventListener('resize', resizeBookVoiceWave, { passive: true });
  window.requestAnimationFrame(renderBookVoiceWave);
}

const isMobileVoiceDevice = typeof navigator !== 'undefined' && /Android|iPhone|iPad|iPod/i.test(navigator.userAgent || '');
const VOICE_PATIENCE_KEY = 'voiceConversationPatience';
const voicePatienceLevels = {
  quick: { label: 'Quick', factor: 0.8 },
  normal: { label: 'Normal', factor: 1 },
  patient: { label: 'Patient', factor: 1.3 }
};
const VOICE_PERSONA_KEY = 'voiceConversationPersona';
const VOICE_ACCENT_KEY = 'voiceConversationAccent';
const VOICE_MEMORY_KEY = 'voiceConversationMemory';
const VOICE_NAME_KEY = 'readerName'; // optional: localStorage.setItem('readerName', 'Frank')
const VOICE_LANGUAGE_KEY = 'yourbookVoiceLanguage';
const VOICE_REQUEST_TIMEOUT_MS = 20000;
const VOICE_TTS_TIMEOUT_MS = 30000;
const VOICE_HISTORY_MESSAGES = 12;
const VOICE_BOOK_CONTEXT_CHARS = 12000;
// After the AI stops talking (or is cut off), anything the mic hears that matches its own words
// within this window is treated as echo, not as the reader.
const VOICE_ECHO_WINDOW_MS = 4000;
const VOICE_ECHO_MIN_WORDS = 4;
// Turn-taking and barge-in tuning.
const VOICE_STILL_TALKING_MS = 450;     // mic voice energy this recent means the reader is still talking
const VOICE_TURN_EXTEND_MAX_MS = 5000;  // longest we keep waiting while the mic still hears voice
const VOICE_BARGE_MIN_VOICED_MS = 300;  // sustained voice needed to interrupt audible speech

let voicePersonaKey = 'buddy';
let voicePatience = 'normal';
let voiceAccent = 'english';
try {
  if (typeof localStorage === 'undefined') throw new Error('no storage');
  const savedPatience = localStorage.getItem(VOICE_PATIENCE_KEY);
  if (voicePatienceLevels[savedPatience]) voicePatience = savedPatience;
  const savedPersona = localStorage.getItem(VOICE_PERSONA_KEY);
  if (voicePersonas[savedPersona]) voicePersonaKey = savedPersona;
  const savedAccent = localStorage.getItem(VOICE_ACCENT_KEY);
  if (voiceAccents[savedAccent]) voiceAccent = savedAccent;
} catch (error) {
  if (typeof localStorage !== 'undefined') console.warn('Voice settings could not be read:', error);
}

function getPreferredVoiceLanguage() {
  if (typeof localStorage === 'undefined') return 'auto';
  try {
    return localStorage.getItem(VOICE_LANGUAGE_KEY) || 'auto';
  } catch (error) {
    console.warn('Voice language preference could not be read:', error);
    return 'auto';
  }
}

function getPreferredVoiceLanguageLabel(code = getPreferredVoiceLanguage()) {
  const languages = window.BookAiRules?.openBookAssistant?.voiceLanguages || [];
  return languages.find(language => language.code === code)?.label || code;
}

function getVoicePersona() {
  return voicePersonas[voicePersonaKey] || voicePersonas.buddy;
}

function getVoiceAccent() {
  return voiceAccents[voiceAccent] || voiceAccents.english;
}

function readVoiceName() {
  try {
    return (localStorage.getItem(VOICE_NAME_KEY) || '').trim().slice(0, 40);
  } catch (error) {
    return '';
  }
}

function pickRandom(list) {
  return list[Math.floor(Math.random() * list.length)];
}

// Random pick that never returns the same item twice in a row for a given key.
const recentPicks = new Map();
function pickNonRepeating(key, list) {
  if (!Array.isArray(list) || !list.length) return '';
  if (list.length === 1) return list[0];
  const choices = list.filter(item => item !== recentPicks.get(key));
  const pick = pickRandom(choices);
  recentPicks.set(key, pick);
  return pick;
}

// ==========================================================
// HUMOUR + MILD SWEARING (per-persona rules, switched off for serious moods and plain-language requests)
// ==========================================================
const VOICE_PROFANITY_COOLDOWN_TURNS = 2; // replies that must pass between two swear words

function shouldAllowProfanity(persona, { mood = 'neutral', formal = false, cooledDown = true } = {}) {
  if (formal || mood === 'serious' || !cooledDown) return false;
  return Boolean(persona?.profanity?.allowed?.length);
}

function containsAllowedProfanity(persona, text) {
  const words = persona?.profanity?.allowed || [];
  if (!words.length) return false;
  return new RegExp(`\\b(?:${words.join('|')})\\b`, 'i').test(String(text || ''));
}

function buildUsageGuidanceBlock(persona, mood = 'neutral', options = {}) {
  if (mood === 'serious' || options.formal) {
    return 'Jokes and swearing: OFF for this reply. Stay warm, clear and grounded.';
  }
  const parts = [];
  const jokeCfg = persona?.jokes && !Array.isArray(persona.jokes) ? persona.jokes : null;
  if (jokeCfg?.when?.length) {
    parts.push(
      `When to joke: ${jokeCfg.when.join(' ')}`,
      `Where to place jokes: ${jokeCfg.where.join(' ')}`,
      `When to skip jokes: ${jokeCfg.avoid.join(' ')}`
    );
  }
  const prof = persona?.profanity;
  if (shouldAllowProfanity(persona, { mood, formal: options.formal, cooledDown: options.cooledDown })) {
    if (prof.when?.length) {
      parts.push(
        `Mild swearing (${prof.allowed.join(', ')}), when to use it: ${prof.when.join(' ')}`,
        `Where to place it: ${prof.where.join(' ')}`,
        `Never use it: ${prof.avoid.join(' ')}`
      );
    } else {
      parts.push(`Language bounds: ${prof.rule} Allowed mild words: ${prof.allowed.join(', ')}.`);
    }
  } else {
    parts.push('Swearing: OFF for this reply.');
  }
  return parts.join('\n');
}

function buildPersonaPromptBlock(persona, mood = 'neutral', options = {}) {
  const jokeList = Array.isArray(persona?.jokes) ? persona.jokes : persona?.jokes?.items || [];
  const sampleJoke = mood === 'serious' || options.formal
    ? ''
    : pickNonRepeating(`${voicePersonaKey}:joke`, jokeList);
  const accent = getVoiceAccent();
  return [
    accent.neutralPersona && persona.styleNeutral ? persona.styleNeutral : persona.style,
    accent.styleAddon,
    persona.disagreementStyle ? `Disagreement approach: ${persona.disagreementStyle}` : '',
    persona.humorRule ? `Humour calibration: ${persona.humorRule}` : '',
    sampleJoke ? `Joke cadence reference (never recite it verbatim, and only use that kind of joke if the moment calls for it): "${sampleJoke}"` : '',
    buildUsageGuidanceBlock(persona, mood, options),
    mood === 'serious'
      ? 'Mood override: keep it grounded, brief and empathetic. No teasing.'
      : mood === 'playful'
        ? 'Mood override: match the light energy and timing without forcing catchphrases.'
        : ''
  ].filter(Boolean).join('\n');
}

// ==========================================================
// MEMORY (survives closing the voice page; kept per book / scope)
// ==========================================================
function voiceMemoryScope() {
  if (voiceConversation?.bookDiscussion && typeof pdfState !== 'undefined') {
    const bookId = String(pdfState.bookId || pdfState.title || '').trim();
    if (bookId) return `book:${bookId}`;
  }
  return typeof chatConversationScope === 'string' && chatConversationScope ? chatConversationScope : 'voice';
}

function readAllVoiceMemory() {
  try {
    return JSON.parse(localStorage.getItem(VOICE_MEMORY_KEY) || '{}') || {};
  } catch (error) {
    return {};
  }
}

function loadVoiceMemory() {
  const entry = readAllVoiceMemory()[voiceMemoryScope()];
  return {
    notes: Array.isArray(entry?.notes) ? entry.notes.slice(-6) : [],
    pages: Array.isArray(entry?.pages) ? entry.pages.slice(-5) : []
  };
}

function saveVoiceMemory(voice) {
  if (!voice || (!voice.readerNotes.length && !voice.pageTrail.length)) return;
  try {
    const all = readAllVoiceMemory();
    all[voiceMemoryScope()] = { notes: voice.readerNotes, pages: voice.pageTrail, at: Date.now() };
    const newest = Object.entries(all).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 10);
    localStorage.setItem(VOICE_MEMORY_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch (error) {
    console.warn('Voice memory could not be saved:', error);
  }
}

const QUIET_PATTERN = /\b(?:let me (?:read|think|focus|finish|concentrate)|give me (?:a )?(?:minute|second|sec|moment|bit)|hold on|one (?:sec|second|minute|moment)|be quiet|keep quiet|shh+|i(?:'ll| will) read|don'?t talk|stop talking)\b/i;
// Identity questions get one fixed, instant answer so the companion can never contradict itself.
const IDENTITY_PATTERN = /\b(?:who (?:are|r) (?:you|u)|what(?:'s| is) your name|what are you|introduce yourself|tell me about yourself|who am i (?:talking|speaking) (?:to|with))\b/i;

function normalizeSpeechWords(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}'\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
}

function editDistance(a, b) {
  const row = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i += 1) {
    let diagonal = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j += 1) {
      const above = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, diagonal + (a[i - 1] === b[j - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return row[b.length];
}

// Speech recognition mangles unusual words ("Mehalah" heard as "mahala", "Rebow" as "rebo"), so echo
// matching must be fuzzy. Short words must match exactly; longer ones may differ by one or two letters.
function wordsMatch(a, b) {
  if (a === b) return true;
  if (Math.min(a.length, b.length) < 4) return false;
  const limit = Math.max(a.length, b.length) >= 6 ? 2 : 1;
  return editDistance(a, b) <= limit;
}

function looksLikeEcho(heard, spoken) {
  const heardWords = normalizeSpeechWords(heard);
  if (!heardWords.length) return false;
  const spokenWords = [...new Set(normalizeSpeechWords(spoken))];
  if (!spokenWords.length) return false;
  const matches = heardWords.filter(word => spokenWords.some(candidate => wordsMatch(word, candidate))).length;
  return matches / heardWords.length >= 0.7;
}

const AFFIRM_PATTERN = /^(?:yes|yeah|yep|yup|sure|okay|ok|right|exactly|correct|uh-?huh|mm-?hm+)[.!,\s]*$/i;

function lastAssistantEndedWithQuestion() {
  for (let index = chatConversation.length - 1; index >= 0; index -= 1) {
    if (chatConversation[index]?.role === 'assistant') {
      return /\?["”’)]*\s*$/.test(String(chatConversation[index].content || '').trim());
    }
  }
  return false;
}

// True when `text` is (mostly) the AI's own voice coming back through the mic shortly after it spoke
// or was cut off. This works even after an interruption, when responseText has already been cleared.
function isRecentAiEcho(voice, text, minWords = VOICE_ECHO_MIN_WORDS) {
  if (isBookOpeningWelcomeEcho(text)) return true;
  if (!voice || (!voice.lastAiText && !voice.readerEchoText)) return false;
  if (normalizeSpeechWords(text).length < minWords) return false;
  const now = performance.now();
  const recentAiEcho = voice.lastAiText
    && now - (voice.lastAiAt || 0) <= VOICE_ECHO_WINDOW_MS
    && looksLikeEcho(text, voice.lastAiText);
  const readerEchoAt = Number(voice.readerEchoAt);
  const recentReaderEcho = voice.readerEchoText
    && Number.isFinite(readerEchoAt)
    && now >= readerEchoAt
    && now - readerEchoAt <= VOICE_ECHO_WINDOW_MS
    && looksLikeEcho(text, voice.readerEchoText);
  return Boolean(recentAiEcho || recentReaderEcho);
}

function beginBookOpeningWelcomeSpeech(text) {
  const speech = { text: String(text || ''), startedAt: performance.now(), endedAt: null };
  bookOpeningWelcomeSpeech = speech;
  notifyReaderAmaniOutput('speaking', speech.text);
  return speech;
}

function finishBookOpeningWelcomeSpeech(speech) {
  if (speech && bookOpeningWelcomeSpeech === speech && speech.endedAt == null) {
    speech.endedAt = performance.now();
    notifyReaderAmaniOutput('ended', speech.text);
  }
}

function notifyReaderAmaniOutput(state, text) {
  if (typeof notifyReaderParent === 'function') {
    notifyReaderParent('yourbook:assistant-voice-state', { state, text: String(text || '') });
  }
}

function isBookOpeningWelcomeEcho(text) {
  const speech = bookOpeningWelcomeSpeech;
  if (!speech) return false;
  const referenceAt = speech.endedAt ?? speech.startedAt;
  if (performance.now() - referenceAt > VOICE_ECHO_WINDOW_MS) return false;
  return normalizeSpeechWords(text).length >= 3 && looksLikeEcho(text, speech.text);
}

const trailingFillerPattern = /\b(?:um+|uh+|er+|erm|hmm+|like|so|and|but|or|because|cause|if|when|that|which|to|the|a|an|of|with|about|i mean|you know|kind of|sort of|well)$/i;

// How long to wait after the last transcript update before treating the reader's turn as finished.
// The recognizer reports text, not silence, and Chrome adds no punctuation, so the transcript alone can
// not tell a thinking pause from the end of a thought. The old 350-950 ms waits were shorter than a
// normal pause between clauses (about 0.5-1.5 s). These survive one; the level meter, where available,
// extends them further while the mic still hears the reader (see maybeSubmitVoiceTurn).
function getEndOfTurnDelay(transcript) {
  const text = String(transcript || '').trim();
  const words = text.split(/\s+/).filter(Boolean).length;
  const endsWithTerminal = /[.?!]$/.test(text);
  const stripped = text.replace(/[.?!]+$/, '');
  let delay;
  if (/[,…-]$/.test(text) || (!endsWithTerminal && trailingFillerPattern.test(stripped))) {
    delay = 2600; // clearly mid-thought: ends on a comma, "and", "because", "um"...
  } else if (words <= 2) {
    delay = 1800; // a fragment; the rest of the sentence is probably still coming
  } else if (endsWithTerminal) {
    delay = 900;
  } else if (words <= 5) {
    delay = 1500;
  } else {
    delay = 1300;
  }
  return Math.round(delay * voicePatienceLevels[voicePatience].factor);
}

// ==========================================================
// PROMPT + COMPLETION
// ==========================================================
function buildIdentityReply(voice) {
  const persona = getVoicePersona();
  const book = voice?.bookDiscussion && pdfState?.title ? ` Right now I’m here to read ${pdfState.title} with you.` : '';
  if (voiceAccent === 'nigerian') {
    return `I’m ${COMPANION_NAME}, your reading buddy. Yes, AI, but I read with you, talk straight and push back when I disagree.${book} ${persona.identityTail}`;
  }
  return `I’m ${COMPANION_NAME}, your African reading companion. Yes, an AI, but I read alongside you, say what I really think, and push back when I disagree.${book} ${persona.identityTail}`;
}

function voiceGreetingLine(voice) {
  if (getPreferredVoiceLanguage() === 'auto') {
    return 'Before we get started, which language would you prefer us to speak?';
  }
  const language = getPreferredVoiceLanguage().split('-')[0].toLowerCase();
  const title = pdfState?.title || 'this book';
  const lastPage = voice?.pageTrail?.[voice.pageTrail.length - 1];
  if (language === 'fr') {
    return pickNonRepeating('greeting:language:fr', voice?.bookDiscussion
      ? [
        lastPage != null ? `Ravie de te retrouver autour de ${title}. On s’était arrêtés vers la page ${lastPage}. Tu veux reprendre où ?` : `Ah, ${title}. Il nous attend. On commence où tu veux.`,
        `${title} est là, prêt à nous embarquer. Qu’est-ce qui t’intrigue ?`
      ]
      : ['Salut ! Je suis là. De quoi as-tu envie de parler ?', 'Bonjour ! On se retrouve. Qu’est-ce qui t’amène ?']);
  }
  if (language === 'es') {
    return pickNonRepeating('greeting:language:es', voice?.bookDiscussion
      ? [
        lastPage != null ? `Qué bueno volver a ${title}. Nos quedamos cerca de la página ${lastPage}. ¿Dónde quieres continuar?` : `Ah, ${title}. Ya nos está esperando. Empezamos por donde quieras.`,
        `${title} está listo para acompañarnos. ¿Qué te ha llamado la atención?`
      ]
      : ['¡Hola! Aquí estoy. ¿De qué te apetece hablar?', '¡Qué bueno verte! ¿Qué tienes en mente?']);
  }
  if (language === 'pt') {
    return pickNonRepeating('greeting:language:pt', voice?.bookDiscussion
      ? [
        lastPage != null ? `Que bom voltar a ${title}. Ficámos perto da página ${lastPage}. Onde queres continuar?` : `Ah, ${title}. Já está à nossa espera. Começamos por onde quiseres.`,
        `${title} está pronto para nos acompanhar. O que te chamou a atenção?`
      ]
      : ['Olá! Estou por aqui. Sobre o que gostavas de conversar?', 'Que bom ter-te por aqui. O que tens em mente?']);
  }
  if (language === 'fi') {
    return pickNonRepeating('greeting:language:fi', voice?.bookDiscussion
      ? [
        lastPage != null ? `Mukava palata kirjan ${title} pariin. Jäimme suunnilleen sivulle ${lastPage}. Mistä jatketaan?` : `Ah, ${title}. Se odottaa meitä. Voimme aloittaa mistä vain.`,
        `${title} on valmiina. Mikä siinä kiinnitti huomiosi?`
      ]
      : ['Hei! Mukava nähdä sinua. Mistä haluaisit jutella?', 'Tervetuloa takaisin! Mitä sinulla on mielessä?']);
  }
  if (language === 'rw') {
    return pickNonRepeating('greeting:language:rw', voice?.bookDiscussion
      ? [
        lastPage != null ? `Nejejwe no kongera kubonana kuri ${title}. Twari tugeze hafi y'urupapuro rwa ${lastPage}. Wakomeza he?` : `Dore ${title}, iradutegereje. Dutangirire aho ushaka.`,
        `${title} iriteguye gusomerwa. Ni iki cyagushimishije?`
      ]
      : ['Muraho! Ndi hano. Ni iki wifuza kuganiraho?', 'Nejejwe no kongera kukubona. Ufite iki mu bitekerezo?']);
  }
  const persona = getVoicePersona();
  const accent = getVoiceAccent();
  if (voice?.bookDiscussion) {
    if (accent === voiceAccents.nigerian) {
      if (lastPage != null && chatConversation.length) {
        return `Welcome back to ${title}, my guy. Last time we were around page ${lastPage}. Continue from wherever you like.`;
      }
      return lastBookOpeningWelcomeTitle === title
        ? `All right, my guy, the book has made its entrance. What caught your eye?`
        : `Ah, ${title}. Nice one. Make we start wherever you like.`;
    }
    if (lastPage != null && chatConversation.length) {
      return `Welcome back to ${title}. Last time we were around page ${lastPage}. Pick up wherever you like.`;
    }
    return lastBookOpeningWelcomeTitle === title
      ? `All right, ${title} has made its entrance. What caught your eye?`
      : persona.bookGreeting(title);
  }
  if (accent === voiceAccents.nigerian) {
    return pickNonRepeating('greeting:nigerian', [
      'How far? You’re here. I’m ready whenever you are.',
      'Ehen! Good timing. Make we talk.',
      'Omo, I was just waiting for you. Talk to me.'
    ]);
  }
  return pickRandom(persona.greetings);
}

function describeReadingPosition(voice) {
  const page = readCurrentBookPage();
  if (page == null) return '';
  const earlier = (voice?.pageTrail || []).filter(entry => entry !== page).slice(-3);
  const readingPage = voice?.reader?.current?.page || voice?.reader?.pos?.page;
  const pendingPage = voice?.reader?.awaitingPagePermission;
  return `The reader’s screen is on page ${page}${readingPage ? `; the read-aloud position is page ${readingPage}` : ''}${pendingPage ? `; you are waiting for permission to continue to page ${pendingPage}` : ''}.${earlier.length ? ` Pages they visited earlier: ${earlier.join(', ')}.` : ''}`;
}

function endsWithCompleteSentence(text) {
  return /[.!?…]["”’')\]]*\s*$/.test(String(text || '').trim());
}

function updateReaderScreenShareControl(shared, message) {
  if (readerScreenShareButton) {
    readerScreenShareButton.textContent = shared ? 'Stop screen sharing' : 'Share screen with AI';
    readerScreenShareButton.setAttribute('aria-pressed', String(shared));
    readerScreenShareButton.title = shared
      ? 'Stop sharing. A page image is only sent when you explicitly ask me to analyze it.'
      : 'Choose the reader browser tab. A page image is only sent when you explicitly ask me to analyze it.';
  }
  if (readerScreenShareStatus) {
    readerScreenShareStatus.textContent = message || (shared
      ? 'Screen sharing is on. A page image is only sent when you ask me to analyze it.'
      : 'Screen sharing is off. No page images are being sent.');
  }
}

function stopReaderScreenSharing(notify = false) {
  readerScreenShareRequestId += 1;
  const stream = readerScreenStream;
  const video = readerScreenVideo;
  readerScreenStream = null;
  readerScreenVideo = null;
  if (video) {
    video.pause();
    video.srcObject = null;
    video.remove();
  }
  stream?.getTracks().forEach(track => track.stop());
  updateReaderScreenShareControl(false, notify
    ? 'Screen sharing stopped. No more screen images will be sent.'
    : 'Screen sharing is off.');
}

async function toggleReaderScreenSharing() {
  if (readerScreenStream) {
    stopReaderScreenSharing(true);
    return;
  }
  if (!navigator.mediaDevices?.getDisplayMedia) {
    const message = 'Screen sharing is not available in this browser.';
    updateReaderScreenShareControl(false, message);
    showToast(message, 'error');
    return;
  }
  readerScreenShareButton.disabled = true;
  const requestId = ++readerScreenShareRequestId;
  let stream = null;
  let video = null;
  try {
    stream = await navigator.mediaDevices.getDisplayMedia({
      video: true,
      audio: false,
      preferCurrentTab: true
    });
    if (requestId !== readerScreenShareRequestId) {
      stream.getTracks().forEach(track => track.stop());
      stream = null;
      return;
    }
    const track = stream.getVideoTracks()[0];
    if (!track) throw new Error('The selected screen did not provide a video track.');
    video = document.createElement('video');
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    video.setAttribute('aria-hidden', 'true');
    video.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:-10px;opacity:0;pointer-events:none;';
    video.srcObject = stream;
    document.body.append(video);
    await video.play();
    readerScreenStream = stream;
    readerScreenVideo = video;
    track.addEventListener('ended', () => {
      if (readerScreenStream === stream) stopReaderScreenSharing(true);
    }, { once: true });
    updateReaderScreenShareControl(true);
  } catch (error) {
    video?.pause();
    if (video) {
      video.srcObject = null;
      video.remove();
    }
    stream?.getTracks().forEach(track => track.stop());
    const cancelled = error.name === 'AbortError' || error.name === 'NotAllowedError';
    const message = cancelled
      ? 'Screen sharing was canceled; no screen was shared.'
      : `Could not start screen sharing: ${error.message}`;
    updateReaderScreenShareControl(false, message);
    if (!cancelled) showToast(message, 'error');
  } finally {
    readerScreenShareButton.disabled = false;
  }
}

async function captureSharedReaderScreen() {
  if (!readerScreenStream) return '';
  const track = readerScreenStream.getVideoTracks().find(item => item.readyState === 'live');
  if (!track || !readerScreenVideo) {
    stopReaderScreenSharing(true);
    return '';
  }
  const video = readerScreenVideo;
  if (video.readyState < 2) {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('The shared screen did not produce a frame.')), 3000);
      video.addEventListener('loadeddata', () => {
        clearTimeout(timeout);
        resolve();
      }, { once: true });
    });
  }
  if (!video.videoWidth || !video.videoHeight) {
    throw new Error('The shared screen did not produce a readable frame.');
  }
  const scale = Math.min(1, 1280 / Math.max(video.videoWidth, video.videoHeight));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
  canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
  const context = canvas.getContext('2d', { alpha: false });
  if (!context) throw new Error('Could not prepare the shared screen image.');
  context.drawImage(video, 0, 0, canvas.width, canvas.height);
  for (const quality of [0.75, 0.6, 0.45]) {
    const image = canvas.toDataURL('image/jpeg', quality);
    const base64 = image.slice(image.indexOf(',') + 1);
    const padding = base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0;
    const imageBytes = Math.floor(base64.length * 3 / 4) - padding;
    if (imageBytes <= 2 * 1024 * 1024) return image;
  }
  throw new Error('The shared screen image is too large to send. Try sharing the reader tab instead of the full display.');
}

async function requestVoiceStream(messages, options, maxTokens) {
  if (typeof window !== 'undefined' && window.location?.pathname.endsWith('/book-reader.html')) {
    throw new Error('AI analysis is available on the Understanding page, not in the Reader.');
  }
  if (options?.readingTurn === true) {
    throw new Error('Refusing to send a reading turn to the AI API.');
  }
  const response = await fetch(options.visionImage ? '/api/chat' : '/api/chat/voice', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    signal: withVoiceTimeout(options.signal, options.timeoutMs || VOICE_REQUEST_TIMEOUT_MS),
    body: JSON.stringify({
      messages,
      stream: true,
      temperature: 0.85,
      top_p: 0.95,
      max_tokens: maxTokens,
      ...(options.visionImage ? {
        chat_template_kwargs: { enable_thinking: false },
        allow_groq_vision_fallback: true
      } : {})
    })
  });
  if (options.visionImage && response.status === 503) {
    const error = new Error('Screen image analysis is temporarily unavailable.');
    error.code = 'VISION_UNAVAILABLE';
    throw error;
  }
  return consumeChatStream(response, {
    onChunk: options.onChunk,
    signal: options.signal,
    allowIncompleteStream: true,
    returnStreamMetadata: true
  });
}

function buildVoiceSystemPrompt(voice, options = {}) {
  const persona = getVoicePersona();
  const name = readVoiceName();
  const parts = [
    ...OPEN_BOOK_VOICE_RULES.systemPromptRules.map(rule => formatVoiceRule(rule, {
      name: COMPANION_NAME
    })),
    buildPersonaPromptBlock(persona, options.mood, {
      formal: voice?.formal,
      cooledDown: (voice?.turnsSinceProfanity ?? 99) >= VOICE_PROFANITY_COOLDOWN_TURNS
    }),
    getVoiceAccent().promptTail
  ].filter(Boolean);
  const preferredLanguage = getPreferredVoiceLanguage();
  parts.push(preferredLanguage === 'auto'
    ? 'Respond in the language used in the reader’s latest message, unless they request another language.'
    : `Respond in ${getPreferredVoiceLanguageLabel(preferredLanguage)} unless the reader explicitly requests a different language.`);
  if (voice?.openingLine) {
    parts.push(formatVoiceRule(OPEN_BOOK_VOICE_RULES.openingLineRule, {
      text: voice.openingLine
    }));
  }
  if (options.bookDiscussion) {
    const loadedTextPages = getVoiceBookPages().filter(page => String(page || '').trim()).length;
    const availability = loadedTextPages
      ? `The active book "${pdfState.title || 'the selected book'}" is loaded, with searchable text on ${loadedTextPages} pages. Never claim that the book itself is not loaded. The excerpts below are selected passages, not the entire book; if a specific passage is missing, say you do not have that passage in the excerpts.`
      : `No searchable text is currently loaded for "${pdfState.title || 'the selected book'}". Do not pretend to have read it.`;
    parts.push(formatVoiceRule(OPEN_BOOK_VOICE_RULES.bookDiscussionRule, {
      title: pdfState.title || 'the selected book',
      availability,
      position: describeReadingPosition(voice)
    }));
  }
  if (options.visionImage) {
    parts.push(OPEN_BOOK_VOICE_RULES.visionImageRule);
  }
  if (name) parts.push(formatVoiceRule(OPEN_BOOK_VOICE_RULES.readerNameRule, { name }));
  if (voice?.formal) parts.push(OPEN_BOOK_VOICE_RULES.plainLanguageRule);
  if (voice?.readerNotes?.length) {
    parts.push(formatVoiceRule(OPEN_BOOK_VOICE_RULES.readerNotesRule, {
      notes: voice.readerNotes.join('\n- ')
    }));
  }
  if (voice?.unfinishedThought && !options.proactive) {
    parts.push(formatVoiceRule(OPEN_BOOK_VOICE_RULES.unfinishedThoughtRule, {
      text: voice.unfinishedThought
    }));
  }
  if (voice?.truncatedThought && !options.proactive) {
    parts.push(formatVoiceRule(OPEN_BOOK_VOICE_RULES.truncatedThoughtRule, {
      text: voice.truncatedThought
    }));
  }
  if (voice?.recentOpeners?.length) {
    parts.push(formatVoiceRule(OPEN_BOOK_VOICE_RULES.recentOpenersRule, {
      openers: voice.recentOpeners.join(' | ')
    }));
  }
  if (lastAssistantEndedWithQuestion()) parts.push(OPEN_BOOK_VOICE_RULES.noQuestionRepeatRule);
  if (options.affirmation) parts.push(OPEN_BOOK_VOICE_RULES.identityRule);
  if (options.proactive) parts.push(OPEN_BOOK_VOICE_RULES.proactiveRule);
  if (!voice?.reader?.active) {
    const readingBlock = buildReadingPromptBlock(voice);
    if (readingBlock) parts.push(readingBlock);
  }
  return parts.join('\n\n');
}

function formatVoiceRule(template, values) {
  return template.replace(/\{(\w+)\}/g, (_match, key) => String(values[key] ?? ''));
}

function trimToCompleteSentence(text) {
  const clean = String(text || '').trim();
  if (!clean || /[.!?…"”’)]$/.test(clean)) return clean;
  const cut = Math.max(clean.lastIndexOf('. '), clean.lastIndexOf('! '), clean.lastIndexOf('? '));
  if (cut > 20) return clean.slice(0, cut + 1).trim();
  return `${clean.replace(/[,;:\s-]+$/, '')}.`;
}

function withVoiceTimeout(signal, ms) {
  const timeout = AbortSignal.timeout(ms);
  if (!signal) return timeout;
  return typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : signal;
}

function getVoiceBookPages() {
  const fromState = typeof pdfState !== 'undefined' && Array.isArray(pdfState.pageText)
    ? pdfState.pageText
    : [];
  const fromFull = typeof fullText !== 'undefined' && Array.isArray(fullText)
    ? fullText
    : [];
  const length = Math.max(fromState.length, fromFull.length);
  const merged = [];
  for (let index = 0; index < length; index += 1) {
    const statePage = String(fromState[index] ?? '');
    const fullPage = String(fromFull[index] ?? '');
    merged.push(statePage.trim().length >= fullPage.trim().length ? statePage : fullPage);
  }
  return merged;
}

function isReadableVoicePassage(text) {
  const raw = String(text || '').trim();
  const lines = raw.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (/^(?:table\s+of\s+)?contents\b/i.test(lines[0] || '')) return false;
  const chapterReferences = raw.match(/\bchapter\s+(?:\d+|[ivxlcdm]+|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve)\b/gi) || [];
  if (chapterReferences.length >= 3 && !/[.!?]\s+[A-Z]/.test(raw)) return false;
  const contentsEntries = lines.filter(line =>
    /^(?:chapter\s+(?:\d+|[ivxlcdm]+|[a-z]+)|(?:\d+|[ivxlcdm]+))[.:)\s-].*(?:\.{2,}|…{2,}|\s+\d{1,4})$/i.test(line)
  );
  if (lines.length >= 3 && contentsEntries.length / lines.length >= 0.6) return false;
  const content = raw.replace(/\s+/g, ' ');
  const words = content.match(/[\p{L}\p{N}]+/gu) || [];
  return content.length >= 100 && words.length >= 18 && /[.!?](?:["'”’)]?\s|$)/.test(content);
}

function getVoiceChapterForPage(pageNumber, chapterStarts) {
  let activeChapter = null;
  for (const chapter of chapterStarts) {
    if (Number(chapter.page) > pageNumber) break;
    if (!activeChapter || Number(chapter.page) > Number(activeChapter.page)) activeChapter = chapter;
  }
  return activeChapter;
}

function parseVoiceChapterNumber(token) {
  const numberWords = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen', 'twenty'];
  const ordinalWords = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth', 'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth', 'twentieth'];
  const word = String(token || '').toLowerCase();
  if (/^\d+$/.test(word)) return Number(word);
  const number = numberWords.indexOf(word);
  if (number >= 0) return number;
  const ordinal = ordinalWords.indexOf(word);
  if (ordinal >= 0) return ordinal;
  if (!/^[ivxlcdm]+$/.test(word)) return 0;
  const romanValues = { i: 1, v: 5, x: 10, l: 50, c: 100, d: 500, m: 1000 };
  return [...word].reduce((total, char, index, chars) =>
    total + (romanValues[char] < (romanValues[chars[index + 1]] || 0) ? -romanValues[char] : romanValues[char]), 0);
}

function resolveVoiceChapter(prompt, chapterList, pages, readablePages) {
  const isNamedChapter = chapter => !/^page\s+\d+$/i.test(String(chapter.title || '').trim());
  const match = String(prompt || '').match(/\bchapter\s+([\da-z]+)\b/i);
  if (match) {
    const token = match[1].toLowerCase();
    const number = parseVoiceChapterNumber(token);
    if (number > 0) {
      for (let index = 0; index < pages.length; index += 1) {
        const text = String(pages[index] || '');
        if (!readablePages[index]) continue;
        const heading = text.split(/\r?\n/).slice(0, 8)
          .map(line => line.trim())
          .find(line => /^chapter\s+[\da-z]+\b/i.test(line));
        if (heading && parseVoiceChapterNumber(heading.match(/^chapter\s+([\da-z]+)/i)[1]) === number) {
          const headingTitle = heading.match(/^chapter\s+[\da-z]+\s*[:.-]\s*(.{2,80})$/i);
          const mappedChapter = chapterList.find(chapter => Number(chapter.page) === index + 1
            && !/^page\s+\d+$/i.test(String(chapter.title || '')));
          return {
            num: number,
            title: mappedChapter?.title || (headingTitle ? `Chapter ${number}: ${headingTitle[1]}` : `Chapter ${number}`),
            page: index + 1
          };
        }
      }
      const byNumber = chapterList.find(chapter => isNamedChapter(chapter)
        && Number(chapter.num) === number
        && readablePages[Number(chapter.page) - 1]);
      if (byNumber) return byNumber;
    }
    if (token.length >= 4) {
      const byTitle = chapterList.find(chapter => {
        const page = Number(chapter.page);
        return isNamedChapter(chapter)
          && readablePages[page - 1]
          && String(chapter.title || '').toLowerCase().includes(token);
      });
      if (byTitle) return byTitle;
    }
  }
  const normalizedPrompt = String(prompt || '').toLowerCase();
  return chapterList.find(chapter => {
    const title = String(chapter.title || '').trim().toLowerCase();
    const page = Number(chapter.page);
    return isNamedChapter(chapter)
      && Number.isInteger(page)
      && readablePages[page - 1]
      && title.length > 3
      && normalizedPrompt.includes(title);
  }) || null;
}

function getVoiceChapterPageRange(chapter, chapterStarts, pages) {
  if (!chapter) return null;
  const mappedPage = Number(chapter.page);
  const startPage = Number.isInteger(mappedPage) && mappedPage > 0 ? mappedPage : 0;
  if (!startPage || startPage > pages.length) return null;
  const nextChapter = chapterStarts.find(item => Number(item.page) > startPage);
  const nextPage = nextChapter
    ? Number(nextChapter.page)
    : pages.length + 1;
  return {
    start: startPage - 1,
    end: Math.min(pages.length - 1, nextPage - 2)
  };
}

function buildVoiceBookContext(prompt, maxChars = VOICE_BOOK_CONTEXT_CHARS) {
  const pages = getVoiceBookPages();
  if (!pages.length) return '';
  const rawChapters = typeof chapters !== 'undefined' && Array.isArray(chapters) ? chapters : [];
  const readablePages = pages.map(isReadableVoicePassage);
  const structure = typeof getVoiceStructure === 'function' ? getVoiceStructure(pages) : null;
  const chapterData = structure ? structure.entries : rawChapters;
  const chapterStarts = chapterData
    .map(chapter => {
      const mappedPage = Number(chapter.page);
      const page = Number.isInteger(mappedPage) && mappedPage > 0
        ? mappedPage
        : Number(chapter.num);
      return Number.isInteger(page) && page > 0 ? { ...chapter, page } : null;
    })
    .filter(chapter => chapter
      && chapter.page <= pages.length
      && readablePages[chapter.page - 1])
    .sort((a, b) => Number(a.page) - Number(b.page));
  const currentPage = Math.max(0, Math.min(
    pages.length - 1,
    (Number(pdfState.doc ? pdfState.currentPage : currentDisplayPage) || 1) - 1
  ));
  const priorReaderPrompts = String(prompt || '').trim()
    ? chatConversation.slice(-6)
      .filter(message => message.role === 'user')
      .slice(-2)
      .map(message => message.content)
      .join(' ')
    : '';
  const searchText = `${priorReaderPrompts} ${prompt || ''}`.toLowerCase();
  const ignoredTerms = new Set([
    'about', 'after', 'again', 'also', 'and', 'are', 'because', 'been', 'before', 'book',
    'but', 'can', 'chapter', 'could', 'did', 'does', 'for', 'from', 'had', 'has', 'have',
    'her', 'him', 'his', 'how', 'into', 'its', 'just', 'like', 'more', 'not', 'our',
    'page', 'please', 'read', 'she', 'should', 'tell', 'that', 'the', 'their', 'them',
    'there', 'these', 'they', 'this', 'was', 'were', 'what', 'when', 'where', 'which',
    'while', 'who', 'with', 'would', 'you', 'your', 'explain'
  ]);
  const terms = [...new Set((searchText.match(/[\p{L}\p{N}]{3,}/gu) || [])
    .filter(term => !ignoredTerms.has(term)))].slice(0, 12);
  const requestedChapter = resolveVoiceChapter(prompt, chapterStarts, pages, readablePages);
  const requestedRange = getVoiceChapterPageRange(requestedChapter, chapterStarts, pages);
  const candidates = pages.reduce((matches, value, index) => {
    const text = String(value || '').trim();
    if (!text) return matches;
    const chapter = getVoiceChapterForPage(index + 1, chapterStarts);
    const readable = readablePages[index];
    const pageTerms = new Set(text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) || []);
    const score = terms.reduce((total, term) => total + Number(pageTerms.has(term)), 0)
      + Number(readable) * 2
      + (index === currentPage ? 1 : 0)
      + (requestedRange && index >= requestedRange.start && index <= requestedRange.end ? 20 : 0);
    matches.push({ index, text, chapter, readable, score });
    return matches;
  }, []);

  let relevant = requestedRange
    ? candidates.filter(item => item.index >= requestedRange.start && item.index <= requestedRange.end)
    : candidates.filter(item => item.score > Number(item.readable) * 2 + Number(item.index === currentPage));
  if (!relevant.length && !requestedRange) {
    relevant = candidates.filter(item => Math.abs(item.index - currentPage) <= 1);
  }
  if (relevant.some(item => item.readable)) {
    relevant = relevant.filter(item => item.readable);
  }
  relevant.sort((a, b) => b.score - a.score || Math.abs(a.index - currentPage) - Math.abs(b.index - currentPage));
  const visiblePage = candidates.find(item => item.index === currentPage);
  const selectedPages = [
    ...(visiblePage ? [visiblePage] : []),
    ...relevant.filter(item => item.index !== currentPage).slice(0, visiblePage ? 5 : 6)
  ];
  const askedPageMatch = String(prompt || '').match(/\bpage\s+([\da-z]+)\b/i);
  const askedPageNumber = askedPageMatch ? parseVoiceChapterNumber(askedPageMatch[1]) : 0;
  const asked = askedPageNumber > 0 ? askedPageNumber - 1 : -1;
  const askedPage = candidates.find(item => item.index === asked);
  if (askedPage && asked !== currentPage) {
    const selectedIndex = selectedPages.findIndex(item => item.index === asked);
    if (selectedIndex >= 0) selectedPages.splice(selectedIndex, 1);
    selectedPages.unshift(askedPage);
    if (selectedPages.length > 6) selectedPages.pop();
  }

  const readableChapterTitles = [...new Set(candidates
    .filter(item => item.chapter && item.readable && !/^page\s+\d+$/i.test(String(item.chapter.title || '')))
    .map(item => String(item.chapter.title).trim()))].slice(0, 40);
  const chapterListText = readableChapterTitles.length
    ? readableChapterTitles.join('; ')
    : 'No chapter has a readable passage mapped in the loaded text.';
  const title = typeof pdfState !== 'undefined' && pdfState.title ? pdfState.title : 'Selected book';
  const contextParts = [
    `Book: ${title}`,
    `The complete loaded book is available for retrieval across ${pages.length} pages. The reader’s current page is ${currentPage + 1}; an explicitly requested page is prioritized below, followed by the current page and passages most relevant to the reader’s question.`,
    `Chapters with readable text in the loaded book: ${chapterListText}`,
    requestedChapter ? `Requested chapter: ${requestedChapter.title}.` : ''
  ].filter(Boolean);

  if (typeof selectedText !== 'undefined' && String(selectedText || '').trim()) {
    contextParts.push(`Reader-selected book text:\n${String(selectedText).trim().slice(0, 1600)}`);
  }
  for (const item of selectedPages) {
    const chapterTitle = item.chapter && !/^page\s+\d+$/i.test(String(item.chapter.title || ''))
      ? `${item.chapter.title}, `
      : '';
    const availability = item.index === currentPage
      ? `Current visible reader page${item.readable ? '' : ' (no readable passage text)'}`
      : item.readable ? 'Readable passage' : 'Not enough passage text to read aloud';
    const passage = `${availability} — ${chapterTitle}page ${item.index + 1}:\n${item.text.slice(0, item.index === currentPage || item.index === asked ? 5000 : 2400)}`;
    if (contextParts.join('\n\n').length + passage.length > maxChars) break;
    contextParts.push(passage);
  }
  return contextParts.join('\n\n');
}

function isExplicitBookAnalysisRequest(prompt, options = {}, voice = voiceConversation) {
  if (options.proactive) return false;
  const text = String(prompt || '').trim();
  const readingCommandStart = globalThis.BookAiRules?.openBookAssistant?.readerCommands?.readingCommandStart;
  if (readingCommandStart?.test(text)) return false;
  if (options.bookAnalysis === true || options.includeBookContext === true || voice?.reader?.explain) return true;
  const refersToBookContent = /\b(?:book|chapter|page|passage|paragraph|sentence|excerpt|author|character|story|plot|theme|idea|quote|text|this|that|these|those|he|she|they|him|her|what i read|what you read|last passage)\b/i.test(text);
  return refersToBookContent
    && /\b(?:analy[sz]e|explain|discuss|summari[sz]e|summary|interpret|compare|evaluate|define|break(?: it| this| that)? down|tell me (?:more )?about|what(?:\s+does|\s+did|\s+is|\s+are|\s+happened|\s+do you think)?|why|how|who|which|where|when|mean|meaning|i (?:do not|don't) understand)\b/i.test(text);
}

// The server (/api/chat/voice, see voice-llm-proxy.js) races GROQ_API and NVIDIA_API and streams the winner.
// API keys never reach the browser.
async function requestVoiceCompletion(prompt, options = {}) {
  const voice = voiceConversation;
  const readingTurn = options.readingTurn === true;
  if (readingTurn) throw new Error('Refusing to send a reading turn to the AI API.');
  const bookDiscussion = options.bookDiscussion === true || voice?.bookDiscussion === true;
  const requestOptions = bookDiscussion === options.bookDiscussion
    ? options
    : { ...options, bookDiscussion };
  const includeBookContext = bookDiscussion && isExplicitBookAnalysisRequest(prompt, options, voice);
  let screenImage = '';
  if (includeBookContext && readerScreenStream) {
    try {
      screenImage = await captureSharedReaderScreen();
    } catch (error) {
      if (options.signal?.aborted) throw error;
      console.warn('Shared screen capture failed; continuing the voice turn without an image:', error);
      updateReaderScreenShareControl(
        true,
        'Could not capture the shared screen. Continuing with your words and book text.'
      );
    }
  }
  const visionOptions = screenImage ? { ...requestOptions, visionImage: true } : requestOptions;
  const streamOptions = {
    ...options,
    readingTurn,
    ...(screenImage ? { visionImage: true } : {})
  };
  const bookContext = includeBookContext
    ? buildVoiceBookContext(prompt)
    : '';
  const system = [
    buildVoiceSystemPrompt(voice, visionOptions),
    bookContext ? `Evidence from the book. Excerpts may be incomplete.\n\n${bookContext}` : ''
  ].filter(Boolean).join('\n\n');
  const messages = [
    { role: 'system', content: system },
    ...chatConversation.slice(-VOICE_HISTORY_MESSAGES),
    {
      role: 'user',
      content: screenImage
        ? [
            { type: 'text', text: `The reader shared the current screen for this turn. Use the visible reader page as the primary source. The reader says: ${prompt}` },
            { type: 'image_url', image_url: { url: screenImage } }
          ]
        : prompt
    }
  ];
  const maxTokens = options.proactive ? 100 : 180;
  let firstStream;
  try {
    firstStream = await requestVoiceStream(messages, streamOptions, maxTokens);
    if (screenImage) updateReaderScreenShareControl(true);
  } catch (error) {
    if (!screenImage || options.signal?.aborted) throw error;
    console.warn('Voice screen-image request failed; retrying the spoken turn without the image:', error);
    streamOptions.visionImage = false;
    const fallbackPrompt = options.inspectSharedScreen
      ? '[App cue: the screen image could not be checked. Briefly say you cannot inspect it right now, then respond using available book text without guessing what is visible.]'
      : prompt;
    messages[0] = {
      role: 'system',
      content: [
        buildVoiceSystemPrompt(voice, requestOptions),
        bookContext ? `Evidence from the book. Excerpts may be incomplete.\n\n${bookContext}` : '',
        'The shared screen image could not be checked this turn, so you cannot see it. Briefly say you cannot inspect the screen right now, then help using supplied book text if relevant. Never guess what is on screen. Ignore any earlier app cue asking you to inspect an attached image.'
      ].filter(Boolean).join('\n\n')
    };
    messages[messages.length - 1] = { role: 'user', content: fallbackPrompt };
    updateReaderScreenShareControl(true, 'Screen check unavailable; replying without the screen image.');
    firstStream = await requestVoiceStream(messages, streamOptions, maxTokens);
  }
  if (options.signal?.aborted) {
    const error = new Error('The voice response was aborted.');
    error.name = 'AbortError';
    throw error;
  }
  if (firstStream.error) console.warn('Voice response stream ended unexpectedly:', firstStream.error);
  let raw = firstStream.text;
  let truncated = firstStream.truncated;
  let continuationAttempted = false;

  if (raw && !endsWithCompleteSentence(raw) && !options.signal?.aborted) {
    continuationAttempted = true;
    const continuationMessages = [
      ...messages,
      { role: 'assistant', content: raw },
      {
        role: 'user',
        content: 'Continue the unfinished reply from its exact ending. Do not repeat any of the text already said. Finish the sentence and end the reply naturally in one short sentence. Output only the continuation.'
      }
    ];
    try {
      const continuation = await requestVoiceStream(
        continuationMessages,
        { ...streamOptions, onChunk: undefined, timeoutMs: 12000 },
        120
      );
      if (continuation.error) console.warn('Voice reply continuation stream ended unexpectedly:', continuation.error);
      if (continuation.text) raw = `${raw.trim()} ${continuation.text.trim()}`;
      truncated = continuation.truncated || !endsWithCompleteSentence(raw);
    } catch (error) {
      if (options.signal?.aborted) throw error;
      truncated = true;
      console.warn('Voice reply continuation failed:', error.message);
    }
  }

  if (!raw.trim()) throw new Error('The AI service returned an empty answer.');
  const answer = truncated
    ? `${raw.trim()} [truncated]`
    : trimToCompleteSentence(raw.replace(/\[[^\]]*\]/g, ' ').replace(/\s+/g, ' ').trim());
  if (voice) {
    voice.replyTruncated = truncated;
    voice.truncatedThought = truncated && !endsWithCompleteSentence(raw)
      ? raw.trim().slice(-220)
      : '';
  }
  if (continuationAttempted || truncated) options.onChunk?.(answer);
  if (!answer) throw new Error('The AI service returned an empty answer.');
  if (voice) {
    const opener = answer.split(/\s+/).slice(0, 2).join(' ').replace(/[^\p{L}\p{N}'\s]/gu, '');
    if (opener) voice.recentOpeners = [...(voice.recentOpeners || []), opener].slice(-4);
    // Code-level cooldown: the prompt asks for restraint, this guarantees no back-to-back swearing.
    voice.turnsSinceProfanity = containsAllowedProfanity(getVoicePersona(), answer)
      ? 0
      : (voice.turnsSinceProfanity ?? 99) + 1;
    if (!options.proactive) voice.unfinishedThought = '';
  }
  return answer;
}

// ==========================================================
// REAL-TIME VOICE CONVERSATION ENGINE
//  - continuous listening (always on, even while the AI talks)
//  - voice barge-in: speak over the AI and it stops immediately
//  - adaptive end-of-turn detection (waits longer when you trail off)
//  - echo filtering so the AI doesn't hear itself (also right after an interruption)
//  - queued speech, live captions
//  - personalities, voices/accents, opinions, mood awareness, spontaneous remarks
//  - quiet reading mode, page-change reactions, reader memory
// ==========================================================
function ensureVoicePageExtras() {
  if (voiceConversationPage.dataset.enhanced === '1') return;
  voiceConversationPage.dataset.enhanced = '1';

  const style = document.createElement('style');
  style.textContent = `
    .voice-conversation-title, .voice-conversation-subtitle { display: none; }
    .voice-wave { transform: scaleY(calc(.8 + var(--voice-level, 0) * .9)); transition: transform 80ms linear; }
    .voice-conversation-caption { width: min(520px, 90vw); min-height: 48px; margin: -6px 0 18px; color: var(--text-primary); font: italic 17px/1.45 'EB Garamond', Georgia, serif; overflow-wrap: anywhere; }
    .voice-conversation-caption[data-who="ai"] { color: var(--text-secondary); font-style: normal; }
    .voice-conversation-patience, .voice-conversation-persona { min-height: 34px; padding: 0 12px; border: 1px solid var(--border-color); background: transparent; color: var(--text-secondary); font: 600 11px 'Inter', sans-serif; cursor: pointer; }
    .voice-conversation-patience:hover, .voice-conversation-persona:hover { border-color: var(--accent); color: var(--text-primary); }
    body.voice-only-mode .voice-conversation-page[data-state="hearing"] .voice-wave span { animation-duration: 520ms; opacity: 1; }
    body.voice-only-mode .voice-conversation-page[data-state="thinking"] .voice-wave span { animation-duration: 1400ms; opacity: .6; }
    body.voice-only-mode .voice-conversation-page[data-state="interrupted"] .voice-wave span { animation-duration: 300ms; background: var(--accent-light); opacity: 1; }
    body.voice-only-mode .voice-conversation-page[data-state="muted"] .voice-wave span { animation-play-state: paused; opacity: .25; }
    body.voice-only-mode .voice-conversation-page[data-state="quiet"] .voice-wave span { animation-play-state: paused; opacity: .35; }
  `;
  document.head.append(style);

  const caption = document.createElement('p');
  caption.className = 'voice-conversation-caption';
  caption.id = 'voiceConversationCaption';
  caption.setAttribute('aria-live', 'off');
  voiceConversationPageStatus.after(caption);

  const personaButton = document.createElement('button');
  personaButton.type = 'button';
  personaButton.className = 'voice-conversation-persona';
  personaButton.title = 'Change my personality';
  const renderPersona = () => { personaButton.textContent = `Personality: ${getVoicePersona().label}`; };
  renderPersona();
  personaButton.addEventListener('click', () => {
    const keys = Object.keys(voicePersonas);
    voicePersonaKey = keys[(keys.indexOf(voicePersonaKey) + 1) % keys.length];
    try {
      localStorage.setItem(VOICE_PERSONA_KEY, voicePersonaKey);
    } catch (error) {
      console.warn('Voice personality could not be saved:', error);
    }
    renderPersona();
  });

  const accentButton = document.createElement('button');
  accentButton.type = 'button';
  accentButton.className = 'voice-conversation-persona';
  accentButton.title = 'Change my voice';
  const renderAccent = () => {
    const accent = getVoiceAccent();
    // Be honest when the real accent voice is not set up: only the wording is Nigerian then.
    const wordingOnly = Boolean(accent.tts) && accentTtsState === 'unavailable';
    accentButton.textContent = `Voice: ${accent.label}${wordingOnly ? ' (wording only)' : ''}`;
    accentButton.title = wordingOnly
      ? 'The Nigerian voice provider is unavailable. Configure ELEVENLABS_API and ELEVENLABS_VOICE_ID; I use Piper with Nigerian wording for now.'
      : 'Change my voice';
  };
  refreshAccentButton = renderAccent;
  renderAccent();
  accentButton.addEventListener('click', () => {
    const keys = Object.keys(voiceAccents);
    voiceAccent = keys[(keys.indexOf(voiceAccent) + 1) % keys.length];
    try {
      localStorage.setItem(VOICE_ACCENT_KEY, voiceAccent);
    } catch (error) {
      console.warn('Voice accent could not be saved:', error);
    }
    renderAccent();
    void probeAccentTts();
  });

  const patienceButton = document.createElement('button');
  patienceButton.type = 'button';
  patienceButton.className = 'voice-conversation-patience';
  patienceButton.title = 'How long I wait after you pause before answering';
  const renderPatience = () => { patienceButton.textContent = `Patience: ${voicePatienceLevels[voicePatience].label}`; };
  renderPatience();
  patienceButton.addEventListener('click', () => {
    const keys = Object.keys(voicePatienceLevels);
    voicePatience = keys[(keys.indexOf(voicePatience) + 1) % keys.length];
    try {
      localStorage.setItem(VOICE_PATIENCE_KEY, voicePatience);
    } catch (error) {
      console.warn('Voice patience setting could not be saved:', error);
    }
    renderPatience();
  });
  voiceConversationEnd.before(personaButton);
  voiceConversationEnd.before(accentButton);
  voiceConversationEnd.before(patienceButton);
}

function setVoiceCaption(text, who = 'user') {
  const caption = document.getElementById('voiceConversationCaption');
  if (!caption) return;
  caption.dataset.who = who;
  caption.textContent = text || '';
}

function setVoiceConversationStatus(message, state = '') {
  if (chatVoiceStatus) {
    chatVoiceStatus.textContent = message;
    chatVoiceStatus.dataset.state = state;
  }
  if (voiceConversationPageStatus) voiceConversationPageStatus.textContent = message;
  if (voiceConversationPage) voiceConversationPage.dataset.state = state;
  if (state === 'error' && voiceConversation?.bookDiscussion) showToast(message, 'error');
}

function setListeningStatus(voice) {
  if (voice.muted) {
    setVoiceConversationStatus('Microphone muted. Tap the microphone to unmute.', 'muted');
  } else if (voice.quiet) {
    setVoiceConversationStatus('Quiet reading mode. I’ll stay silent until you speak or tap the microphone.', 'quiet');
  } else {
    setVoiceConversationStatus('Listening. Take your time; I will wait for you to finish.', 'listening');
  }
}

function isVoiceAiBusy(voice) {
  return Boolean(voice?.enabled && !voice.userSpeaking && (voice.responsePending || voice.speechPending > 0));
}

function countWords(text) {
  return String(text || '').trim().split(/\s+/).filter(Boolean).length;
}

// Text of one recognizer result, minus the words that were already handled (sent as a turn, or dropped as
// echo). Chrome keeps appending to the SAME in-progress result while the reader talks, so after a turn is
// submitted early the rest of that result still belongs to the next turn. The old code skipped the whole
// result by index, which silently threw away everything said after a premature submit.
function voiceResultText(voice, index) {
  let piece = String(voice.results?.[index]?.[0]?.transcript || '').trim();
  if (piece && voice.consumed && voice.consumed.index === index) {
    piece = piece.split(/\s+/).slice(voice.consumed.words).join(' ');
  }
  return piece;
}

function voiceResultsText(voice, from, to = voice.results?.length || 0) {
  const parts = [];
  for (let index = from; index < to; index += 1) {
    const piece = voiceResultText(voice, index);
    if (piece) parts.push(piece);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

function composeVoiceTranscript(voice) {
  if (!voice) return '';
  const parts = [];
  if (voice.carry) parts.push(voice.carry);
  if (voice.results) {
    const text = voiceResultsText(voice, voice.turnStartIndex);
    if (text) parts.push(text);
  }
  return parts.join(' ').replace(/\s+/g, ' ').trim();
}

// Mark everything recognized so far as handled (submitted, echo, or muted) without losing what the reader
// says next inside the same in-progress result.
function consumeVoiceResults(voice) {
  const count = voice.lastResultCount || 0;
  const last = voice.results?.[count - 1];
  if (last && !last.isFinal) {
    voice.turnStartIndex = count - 1;
    voice.consumed = { index: count - 1, words: countWords(last[0]?.transcript) };
  } else {
    voice.turnStartIndex = count;
    voice.consumed = null;
  }
}

function updateVoiceConversationControls() {
  const voice = voiceConversation;
  const active = Boolean(voice?.enabled);
  const aiBusy = active && isVoiceAiBusy(voice);
  const voiceTurnBusy = active && (voice.responsePending || voice.speechPending > 0);
  const hasPending = active && !aiBusy && Boolean(composeVoiceTranscript(voice));
  const pendingPage = active && voice.bookDiscussion && voice.reader?.awaitingPagePermission;
  if (readerPageConfirmation) {
    readerPageConfirmation.hidden = !pendingPage;
    if (pendingPage && readerPageConfirmationText) {
      const currentPage = voice.reader.lastApprovedPage || readCurrentBookPage();
      readerPageConfirmationText.textContent = currentPage
        ? `Continue from page ${currentPage} to page ${pendingPage}?`
        : `Continue to page ${pendingPage}?`;
    }
  }
  if (chatVoiceConversationButton) {
    chatVoiceConversationButton.textContent = active ? 'End voice conversation' : 'Start voice conversation';
    chatVoiceConversationButton.setAttribute('aria-pressed', String(active));
  }
  if (bookVoiceConversationButton) {
    const bookVoiceActive = Boolean(active && voice.bookDiscussion);
    const bookVoiceLabel = bookVoiceActive ? 'Stop the book conversation' : 'Talk with AI about this book';
    bookVoiceConversationButton.setAttribute('aria-label', bookVoiceLabel);
    bookVoiceConversationButton.title = bookVoiceLabel;
    bookVoiceConversationButton.setAttribute('aria-pressed', String(bookVoiceActive));
    bookVoiceConversationButton.classList.toggle('listening', bookVoiceActive && !voice.muted);
  }

  let label = 'Start voice conversation';
  if (active) {
    label = aiBusy
      ? 'Interrupt and speak'
      : hasPending
        ? 'Send what you said'
        : voice.quiet
          ? 'End quiet mode'
          : voice.muted
            ? 'Unmute microphone'
            : 'Mute microphone';
  }
  voiceConversationMic?.setAttribute('aria-label', label);
  if (voiceConversationMic) voiceConversationMic.title = label;
  if (chatVoiceButton) {
    chatVoiceButton.classList.toggle('listening', active && !voice.muted);
  }
  if (chatSendButton) chatSendButton.disabled = voiceTurnBusy;
  if (chatImageButton) chatImageButton.disabled = voiceTurnBusy;
  if (chatInput) chatInput.disabled = voiceTurnBusy;
  if (!active) {
    chatVoiceButton?.setAttribute('aria-label', 'Record a voice message');
    if (chatVoiceButton) chatVoiceButton.title = 'Speak a message';
    return;
  }
  chatVoiceButton?.setAttribute('aria-label', label);
  if (chatVoiceButton) chatVoiceButton.title = label;
}

// ----- microphone level meter (drives waveform + barge-in gating) -----
async function startVoiceMeter(voice) {
  // Analyze local microphone levels so echo-cancelled voice activity can gate barge-in.
  if (isMobileVoiceDevice || !navigator.mediaDevices?.getUserMedia) return;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    });
    if (voiceConversation !== voice || !voice.enabled) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) {
      stream.getTracks().forEach(track => track.stop());
      return;
    }
    const context = new AudioContextClass();
    if (context.state === 'suspended') await context.resume().catch(() => {});
    const analyser = context.createAnalyser();
    analyser.fftSize = 1024;
    analyser.smoothingTimeConstant = 0.6;
    context.createMediaStreamSource(stream).connect(analyser);
    const data = new Uint8Array(analyser.fftSize);
    const meter = { stream, context, analyser, data, frame: 0, noiseFloor: 0.012 };
    voice.meter = meter;
    const tick = () => {
      if (voice.meter !== meter) return;
      analyser.getByteTimeDomainData(data);
      let sum = 0;
      for (let index = 0; index < data.length; index += 1) {
        const sample = (data[index] - 128) / 128;
        sum += sample * sample;
      }
      const rms = Math.sqrt(sum / data.length);
      voice.level = rms;
      voice.peak = Math.max(rms, (voice.peak || 0) * 0.97);
      if (rms < meter.noiseFloor * 2.5 + 0.01) meter.noiseFloor = meter.noiseFloor * 0.97 + rms * 0.03;
      // Voice activity: when the mic last heard voice-level energy, and a leaky integrator of how much of
      // the recent past was voiced. Sustained speech builds it up fast; a click or a cough barely moves it.
      const tickTime = performance.now();
      const dt = Math.min(100, tickTime - (meter.lastTick || tickTime));
      meter.lastTick = tickTime;
      const voiced = rms > Math.max(0.02, meter.noiseFloor * 2.5 + 0.005);
      if (voiced) voice.lastVoiceAt = tickTime;
      voice.voicedMs = Math.max(0, Math.min(3000, (voice.voicedMs || 0) + (voiced ? dt : -dt)));
      voiceConversationPage.style.setProperty('--voice-level', Math.min(1, rms * 7).toFixed(2));
      meter.frame = requestAnimationFrame(tick);
    };
    tick();
  } catch (error) {
    console.warn('Voice level meter unavailable (barge-in will use speech detection only):', error.message);
    voice.meter = null;
  }
}

function stopVoiceMeter(voice) {
  const meter = voice?.meter;
  if (!meter) return;
  voice.meter = null;
  cancelAnimationFrame(meter.frame);
  meter.stream.getTracks().forEach(track => track.stop());
  meter.context.close().catch(() => {});
  voiceConversationPage.style.removeProperty('--voice-level');
}

// ----- continuous speech recognition -----
function startVoiceRecognition(voice) {
  if (!voice?.enabled || voiceConversation !== voice || voice.recognition) return;
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!Recognition) {
    stopVoiceConversation(
      'Voice input is not supported in this browser. Try a recent version of Chrome, Edge, or Safari.',
      { error: true }
    );
    return;
  }
  try {
    const recognition = new Recognition();
    voice.recognition = recognition;
    voice.results = null;
    voice.turnStartIndex = 0;
    voice.consumed = null;
    voice.bargeStartIndex = null;
    voice.lastResultCount = 0;
    voice.recognitionError = '';
    const preferredLanguage = getPreferredVoiceLanguage();
    recognition.lang = preferredLanguage === 'auto' ? (navigator.language || 'en-US') : preferredLanguage;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    recognition.addEventListener('result', event => handleVoiceRecognitionResult(voice, event));
    recognition.addEventListener('error', event => {
      voice.recognitionError = event.error || 'unknown';
      if (['not-allowed', 'service-not-allowed'].includes(event.error)) {
        stopVoiceConversation(
          'Microphone access was not allowed. Allow microphone access for this site in your browser, then tap the book voice button to try again.',
          { error: true }
        );
      } else if (event.error === 'audio-capture') {
        stopVoiceConversation('No microphone was found. Connect one and tap the microphone to try again.', { error: true });
      } else if (event.error === 'network') {
        // Chrome reports brief network hiccups this way. Retry a few times instead of ending the call.
        voice.networkErrors = (voice.networkErrors || 0) + 1;
        if (voice.networkErrors > 3) {
          stopVoiceConversation(
            'Speech recognition could not reach its service. Check your connection, then tap the microphone to try again.',
            { error: true }
          );
        }
      }
    });
    recognition.addEventListener('end', () => {
      if (voice.recognition === recognition) voice.recognition = null;
      if (!voice.enabled || voiceConversation !== voice) return;
      // Keep whatever the user was saying across the recognizer restart.
      if (!isVoiceAiBusy(voice)) voice.carry = composeVoiceTranscript(voice);
      voice.results = null;
      voice.turnStartIndex = 0;
      voice.consumed = null;
      voice.bargeStartIndex = null;
      voice.lastResultCount = 0;
      const now = Date.now();
      voice.restartTimes = (voice.restartTimes || []).filter(time => now - time < 8000);
      voice.restartTimes.push(now);
      if (voice.restartTimes.length > 6) {
        stopVoiceConversation(
          'Voice input keeps stopping. Check your microphone and connection, then tap the microphone to start again.',
          { error: true }
        );
        return;
      }
      clearTimeout(voice.restartTimer);
      // Anything said while the recognizer is down is lost, so restart almost immediately. Back off only
      // after a network error.
      voice.restartTimer = setTimeout(() => startVoiceRecognition(voice), voice.recognitionError === 'network' ? 1500 : 40);
    });
    recognition.start();
    voice.startRetries = 0;
  } catch (error) {
    voice.recognition = null;
    // start() throws InvalidStateError if called a moment too early after the previous session ended.
    voice.startRetries = (voice.startRetries || 0) + 1;
    if (error?.name === 'InvalidStateError' && voice.startRetries <= 3) {
      clearTimeout(voice.restartTimer);
      voice.restartTimer = setTimeout(() => startVoiceRecognition(voice), 250);
      return;
    }
    stopVoiceConversation(
      `Voice input could not start: ${error.message}. Check microphone permission and tap the microphone to try again.`,
      { error: true }
    );
  }
}

// A deliberate interruption can be a single command word; anything else has to be a real phrase.
const BARGE_COMMAND_PATTERN = /^(?:stop|wait|hold on|hang on|pause|no|nope|sorry|excuse me|enough|one second|one sec)[.!?,\s]*$/i;

function isRealBargeIn(voice, heard) {
  const words = normalizeSpeechWords(heard);
  if (!words.length) return false;
  const hasMeter = Boolean(voice.meter);
  const voiced = voice.voicedMs || 0;

  // Nothing of the reply has been heard yet, so speech is likely the reader continuing their own thought.
  if (!voice.contentSpeechStarted) {
    return hasMeter ? voiced >= 200 : words.length >= 2;
  }

  // The AI is audibly speaking. The recognizer also hears the AI itself, room noise and other people, so
  // an interruption must be sustained voice and a real phrase. The old rule (one word of 3+ letters, and a
  // peak detector that a single click satisfied) cut the AI off mid-sentence on noise.
  if (BARGE_COMMAND_PATTERN.test(String(heard).trim())) {
    return hasMeter ? voiced >= 150 : words.join('').length >= 3;
  }
  if (performance.now() - (voice.contentSpeechStartedAt || 0) < 400) return false;
  if (hasMeter) return voiced >= VOICE_BARGE_MIN_VOICED_MS && words.length >= 2;
  return words.length >= 3 && String(heard).length >= 10;
}

function handleVoiceRecognitionResult(voice, event) {
  if (voiceConversation !== voice || !voice.enabled) return;
  voice.results = event.results;
  voice.lastResultCount = event.results.length;
  voice.networkErrors = 0;

  if (voice.muted) {
    consumeVoiceResults(voice);
    return;
  }

  if (isVoiceAiBusy(voice)) {
    // Only look at results that were not already submitted as the previous turn.
    const from = Math.max(event.resultIndex, voice.turnStartIndex);
    const latest = voiceResultsText(voice, from);
    if (!latest) return;
    if (isBookOpeningWelcomeEcho(latest)) {
      consumeVoiceResults(voice);
      voice.bargeStartIndex = null;
      return;
    }
    // The recognizer hearing the AI's own voice is neither an interruption nor the reader's next turn.
    // (Fuzzy match: the recognizer garbles names it hears from the speaker.)
    if (normalizeSpeechWords(latest).length >= 3
      && looksLikeEcho(latest, `${voice.readerEchoText || ''} ${voice.responseText || ''}`)) {
      consumeVoiceResults(voice);
      voice.bargeStartIndex = null;
      return;
    }
    // Remember where possible speech began, so the first word of a real interruption is not lost. The
    // recognizer often reports "wait" as its own result before the rest of the sentence arrives.
    if (voice.bargeStartIndex == null || voice.bargeStartIndex < voice.turnStartIndex) voice.bargeStartIndex = from;
    const candidate = voiceResultsText(voice, voice.bargeStartIndex);
    const candidateWords = normalizeSpeechWords(candidate);
    const minimumEchoWords = voice.meter ? 2 : 3;
    // Recognition may split the AI's echoed sentence into short results; check the accumulated phrase,
    // not only the latest fragment, before treating it as a barge-in.
    if (!BARGE_COMMAND_PATTERN.test(candidate.trim())
      && candidateWords.length >= minimumEchoWords
      && looksLikeEcho(candidate, `${voice.readerEchoText || ''} ${voice.responseText || ''}`)) {
      consumeVoiceResults(voice);
      voice.bargeStartIndex = null;
      return;
    }
    if (!isRealBargeIn(voice, candidate)) return;
    voice.turnStartIndex = voice.bargeStartIndex;
    voice.bargeStartIndex = null;
    voice.carry = '';
    interruptVoiceConversation(voice);
  }

  const text = composeVoiceTranscript(voice);
  if (!text || text === voice.lastHeard) return;

  // The AI was just cut off (or just finished) and the mic is still hearing its tail end.
  // Drop it instead of treating it as the reader's next question. Right after the AI finishes, even a
  // short fragment of its own words counts as echo.
  const inEchoGrace = performance.now() < (voice.ignoreUntil || 0);
  if (isRecentAiEcho(voice, text, inEchoGrace ? 1 : VOICE_ECHO_MIN_WORDS)) {
    consumeVoiceResults(voice);
    voice.carry = '';
    voice.lastHeard = '';
    clearTimeout(voice.turnTimer);
    if (!voice.responsePending && voice.speechPending === 0) {
      voice.userSpeaking = false;
      setListeningStatus(voice);
    }
    updateVoiceConversationControls();
    return;
  }

  voice.lastHeard = text;
  voice.textChangedAt = performance.now();
  if (voice.subtitleUserStartedAt == null) voice.subtitleUserStartedAt = voice.textChangedAt;
  setVoiceCaption(text, 'user');
  setVoiceConversationStatus('Listening…', 'hearing');
  updateVoiceConversationControls();
  scheduleVoiceTurnEnd(voice);
}

function scheduleVoiceTurnEnd(voice) {
  clearTimeout(voice.turnTimer);
  const text = composeVoiceTranscript(voice);
  if (!text) return;
  voice.turnTimer = setTimeout(() => maybeSubmitVoiceTurn(voice), getEndOfTurnDelay(text));
}

// The delay above only measures time since the last TEXT update. Recognizers deliver text in bursts and
// lag behind the audio, so a quiet transcript does not mean a quiet reader. Where a level meter exists,
// keep waiting while it still hears the reader. The wait is bounded so constant background noise can
// never stall the conversation.
function maybeSubmitVoiceTurn(voice) {
  if (!voice?.enabled || voiceConversation !== voice) return;
  const now = performance.now();
  const stillTalking = Boolean(voice.meter) && now - (voice.lastVoiceAt || 0) < VOICE_STILL_TALKING_MS;
  if (stillTalking && now - (voice.textChangedAt || now) < VOICE_TURN_EXTEND_MAX_MS) {
    voice.turnTimer = setTimeout(() => maybeSubmitVoiceTurn(voice), 250);
    return;
  }
  submitVoiceTurn(voice);
}

// Remember what the reader thinks and asks, so it can come back later (and next session).
// Keep local replies in the voice transcript and recent conversation state.
function logLocalAssistantLine(text) {
  chatConversation.push({ role: 'assistant', content: text });
}

// Instant local replies keep reading commands independent of the Understanding page.
function answerVoiceLocally(voice, transcript, reply, { speak = true } = {}) {
  chatConversation.push({ role: 'user', content: transcript });
  logLocalAssistantLine(reply);
  setVoiceCaption(reply, 'ai');
  if (speak) speakVoiceSystemLine(voice, reply);
}

async function changeVoiceConversationLanguage(voice, transcript, language) {
  if (getPreferredVoiceLanguage() === language.code) return;
  try {
    localStorage.setItem(VOICE_LANGUAGE_KEY, language.code);
  } catch (error) {
    setVoiceConversationStatus(`Could not save your ${language.label} preference.`, 'error');
    console.error('Voice language preference could not be saved:', error);
    return;
  }

  clearTimeout(voice.turnTimer);
  try {
    voice.recognition?.abort();
  } catch (error) {
    console.warn('Voice recognition could not switch languages:', error);
  }

  const controller = new AbortController();
  voice.languageChangeController?.abort();
  voice.languageChangeController = controller;
  setVoiceConversationStatus(`Switching to ${language.label}…`, 'thinking');
  try {
    const response = await fetch('/api/groq', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: withVoiceTimeout(controller.signal, VOICE_REQUEST_TIMEOUT_MS),
      body: JSON.stringify({
        messages: [
          {
            role: 'system',
            content: `Reply with one short, friendly sentence in ${language.label} confirming that you will speak ${language.label} with the reader from now on. Do not include an English translation.`
          },
          { role: 'user', content: transcript }
        ],
        max_tokens: 100,
        temperature: 0.4
      })
    });
    if (!response.ok) {
      let detail = '';
      try {
        const data = await response.json();
        detail = data.error || data.details || '';
      } catch {
        detail = '';
      }
      throw new Error(detail || `AI service returned HTTP ${response.status}`);
    }
    const data = await response.json();
    const reply = String(data.choices?.[0]?.message?.content || data.text || data.reply || '').trim();
    if (!reply) throw new Error('The AI returned an empty language-change reply.');
    if (!voice.enabled || voiceConversation !== voice) return;
    answerVoiceLocally(voice, transcript, reply);
  } catch (error) {
    if (error.name !== 'AbortError') {
      console.error('Voice conversation language change failed:', error);
      setVoiceConversationStatus(`Could not switch to ${language.label}: ${error.message}`, 'error');
    }
  } finally {
    if (voice.languageChangeController === controller) voice.languageChangeController = null;
  }
}

// ----- "Switch to Nigerian English": changing the voice by speaking -----
// Handled on the device like quiet mode, never sent to the model, and it takes effect immediately: the
// confirmation is already spoken in the new voice and the next reply uses the new accent's style.
const ACCENT_COMMAND_START = /^(?:(?:okay|ok|please|hey|now|so|amani|can you|could you|would you|will you|let['’]?s|i want you to|i['’]d like you to|i would like you to)[,\s]+)*(?:switch|change|go|swap|speak|talk|use|sound|turn|put)\b/i;
const ACCENT_BACK_START = /^(?:(?:okay|ok|please|hey|now|so|amani)[,\s]+)*(?:go )?back to\b/i;
// The recognizer often hears "Nigerian" as "Nigeria", so both count.
const ACCENT_NAME_PATTERNS = {
  nigerian: /\b(?:nigerian?|naija)\b/i,
  english: /\b(?:(?:normal|regular|standard|default|plain|us|uk|american|british)\s+(?:english|voice|accent)|english\s+voice|(?:normal|standard|default)\s+one)\b|\bto english\b/i
};

function detectAccentSwitch(transcript, wordCount) {
  const text = String(transcript || '').trim();
  // Short and phrased as a command, so a reader talking ABOUT a Nigerian author is never mistaken for one.
  if (!text || wordCount > 10) return null;
  const isCommand = ACCENT_COMMAND_START.test(text) || ACCENT_BACK_START.test(text);
  if (!isCommand) return null;
  if (ACCENT_NAME_PATTERNS.nigerian.test(text)) return 'nigerian';
  if (ACCENT_NAME_PATTERNS.english.test(text)) return 'english';
  return null;
}

async function switchVoiceAccent(voice, accentKey, transcript) {
  const target = voiceAccents[accentKey];
  if (!target) return;
  if (voiceAccent === accentKey) {
    answerVoiceLocally(voice, transcript, accentKey === 'nigerian'
      ? 'I’m already speaking Nigerian English, my guy.'
      : 'I’m already using the standard English voice.');
    return;
  }
  voiceAccent = accentKey;
  try {
    localStorage.setItem(VOICE_ACCENT_KEY, voiceAccent);
  } catch (error) {
    console.warn('Voice accent could not be saved:', error);
  }
  refreshAccentButton?.();
  // Find out whether the real accent voice is set up, so the confirmation can be honest about it. This takes
  // a moment at most; the probe gives up after 4 seconds.
  await probeAccentTts();
  if (voiceConversation !== voice || !voice.enabled) return;
  const wordingOnly = Boolean(target.tts) && accentTtsState === 'unavailable';
  let reply;
  if (accentKey === 'nigerian') {
    reply = wordingOnly
      ? 'Done, I’ll use Nigerian English wording. The Nigerian accent voice isn’t set up on the server yet, so I still sound standard.'
      : 'Done, my guy. Nigerian English it is.';
  } else {
    reply = 'Done. Back to the standard English voice.';
  }
  answerVoiceLocally(voice, transcript, reply);
}

function enterQuietMode(voice, transcript) {
  voice.quiet = true;
  answerVoiceLocally(voice, transcript, pickRandom(getVoiceAccent().quietAcks || getVoicePersona().quietAcks));
}

function submitVoiceTurn(voice) {
  if (!voice?.enabled || voiceConversation !== voice) return;
  clearTimeout(voice.turnTimer);
  const transcript = composeVoiceTranscript(voice);
  consumeVoiceResults(voice);
  voice.carry = '';
  voice.lastHeard = '';
  voice.userSpeaking = false;
  voice.bargeStartIndex = null;
  const backchannel = /^(?:um+|uh+|er+|erm+|hmm+|mm+|ah+|okay|ok|yeah|yep|right|so|hey|oh)[.?!,\s]*$/i;
  // A bare "yes" or "yeah" is an answer when the AI just asked a question, not a backchannel to drop.
  const affirmation = AFFIRM_PATTERN.test(transcript)
    && (voice.reader?.awaitingPagePermission || lastAssistantEndedWithQuestion());
  if (!transcript || (backchannel.test(transcript) && !affirmation) || isRecentAiEcho(voice, transcript)) {
    voice.subtitleUserStartedAt = null;
    setVoiceCaption('', 'user');
    setListeningStatus(voice);
    updateVoiceConversationControls();
    return;
  }
  const userSpeechEnd = performance.now();
  recordVoiceSubtitle(
    voice,
    'You',
    transcript,
    voice.subtitleUserStartedAt ?? userSpeechEnd,
    userSpeechEnd
  );
  voice.subtitleUserStartedAt = null;
  const languageRequest = globalThis.BookAiRules?.openBookAssistant?.parseVoiceLanguage?.(transcript);
  if (languageRequest) {
    void changeVoiceConversationLanguage(voice, transcript, languageRequest);
    return;
  }
  const wordCount = normalizeSpeechWords(transcript).length;
  if (handleReaderPagePermission(voice, transcript)) return;
  if (handleReadingCommand(voice, transcript, wordCount)) return;
  const isReaderPage = typeof window !== 'undefined'
    && window.location?.pathname.endsWith('/book-reader.html');
  const readingCommandStart = globalThis.BookAiRules?.openBookAssistant?.readerCommands?.readingCommandStart;
  const normalizedReadingCommand = typeof normalizeReadingCommand === 'function'
    ? normalizeReadingCommand(transcript)
    : transcript;
  if ((voice.bookDiscussion || isReaderPage)
    && /\bscroll\b.*\b\d+\.\d+\b/i.test(transcript)) {
    answerVoiceLocally(
      voice,
      transcript,
      'Do you mean a page number, or a distance to scroll? Please say “go to page 3” or “scroll down 2 pages.”'
    );
    return;
  }
  if ((voice.bookDiscussion || isReaderPage) && readingCommandStart?.test(normalizedReadingCommand)) {
    answerVoiceLocally(
      voice,
      transcript,
      'I couldn’t tell which reading action you want. Say “go to page 3,” “read this page,” or “continue reading.”'
    );
    return;
  }
  if (voice.bookDiscussion || isReaderPage) {
    if (typeof window.prepareBookUnderstandingHandoff !== 'function') {
      answerVoiceLocally(voice, transcript, 'The Understanding page is unavailable. Try reloading the Reader.');
      return;
    }
    if (voice.reader?.active) {
      const interrupted = interruptVoiceConversation(voice);
      if (!interrupted) noteReadingInterrupted(voice);
      voice.reader.active = false;
      voice.reader.paused = true;
      voice.reader.pausedAt = performance.now();
      saveReadingState(voice);
    }
    const explainPassage = String(voice.reader?.explain?.text || '').trim();
    try {
      window.prepareBookUnderstandingHandoff({
        prompt: transcript,
        ...(explainPassage ? { passage: explainPassage } : { includePage: true }),
        source: 'reader-voice'
      });
      if (voice.reader?.explain) voice.reader.explain = null;
    } catch (error) {
      console.error('Could not hand the voice question to Understanding:', error);
      answerVoiceLocally(voice, transcript, 'I couldn’t prepare that question. Please try the Understand button.');
      return;
    }
    setVoiceCaption(transcript, 'user');
    answerVoiceLocally(
      voice,
      transcript,
      'I prepared your question on the Understanding page. Choose Understand in the Reader to review and send it.'
    );
    return;
  }
  if (QUIET_PATTERN.test(transcript) && wordCount <= 9) {
    setVoiceCaption(transcript, 'user');
    enterQuietMode(voice, transcript);
    return;
  }
  voice.quiet = false;
  if (IDENTITY_PATTERN.test(transcript) && wordCount <= 12) {
    setVoiceCaption(transcript, 'user');
    answerVoiceLocally(voice, transcript, buildIdentityReply(voice));
    return;
  }
  const accentRequest = detectAccentSwitch(transcript, wordCount);
  if (accentRequest) {
    setVoiceCaption(transcript, 'user');
    void switchVoiceAccent(voice, accentRequest, transcript);
    return;
  }
  answerVoiceLocally(voice, transcript, 'I can handle reading commands here. Use Understand to ask a question about the book.');
}

function formatVoiceSubtitleTimestamp(milliseconds) {
  const total = Math.max(0, Math.round(Number(milliseconds) || 0));
  const hours = Math.floor(total / 3600000);
  const minutes = Math.floor((total % 3600000) / 60000);
  const seconds = Math.floor((total % 60000) / 1000);
  const millis = total % 1000;
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`;
}

function formatVoiceConversationSubtitles(entries, nowMs = 0) {
  if (!Array.isArray(entries)) return '';
  return entries
    .filter(entry => entry && String(entry.text || '').trim())
    .map((entry, index) => {
      const start = Math.max(0, Math.round(Number(entry.startMs) || 0));
      const suppliedEnd = Number(entry.endMs);
      const end = Math.max(start + 500, Math.round(Number.isFinite(suppliedEnd) ? suppliedEnd : nowMs));
      const text = String(entry.text).replace(/\s+/g, ' ').trim();
      const speaker = String(entry.speaker || 'Amani').replace(/[\r\n]+/g, ' ').trim();
      return `${index + 1}\n${formatVoiceSubtitleTimestamp(start)} --> ${formatVoiceSubtitleTimestamp(end)}\n${speaker}: ${text}`;
    })
    .join('\n\n');
}

function recordVoiceSubtitle(voice, speaker, text, startAt, endAt) {
  if (!voice?.subtitleEntries || !String(text || '').trim()) return null;
  const startMs = Math.max(0, startAt - voice.subtitleStartedAt);
  const endMs = Math.max(startMs, endAt - voice.subtitleStartedAt);
  const entry = { speaker, text: String(text).trim(), startMs, endMs };
  voice.subtitleEntries.push(entry);
  updateVoiceConversationControls();
  return entry;
}

function startVoiceSubtitle(voice, speaker, text, responseOffset = 0) {
  finishVoiceSubtitle(voice);
  const entry = recordVoiceSubtitle(voice, speaker, text, performance.now(), performance.now());
  if (entry) {
    voice.activeSubtitle = entry;
    entry.responseOffset = responseOffset;
  }
}

function finishVoiceSubtitle(voice, at = performance.now(), spokenCharacters = null) {
  const entry = voice?.activeSubtitle;
  if (!entry) return;
  if (Number.isFinite(spokenCharacters) && Number.isFinite(entry.responseOffset)) {
    const heardLength = Math.max(0, Math.min(entry.text.length, spokenCharacters - entry.responseOffset));
    if (heardLength > 0 && heardLength < entry.text.length) entry.text = entry.text.slice(0, heardLength).trim();
    if (!entry.text) voice.subtitleEntries.splice(voice.subtitleEntries.indexOf(entry), 1);
  }
  entry.endMs = Math.max(entry.startMs, at - voice.subtitleStartedAt);
  delete entry.responseOffset;
  voice.activeSubtitle = null;
  updateVoiceConversationControls();
}

function normalizeSubtitleSpeech(text) {
  const numberWords = new Map([
    ['zero', '0'], ['one', '1'], ['two', '2'], ['three', '3'], ['four', '4'],
    ['five', '5'], ['six', '6'], ['seven', '7'], ['eight', '8'], ['nine', '9'],
    ['ten', '10'], ['eleven', '11'], ['twelve', '12']
  ]);
  return String(text || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map(word => numberWords.get(word) || word);
}

function isSubtitleEcho(text, previousAssistantText) {
  const heard = normalizeSubtitleSpeech(text);
  const source = normalizeSubtitleSpeech(previousAssistantText);
  if (heard.length < 3 || source.length < 3) return false;
  const sourceWords = new Set(source);
  const overlap = heard.filter(word => sourceWords.has(word)).length;
  return overlap >= Math.max(3, Math.ceil(heard.length * 0.8));
}

function estimatedVoiceSubtitleEntries(messages) {
  if (!Array.isArray(messages)) return [];
  let cursor = 0;
  let previousAssistantText = '';
  return messages.reduce((entries, message) => {
    const text = String(message?.content || '').replace(/\s+/g, ' ').trim();
    if (!text || !['user', 'assistant'].includes(message.role)) return entries;
    if (message.role === 'user' && isSubtitleEcho(text, previousAssistantText)) return entries;
    const wordCount = text.split(/\s+/).length;
    const endMs = cursor + Math.max(1000, Math.round(wordCount * 400));
    entries.push({
      speaker: message.role === 'user' ? 'You' : 'Amani',
      text,
      startMs: cursor,
      endMs
    });
    cursor = endMs + 250;
    if (message.role === 'assistant') previousAssistantText = text;
    return entries;
  }, []);
}

function getReaderAssistantTranscript() {
  if (typeof window === 'undefined') return { active: false, messages: [] };
  const hostWindow = window.parent && window.parent !== window ? window.parent : window;
  const assistant = hostWindow.BookReaderAssistant || window.BookReaderAssistant;
  const messages = assistant?.getConversationHistory?.();
  return {
    active: assistant?.state?.active === true,
    messages: Array.isArray(messages) ? messages : []
  };
}

function getVoiceConversationSubtitleEntries(voice = voiceConversation) {
  if (voice?.subtitleEntries?.length) return voice.subtitleEntries;

  const readerTranscript = getReaderAssistantTranscript();
  if (readerTranscript.active && readerTranscript.messages.length) {
    return estimatedVoiceSubtitleEntries(readerTranscript.messages);
  }
  if (lastVoiceSubtitleEntries.length) return lastVoiceSubtitleEntries;
  if (chatConversation.length) return estimatedVoiceSubtitleEntries(chatConversation);
  return estimatedVoiceSubtitleEntries(readerTranscript.messages);
}

function downloadVoiceConversationSubtitleFile(voice = voiceConversation) {
  const entries = getVoiceConversationSubtitleEntries(voice);
  if (!entries.length) return false;
  const nowMs = voice?.subtitleStartedAt == null ? 0 : performance.now() - voice.subtitleStartedAt;
  const exportEntries = entries.map(entry => entry === voice?.activeSubtitle
    ? { ...entry, endMs: nowMs }
    : entry);
  const contents = formatVoiceConversationSubtitles(exportEntries, nowMs);
  if (!contents) return false;

  const blob = new Blob([contents], { type: 'application/x-subrip;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  const title = String(pdfState?.title || 'conversation')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'conversation';
  link.href = url;
  link.download = `${title}-subtitles.srt`;
  link.hidden = true;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  if (voiceConversationSubtitleStatus) voiceConversationSubtitleStatus.textContent = 'Subtitles downloaded.';
  return true;
}

function handleVoiceConversationSubtitleDownload() {
  try {
    if (downloadVoiceConversationSubtitleFile()) {
      showToast('Subtitles downloaded.', 'success');
      return true;
    }
    const message = 'No conversation subtitles are available yet. Start a voice conversation and try again.';
    if (voiceConversationSubtitleStatus) voiceConversationSubtitleStatus.textContent = message;
    showToast(message, 'error');
    return false;
  } catch (error) {
    console.error('Voice conversation subtitles could not be downloaded:', error);
    const message = 'Subtitles could not be downloaded. Please try again.';
    if (voiceConversationSubtitleStatus) voiceConversationSubtitleStatus.textContent = message;
    showToast(message, 'error');
    return false;
  }
}

function readCurrentBookPage() {
  try {
    return pdfState?.doc ? pdfState.currentPage : currentDisplayPage;
  } catch (error) {
    return null;
  }
}

// ----- speech output (streamed, chunked, interruptible) -----
function cleanForSpeech(text) {
  return String(text || '')
    .replace(/\[[^\]]*\]/g, ' ')
    .replace(/[*_`#~]/g, '')
    .replace(/\p{Extended_Pictographic}/gu, '')
    .replace(/[\u200d\ufe0f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// ----- audio source for spoken chunks -----
// 'unknown' until the first probe or request, then 'ready' or 'unavailable'. Shared by the whole page so one
// failed route is not retried on every sentence.
let accentTtsState = 'unknown';
let accentTtsFailures = 0;
let refreshAccentButton = null;

function setAccentTtsState(state, detail = '') {
  const changed = accentTtsState !== state;
  accentTtsState = state;
  if (state === 'ready') accentTtsFailures = 0;
  if (state === 'unavailable' && changed) {
    console.warn(`The ${getVoiceAccent().label} voice is not available (${detail || 'no reason given'}); using Piper with ${getVoiceAccent().label} wording instead.`);
    if (typeof showToast === 'function') {
      showToast(`The ${getVoiceAccent().label} accent voice is unavailable, so I’m using Piper with Nigerian wording.`, 'error');
    }
  }
  refreshAccentButton?.();
}

function noteAccentTtsFailure(status) {
  accentTtsFailures += 1;
  // Not configured or rejected credentials will not fix themselves mid-conversation. Anything else (timeouts,
  // 5xx) only disables the accent voice after it fails three times in a row.
  if ([401, 402, 403, 404, 501].includes(status) || accentTtsFailures >= 3) {
    setAccentTtsState('unavailable', status ? `HTTP ${status}` : 'repeated network failures');
  }
}

// Ask the server whether the accent voice is configured, so the reader is told at the start instead of
// silently getting the standard voice. A failed probe leaves the state 'unknown' and the first sentence decides.
async function probeAccentTts() {
  const accent = getVoiceAccent();
  if (!accent.tts) return;
  accentTtsFailures = 0;
  setAccentTtsState('unknown');
  try {
    const response = await fetch(accent.tts.endpoint, { method: 'GET', signal: AbortSignal.timeout(4000) });
    const info = response.ok ? await response.json() : null;
    if (info) setAccentTtsState(info.available ? 'ready' : 'unavailable', info.available ? '' : 'not configured on the server');
  } catch (error) {
    // The route may not exist yet or the network blipped. Leave it to the first request.
  }
}

// Fetches server speech; language-specific failures are handled by browser TTS at playback time.
async function fetchVoiceAudio(spoken, signal) {
  const preferredLanguage = getPreferredVoiceLanguage();
  if (preferredLanguage !== 'auto') {
    try {
      const response = await fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text: spoken,
          language: preferredLanguage,
          provider: OPEN_BOOK_VOICE_RULES.ttsProvider
        }),
        signal: withVoiceTimeout(signal, VOICE_TTS_TIMEOUT_MS)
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
      return { blob: await response.blob(), engine: 'server' };
    } catch (error) {
      if (signal.aborted || error.name === 'AbortError') throw error;
      if (!window.YourBookBrowserTTS?.speak) throw error;
      return { engine: 'browser', language: preferredLanguage };
    }
  }

  const accent = getVoiceAccent();
  if (accent.tts && accentTtsState !== 'unavailable') {
    try {
      const response = await fetch(accent.tts.endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: spoken, accent: accent.id }),
        signal: withVoiceTimeout(signal, VOICE_TTS_TIMEOUT_MS)
      });
      if (response.ok) {
        const blob = await response.blob();
        setAccentTtsState('ready');
        return { blob, engine: 'accent' };
      }
      noteAccentTtsFailure(response.status);
    } catch (error) {
      if (signal.aborted) throw error; // the reader interrupted: stop, do not fall back
      noteAccentTtsFailure(0);          // timeout or network error: fall back for this chunk
    }
  }
  try {
    const response = await fetch('/api/tts', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        // Piper has no Nigerian voice, so on the fallback the Pidgin words are respelled to stay readable.
        text: accent.pronounce ? applyNigerianPronunciations(spoken) : spoken,
        language: navigator.language || 'en-US',
        provider: accent.tts ? 'piper' : OPEN_BOOK_VOICE_RULES.ttsProvider,
        // Optional per-accent Piper voice ID. Ignored by servers that do not have it.
        voice: accent.piperVoice
      }),
      signal: withVoiceTimeout(signal, VOICE_TTS_TIMEOUT_MS)
    });
    if (!response.ok) throw new Error(`Speech service returned HTTP ${response.status}`);
    return { blob: await response.blob(), engine: 'server' };
  } catch (error) {
    if (signal.aborted || error.name === 'AbortError') throw error;
    if (!window.YourBookBrowserTTS?.speak) throw error;
    return {
      engine: 'browser',
      language: accent.id === 'nigerian' ? 'en-NG' : (navigator.language || 'en-US')
    };
  }
}

function discardPrefetchedVoiceAudio(voice, pending = voice?.prefetchedVoiceAudio) {
  if (!pending) return;
  if (voice.prefetchedVoiceAudio === pending) voice.prefetchedVoiceAudio = null;
  voice.ttsControllers?.delete(pending.controller);
  pending.controller.abort();
}

// ----- on-device speech for book text (no network) -----
// Only voices installed on the device qualify: some browser voices (localService false) send the text to a server.
function findDeviceVoice() {
  const voices = window.speechSynthesis?.getVoices().filter(item => item.localService) || [];
  const wanted = String(navigator.language || 'en-US').toLowerCase();
  // Books are assumed to be in English, matching the English-only reading commands.
  return voices.find(item => item.lang.toLowerCase() === wanted && wanted.startsWith('en'))
    || voices.find(item => item.lang.toLowerCase().startsWith('en'))
    || null;
}

// The voice list loads asynchronously in some browsers.
async function loadDeviceVoice() {
  const found = findDeviceVoice();
  if (found || !window.speechSynthesis) return found;
  await new Promise(resolve => {
    const done = () => {
      clearTimeout(timer);
      window.speechSynthesis.removeEventListener('voiceschanged', done);
      resolve();
    };
    const timer = setTimeout(done, 1500);
    window.speechSynthesis.addEventListener('voiceschanged', done);
  });
  return findDeviceVoice();
}

// Speaks sentence by sentence: long single utterances can stall, and each finished sentence gives an exact
// position to resume from. `isCurrent` turns false once the reader interrupts.
async function speakOnDevice(voice, text, isCurrent, onStart, onEnd) {
  const deviceVoice = await loadDeviceVoice();
  if (!deviceVoice) throw new Error('this device has no built-in English voice');
  const sentences = text.match(/[^.!?…]+(?:[.!?…]+["”’')\]]*\s*|$)|[.!?…]+\s*/g) || [text];
  let offset = 0;
  for (const sentence of sentences) {
    if (!isCurrent()) return;
    await new Promise((resolve, reject) => {
      const utterance = new window.SpeechSynthesisUtterance(sentence);
      utterance.voice = deviceVoice;
      utterance.lang = deviceVoice.lang;
      utterance.rate = Math.min(1.3, Math.max(0.8, getVoicePersona().rate));
      let timeout = null;
      const finish = error => {
        clearTimeout(timeout);
        if (voice.stopAudioPlayback === stop) voice.stopAudioPlayback = null;
        voice.utterance = null;
        if (error) reject(error);
        else resolve();
      };
      const stop = () => {
        window.speechSynthesis.cancel();
        finish();
      };
      timeout = setTimeout(() => {
        window.speechSynthesis.cancel();
        finish(new Error('device speech timed out'));
      }, Math.max(15000, sentence.length * 200));
      utterance.onstart = () => { if (isCurrent()) onStart(sentence, offset); };
      utterance.onboundary = event => {
        if (isCurrent()) voice.spokenCharacters = Math.max(voice.spokenCharacters, offset + event.charIndex);
      };
      utterance.onend = () => {
        if (isCurrent()) onEnd?.(sentence, offset);
        finish();
      };
      utterance.onerror = event => finish(isCurrent() ? new Error(`device speech failed (${event.error})`) : null);
      voice.stopAudioPlayback = stop;
      voice.utterance = utterance; // keeps a reference, or some browsers never fire onend
      window.speechSynthesis.speak(utterance);
    });
    offset += sentence.length;
    if (isCurrent()) {
      voice.spokenCharacters = Math.max(voice.spokenCharacters, offset);
      voice.lastAiAt = performance.now();
    }
  }
}

function queueVoiceConversationChunk(voice, text, start, { prefetchText = '', onDevice = false } = {}) {
  const spoken = cleanForSpeech(text);
  if (!spoken) return;
  const generation = voice.outputGeneration;
  voice.speechPending += 1;
  let preparedAudio = voice.prefetchedVoiceAudio;
  if (preparedAudio && (preparedAudio.spoken !== spoken || preparedAudio.generation !== generation || voice.outputError || onDevice)) {
    discardPrefetchedVoiceAudio(voice, preparedAudio);
    preparedAudio = null;
  }
  if (preparedAudio) voice.prefetchedVoiceAudio = null;
  const controller = preparedAudio?.controller || new AbortController();
  voice.ttsControllers.add(controller);
  // Start synthesizing right now, not when this chunk's turn to play comes. The previous sentence is still
  // playing, so this one is ready the moment it ends. Fetching one sentence at a time left an audible gap of
  // a whole request round trip between every sentence, which is what made the speech sound halting.
  const audioPromise = preparedAudio?.audioPromise
    || (voice.outputError || onDevice ? Promise.resolve(null) : fetchVoiceAudio(spoken, controller.signal));
  audioPromise.catch(() => {}); // failures are handled where the audio is played
  const nextSpoken = cleanForSpeech(prefetchText);
  const pendingPrefetch = voice.prefetchedVoiceAudio;
  if (pendingPrefetch && (pendingPrefetch.spoken !== nextSpoken || pendingPrefetch.generation !== generation)) {
    discardPrefetchedVoiceAudio(voice, pendingPrefetch);
  }
  if (nextSpoken && !onDevice && !voice.outputError && !voice.prefetchedVoiceAudio) {
    const nextController = new AbortController();
    voice.ttsControllers.add(nextController);
    const nextAudioPromise = fetchVoiceAudio(nextSpoken, nextController.signal);
    nextAudioPromise.catch(() => {});
    voice.prefetchedVoiceAudio = {
      spoken: nextSpoken,
      generation,
      controller: nextController,
      audioPromise: nextAudioPromise
    };
  }
  const playChunk = async () => {
    let audioUrl = '';
    let audio = null;
    try {
      if (voiceConversation !== voice || !voice.enabled || generation !== voice.outputGeneration || voice.outputError) return;
      if (onDevice) {
        const isCurrent = () => voiceConversation === voice && voice.enabled && generation === voice.outputGeneration;
        await speakOnDevice(voice, spoken, isCurrent, (sentence, offset) => {
          notifyReaderAmaniOutput('speaking', sentence);
          voice.lastAiText = `${voice.lastAiText || ''} ${sentence}`.slice(-400);
          voice.lastAiAt = performance.now();
          startVoiceSubtitle(voice, voice.readingTurn ? 'Book Reader' : 'Amani', sentence, offset);
          setVoiceCaption(sentence, 'ai');
          if (!voice.userSpeaking) setVoiceConversationStatus('Reading. Talk over me or tap the microphone to interrupt.', 'speaking');
          updateVoiceConversationControls();
        }, sentence => {
          notifyReaderAmaniOutput('ended', sentence);
          finishVoiceSubtitle(voice);
        });
        return;
      }
      const fetched = await audioPromise;
      if (!fetched || voiceConversation !== voice || !voice.enabled || generation !== voice.outputGeneration) return;
      if (fetched.engine === 'browser') {
        const isCurrent = () => (
          voiceConversation === voice && voice.enabled && generation === voice.outputGeneration
        );
        let outputStarted = false;
          const stopBrowserPlayback = () => window.YourBookBrowserTTS.cancel();
          voice.stopAudioPlayback = stopBrowserPlayback;
          try {
            await window.YourBookBrowserTTS.speak(spoken, {
              language: fetched.language,
              rate: getVoicePersona().rate,
              signal: controller.signal,
              onStart() {
                if (!isCurrent()) return;
                outputStarted = true;
                notifyReaderAmaniOutput('speaking', spoken);
                startVoiceSubtitle(voice, voice.readingTurn ? 'Book Reader' : 'Amani', spoken, start);
                if (!voice.contentSpeechStarted) {
                  voice.contentSpeechStarted = true;
                  voice.contentSpeechStartedAt = performance.now();
                }
                voice.lastAiText = `${voice.lastAiText || ''} ${spoken}`.slice(-400);
                voice.lastAiAt = performance.now();
                setVoiceCaption(spoken, 'ai');
                if (!voice.userSpeaking) setVoiceConversationStatus('Speaking. Talk over me or tap the microphone to interrupt.', 'speaking');
                updateVoiceConversationControls();
              },
              onBoundary(event) {
                if (!isCurrent()) return;
                const spokenOffset = Number(event.charIndex || 0) + Number(event.charLength || 0);
                voice.spokenCharacters = Math.max(
                  voice.spokenCharacters,
                  start + Math.min(spoken.length, spokenOffset)
                );
              }
            });
          } finally {
            if (outputStarted) notifyReaderAmaniOutput('ended', spoken);
            if (voice.stopAudioPlayback === stopBrowserPlayback) voice.stopAudioPlayback = null;
          }
        if (isCurrent()) {
          finishVoiceSubtitle(voice);
          voice.spokenCharacters = Math.max(voice.spokenCharacters, start + text.length);
          voice.lastAiAt = performance.now();
        }
        return;
      }
      audioUrl = URL.createObjectURL(fetched.blob);
      audio = new Audio(audioUrl);
      voice.activeAudio = audio;
      // The neural accent voice is already paced naturally; speeding it up would only blur the pronunciation.
      audio.preservesPitch = true;
      audio.playbackRate = fetched.engine === 'accent' ? 1 : Math.min(1.3, Math.max(0.8, getVoicePersona().rate));
      await new Promise((resolve, reject) => {
        let settled = false;
        let outputStarted = false;
        const playbackTimeout = setTimeout(() => {
          audio.pause();
          finish(new Error('Audio playback timed out'));
        }, Math.max(15000, Math.min(45000, spoken.length * 500)));
        const finish = error => {
          if (settled) return;
          settled = true;
          clearTimeout(playbackTimeout);
          if (outputStarted) notifyReaderAmaniOutput('ended', spoken);
          finishVoiceSubtitle(voice);
          if (voice.stopAudioPlayback === stopPlayback) voice.stopAudioPlayback = null;
          if (error) reject(error);
          else resolve();
        };
        const stopPlayback = () => finish();

        voice.stopAudioPlayback = stopPlayback;
        audio.onplay = () => {
          if (voiceConversation !== voice || !voice.enabled || generation !== voice.outputGeneration) return;
          outputStarted = true;
          notifyReaderAmaniOutput('speaking', spoken);
          startVoiceSubtitle(voice, voice.readingTurn ? 'Book Reader' : 'Amani', spoken, start);
          if (!voice.contentSpeechStarted) {
            voice.contentSpeechStarted = true;
            voice.contentSpeechStartedAt = performance.now();
          }
          voice.lastAiText = `${voice.lastAiText || ''} ${spoken}`.slice(-400);
          voice.lastAiAt = performance.now();
          setVoiceCaption(spoken, 'ai');
          if (!voice.userSpeaking) setVoiceConversationStatus('Speaking. Talk over me or tap the microphone to interrupt.', 'speaking');
          updateVoiceConversationControls();
        };
        audio.ontimeupdate = () => {
          if (!audio.duration || !Number.isFinite(audio.duration)
            || voiceConversation !== voice || generation !== voice.outputGeneration) return;
          const progress = Math.min(1, audio.currentTime / audio.duration);
          const heardLength = Math.floor(text.length * progress);
          const wordBoundary = text.lastIndexOf(' ', heardLength);
          const chunkEnd = progress >= 0.98 ? text.length : Math.max(0, wordBoundary);
          voice.spokenCharacters = Math.max(voice.spokenCharacters, start + chunkEnd);
        };
        audio.onended = () => finish();
        audio.onerror = () => finish(new Error('Audio could not be decoded or played'));
        audio.play().catch(finish);
      });
      if (voiceConversation === voice && voice.enabled && generation === voice.outputGeneration) {
        voice.spokenCharacters = Math.max(voice.spokenCharacters, start + text.length);
        voice.lastAiAt = performance.now();
      }
    } catch (error) {
      if (voiceConversation === voice && voice.enabled && generation === voice.outputGeneration) {
        voice.outputError = true;
        discardPrefetchedVoiceAudio(voice);
        const detail = error.name === 'TimeoutError' ? 'request timed out' : error.message;
        setVoiceConversationStatus(onDevice
          ? `I couldn’t read aloud: ${detail}.`
          : `Voice audio failed (${detail}). Check the text-to-speech service.`, 'error');
        if (onDevice) showToast(`I couldn’t read aloud: ${detail}.`, 'error');
        console.error('Voice conversation playback failed:', error);
      }
    } finally {
      voice.ttsControllers.delete(controller);
      controller.abort(); // also cancels any prefetch this chunk no longer needs
      if (voice.activeAudio === audio) voice.activeAudio = null;
      if (audio) {
        audio.pause();
        audio.src = '';
      }
      if (audioUrl) URL.revokeObjectURL(audioUrl);
      if (voiceConversation === voice && voice.enabled && generation === voice.outputGeneration) {
        voice.speechPending = Math.max(0, voice.speechPending - 1);
        finishVoiceConversationReply(voice);
        updateVoiceConversationControls();
      }
    }
  };
  voice.ttsQueue = (voice.ttsQueue || Promise.resolve()).then(playChunk, playChunk);
  if (!voice.userSpeaking) {
    setVoiceConversationStatus('Preparing my voice. Talk over me or tap the microphone to interrupt.', 'speaking');
  }
  updateVoiceConversationControls();
}

function speakVoiceSystemLine(voice, text) {
  // A local line is not a model reply: detach it from the previous reply so an interruption
  // cannot overwrite an unrelated history entry.
  voice.replyChatIndex = null;
  voice.replyElement = null;
  voice.responseText = text;
  voice.queuedCharacters = text.length;
  voice.spokenCharacters = 0;
  voice.outputError = false;
  voice.userSpeaking = false;
  queueVoiceConversationChunk(voice, text, 0);
}

function finishVoiceConversationReply(voice) {
  if (!voice?.enabled || voiceConversation !== voice || voice.responsePending || voice.speechPending > 0) return;
  if (voice.reader?.active) {
    advanceReading(voice);
    updateVoiceConversationControls();
    return;
  }
  if (!voice.userSpeaking) {
    // Ignore anything the mic picked up from the AI's own voice.
    voice.turnStartIndex = voice.lastResultCount;
    voice.carry = '';
    voice.ignoreUntil = performance.now() + 400;
    if (voice.outputError) {
      setVoiceConversationStatus('I could not play that reply. I’m still listening; check the text-to-speech service.', 'error');
    } else if (voice.replyTruncated) {
      setVoiceConversationStatus('That reply was cut short. I’m still listening; ask me to continue.', 'error');
    } else {
      setListeningStatus(voice);
    }
  }
  updateVoiceConversationControls();
}

function cancelVoiceConversationSpeech(voice) {
  if (!voice) return;
  voice.outputGeneration += 1;
  voice.speechPending = 0;
  notifyReaderAmaniOutput('ended', voice.lastAiText || voice.responseText);
  stopVoiceAudio(voice);
  updateVoiceConversationControls();
}

function stopVoiceAudio(voice) {
  for (const controller of voice.ttsControllers || []) controller.abort();
  voice.ttsControllers?.clear();
  voice.prefetchedVoiceAudio = null;
  voice.stopAudioPlayback?.();
  voice.activeAudio?.pause();
  voice.activeAudio = null;
}

function interruptVoiceConversation(voice = voiceConversation) {
  if (!voice?.enabled || voiceConversation !== voice) return false;
  if (!(voice.responsePending || voice.speechPending > 0)) return false;

  finishVoiceSubtitle(voice, performance.now(), voice.spokenCharacters);
  voice.outputGeneration += 1;
  voice.speechPending = 0;
  notifyReaderAmaniOutput('ended', voice.lastAiText || voice.responseText);
  stopVoiceAudio(voice);
  try {
    voice.requestController?.abort();
  } catch (error) {
    console.warn('Voice response could not be interrupted:', error);
  }

  // Start the echo window now: the mic may still be hearing the tail of the cut-off speech.
  voice.lastAiAt = performance.now();
  voice.contentSpeechStarted = false;

  const heard = voice.responseText.slice(0, voice.spokenCharacters).trim();
  // Keep the unspoken rest as an unfinished thought the companion may return to.
  voice.unfinishedThought = voice.responseText.slice(voice.spokenCharacters).replace(/\s+/g, ' ').trim().slice(0, 220);
  noteReadingInterrupted(voice);
  voice.userSpeaking = true;
  const replyIndex = voice.replyChatIndex;
  const lastMessage = replyIndex == null ? null : chatConversation[replyIndex];
  if (lastMessage?.role === 'assistant') {
    if (heard) {
      // Keep only what the reader actually heard, ending in a dash so the model knows it was cut off.
      lastMessage.content = `${heard} —`;
    } else {
      // Nothing was heard: drop the turn rather than storing a placeholder the model may imitate.
      chatConversation.splice(replyIndex, 1);
      voice.replyChatIndex = null;
    }
  }
  const text = voice.replyElement?.querySelector('.chat-message-text');
  if (text) text.textContent = heard
    ? `${heard} … (interrupted)`
    : 'Reply interrupted. Go ahead—I’m listening.';
  voice.responseText = '';
  voice.readerEchoText = '';
  voice.queuedCharacters = 0;
  voice.spokenCharacters = 0;
  voice.speechPending = 0;
  setVoiceConversationStatus('Go ahead, I’m listening.', 'interrupted');
  return true;
}

function stopVoiceConversation(message = 'Voice conversation ended.', { error = false } = {}) {
  const voice = voiceConversation;
  if (!voice) return;
  const isBookDiscussion = voice.bookDiscussion;
  finishVoiceSubtitle(voice, performance.now(), voice.spokenCharacters);
  lastVoiceSubtitleEntries = voice.subtitleEntries.slice();
  voice.enabled = false;
  saveVoiceMemory(voice);
  clearTimeout(voice.restartTimer);
  clearTimeout(voice.turnTimer);
  voice.requestController?.abort();
  voice.languageChangeController?.abort();
  try { voice.recognition?.abort(); } catch (error) { /* already stopped */ }
  voice.recognition = null;
  stopVoiceMeter(voice);
  if (voice.responsePending && voice.replyElement) {
    const reply = voice.replyElement.querySelector('.chat-message-text');
    if (reply) reply.textContent = 'Voice conversation ended before the reply was complete.';
  }
  cancelVoiceConversationSpeech(voice);
  voiceConversation = null;
  stopReaderScreenSharing(false);
  if (readerPageConfirmation) readerPageConfirmation.hidden = true;
  if (chatVoiceConversationButton) {
    chatVoiceConversationButton.textContent = 'Start voice conversation';
    chatVoiceConversationButton.setAttribute('aria-pressed', 'false');
  }
  if (bookVoiceConversationButton) {
    bookVoiceConversationButton.setAttribute('aria-label', 'Talk with AI about this book');
    bookVoiceConversationButton.title = 'Talk with AI about this book';
    bookVoiceConversationButton.setAttribute('aria-pressed', 'false');
    bookVoiceConversationButton.classList.remove('listening');
  }
  if (chatVoiceButton) {
    chatVoiceButton.classList.remove('listening');
    chatVoiceButton.setAttribute('aria-label', 'Record a voice message');
    chatVoiceButton.title = 'Speak a message';
    chatVoiceButton.disabled = false;
  }
  if (chatSendButton) chatSendButton.disabled = false;
  if (chatImageButton) chatImageButton.disabled = false;
  if (chatInput) chatInput.disabled = false;
  voiceConversationMic?.setAttribute('aria-label', 'Start voice conversation');
  if (voiceConversationMic) voiceConversationMic.title = 'Start voice conversation';
  setVoiceCaption('', 'user');
  setVoiceConversationStatus(message, error || voiceConversationPage?.dataset.state === 'error' ? 'error' : 'ready');
  updateVoiceConversationControls();
  if (error && isBookDiscussion) showToast(message, 'error', 5000);
}

function toggleVoiceConversation(options = {}) {
  if (voiceConversation?.enabled) {
    stopVoiceConversation();
    return;
  }
  if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) {
    const message = 'Voice input is not supported in this browser. Try a recent version of Chrome, Edge, or Safari.';
    setVoiceConversationStatus(message, 'error');
    if (options.bookDiscussion) showToast(message, 'error');
    return;
  }
  if (typeof Audio === 'undefined') {
    const message = 'Audio playback is not supported in this browser.';
    setVoiceConversationStatus(message, 'error');
    if (options.bookDiscussion) showToast(message, 'error');
    return;
  }
  ensureVoicePageExtras();

  const memory = loadVoiceMemory();
  lastVoiceSubtitleEntries = [];
  if (voiceConversationSubtitleStatus) voiceConversationSubtitleStatus.textContent = '';
  const voice = {
    enabled: true,
    subtitleStartedAt: performance.now(),
    subtitleUserStartedAt: null,
    subtitleEntries: [],
    activeSubtitle: null,
    bookDiscussion: options.bookDiscussion === true,
    replyTruncated: false,
    truncatedThought: '',
    responsePending: false,
    userSpeaking: false,
    muted: false,
    quiet: false,
    formal: false,
    recognition: null,
    recognitionError: '',
    results: null,
    turnStartIndex: 0,
    lastResultCount: 0,
    carry: '',
    lastHeard: '',
    ignoreUntil: 0,
    restartTimes: [],
    restartTimer: null,
    turnTimer: null,
    lastPage: null,
    pageTrail: memory.pages,
    readerNotes: memory.notes,
    unfinishedThought: '',
    recentOpeners: [],
    turnsSinceProfanity: 99,
    openingLine: '',
    lastAiText: '',
    lastAiAt: 0,
    meter: null,
    level: 0,
    peak: 0,
    responseText: '',
    readerEchoText: '',
    outputError: false,
    queuedCharacters: 0,
    spokenCharacters: 0,
    speechPending: 0,
    ttsQueue: Promise.resolve(),
    ttsControllers: new Set(),
    activeAudio: null,
    stopAudioPlayback: null,
    requestController: null,
    replyChatIndex: null,
    replyElement: null,
    outputGeneration: 0
  };
  voiceConversation = voice;
  voiceConversationEnd.textContent = voice.bookDiscussion ? 'Return to book' : 'End conversation';
  if (chatVoiceConversationButton) {
    chatVoiceConversationButton.textContent = 'End voice conversation';
    chatVoiceConversationButton.setAttribute('aria-pressed', 'true');
  }
  setVoiceCaption('', 'user');
  setVoiceConversationStatus('Starting voice conversation…', 'starting');
  updateVoiceConversationControls();
  void startVoiceMeter(voice);
  void probeAccentTts();
  startVoiceRecognition(voice);
  const greeting = voiceGreetingLine(voice);
  voice.openingLine = greeting;
  logLocalAssistantLine(greeting);
  setTimeout(() => {
    if (voiceConversation === voice && voice.enabled) speakVoiceSystemLine(voice, greeting);
  }, 150);
}

function startBookVoiceConversation() {
  cancelBookOpeningWelcome();
  if (!hasActiveBook()) {
    showToast('Open a book before starting a book conversation.', 'error');
    return;
  }
  if (typeof window.openBookUnderstanding !== 'function') {
    showToast('The Understanding page is unavailable. Try reloading the Reader.', 'error');
    return;
  }
  window.openBookUnderstanding({
    includePage: true,
    source: 'reader-book-button',
    prompt: ''
  });
}

function releaseBookOpeningWelcome(stop = false) {
  finishBookOpeningWelcomeSpeech(bookOpeningWelcomeSpeech);
  const audio = bookOpeningWelcomeAudio;
  bookOpeningWelcomeAudio = null;
  if (audio) {
    audio.onended = null;
    audio.onerror = null;
    if (stop) audio.pause();
    audio.removeAttribute('src');
    audio.load();
  }
  if (bookOpeningWelcomeUrl) {
    URL.revokeObjectURL(bookOpeningWelcomeUrl);
    bookOpeningWelcomeUrl = '';
  }
}

function cancelBookOpeningWelcome() {
  bookOpeningWelcomeController?.abort();
  bookOpeningWelcomeController = null;
  releaseBookOpeningWelcome(true);
}

async function speakBookOpeningWelcome(title) {
  cancelBookOpeningWelcome();
  if (!title || pdfState?.title !== title) return false;

  const controller = new AbortController();
  bookOpeningWelcomeController = controller;

  try {
    const preferredLanguage = getPreferredVoiceLanguage();
    const welcome = preferredLanguage === 'auto'
      ? 'Before we get started, which language would you prefer us to speak?'
      : voiceGreetingLine({ bookDiscussion: true, pageTrail: [] });
    const fetched = await fetchVoiceAudio(welcome, controller.signal);
    if (controller.signal.aborted || pdfState?.title !== title) return false;
    if (fetched.engine === 'browser') {
      const welcomeSpeech = beginBookOpeningWelcomeSpeech(welcome);
      try {
        await window.YourBookBrowserTTS.speak(welcome, {
          language: preferredLanguage === 'auto' ? 'en-US' : fetched.language,
          rate: getVoicePersona().rate,
          signal: controller.signal
        });
      } finally {
        finishBookOpeningWelcomeSpeech(welcomeSpeech);
      }
      if (controller.signal.aborted || pdfState?.title !== title) return false;
      lastBookOpeningWelcomeTitle = title;
      return true;
    }

    bookOpeningWelcomeUrl = URL.createObjectURL(fetched.blob);
    const audio = new Audio(bookOpeningWelcomeUrl);
    bookOpeningWelcomeAudio = audio;
    beginBookOpeningWelcomeSpeech(welcome);
    audio.preservesPitch = true;
    audio.playbackRate = fetched.engine === 'accent' ? 1 : getVoicePersona().rate;
    audio.onended = () => releaseBookOpeningWelcome();
    audio.onerror = () => {
      releaseBookOpeningWelcome();
      showToast('The book welcome could not be played. Try the AI voice button.', 'error');
    };
    await audio.play();
    lastBookOpeningWelcomeTitle = title;
    return true;
  } catch (error) {
    if (controller.signal.aborted || error.name === 'AbortError') return false;
    console.error('Book opening voice welcome failed:', error);
    releaseBookOpeningWelcome(true);
    showToast('The book welcome could not be played. Try the AI voice button.', 'error');
    return false;
  } finally {
    if (bookOpeningWelcomeController === controller) bookOpeningWelcomeController = null;
  }
}

if (typeof window !== 'undefined') {
  window.speakBookOpeningWelcome = speakBookOpeningWelcome;
  window.cancelBookOpeningWelcome = cancelBookOpeningWelcome;
  window.startBookVoiceConversation = startBookVoiceConversation;
  window.downloadVoiceConversationSubtitles = handleVoiceConversationSubtitleDownload;
}

function leaveVoiceConversation() {
  const returnToBook = Boolean(voiceConversation?.bookDiscussion)
    || voiceConversationPage.dataset.bookDiscussion === 'true';
  stopVoiceConversation();
  if (returnToBook) {
    delete voiceConversationPage.dataset.bookDiscussion;
    document.body.classList.remove('voice-only-mode');
    voiceConversationExit.textContent = '← Back to practice';
    voiceConversationEnd.textContent = 'End conversation';
    return;
  }
  window.top.location.assign('/practice.html');
}

function handleVoiceConversationMicClick() {
  const voice = voiceConversation;
  if (!voice?.enabled) {
    toggleVoiceConversation();
    return;
  }
  if (isVoiceAiBusy(voice)) {
    voice.muted = false;
    interruptVoiceConversation(voice);
    voice.turnStartIndex = voice.lastResultCount;
    voice.carry = '';
    updateVoiceConversationControls();
    return;
  }
  if (composeVoiceTranscript(voice)) {
    submitVoiceTurn(voice);
    return;
  }
  if (voice.quiet) {
    voice.quiet = false;
    setListeningStatus(voice);
    updateVoiceConversationControls();
    return;
  }
  voice.muted = !voice.muted;
  voice.turnStartIndex = voice.lastResultCount;
  voice.carry = '';
  setVoiceCaption('', 'user');
  setListeningStatus(voice);
  updateVoiceConversationControls();
}

function initializeVoiceConversation() {
  chatVoiceConversationButton?.addEventListener('click', toggleVoiceConversation);
  bookVoiceConversationButton?.addEventListener('click', startBookVoiceConversation);
  readerScreenShareButton?.addEventListener('click', toggleReaderScreenSharing);
  readerPageConfirmYes?.addEventListener('click', () => resolveReaderPageConfirmation('Yes'));
  readerPageConfirmNo?.addEventListener('click', () => resolveReaderPageConfirmation('No'));
  voiceConversationMic?.addEventListener('click', handleVoiceConversationMicClick);
  voiceConversationSubtitleDownload?.addEventListener('click', handleVoiceConversationSubtitleDownload);
  voiceConversationEnd?.addEventListener('click', leaveVoiceConversation);
  voiceConversationExit?.addEventListener('click', leaveVoiceConversation);
  window.addEventListener('pagehide', () => {
    stopVoiceConversation();
    stopReaderScreenSharing(false);
  });
  window.addEventListener('storage', event => {
    if (event.key !== VOICE_LANGUAGE_KEY && event.key !== null) return;
    const voice = voiceConversation;
    const recognition = voice?.recognition;
    if (recognition) {
      voice.recognition = null;
      try {
        recognition.abort();
      } catch (error) {
        console.warn('Voice recognition could not synchronize its language:', error);
      }
      window.setTimeout(() => {
        if (voiceConversation === voice && voice.enabled) startVoiceRecognition(voice);
      }, 100);
    }
  });
  ensureVoicePageExtras();
  if (new URLSearchParams(window.location.search).get('voiceConversation') === '1') {
    document.body.classList.add('voice-only-mode');
    setVoiceConversationStatus('Tap the microphone to start talking.', 'ready');
  }
}

function resolveReaderPageConfirmation(answer) {
  const voice = voiceConversation;
  if (!voice?.enabled || !voice.bookDiscussion || !voice.reader?.awaitingPagePermission) return;
  if (handleReaderPagePermission(voice, answer)) updateVoiceConversationControls();
}

if (typeof document !== 'undefined') {
  initializeBookVoiceWave();
  initializeVoiceConversation();
}
