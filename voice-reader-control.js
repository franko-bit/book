// ==========================================================
// VOICE READING CONTROL
// Loaded after voice-conversation.js by book-reader.html; its speech queue is local-only.
//
// What it does
//  - Handles reading commands locally and hands book questions to the separate Understanding page.
//  - Finds chapters by scanning real chapter headings on readable pages (table-of-contents pages are
//    excluded), so "Chapter 1" starts at the heading itself, not at the contents page.
//  - Reads the book text itself, chunk by chunk, through the existing voice text-to-speech queue.
//  - Remembers skipped sections and the exact stop position, per book, across sessions.
// ==========================================================

const VOICE_READING_KEY = 'voiceReadingState';
const VOICE_READ_CHUNK_CHARS = 700;
const VOICE_RESUME_WINDOW_MS = 180000; // bare "continue" / "explain this" only count this soon after a pause
const OPEN_BOOK_READING_RULES = globalThis.BookAiRules.openBookAssistant.readerCommands;
const parsePageReferenceNumber = globalThis.BookAiRules.openBookAssistant.parsePageReferenceNumber;
const parseVoicePageNumber = globalThis.BookAiRules.openBookAssistant.parsePageNumber;

// ----- section vocabulary -----
const FRONT_KINDS = [
  ['toc', /^(?:table\s+of\s+)?contents\b/i],
  ['copyright', /(?:\bcopyright\b|©|\ball rights reserved\b|\bisbn\b)/i],
  ['dedication', /^dedication\b/i],
  ['acknowledgments', /^acknowledg(?:e)?ments?\b/i],
  ['foreword', /^foreword\b/i],
  ['preface', /^preface\b/i],
  ['introduction', /^introduction\s*$/i],
  ['prologue', /^prologue\b/i],
  ['about', /^about the authors?\b/i]
];
const FRONT_SET = new Set(FRONT_KINDS.map(([kind]) => kind));

const READING_KIND_LABELS = {
  toc: 'the table of contents',
  copyright: 'the copyright page',
  dedication: 'the dedication',
  acknowledgments: 'the acknowledgments',
  foreword: 'the foreword',
  preface: 'the preface',
  introduction: 'the introduction',
  prologue: 'the prologue',
  about: 'the author page',
  frontmatter: 'the front matter'
};

// What the reader may say, mapped to a section kind. Order matters (first match wins).
const READING_SECTION_ALIASES = OPEN_BOOK_READING_RULES.sectionAliases;
const READING_CH_REF = OPEN_BOOK_READING_RULES.chapterReference;
const READING_PAGE_REF = OPEN_BOOK_READING_RULES.pageReference;
const READING_NAV_VERB = OPEN_BOOK_READING_RULES.navigationVerb;
const READING_START = OPEN_BOOK_READING_RULES.startReading;
const READING_QUESTION_START = OPEN_BOOK_READING_RULES.questionStart;
const READING_SKIP_TAIL = OPEN_BOOK_READING_RULES.skipTail;

function detectSectionAlias(text) {
  const hit = READING_SECTION_ALIASES.find(([, re]) => re.test(text));
  return hit ? hit[0] : null;
}

function posCmp(a, b) {
  return a.page - b.page || a.offset - b.offset;
}

// ==========================================================
// BOOK STRUCTURE (page kinds + real chapter starts)
// ==========================================================
function readMappedChapters() {
  const raw = typeof chapters !== 'undefined' && Array.isArray(chapters) ? chapters : [];
  return raw
    .map(chapter => ({
      title: String(chapter.title || '').trim(),
      page: Number(chapter.page),
      num: Number(chapter.num) || 0
    }))
    .filter(chapter => Number.isInteger(chapter.page) && chapter.page > 0);
}

function looksLikeContentsPage(text, head) {
  if (head.slice(0, 3).some(line => /^(?:table\s+of\s+)?contents\b/i.test(line))) return true;
  const refs = text.match(/\bchapter\s+(?:\d+|[ivxlcdm]+|[a-z]+)\b/gi) || [];
  const hasLeaderDots = /(?:\.{2,}|…+)\s*\d+\s*$/m.test(text);
  return !isReadableVoicePassage(text) && refs.length >= 3 && hasLeaderDots;
}

// One label per page: 'toc', 'copyright', 'introduction'... or null for the main body.
function computeVoicePageKinds(pages) {
  const mapped = new Set(readMappedChapters().map(chapter => chapter.page));
  const BODY_OK = new Set(['acknowledgments', 'about']);
  let current = null;
  let run = 0;
  let bodyStarted = false;
  return pages.map((raw, index) => {
    const text = String(raw || '');
    const head = text.split(/\r?\n/).map(line => line.trim()).filter(Boolean).slice(0, 8);
    if (looksLikeContentsPage(text, head)) return 'toc';
    const top = head.slice(0, 2);
    const headingChapter = head.slice(0, 4).some(line => /^chapter\s+[\da-z]+\b/i.test(line));
    const startsBody = headingChapter || mapped.has(index + 1);
    if (startsBody) {
      current = null;
      bodyStarted = true;
    }
    const hit = FRONT_KINDS.find(([kind, re]) => kind !== 'toc'
      && (kind === 'copyright' ? head.some(line => re.test(line)) : top.some(line => re.test(line))));
    if (!startsBody && hit && (!bodyStarted || BODY_OK.has(hit[0]))) {
      // Copyright and dedication are single pages: carrying the label forward skipped the pages after them.
      current = hit[0] === 'copyright' || hit[0] === 'dedication' ? null : hit[0];
      run = 1;
      return hit[0];
    }
    if (!startsBody && current && ++run > 40) {
      current = null; // a front-matter label never runs on forever
    }
    return current;
  });
}

// Chapter starts located by their real heading (page + character offset), never from the contents page.
function buildVoiceChapterIndex(pages, kinds) {
  const entries = [];
  const headingRe = /^[ \t]*chapter[ \t]+([\da-z]+)\b([^\n\r]{0,120})$/gim;
  pages.forEach((raw, index) => {
    if (kinds[index] === 'toc') return;
    const head = String(raw || '').slice(0, 700);
    const found = [];
    headingRe.lastIndex = 0;
    let match;
    while ((match = headingRe.exec(head))) {
      const num = parseVoiceChapterNumber(match[1]);
      const rest = match[2].trim();
      const title = rest.replace(/^[\s:.\-–—]+/, '').replace(/[.,;:!?]+$/, '').trim();
      if (num > 0 && title.length <= 120 && !/\.{2,}|…/.test(rest)) {
        found.push({ match, num, title });
      }
    }
    if (!found.length || (found.length >= 3 && !isReadableVoicePassage(String(raw || '')))) return;
    const { match: first, num, title } = found[0];
    entries.push({ num, title, page: index + 1, offset: first.index });
  });
  readMappedChapters().forEach(chapter => {
    if (chapter.page > pages.length || kinds[chapter.page - 1] === 'toc' || /^page\s+\d+$/i.test(chapter.title)) return;
    const same = entries.find(entry => entry.page === chapter.page);
    if (same) {
      if (!same.title && chapter.title) same.title = chapter.title;
      return;
    }
    entries.push({ num: chapter.num, title: chapter.title, page: chapter.page, offset: 0 });
  });
  entries.sort((a, b) => a.page - b.page || a.offset - b.offset);
  // A running header ("Chapter 3: ...") repeats on every page: keep only the first.
  return entries.filter((entry, i) => !(entry.num > 0 && i > 0 && entries[i - 1].num === entry.num));
}

let voiceStructureCache = { pages: null, key: '', value: null };
function getVoiceStructure(pages) {
  const bookId = typeof pdfState !== 'undefined' ? String(pdfState.bookId || pdfState.title || '') : '';
  const key = `${bookId}:${pages.length}:${pages.reduce((total, page) => total + String(page || '').length, 0)}`;
  if (voiceStructureCache.pages === pages && voiceStructureCache.key === key) return voiceStructureCache.value;
  const kinds = computeVoicePageKinds(pages);
  const value = { kinds, entries: buildVoiceChapterIndex(pages, kinds) };
  voiceStructureCache = { pages, key, value };
  return value;
}

function chapterIndexAt(entries, pos) {
  let found = -1;
  entries.forEach((entry, i) => {
    if (posCmp({ page: entry.page, offset: entry.offset }, pos) <= 0) found = i;
  });
  return found;
}

// ==========================================================
// READER STATE (skips + position), persisted per book
// ==========================================================
function loadReadingState() {
  try {
    const all = JSON.parse(localStorage.getItem(VOICE_READING_KEY) || '{}') || {};
    return all[voiceMemoryScope()] || null;
  } catch (error) {
    console.warn('Reading state could not be loaded:', error);
    return null;
  }
}

function saveReadingState(voice) {
  const r = voice?.reader;
  if (!r) return;
  try {
    const all = JSON.parse(localStorage.getItem(VOICE_READING_KEY) || '{}') || {};
    all[voiceMemoryScope()] = {
      skipKinds: [...r.skipKinds],
      skipRanges: r.skipRanges,
      pos: r.pos,
      stoppedAt: r.stoppedAt,
      stopAt: r.stopAt,
      stopAfterPage: r.stopAfterPage,
      continuous: Boolean(r.continuous),
      finished: r.finished,
      at: Date.now()
    };
    const newest = Object.entries(all).sort((a, b) => (b[1].at || 0) - (a[1].at || 0)).slice(0, 10);
    localStorage.setItem(VOICE_READING_KEY, JSON.stringify(Object.fromEntries(newest)));
  } catch (error) {
    console.warn('Reading state could not be saved:', error);
  }
}

function ensureVoiceReader(voice) {
  if (voice.reader) {
    voice.readingTurn = voice.readingTurn === true;
    return voice.reader;
  }
  const saved = loadReadingState();
  voice.reader = {
    active: false,          // the app is reading aloud right now
    paused: Boolean(saved?.pos && !saved.finished),
    pausedAt: 0,
    finished: Boolean(saved?.finished),
    session: false,         // true once reading has started during this call
    skipKinds: new Set(saved?.skipKinds || ['toc', 'copyright']),
    skipRanges: Array.isArray(saved?.skipRanges) ? saved.skipRanges : [],
    pos: saved?.pos || null,        // where to resume (start of the sentence that was cut)
    stoppedAt: saved?.stoppedAt || null, // approximate spot the reader actually heard up to
    stopAt: saved?.stopAt || null,
    stopAfterPage: Number.isInteger(saved?.stopAfterPage) ? saved.stopAfterPage : null,
    continuous: Boolean(saved?.continuous),
    cursor: null,
    current: null,
    heardChunk: null,
    explain: null,
    lastApprovedPage: null,
    awaitingPagePermission: null,
    pendingPageChunk: null
  };
  voice.readingTurn = false;
  return voice.reader;
}

function describeSkips(r) {
  const labels = [...r.skipKinds].map(kind => READING_KIND_LABELS[kind] || kind)
    .concat(r.skipRanges.map(range => range.label));
  return labels.length ? labels.join('; ') : 'nothing';
}

function unskipKind(r, kind) {
  if (r.skipKinds.has('frontmatter') && FRONT_SET.has(kind)) {
    r.skipKinds.delete('frontmatter');
    FRONT_SET.forEach(other => { if (other !== kind) r.skipKinds.add(other); });
  } else {
    r.skipKinds.delete(kind);
  }
}

// The reader asked for this exact spot, so it must not stay skipped.
function unskipAtPos(r, pos, kinds) {
  const kind = kinds[pos.page - 1];
  if (kind) unskipKind(r, kind);
  r.skipRanges = r.skipRanges.filter(range => !(posCmp(pos, range.from) >= 0 && posCmp(pos, range.to) < 0));
}

// Moves a position past anything skipped. Returns null at the end of the book.
function applyReadingSkips(r, start, pages, kinds) {
  let pos = { ...start };
  let changed = true;
  let guard = 0;
  while (changed && guard++ < 300) {
    changed = false;
    if (pos.page > pages.length) return null;
    const kind = kinds[pos.page - 1];
    const pageText = String(pages[pos.page - 1] || '');
    const kindSkipped = kind && (r.skipKinds.has(kind) || (r.skipKinds.has('frontmatter') && FRONT_SET.has(kind)));
    if (kindSkipped || !pageText.trim()) {
      pos = { page: pos.page + 1, offset: 0 };
      changed = true;
      continue;
    }
    for (const range of r.skipRanges) {
      if (posCmp(pos, range.from) >= 0 && posCmp(pos, range.to) < 0) {
        pos = { ...range.to };
        changed = true;
      }
    }
  }
  return pos.page > pages.length ? null : pos;
}

// ==========================================================
// CHUNKING
// ==========================================================
function sliceReadingChunk(text, from, max = VOICE_READ_CHUNK_CHARS) {
  let start = from;
  while (start < text.length && /\s/.test(text[start])) start += 1;
  if (start >= text.length) return null;
  let end;
  if (text.length - start <= max) {
    end = text.length;
  } else {
    const hard = text.slice(start, start + max);
    let cut = -1;
    const paragraph = hard.search(/\n\s*\n/);
    if (paragraph >= 60) {
      cut = paragraph;
    } else {
      const sentence = /[.!?…]["”’')\]]*(?=\s)/g;
      let match;
      while ((match = sentence.exec(hard))) cut = match.index + match[0].length;
      if (cut < 80) {
        const space = hard.lastIndexOf(' ');
        cut = space > 40 ? space : max;
      }
    }
    end = start + cut;
  }
  return { text: text.slice(start, end), start, end };
}

function nextReadingChunk(voice, startAt = null) {
  const r = voice.reader;
  const pages = getVoiceBookPages();
  const { kinds } = getVoiceStructure(pages);
  let pos = applyReadingSkips(r, startAt || r.cursor || r.pos || { page: 1, offset: 0 }, pages, kinds);
  let guard = 0;
  while (pos && guard++ < 500) {
    if (r.stopAfterPage && pos.page > r.stopAfterPage) return null;
    if (r.stopAt && posCmp(pos, r.stopAt) >= 0) return null;
    const text = String(pages[pos.page - 1] || '');
    const caps = r.skipRanges.filter(range => range.from.page === pos.page && range.from.offset > pos.offset)
      .map(range => range.from.offset);
    let limit = caps.length ? Math.min(...caps) : text.length;
    if (r.stopAt) {
      if (r.stopAt.page < pos.page) return null;
      if (r.stopAt.page === pos.page) limit = Math.min(limit, r.stopAt.offset);
    }
    if (limit <= pos.offset) {
      pos = applyReadingSkips(r, { page: pos.page + 1, offset: 0 }, pages, kinds);
      continue;
    }
    const piece = sliceReadingChunk(text.slice(0, limit), pos.offset);
    if (piece) {
      const spoken = cleanForSpeech(piece.text.replace(/-\s*\n\s*(?=\p{Ll})/gu, '').replace(/\s+/g, ' '));
      if (spoken) return { page: pos.page, start: piece.start, end: piece.end, spoken };
      pos = applyReadingSkips(r, { page: pos.page, offset: piece.end }, pages, kinds);
      continue;
    }
    const next = limit < text.length ? { page: pos.page, offset: limit } : { page: pos.page + 1, offset: 0 };
    pos = applyReadingSkips(r, next, pages, kinds);
  }
  return null;
}

function sentenceStartBefore(text, offset, floor) {
  let best = floor;
  const re = /[.!?…]["”’')\]]*\s+/g;
  let match;
  const window = text.slice(floor, offset);
  while ((match = re.exec(window))) best = floor + match.index + match[0].length;
  return best;
}

function paragraphAround(text, offset) {
  const re = /\n\s*\n/g;
  let startIdx = 0;
  let match;
  while ((match = re.exec(text)) && match.index < offset) startIdx = match.index + match[0].length;
  const nextBreak = text.slice(offset).search(/\n\s*\n/);
  const endIdx = nextBreak >= 0 ? offset + nextBreak : text.length;
  let paragraph = text.slice(startIdx, endIdx).replace(/\s+/g, ' ').trim();
  if (paragraph.length < 80 || paragraph.length > 1200) {
    paragraph = text.slice(Math.max(0, offset - 700), Math.min(text.length, offset + 300)).replace(/\s+/g, ' ').trim();
  }
  return paragraph;
}

function getParagraphRanges(text) {
  const ranges = [];
  const separator = /\n\s*\n/g;
  let start = 0;
  let match;
  const addRange = end => {
    const raw = text.slice(start, end);
    const leading = raw.search(/\S/);
    if (leading < 0) return;
    let trimmedEnd = end;
    while (trimmedEnd > start + leading && /\s/.test(text[trimmedEnd - 1])) trimmedEnd -= 1;
    ranges.push({ start: start + leading, end: trimmedEnd });
  };
  while ((match = separator.exec(text))) {
    addRange(match.index);
    start = separator.lastIndex;
  }
  addRange(text.length);
  return ranges;
}

// ==========================================================
// READING PLAYBACK
// ==========================================================
function speakReadingChunk(voice, chunk) {
  voice.readingTurn = true;
  voice.replyChatIndex = null;
  voice.replyElement = null;
  voice.responseText = chunk.spoken;
  voice.queuedCharacters = chunk.spoken.length;
  voice.spokenCharacters = 0;
  voice.userSpeaking = false;
  // Without these, isRealBargeIn() treats "no reply heard yet" and accepts the AI's own echo as an interruption.
  voice.contentSpeechStarted = true;
  voice.contentSpeechStartedAt = performance.now();
  const nextChunk = nextReadingChunk(voice, { page: chunk.page, offset: chunk.end });
  if (typeof notifyReaderParent === 'function') {
    const pageText = String(getVoiceBookPages()[chunk.page - 1] || '');
    notifyReaderParent('yourbook:reader-tts-state', {
      state: 'segment',
      readerPath: 'voice-control',
      pageNumber: chunk.page,
      segmentIndex: 0,
      text: chunk.spoken,
      paragraphText: paragraphAround(pageText, chunk.start)
    });
  }
  queueVoiceConversationChunk(voice, chunk.spoken, 0, { prefetchText: nextChunk?.spoken || '' });
}

function askReaderPagePermission(voice, chunk) {
  const r = voice.reader;
  voice.readingTurn = false;
  const currentPage = r.lastApprovedPage || readCurrentBookPage() || chunk.page - 1;
  r.awaitingPagePermission = chunk.page;
  r.pendingPageChunk = chunk;
  r.active = false;
  r.paused = true;
  r.pausedAt = performance.now();
  r.current = null;
  if (r.cursor) {
    r.pos = { ...r.cursor };
    r.stoppedAt = { ...r.cursor };
  }
  saveReadingState(voice);
  if (typeof notifyReaderParent === 'function') {
    notifyReaderParent('yourbook:reader-tts-state', {
      state: 'awaiting-permission',
      readerPath: 'voice-control',
      pageNumber: currentPage
    });
  }
  const line = `I’ve finished page ${currentPage}. Can I continue to page ${chunk.page}?`;
  logLocalAssistantLine(voice, line);
  speakVoiceSystemLine(voice, line);
}

// Called from finishVoiceConversationReply when a chunk has finished playing.
function advanceReading(voice) {
  const r = voice.reader;
  voice.readingTurn = false;
  if (!r?.active) return;
  if (voice.outputError) {
    r.active = false;
    r.paused = true;
    r.pausedAt = performance.now();
    saveReadingState(voice);
    if (typeof notifyReaderParent === 'function') {
      notifyReaderParent('yourbook:reader-tts-state', {
        state: 'error',
        readerPath: 'voice-control',
        pageNumber: r.pos?.page
      });
    }
    return;
  }
  if (r.current) {
    r.cursor = { page: r.current.page, offset: r.current.end };
    r.heardChunk = r.current;
    r.lastApprovedPage = r.current.page;
    voice.readerEchoText = r.current.spoken; // the previous chunk's tail may still echo into the mic
    voice.readerEchoAt = performance.now();
    r.current = null;
  }
  const chunk = nextReadingChunk(voice);
  if (!chunk) {
    r.active = false;
    r.continuous = false;
    if (r.stopAfterPage || r.stopAt) {
      const requestedPage = r.stopAfterPage || r.stopAt.page;
      const boundary = r.stopAt || {
        page: requestedPage,
        offset: String(getVoiceBookPages()[requestedPage - 1] || '').length
      };
      r.paused = true;
      r.pausedAt = performance.now();
      r.finished = false;
      r.stoppedAt = boundary;
      r.pos = r.stopAfterPage
        ? { page: r.stopAfterPage + 1, offset: 0 }
        : { ...boundary };
      r.stopAt = null;
      r.stopAfterPage = null;
      r.cursor = null;
      r.current = null;
      saveReadingState(voice);
      if (typeof notifyReaderParent === 'function') {
        notifyReaderParent('yourbook:reader-tts-state', {
          state: 'paused',
          readerPath: 'voice-control',
          pageNumber: requestedPage
        });
      }
      setVoiceCaption(`Finished reading page ${requestedPage}.`, 'ai');
      setListeningStatus(voice);
      return;
    }
    r.finished = true;
    r.paused = false;
    r.stoppedAt = null;
    r.pos = { page: getVoiceBookPages().length + 1, offset: 0 };
    saveReadingState(voice);
    if (typeof notifyReaderParent === 'function') {
      notifyReaderParent('yourbook:reader-tts-state', {
        state: 'completed',
        readerPath: 'voice-control',
        pageNumber: r.pos.page
      });
    }
    speakVoiceSystemLine(voice, 'That’s the end of the book.');
    return;
  }
  const insideRequestedRange = (r.stopAfterPage && chunk.page <= r.stopAfterPage)
    || (r.stopAt && posCmp({ page: chunk.page, offset: chunk.start }, r.stopAt) < 0);
  if (r.lastApprovedPage != null && chunk.page > r.lastApprovedPage && !insideRequestedRange) {
    if (!r.continuous) {
      askReaderPagePermission(voice, chunk);
      return;
    }
  }
  if (r.heardChunk) {
    const pages = getVoiceBookPages();
    const empty = [];
    for (let page = r.heardChunk.page + 1; page < chunk.page; page += 1) {
      if (!String(pages[page - 1] || '').trim()) empty.push(page);
    }
    if (empty.length) showToast(`No readable text on page ${empty.join(', ')}; moving on.`, 'error');
  }
  r.lastApprovedPage = chunk.page;
  r.current = chunk;
  r.pos = { page: chunk.page, offset: chunk.start }; // closing the app mid-chunk resumes at this chunk
  voice.turnStartIndex = voice.lastResultCount;
  voice.carry = '';
  saveReadingState(voice);
  speakReadingChunk(voice, chunk);
}

// Called from interruptVoiceConversation (before spokenCharacters is reset).
function noteReadingInterrupted(voice) {
  const r = voice.reader;
  if (!r?.active) return false;
  voice.readingTurn = false;
  const chunk = r.current;
  r.active = false;
  r.paused = true;
  r.pausedAt = performance.now();
  if (chunk) {
    const spokenLen = Math.max(1, chunk.spoken.length);
    const spokenCharacters = Math.min(spokenLen, Math.max(0, voice.spokenCharacters));
    const fraction = spokenCharacters / spokenLen;
    const approx = chunk.start + Math.floor(fraction * (chunk.end - chunk.start));
    const text = String(getVoiceBookPages()[chunk.page - 1] || '');
    r.stoppedAt = { page: chunk.page, offset: approx };
    r.pos = { page: chunk.page, offset: sentenceStartBefore(text, approx, chunk.start) };
    r.heardChunk = chunk;
  }
  r.current = null;
  r.cursor = null;
  voice.unfinishedThought = ''; // book text is not "a thought" the model should return to
  saveReadingState(voice);
  return true;
}

function handleReaderPagePermission(voice, transcript) {
  const r = voice?.reader;
  const isReaderPage = typeof window !== 'undefined'
    && window.location?.pathname.endsWith('/book-reader.html');
  if ((!voice?.bookDiscussion && !isReaderPage) || !r?.awaitingPagePermission) return false;
  const response = String(transcript || '').toLowerCase()
    .replace(/[^a-z0-9'\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const yes = /^(?:(?:yes|yeah|yep|sure|okay|ok)(?:\s+(?:please|go ahead|you can|continue|carry on|keep going|read on|move on|thing))?|of course|that's fine|sounds good|please do|go ahead|you can|continue|carry on|keep going|read on|move on|continue to (?:the )?next page|go on to (?:the )?next page)(?: please)?$/;
  const no = /^(?:(?:no|nope)(?:\s+(?:not yet|not now|thanks|thank you|stay here|stay on this page|keep me here|hold on|wait|stop|don't|do not))?|not yet|not now|stay here|stay on this page|keep me here|hold on|wait|stop|don't|do not)(?: please)?$/;
  if (!yes.test(response) && !no.test(response)) return false;

  setVoiceCaption(transcript, 'user');
  const page = r.awaitingPagePermission;
  const chunk = r.pendingPageChunk;
  r.awaitingPagePermission = null;
  r.pendingPageChunk = null;

  if (yes.test(response) && chunk) {
    const moved = window.scrollBookReaderToPosition?.(page, chunk.start, { persistProgress: false });
    if (moved === false || typeof window.scrollBookReaderToPosition !== 'function') {
      r.active = false;
      r.paused = true;
      saveReadingState(voice);
      answerVoiceLocally(voice, transcript, 'I couldn’t move the reader to that page, so I’ll stay here.');
      return true;
    }
    r.pos = { page, offset: chunk.start };
    r.cursor = { ...r.pos };
    r.stoppedAt = null;
    r.current = null;
    r.lastApprovedPage = page;
    r.active = true;
    r.paused = false;
    r.session = true;
    r.finished = false;
    voice.lastPage = readCurrentBookPage();
    noteVoicePage(voice, page);
    saveReadingState(voice);
    answerVoiceLocally(voice, transcript, `Okay, page ${page}. Continuing.`);
    return true;
  }

  const currentPage = r.lastApprovedPage || readCurrentBookPage() || r.pos?.page;
  r.active = false;
  r.paused = true;
  r.pausedAt = performance.now();
  r.current = null;
  if (r.cursor) {
    r.pos = { ...r.cursor };
    r.stoppedAt = { ...r.cursor };
  }
  r.cursor = null;
  saveReadingState(voice);
  answerVoiceLocally(voice, transcript, `Okay. We’ll stay on page ${currentPage}. Say continue when you’re ready.`);
  return true;
}

// ==========================================================
// COMMAND PARSING
// ==========================================================
function normalizeReadingCommand(text) {
  let t = String(text || '').toLowerCase().replace(/’/g, "'").replace(/[“”"]/g, '')
    .replace(/[.,!?;:]+/g, ' ').replace(/\s+/g, ' ').trim();
  // Speech recognition can render "read page..." as "is with page...".
  t = t.replace(/^(?:is with|it'?s with|it is with)\s+(?=page(?:\s+number)?\b)/, 'read ');
  t = t.replace(/^(?:no|nope)\s+(?=(?:(?:go|jump|skip|move|turn|head|start|begin|read|continue|resume|take me|open|carry on|get to|scroll|find|show)\b|(?:next|previous|prior) page\b|page (?:up|down)\b))/, '');
  let previous;
  do {
    previous = t;
    t = t.replace(/^(?:ok|okay|hey|hi|so|well|alright|all right|please|amani|now|then|and|yeah|yes|right|uh|um)\s+/, '');
  } while (t !== previous);
  t = t.replace(/^(?:(?:can|could|would|will) you(?: please)?|i(?: just)? (?:want|need|would like) you to|i'd like you to|let's|let us|just)\s+/, '');
  t = t.replace(/\b(?:directly|straight|right away|immediately|just|ahead)\b\s*/g, '');
  t = t.replace(/\b(?:to|for) me\b/g, ' ').replace(/\s+(?:please|now)$/, '');
  t = t.replace(/^(read|start reading|begin reading) me\b/, '$1').replace(/^(read\b.*?)\s+(?:aloud|out loud)$/, '$1');
  return t.replace(/\s+/g, ' ').trim();
}

function isCurrentPageQuestion(text) {
  const question = text.replace(/^tell me\s+/, '');
  return OPEN_BOOK_READING_RULES.currentPageQuestions.some(pattern => pattern.test(question));
}

function matchChapterByTitle(text, entries) {
  return entries.find(entry => entry.title && entry.title.length > 3 && text.includes(entry.title.toLowerCase())) || null;
}

function parseReadingClause(c, entries) {
  const alias = detectSectionAlias(c);
  const ch = c.match(READING_CH_REF);
  const chNum = ch ? parseVoiceChapterNumber(ch[1]) : 0;
  const passage = c.match(/\b(?:passage|paragraph)\s+(?:(?:that|which)\s+)?(?:(?:starts?|begins?|starting|beginning)\s+with|says|about|where|containing)?\s+(.+)$/);
  const section = c.match(/\bsection\s+(?:(?:about|on|where|containing|called|named)\s+)(.+)$/);
  const pg = c.match(READING_PAGE_REF);
  const pageNumber = parsePageReferenceNumber(c) || 0;
  const paragraphRequested = /\bparagraph\b/.test(c);
  const relativeParagraph = c.match(/^(?:read|start reading|begin reading)\s+(?:the\s+)?(next|previous|prior)\s+paragraph(?:\s+on\s+page\s+[\da-z]+)?$/);
  const paragraphOrdinal = c.match(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|one|two|three|four|five|six|seven|eight|nine|ten|\d+(?:st|nd|rd|th)?)\s+paragraph\b|\bparagraph\s+(?:number\s+)?(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth|last|one|two|three|four|five|six|seven|eight|nine|ten|\d+(?:st|nd|rd|th)?)\b/i);
  const paragraphQuery = c.match(/\bparagraph\s+(?:(?:that|which)\s+)?(?:(?:starts?|begins?|starting|beginning)\s+with|says|about|where|containing)\s+(.+?)(?=\s+(?:on|in)\s+page\s+|$)/);
  if (relativeParagraph) {
    const page = c.match(READING_PAGE_REF);
    return {
      type: 'relativeParagraph',
      direction: relativeParagraph[1] === 'prior' ? 'previous' : relativeParagraph[1],
      page: page ? parsePageReferenceNumber(c) || 0 : 0
    };
  }
  if (/^(?:read|start|begin)(?: reading)? (?:(?:me|to me) )?(?:(?:this|the current|current|the) )?page(?: (?:aloud|out loud))?$/.test(c)) {
    return { type: 'readCurrentPage' };
  }
  if (/^(?:read|start(?: reading)?|begin(?: reading)?) (?:it|this|that)(?: (?:aloud|out loud))?$/.test(c)) {
    return { type: 'readCurrentPage' };
  }
  if (/^(?:read|start(?: reading)?|begin(?: reading)?) from here(?: (?:aloud|out loud))?$/.test(c)) {
    return { type: 'startFromHere' };
  }
  if (/^skip\b/.test(c) && !/^skip (?:to|until|up to)\b/.test(c)) {
    if (/\bnext (?:chapter|section)\b/.test(c)) return { type: 'skipNext' };
    if (alias) return { type: 'skipKind', kind: alias };
    if (chNum > 0) return { type: 'skipChapter', num: chNum };
    if (pg && pageNumber > 0) return { type: 'skipPage', page: pageNumber };
    return null;
  }
  if (READING_NAV_VERB.test(c)) {
    if (chNum > 0) return { type: 'gotoChapter', num: chNum };
    if (paragraphRequested) {
      const ordinalToken = paragraphOrdinal?.[1] || paragraphOrdinal?.[2] || '';
      return {
        type: 'gotoParagraph',
        page: pageNumber,
        ordinal: ordinalToken,
        query: paragraphQuery?.[1]?.trim() || ''
      };
    }
    if (section && alias) return { type: 'gotoKind', kind: alias };
    if (passage || section) {
      const query = (passage || section)[1].trim().replace(/\s+(?:on|in)\s+page\s+[\da-z]+$/i, '');
      return { type: 'gotoPassage', query };
    }
    if (pageNumber > 0) {
      if (/\b(?:from|at|on|starting)\s+page\b/.test(c)) {
        return { type: 'startFromPage', page: pageNumber };
      }
      return /^(?:read|start|begin)(?: reading)?\b/.test(c)
        ? { type: 'gotoPage', page: pageNumber }
        : { type: 'navigatePage', page: pageNumber };
    }
    if (alias && !/^(?:continue|resume)\b/.test(c)) return { type: 'gotoKind', kind: alias };
    if (READING_START.test(c)) {
      return {
        type: 'start',
        fromTop: /\bfrom the (?:beginning|start|top)\b/.test(c),
        currentPage: /\b(?:it|this page|that page)\b/.test(c)
      };
    }
    const entry = matchChapterByTitle(c, entries);
    if (entry) return { type: 'gotoEntry', entry };
  }
  return null;
}

// Returns a list of commands, or null when the sentence is ordinary conversation.
function parseReadingCommands(transcript, r, entries) {
  if (/\bscroll\b.*\b\d+\.\d+\b/i.test(String(transcript || ''))) {
    return [{ type: 'ambiguousScroll' }];
  }
  const t = normalizeReadingCommand(transcript);
  if (!t || t.split(' ').length > 16) return null;
  if (isCurrentPageQuestion(t)) return [{ type: 'reportCurrentPage' }];
  const recent = r.pausedAt && performance.now() - r.pausedAt < VOICE_RESUME_WINDOW_MS;
  const scope = /\bpage\b/.test(t) ? 'page' : 'paragraph';

  if (/^(?:stop|pause|hold on|hang on|wait)\b.*\b(?:explain|break (?:it|this|that) down|summari[sz]e|clarify|what does)\b/.test(t)) {
    return [{ type: 'explain', scope }];
  }
  if (recent && /^(?:explain|break down|summari[sz]e|clarify)\b.*\b(?:this|that|what you (?:just )?read|the last)\b/.test(t)) {
    return [{ type: 'explain', scope }];
  }
  if (READING_QUESTION_START.test(t)) return null;

  const relativeScroll = t.match(/^scroll (up|down)(?: by)? (.+?) pages?(?: and (?:then )?read(?: it)?)?$/);
  if (relativeScroll) {
    const countText = relativeScroll[2].trim();
    const count = /^\d+$/.test(countText) ? Number(countText) : parseVoicePageNumber(countText);
    if (!Number.isSafeInteger(count) || count < 1) return [{ type: 'ambiguousScroll' }];
    return [{
      type: 'relativeScroll',
      direction: relativeScroll[1],
      count,
      read: /\b(?:and )?(?:then )?read(?: it)?$/.test(t)
    }];
  }

  if (/^(?:(?:go|jump|move|turn|scroll|read|start|continue|resume|take me)(?: on| down)?(?: to)? (?:the )?next page|next page|page down|scroll down|turn the page)$/.test(t)) {
    return [{ type: 'nextPage' }];
  }
  if (/^(?:(?:go|jump|move|turn|scroll|read|start|take me)(?: back| up)?(?: to| at)? (?:the )?(?:previous|prior) page|previous page|prior page|page up|scroll up)$/.test(t)) {
    return [{ type: 'previousPage' }];
  }
  if (/^stop (?:the )?reading$/.test(t)
    || (r.session && /^(?:stop|pause|hold on|hang on|wait|enough|that's enough)(?: (?:reading|talking|there|here))?$/.test(t))) {
    return [{ type: 'pause' }];
  }
  if (r.heardChunk && /^(?:repeat(?: (?:that|it|this))?|again|say that again|read (?:that|it|this) again|go back a (?:bit|little|sentence|paragraph)|go back and read that (?:part|section) again)$/.test(t)) {
    return [{ type: 'repeat' }];
  }
  const skipHere = t.match(/^skip (?:this|the current|that|the rest of (?:this|the)) (?:section|chapter|part)(?: (.*))?$/);
  if (skipHere && (!skipHere[1] || READING_SKIP_TAIL.test(skipHere[1]))) return [{ type: 'skipHere' }];

  if (!/^skip (?:the )?next\b/.test(t)
    && /^(?:(?:go|jump|move|continue|proceed|read|start|turn|take me|skip)(?: on)?(?: to| with| at)?) (?:the )?next (?:chapter|section)$|^next (?:chapter|section)$/.test(t)) {
    return [{ type: 'next' }];
  }
  if (/^(?:go|jump|move|skip|read|start|take me)(?: back)?(?: to| at)? (?:the )?(?:previous|prior) (?:chapter|section)$/.test(t)) {
    return [{ type: 'prev' }];
  }
  if (/^(?:start|read|restart|begin) (?:this|the current) (?:chapter|section)(?: again| over| from the (?:start|beginning|top))?$/.test(t)) {
    return [{ type: 'restartChapter' }];
  }
  const strongResume = /\b(?:where (?:you|we|i) (?:stopped|left off|were)|left off|from there)\b/.test(t)
    && !READING_CH_REF.test(t) && !READING_PAGE_REF.test(t)
    && /^(?:continue|resume|carry on|keep going|go on|keep reading|read|start|begin|go|pick)\b/.test(t);
  if (strongResume || /^(?:continue|resume|keep) reading$/.test(t)) return [{ type: 'resume' }];
  if (/^(?:continue(?: reading)?|resume(?: reading)?|keep reading)(?: from (?:here|this point|where (?:we|you|i) (?:left off|stopped)))$/.test(t)) {
    return [{ type: 'resume' }];
  }
  if (recent && /^(?:continue|resume|carry on|keep going|go on|read on|pick up)$/.test(t)) return [{ type: 'resume' }];

  const clauses = t
    .split(/\s+(?:(?:and then|and|then|after that)\s+(?=(?:go|jump|move|turn|start|begin|read|continue|skip|resume|take me|scroll|find|show)\b)|(?=(?:go|jump|move|turn|start|begin|read|continue|skip|resume|take me|scroll|find|show)\b))/)
    .map(part => part.trim()).filter(Boolean);
  if (!clauses.length || clauses.length > 4) return null;
  const commands = clauses.map(clause => parseReadingClause(clause, entries));
  if (!commands.every(Boolean) && /\bpages?\b/.test(t) && READING_NAV_VERB.test(t)) {
    return [{ type: 'invalidPage' }];
  }
  return commands.every(Boolean) ? commands : null;
}

// ==========================================================
// COMMAND EXECUTION
// ==========================================================
function chapterPhrase(entry) {
  if (entry.num) return `Chapter ${entry.num}${entry.title && entry.title.length < 60 ? `, ${entry.title}` : ''}.`;
  return entry.title ? `${entry.title}.` : 'Next chapter.';
}

function findReadingPassage(query, pages) {
  const phrase = String(query || '').trim().replace(/^['“]|['”']$/g, '').toLowerCase();
  if (!phrase) return null;
  for (let index = 0; index < pages.length; index += 1) {
    const text = String(pages[index] || '');
    const offset = text.toLowerCase().indexOf(phrase);
    if (offset >= 0) return { page: index + 1, offset };
  }

  const ignored = new Set([
    'about', 'after', 'and', 'are', 'but', 'for', 'from', 'have', 'into', 'that',
    'the', 'their', 'there', 'this', 'was', 'were', 'with', 'where', 'which'
  ]);
  const terms = [...new Set(phrase.match(/[\p{L}\p{N}]{3,}/gu) || [])]
    .filter(term => !ignored.has(term));
  if (terms.length < 2) return null;

  let best = null;
  pages.forEach((raw, index) => {
    const text = String(raw || '');
    const lower = text.toLowerCase();
    const matched = terms.filter(term => lower.includes(term));
    if (!best || matched.length > best.matched) {
      const positions = matched.map(term => lower.indexOf(term)).filter(position => position >= 0);
      best = { page: index + 1, offset: Math.min(...positions), matched: matched.length };
    }
  });
  return best && best.matched >= Math.min(3, terms.length)
    ? { page: best.page, offset: best.offset }
    : null;
}

function joinLabels(labels) {
  return labels.length > 1 ? `${labels.slice(0, -1).join(', ')} and ${labels[labels.length - 1]}` : labels[0];
}

function executeReadingCommands(voice, cmds) {
  const r = voice.reader;
  const pages = getVoiceBookPages();
  const { kinds, entries } = getVoiceStructure(pages);
  const END = { page: pages.length + 1, offset: 0 };
  const hadContext = Boolean(r.session || r.paused);
  const here = () => target || r.stoppedAt || r.pos
    || { page: Math.max(1, Math.min(pages.length, Number(readCurrentBookPage()) || 1)), offset: 0 };
  const at = entry => ({ page: entry.page, offset: entry.offset });
  const skipLabels = [];
  let phrase = '';
  let target = null;
  let explicit = false;
  let play = false;
  let navigationOnly = false;
  let failure = '';
  let targetContinuous = null;

  const addRange = (from, to, label) => {
    r.skipRanges.push({ from, to, label });
    skipLabels.push(label);
    if (hadContext) play = true;
  };
  const setTarget = (pos, text, bounds = {}) => {
    target = pos;
    phrase = text;
    explicit = true;
    r.stopAt = bounds.stopAt || null;
    r.stopAfterPage = bounds.stopAfterPage || null;
    targetContinuous = bounds.continuous === undefined ? !bounds.stopAfterPage : bounds.continuous;
  };
  const chapterEnd = pos => {
    const nextEntry = entries.find(entry => posCmp(at(entry), pos) > 0);
    return nextEntry ? at(nextEntry) : null;
  };

  for (const c of cmds) {
    if (failure) break;
    const idx = chapterIndexAt(entries, here());
    switch (c.type) {
      case 'skipKind':
        r.skipKinds.add(c.kind);
        skipLabels.push(READING_KIND_LABELS[c.kind] || c.kind);
        if (hadContext) play = true;
        break;
      case 'skipChapter': {
        const entry = entries.find(item => item.num === c.num);
        if (!entry) { failure = `I can’t find chapter ${c.num} in this book.`; break; }
        const i = entries.indexOf(entry);
        addRange(at(entry), entries[i + 1] ? at(entries[i + 1]) : END, `chapter ${c.num}`);
        break;
      }
      case 'skipNext': {
        const entry = entries[idx + 1];
        if (!entry) { failure = 'There’s no next chapter to skip.'; break; }
        addRange(at(entry), entries[idx + 2] ? at(entries[idx + 2]) : END, entry.num ? `chapter ${entry.num}` : 'the next chapter');
        break;
      }
      case 'skipPage':
        if (c.page < 1 || c.page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        addRange({ page: c.page, offset: 0 }, { page: c.page + 1, offset: 0 }, `page ${c.page}`);
        break;
      case 'skipHere': {
        const b = here();
        if (!r.pos) r.pos = b;
        const kind = kinds[b.page - 1];
        if (kind) {
          r.skipKinds.add(kind);
          skipLabels.push(READING_KIND_LABELS[kind] || kind);
        } else {
          const from = idx >= 0 ? at(entries[idx]) : { page: b.page, offset: 0 };
          const label = idx >= 0 && entries[idx].num ? `chapter ${entries[idx].num}` : 'that section';
          r.skipRanges.push({ from, to: entries[idx + 1] ? at(entries[idx + 1]) : END, label });
          skipLabels.push(label);
        }
        play = true;
        break;
      }
      case 'next': {
        const entry = entries[idx + 1];
        if (!entry) { failure = 'That was the last chapter.'; break; }
        setTarget(at(entry), chapterPhrase(entry), { stopAt: chapterEnd(at(entry)) });
        break;
      }
      case 'prev': {
        if (idx < 1) { failure = 'There’s no earlier chapter.'; break; }
        setTarget(at(entries[idx - 1]), chapterPhrase(entries[idx - 1]), {
          stopAt: chapterEnd(at(entries[idx - 1]))
        });
        break;
      }
      case 'restartChapter':
        if (idx < 0) { failure = 'I’m not inside a chapter yet.'; break; }
        setTarget(at(entries[idx]), 'Back to the start of this chapter.', {
          stopAt: chapterEnd(at(entries[idx]))
        });
        break;
      case 'gotoChapter': {
        const entry = entries.find(item => item.num === c.num);
        if (!entry) { failure = `I can’t find chapter ${c.num} with readable text in this book.`; break; }
        setTarget(at(entry), chapterPhrase(entry), { stopAt: chapterEnd(at(entry)) });
        break;
      }
      case 'gotoEntry':
        setTarget(at(c.entry), chapterPhrase(c.entry), { stopAt: chapterEnd(at(c.entry)) });
        break;
      case 'startFromPage':
        if (c.page < 1 || c.page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        setTarget({ page: c.page, offset: 0 }, `Starting from page ${c.page}.`);
        break;
      case 'gotoPage':
        if (c.page < 1 || c.page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        setTarget({ page: c.page, offset: 0 }, `Page ${c.page}.`, { stopAfterPage: c.page });
        break;
      case 'navigatePage':
        if (c.page < 1 || c.page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        setTarget({ page: c.page, offset: 0 }, `Page ${c.page}.`);
        r.stopAt = null;
        r.stopAfterPage = null;
        navigationOnly = true;
        break;
      case 'relativeScroll': {
        const page = here().page + (c.direction === 'down' ? c.count : -c.count);
        if (page < 1 || page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        setTarget(
          { page, offset: 0 },
          `Page ${page}.`,
          c.read ? { stopAfterPage: page } : {}
        );
        navigationOnly = !c.read;
        break;
      }
      case 'readCurrentPage': {
        navigationOnly = false;
        const page = target?.page || Number(readCurrentBookPage()) || here().page;
        if (page < 1 || page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        setTarget({ page, offset: 0 }, `Page ${page}.`, { stopAfterPage: page });
        break;
      }
      case 'startFromHere': {
        const visiblePage = Number(readCurrentBookPage()) || here().page;
        const savedPosition = r.stoppedAt || r.pos;
        const position = savedPosition?.page === visiblePage
          ? { ...savedPosition }
          : { page: visiblePage, offset: 0 };
        if (position.page < 1 || position.page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        setTarget(position, `Starting from page ${position.page}.`);
        break;
      }
      case 'nextPage': {
        const page = here().page + 1;
        if (page > pages.length) { failure = 'You’re already on the last page.'; break; }
        setTarget({ page, offset: 0 }, `Page ${page}.`, { stopAfterPage: page });
        break;
      }
      case 'previousPage': {
        const page = here().page - 1;
        if (page < 1) { failure = 'You’re already on the first page.'; break; }
        setTarget({ page, offset: 0 }, `Page ${page}.`, { stopAfterPage: page });
        break;
      }
      case 'gotoParagraph': {
        const page = c.page || target?.page || readCurrentBookPage() || here().page;
        if (page < 1 || page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        const text = String(pages[page - 1] || '');
        const ranges = getParagraphRanges(text);
        let range = null;
        if (c.query) {
          const offset = text.toLowerCase().indexOf(c.query.toLowerCase());
          if (offset >= 0) range = ranges.find(item => item.start <= offset && offset < item.end) || null;
        } else if (c.ordinal) {
          const token = c.ordinal.toLowerCase().replace(/^(\d+)(?:st|nd|rd|th)$/, '$1');
          const ordinalWords = {
            first: 1, one: 1, second: 2, two: 2, third: 3, three: 3,
            fourth: 4, four: 4, fifth: 5, five: 5, sixth: 6, six: 6,
            seventh: 7, seven: 7, eighth: 8, eight: 8, ninth: 9, nine: 9,
            tenth: 10, ten: 10
          };
          const ordinal = token === 'last'
            ? ranges.length
            : Number(token) || ordinalWords[token] || 0;
          range = ordinal > 0 ? ranges[ordinal - 1] || null : null;
        } else {
          const current = target || here();
          const offset = current.page === page ? current.offset : 0;
          range = ranges.find(item => item.start <= offset && offset < item.end)
            || ranges.find(item => item.start >= offset)
            || null;
        }
        if (!range) { failure = `I couldn’t find that paragraph on page ${page}.`; break; }
        setTarget({ page, offset: range.start }, `Reading a paragraph on page ${page}.`, {
          stopAt: { page, offset: range.end }
        });
        break;
      }
      case 'relativeParagraph': {
        const page = c.page || target?.page || here().page;
        if (page < 1 || page > pages.length) { failure = `This book has ${pages.length} pages.`; break; }
        const ranges = getParagraphRanges(String(pages[page - 1] || ''));
        const position = target || r.stoppedAt || r.pos || { page, offset: 0 };
        const currentIndex = position.page === page
          ? ranges.findIndex(range => range.start <= position.offset && position.offset < range.end)
          : -1;
        const hasReaderPosition = Boolean(r.current || r.heardChunk || r.stoppedAt || (r.paused && r.pos));
        const index = c.direction === 'next'
          ? hasReaderPosition && currentIndex >= 0 ? currentIndex + 1 : 0
          : currentIndex - 1;
        const range = ranges[index];
        if (!range) {
          failure = c.direction === 'next'
            ? `There is no next paragraph on page ${page}.`
            : `There is no earlier paragraph on page ${page}.`;
          break;
        }
        setTarget({ page, offset: range.start }, `${c.direction === 'next' ? 'The next' : 'The previous'} paragraph on page ${page}.`, {
          stopAt: { page, offset: range.end }
        });
        break;
      }
      case 'gotoPassage': {
        const passage = findReadingPassage(c.query, pages);
        if (!passage) { failure = 'I couldn’t find that passage in the loaded book text.'; break; }
        const range = getParagraphRanges(String(pages[passage.page - 1] || ''))
          .find(item => item.start <= passage.offset && passage.offset < item.end);
        setTarget(passage, `I found that passage on page ${passage.page}.`, {
          stopAt: range ? { page: passage.page, offset: range.end } : null
        });
        break;
      }
      case 'gotoKind': {
        const page = kinds.findIndex(k => (c.kind === 'frontmatter' ? k && FRONT_SET.has(k) : k === c.kind));
        if (page < 0) { failure = `I can’t find ${READING_KIND_LABELS[c.kind] || 'that section'} in this book.`; break; }
        let lastPage = page;
        while (lastPage + 1 < kinds.length
          && (c.kind === 'frontmatter' ? FRONT_SET.has(kinds[lastPage + 1]) : kinds[lastPage + 1] === c.kind)) {
          lastPage += 1;
        }
        setTarget({ page: page + 1, offset: 0 }, `Here’s ${READING_KIND_LABELS[c.kind] || 'that section'}.`, {
          stopAfterPage: lastPage + 1,
          continuous: true
        });
        break;
      }
      case 'repeat':
        if (!r.heardChunk) { failure = 'There’s nothing to repeat yet.'; break; }
        setTarget({ page: r.heardChunk.page, offset: r.heardChunk.start }, 'Sure, again.', {
          stopAt: { page: r.heardChunk.page, offset: r.heardChunk.end }
        });
        break;
      case 'start':
        if (navigationOnly && c.currentPage) {
          r.stopAfterPage = target?.page || null;
          targetContinuous = false;
        }
        navigationOnly = false;
        if (!target) {
          if (!c.fromTop && r.paused && r.pos) {
            target = { ...r.pos };
            phrase = `Picking up from page ${r.pos.page}.`;
          } else {
            target = { page: 1, offset: 0 };
            phrase = 'Okay, from the beginning.';
          }
          r.continuous = true;
        }
        play = true;
        break;
      case 'resume':
        navigationOnly = false;
        if (!target) {
          if (r.finished) { failure = 'We already reached the end. Say start from the beginning to read it again.'; break; }
          if (r.pos) {
            target = { ...r.pos };
            phrase = `Picking up from page ${r.pos.page}.`;
          } else {
            target = { page: 1, offset: 0 };
            phrase = 'We haven’t read anything yet, so I’ll start at the beginning.';
          }
          r.continuous = true;
        }
        play = true;
        break;
      default:
        break;
    }
  }

  if (failure) return { reply: failure, play: false };
  if (target) {
    if (targetContinuous !== null) r.continuous = targetContinuous;
    if (explicit) unskipAtPos(r, target, kinds);
    r.pos = target;
    r.stoppedAt = null;
    r.finished = false;
    if (navigationOnly) {
      r.active = false;
      r.paused = true;
      r.pausedAt = performance.now();
      r.cursor = null;
      r.continuous = false;
    } else {
      play = true;
    }
  }
  if (play && !navigationOnly && !target) r.continuous = true;
  if (play && !r.pos) r.pos = { page: 1, offset: 0 };

  const parts = [];
  if (skipLabels.length) {
    parts.push(play ? `Skipping ${joinLabels(skipLabels)}.` : `Got it, I’ll skip ${joinLabels(skipLabels)} when I read.`);
  }
  if (phrase) parts.push(phrase);
  else if (play) parts.push('Continuing.');
  return { reply: parts.join(' '), play, navigate: Boolean(target) };
}

function pauseReadingByCommand(voice, transcript) {
  const r = voice.reader;
  if (r.active || voice.responsePending || voice.speechPending > 0) interruptVoiceConversation(voice);
  r.active = false;
  voice.readingTurn = false;
  if (!r.paused && r.pos) {
    r.paused = true;
    r.pausedAt = performance.now();
  }
  saveReadingState(voice);
  answerVoiceLocally(voice, transcript, 'Okay, holding here. Say continue whenever you want me to go on.');
}

function prepareReadingExplain(voice, scope) {
  const r = voice.reader;
  if (r.active) interruptVoiceConversation(voice);
  r.active = false;
  voice.readingTurn = false;
  const spot = r.stoppedAt || r.pos;
  if (!spot) return;
  const text = String(getVoiceBookPages()[spot.page - 1] || '');
  const passage = scope === 'page' ? text.replace(/\s+/g, ' ').trim().slice(0, 1800) : paragraphAround(text, spot.offset);
  r.explain = { page: spot.page, text: passage, scope };
}

// Returns true when a reading command was handled locally. Explain requests prepare a passage for
// the separate Understanding page and return false so the handoff can be created.
function getReaderPageCount() {
  const state = typeof pdfState !== 'undefined' ? pdfState : null;
  const count = Number(state?.totalPages)
    || Number(state?.doc?.numPages)
    || Number(state?.pageText?.length)
    || (Array.isArray(fullText) ? fullText.length : 0);
  return Number.isInteger(count) && count > 0 ? count : 0;
}

function navigateReaderToPage(voice, transcript, page, r) {
  setVoiceCaption(transcript, 'user');
  const pageCount = getReaderPageCount();
  if (!Number.isInteger(page) || page < 1 || (pageCount && page > pageCount)) {
    answerVoiceLocally(voice, transcript, pageCount
      ? `This book has ${pageCount} pages.`
      : 'That page number is not available in the reader.');
    return true;
  }

  if (r.active) interruptVoiceConversation(voice);
  r.active = false;
  voice.readingTurn = false;
  const moved = window.scrollBookReaderToPosition?.(page, 0, { persistProgress: false });
  if (moved === false || typeof window.scrollBookReaderToPosition !== 'function') {
    r.paused = Boolean(r.pos);
    if (r.paused) r.pausedAt = performance.now();
    saveReadingState(voice);
    answerVoiceLocally(voice, transcript, 'I couldn’t move the reader to that page.');
    return true;
  }

  r.pos = { page, offset: 0 };
  r.lastApprovedPage = page;
  r.stoppedAt = null;
  r.stopAt = null;
  r.stopAfterPage = null;
  r.continuous = false;
  r.finished = false;
  r.paused = true;
  r.pausedAt = performance.now();
  r.cursor = null;
  r.current = null;
  r.explain = null;
  r.awaitingPagePermission = null;
  r.pendingPageChunk = null;
  saveReadingState(voice);
  answerVoiceLocally(voice, transcript, `Page ${page}.`);
  return true;
}

function handleReadingCommand(voice, transcript, wordCount) {
  const isReaderPage = typeof window !== 'undefined'
    && window.location?.pathname.endsWith('/book-reader.html');
  if ((!voice?.bookDiscussion && !isReaderPage) || wordCount > 18) return false;
  const r = ensureVoiceReader(voice);
  let cmds = parseReadingCommands(transcript, r, []);
  if (cmds?.[0]?.type === 'reportCurrentPage') {
    setVoiceCaption(transcript, 'user');
    const page = Number(readCurrentBookPage()) || r.pos?.page || r.lastApprovedPage || 0;
    answerVoiceLocally(
      voice,
      transcript,
      page > 0 ? `You’re on page ${page}.` : 'I can’t tell which page the reader is showing yet.'
    );
    return true;
  }
  if (cmds?.[0]?.type === 'invalidPage') {
    setVoiceCaption(transcript, 'user');
    answerVoiceLocally(voice, transcript, 'I couldn’t make out the page number. Please say “go to page 2.”');
    return true;
  }
  if (cmds?.[0]?.type === 'ambiguousScroll') {
    setVoiceCaption(transcript, 'user');
    answerVoiceLocally(
      voice,
      transcript,
      'Do you mean a page number, or a distance to scroll? Please say “go to page 3” or “scroll down 2 pages.”'
    );
    return true;
  }
  if (cmds?.length === 1 && cmds[0].type === 'navigatePage') {
    return navigateReaderToPage(voice, transcript, cmds[0].page, r);
  }
  if (!cmds && READING_QUESTION_START.test(normalizeReadingCommand(transcript))) return false;
  let pages = getVoiceBookPages();
  if (!pages.length) {
    if (!cmds || cmds[0].type === 'explain') return false;
    answerVoiceLocally(voice, transcript, 'The book text hasn’t loaded yet. Try again in a moment.');
    return true;
  }
  if (!cmds) cmds = parseReadingCommands(transcript, r, getVoiceStructure(pages).entries);
  if (!cmds) return false;
  setVoiceCaption(transcript, 'user');

  if (cmds[0].type === 'explain') {
    prepareReadingExplain(voice, cmds[0].scope);
    return false;
  }
  const commandKey = JSON.stringify(cmds);
  const commandAt = performance.now();
  if (commandKey === r.lastReadingCommandKey
    && commandAt - r.lastReadingCommandAt < 4000) return true;
  if (cmds[0].type === 'pause') {
    r.awaitingPagePermission = null;
    r.pendingPageChunk = null;
    pauseReadingByCommand(voice, transcript);
    return true;
  }
  if (r.awaitingPagePermission) {
    r.awaitingPagePermission = null;
    r.pendingPageChunk = null;
  }
  if (r.active) interruptVoiceConversation(voice);
  r.active = false;
  voice.readingTurn = false;

  const outcome = executeReadingCommands(voice, cmds);
  if (outcome.navigate || outcome.play) {
    r.lastReadingCommandKey = commandKey;
    r.lastReadingCommandAt = commandAt;
  }
  if (outcome.navigate) {
    const moved = window.scrollBookReaderToPosition?.(r.pos.page, r.pos.offset, { persistProgress: false });
    if (moved === false || typeof window.scrollBookReaderToPosition !== 'function') {
      outcome.play = false;
      outcome.reply = 'I couldn’t move the reader to that spot, so I haven’t started reading.';
      r.paused = true;
      r.active = false;
    } else {
      r.lastApprovedPage = r.pos.page;
      if (outcome.play) {
        r.active = true;
        r.paused = false;
        r.session = true;
        r.explain = null;
        r.current = null;
        r.cursor = { ...r.pos };
      }
    }
  }
  saveReadingState(voice);
  voice.contentSpeechStarted = true;
  voice.contentSpeechStartedAt = performance.now();
  answerVoiceLocally(voice, transcript, outcome.reply, { speak: !outcome.play });
  if (outcome.play) {
    voice.outputError = false;
    voice.userSpeaking = false;
    voice.responsePending = false;
    voice.queuedCharacters = 0;
    voice.spokenCharacters = 0;
    voice.speechPending = 0;
    advanceReading(voice);
  }
  return true;
}

function resumeVoiceBookReading() {
  const voice = typeof voiceConversation !== 'undefined' ? voiceConversation : null;
  if (!voice?.bookDiscussion) return false;
  const r = ensureVoiceReader(voice);
  if (r.active || r.finished || !(r.stoppedAt || r.pos)) return false;
  if (r.awaitingPagePermission && r.pendingPageChunk) {
    const page = r.awaitingPagePermission;
    const chunk = r.pendingPageChunk;
    const moved = window.scrollBookReaderToPosition?.(page, chunk.start, { persistProgress: false });
    if (moved === false || typeof window.scrollBookReaderToPosition !== 'function') return false;
    r.pos = { page, offset: chunk.start };
    r.cursor = { ...r.pos };
    r.lastApprovedPage = page;
    r.awaitingPagePermission = null;
    r.pendingPageChunk = null;
  } else {
    r.pos = { ...(r.stoppedAt || r.pos) };
  }
  r.stoppedAt = null;
  r.active = true;
  r.paused = false;
  r.pausedAt = 0;
  r.session = true;
  r.finished = false;
  r.cursor = null;
  r.current = null;
  voice.readingTurn = false;
  voice.outputError = false;
  saveReadingState(voice);
  advanceReading(voice);
  return true;
}

function repeatVoiceBookSection() {
  const voice = typeof voiceConversation !== 'undefined' ? voiceConversation : null;
  if (!voice?.bookDiscussion) return false;
  const r = ensureVoiceReader(voice);
  if (r.active || !r.heardChunk) return false;
  const result = executeReadingCommands(voice, [{ type: 'repeat' }]);
  if (!result.play || !r.pos) return false;
  r.active = true;
  r.paused = false;
  r.pausedAt = 0;
  r.session = true;
  r.finished = false;
  r.cursor = null;
  r.current = null;
  voice.readingTurn = false;
  voice.outputError = false;
  saveReadingState(voice);
  advanceReading(voice);
  return true;
}

// Extra system-prompt block: skip memory, stop position and (once) the passage to explain.
function buildReadingPromptBlock(voice) {
  const r = voice?.reader;
  if (!r) return '';
  const lines = [];
  lines.push(`Sections the reader asked you to skip when reading aloud: ${describeSkips(r)}.`);
  if (r.stoppedAt) lines.push(`When reading aloud, you last stopped at page ${r.stoppedAt.page}.`);
  if (r.awaitingPagePermission) {
    lines.push(`You have asked permission to continue to page ${r.awaitingPagePermission}. Do not move or continue reading until the reader agrees.`);
  }
  if (r.explain) {
    lines.push(`The reader wants the passage they just heard explained (page ${r.explain.page}): "${r.explain.text}". Explain it in plain words in two to four sentences, using only this text. Do not read it back.`);
    r.explain = null; // consumed: the next prompt must not repeat it
  }
  lines.push('Commands to read, skip or continue are handled by the app before they reach you. If one reaches you anyway, answer briefly in your own words and do not read long passages.');
  return lines.join('\n');
}