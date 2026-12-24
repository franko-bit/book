(() => {
  const READER_RULES = globalThis.BookAiRules.openBookAssistant;
  const COMMAND_PATTERNS = READER_RULES.commandPatterns;
  const HANDOFF_PREFIX = 'book-understanding-handoff:';
  const COMMAND_CHANNEL_PREFIX = 'book-understanding-command:';
  const HISTORY_PREFIX = 'book-understanding-history:';
  const SETTINGS_KEY = 'book-understanding-settings';
  const MAX_CONTEXT_CHARS = 12000;
  const MAX_BOOK_CHARS = 24000;
  const MAX_HISTORY_MESSAGES = 12;
  const MAX_HISTORY_CHARS = 16000;
  const MAX_STORED_MESSAGES = 40;
  const READER_COMMAND_TIMEOUT_MS = 30000;
  const READER_CONTEXT_TIMEOUT_MS = 12000;
  const STREAM_IDLE_TIMEOUT_MS = 30000;
  const MAX_RETRIES = 2;
  const RETRYABLE_STATUS = new Set([408, 429, 500, 502, 503, 504]);
  const QUICK_ACTIONS = [
    ['Summarize', 'Summarize this passage in a few short points.'],
    ['Explain simply', 'Explain this passage in simple words with one example.'],
    ['Hard words', 'List the difficult words in this passage with short meanings.'],
    ['Quiz me', 'Ask me three questions about this passage, one at a time.']
  ];
  let commandCounter = 0;

  /* ---------- Data helpers ---------- */

  function readHandoff(storage, token) {
    if (!token) return null;
    try {
      const key = `${HANDOFF_PREFIX}${token}`;
      const raw = storage.getItem(key);
      if (!raw) return null;
      storage.removeItem(key);
      const handoff = JSON.parse(raw);
      if (!handoff || handoff.version !== 1) return null;
      return {
        title: String(handoff.title || '').slice(0, 300),
        page: Number.isInteger(Number(handoff.page)) && Number(handoff.page) > 0
          ? Number(handoff.page)
          : null,
        prompt: String(handoff.prompt || '').slice(0, 4000),
        passage: String(handoff.passage || '').slice(0, MAX_CONTEXT_CHARS),
        source: String(handoff.source || 'reader')
      };
    } catch (error) {
      console.error('The Reader handoff could not be read:', error);
      return null;
    }
  }

  function readStored(key, fallback) {
    try {
      const raw = window.localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }

  function writeStored(key, value) {
    try {
      window.localStorage.setItem(key, JSON.stringify(value));
    } catch (error) {
      console.warn('Could not save locally:', error);
    }
  }

  function loadHistory(title) {
    const stored = readStored(`${HISTORY_PREFIX}${title || 'general'}`, []);
    if (!Array.isArray(stored)) return [];
    return stored.filter(message => message
      && ['user', 'assistant'].includes(message.role)
      && typeof message.content === 'string');
  }

  function saveHistory(title, history) {
    writeStored(`${HISTORY_PREFIX}${title || 'general'}`, history.slice(-MAX_STORED_MESSAGES));
  }

  function trimHistory(history) {
    const recent = history.slice(-MAX_HISTORY_MESSAGES);
    let total = recent.reduce((sum, message) => sum + message.content.length, 0);
    while (recent.length > 2 && total > MAX_HISTORY_CHARS) {
      total -= recent.shift().content.length;
    }
    return recent;
  }

  function formatRule(template, values) {
    return template.replace(/\{(\w+)\}/g, (_match, key) => String(values[key] ?? ''));
  }

  function buildMessages(question, history, passage, includeContext, readerContext = null) {
    const contextParts = [];
    if (readerContext?.text) {
      contextParts.push(formatRule(READER_RULES.understanding.bookEvidence, {
        title: readerContext.title || 'the selected book',
        text: String(readerContext.text).slice(0, MAX_BOOK_CHARS)
      }));
    }
    if (includeContext && passage) {
      contextParts.push(formatRule(READER_RULES.understanding.passageEvidence, { text: passage }));
    }
    const contextInstruction = contextParts.length
      ? contextParts.join('\n\n')
      : READER_RULES.understanding.generalAnswer;
    return [
      {
        role: 'system',
        content: `${READER_RULES.understanding.systemPrompt} ${contextInstruction}`
      },
      ...trimHistory(history),
      { role: 'user', content: question }
    ];
  }

  /* ---------- Command parsing ---------- */

  function parseReaderNavigationCommand(text) {
    const input = String(text || '').trim();
    if (COMMAND_PATTERNS.stopReading.test(input)) {
      return { type: 'yourbook:stop-book-reading' };
    }
    const paragraph = input.match(COMMAND_PATTERNS.readParagraph);
    if (paragraph) {
      const direction = paragraph[1].toLowerCase();
      return {
        type: 'yourbook:read-book-paragraph',
        direction: direction === 'last' ? 'previous' : direction,
        ...(paragraph[2] ? { pageNumber: Number(paragraph[2]) } : {})
      };
    }
    if (COMMAND_PATTERNS.repeatCurrentSegment.test(input)) {
      return { type: 'yourbook:repeat-book-section' };
    }
    if (COMMAND_PATTERNS.continueReading.test(input)) {
      return { type: 'yourbook:resume-book-reading' };
    }
    if (COMMAND_PATTERNS.readWholeBook.test(input) || COMMAND_PATTERNS.startReading.test(input)) {
      return { type: 'yourbook:start-book-reading' };
    }
    if (COMMAND_PATTERNS.readCurrentPage.test(input) || COMMAND_PATTERNS.readFromHere.test(input)) {
      return { type: 'yourbook:read-current-book-page' };
    }
    if (/\bscroll\b.*\b\d+\.\d+\b/i.test(input)) {
      return { type: 'yourbook:ambiguous-reading-command' };
    }
    const relativeScroll = input.match(/\bscroll\s+(up|down)(?:\s+by)?\s+(.+?)\s+pages?\b/i);
    if (relativeScroll) {
      const countText = relativeScroll[2].trim();
      const pageCount = /^\d+$/.test(countText)
        ? Number(countText)
        : READER_RULES.parsePageNumber(countText);
      if (!Number.isSafeInteger(pageCount) || pageCount < 1) {
        return { type: 'yourbook:ambiguous-reading-command' };
      }
      return {
        type: 'yourbook:navigate-relative-book-page',
        direction: relativeScroll[1].toLowerCase() === 'down' ? 'next' : 'previous',
        pageCount,
        read: COMMAND_PATTERNS.readIntent.test(input)
      };
    }
    const relativePage = input.match(/\b(next|previous|prior)\s+page\b/i);
    if (relativePage && COMMAND_PATTERNS.readRelativePage.test(input)) {
      return {
        type: COMMAND_PATTERNS.readIntent.test(input)
          ? 'yourbook:read-relative-book-page'
          : 'yourbook:navigate-relative-book-page',
        direction: relativePage[1].toLowerCase() === 'next' ? 'next' : 'previous',
        pageCount: 1
      };
    }
    if (/^(?:next|previous|prior) page\b/i.test(input)) {
      return {
        type: 'yourbook:navigate-relative-book-page',
        direction: /^next\b/i.test(input) ? 'next' : 'previous',
        pageCount: 1
      };
    }
    if (/\bscroll\b.*\b\d+\b/i.test(input) && !/\b(?:up|down)\b/i.test(input)) {
      return { type: 'yourbook:ambiguous-reading-command' };
    }
    const wantsNavigation = COMMAND_PATTERNS.navigationIntent.test(input);
    const wantsReading = COMMAND_PATTERNS.readIntent.test(input);
    if (!wantsNavigation && !wantsReading) return null;
    const pageNumber = READER_RULES.parsePageReferenceNumber(input);
    if (pageNumber == null) {
      if (wantsReading && COMMAND_PATTERNS.readCurrentPage.test(input)) {
        return { type: 'yourbook:read-current-book-page' };
      }
      return /\bpages?\b/i.test(input)
        ? { type: 'yourbook:invalid-page-command' }
        : null;
    }
    return {
      type: wantsReading ? 'yourbook:read-book-page' : 'yourbook:navigate-book-page',
      pageNumber
    };
  }

  function parseReaderBookQuestion(text) {
    const input = String(text || '').trim();
    const pageNumber = READER_RULES.parsePageReferenceNumber(input);
    if (pageNumber != null && COMMAND_PATTERNS.pageQuestionIntent.test(input)) {
      return { scope: 'page', pageNumber, navigate: true, prompt: input };
    }
    if (COMMAND_PATTERNS.bookOverviewIntent.test(input)) {
      return { scope: 'overview', prompt: input };
    }
    return null;
  }

  /* ---------- Reader communication ---------- */

  function createReaderCommandChannel(token) {
    if (!token || typeof window.BroadcastChannel !== 'function') return null;
    try {
      return new window.BroadcastChannel(`${COMMAND_CHANNEL_PREFIX}${token}`);
    } catch (error) {
      console.error('Could not connect to the open Reader:', error);
      return null;
    }
  }

  function createRequestId() {
    commandCounter += 1;
    return typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${commandCounter}-${Math.random().toString(36).slice(2)}`;
  }

  function sendReaderNavigationCommand(command, channel) {
    const allowed = new Set([
      'yourbook:read-book-page',
      'yourbook:navigate-book-page',
      'yourbook:read-current-book-page',
      'yourbook:read-relative-book-page',
      'yourbook:navigate-relative-book-page',
      'yourbook:read-book-paragraph',
      'yourbook:start-book-reading',
      'yourbook:resume-book-reading',
      'yourbook:repeat-book-section',
      'yourbook:stop-book-reading'
    ]);
    if (!command || !allowed.has(command.type)) return false;
    if (['yourbook:read-book-page', 'yourbook:navigate-book-page'].includes(command.type)
      && (!Number.isSafeInteger(command.pageNumber) || command.pageNumber < 1)) return false;
    if (command.type === 'yourbook:read-relative-book-page'
      && !['next', 'previous'].includes(command.direction)) return false;
    if (command.type === 'yourbook:navigate-relative-book-page'
      && (!['next', 'previous'].includes(command.direction)
        || !Number.isSafeInteger(command.pageCount)
        || command.pageCount < 1)) return false;
    if (channel) {
      try {
        channel.postMessage(command);
        return true;
      } catch (error) {
        console.error('Could not send the page command to the Reader:', error);
      }
    }
    try {
      if (window.opener && typeof window.opener.postMessage === 'function') {
        window.opener.postMessage(command, window.location.origin);
        return true;
      }
    } catch (error) {
      console.error('Could not reach the open Reader:', error);
    }
    return false;
  }

  function awaitReply(channel, { type, requestId, timeoutMs, timeoutMessage, send, signal }) {
    return new Promise((resolve, reject) => {
      let previous;
      const usesListener = typeof channel.addEventListener === 'function';
      const onMessage = event => {
        const reply = event.data;
        if (reply?.type !== type || reply.requestId !== requestId) return;
        finish(resolve, reply);
      };
      const onAbort = () => finish(reject, new DOMException('Cancelled', 'AbortError'));
      const finish = (settle, value) => {
        clearTimeout(timeout);
        signal?.removeEventListener('abort', onAbort);
        if (usesListener) channel.removeEventListener?.('message', onMessage);
        else channel.onmessage = previous;
        settle(value);
      };
      const timeout = setTimeout(() => finish(reject, new Error(timeoutMessage)), timeoutMs);
      if (usesListener) {
        channel.addEventListener('message', onMessage);
      } else {
        previous = channel.onmessage;
        channel.onmessage = event => {
          previous?.(event);
          onMessage(event);
        };
      }
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
      try {
        send();
      } catch (error) {
        finish(reject, error);
      }
    });
  }

  async function executeReaderCommand(command, channel) {
    if (!channel || typeof channel.postMessage !== 'function'
      || typeof channel.addEventListener !== 'function') {
      throw new Error('Could not reach the open Reader.');
    }
    const requestId = createRequestId();
    const result = await awaitReply(channel, {
      type: 'yourbook:reader-command-result',
      requestId,
      timeoutMs: READER_COMMAND_TIMEOUT_MS,
      timeoutMessage: 'The Reader did not confirm that action in time.',
      send: () => {
        if (!sendReaderNavigationCommand({ ...command, requestId }, channel)) {
          throw new Error('Could not send the command to the open Reader.');
        }
      }
    });
    if (!result.success) {
      throw new Error(result.message || 'The Reader could not execute that command.');
    }
    return result;
  }

  async function requestReaderContext(channel, request, signal) {
    if (!channel) throw new Error('The open Reader connection is unavailable.');
    const requestId = createRequestId();
    const response = await awaitReply(channel, {
      type: 'yourbook:book-context',
      requestId,
      signal,
      timeoutMs: READER_CONTEXT_TIMEOUT_MS,
      timeoutMessage: 'The open Reader did not return book text in time.',
      send: () => channel.postMessage({ type: 'yourbook:get-book-context', requestId, ...request })
    });
    if (response.error) throw new Error(response.error);
    return response;
  }

  /* ---------- AI requests ---------- */

  function wait(ms, signal) {
    return new Promise((resolve, reject) => {
      const onAbort = () => {
        clearTimeout(timer);
        reject(new DOMException('Cancelled', 'AbortError'));
      };
      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      if (signal?.aborted) return onAbort();
      signal?.addEventListener('abort', onAbort, { once: true });
    });
  }

  async function fetchChat(body, signal, onRetry) {
    for (let attempt = 0; ; attempt += 1) {
      const controller = new AbortController();
      const abort = () => controller.abort();
      if (signal?.aborted) abort();
      signal?.addEventListener('abort', abort, { once: true });
      const timeout = setTimeout(abort, STREAM_IDLE_TIMEOUT_MS);
      try {
        const response = await fetch('/api/chat', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal
        });
        if (!RETRYABLE_STATUS.has(response.status) || attempt >= MAX_RETRIES) return response;
      } catch (error) {
        if (signal?.aborted) throw error;
        if (attempt >= MAX_RETRIES) {
          throw new Error('Could not reach the AI service. Check your connection.');
        }
      } finally {
        // The signal stays linked so Stop also cancels the response stream.
        clearTimeout(timeout);
      }
      onRetry?.(attempt + 1);
      await wait(800 * 2 ** attempt, signal);
    }
  }

  async function readChatStream(response, onUpdate, { idleTimeoutMs = STREAM_IDLE_TIMEOUT_MS } = {}) {
    if (!response.ok) {
      let detail = `AI service returned HTTP ${response.status}`;
      try {
        const errorBody = await response.json();
        detail = errorBody.error?.message || errorBody.error || detail;
      } catch {
        // The server may return a non-JSON error body.
      }
      throw new Error(String(detail));
    }
    if (!response.body) throw new Error('Streaming responses are unavailable in this browser.');

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const isJson = response.headers?.get('content-type')?.includes('application/json');
    let buffer = '';
    let answer = '';
    const consumePayload = data => {
      let payload;
      try {
        payload = JSON.parse(data);
      } catch {
        throw new Error('The AI service returned an invalid response.');
      }
      if (payload.error) throw new Error(payload.error.message || payload.error);
      const delta = payload.choices?.[0]?.delta?.content
        ?? payload.choices?.[0]?.message?.content
        ?? payload.content
        ?? '';
      if (typeof delta === 'string' && delta) {
        answer += delta;
        onUpdate(answer);
      }
    };
    const consumeEvent = event => {
      const data = event.split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).trim())
        .join('\n');
      if (data && data !== '[DONE]') consumePayload(data);
    };
    const readWithTimeout = () => {
      let timer;
      return Promise.race([
        reader.read(),
        new Promise((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('The AI service stopped responding.')), idleTimeoutMs);
        })
      ]).finally(() => clearTimeout(timer));
    };

    try {
      while (true) {
        const { value, done } = await readWithTimeout();
        buffer += decoder.decode(value || new Uint8Array(), { stream: !done });
        if (!isJson) {
          const events = buffer.split(/\r?\n\r?\n/);
          buffer = events.pop() || '';
          events.forEach(consumeEvent);
        }
        if (done) break;
      }
      if (buffer.trim()) (isJson ? consumePayload : consumeEvent)(buffer);
    } catch (error) {
      reader.cancel().catch(() => {});
      throw error;
    }
    if (!answer.trim()) throw new Error('The AI service returned an empty answer.');
    return answer.trim();
  }

  /* ---------- Rendering ---------- */

  function appendInline(parent, text) {
    text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).forEach(part => {
      if (!part) return;
      const tag = part.startsWith('**') && part.endsWith('**') && part.length > 4
        ? 'strong'
        : part.startsWith('`') && part.endsWith('`') && part.length > 2 ? 'code' : null;
      if (!tag) return parent.append(part);
      const element = document.createElement(tag);
      element.textContent = tag === 'strong' ? part.slice(2, -2) : part.slice(1, -1);
      parent.append(element);
    });
  }

  // Builds DOM nodes only (no innerHTML), so model output cannot inject markup.
  function renderMarkdown(container, text) {
    container.textContent = '';
    let list = null;
    text.split('\n').forEach(line => {
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      const numbered = line.match(/^\s*(\d+)[.)]\s+(.*)$/);
      if (bullet || numbered) {
        const tag = bullet ? 'UL' : 'OL';
        if (list?.tagName !== tag) {
          list = document.createElement(tag);
          if (numbered) list.start = Number(numbered[1]);
          container.append(list);
        }
        const item = document.createElement('li');
        appendInline(item, bullet ? bullet[1] : numbered[2]);
        list.append(item);
        return;
      }
      if (!line.trim()) return;
      list = null;
      const heading = line.match(/^#{1,6}\s+(.*)$/);
      const block = document.createElement(heading ? 'h4' : 'p');
      appendInline(block, heading ? heading[1] : line);
      container.append(block);
    });
  }

  function injectStyles() {
    const style = document.createElement('style');
    style.textContent = `
      .bu-bar{display:flex;flex-wrap:wrap;gap:8px;margin:8px 0}
      .bu-btn{font:inherit;font-size:.85em;padding:6px 10px;background:transparent;color:inherit;
        border:1px solid currentColor;border-radius:0;cursor:pointer;box-shadow:2px 2px 0 currentColor}
      .bu-btn:active{transform:translate(2px,2px);box-shadow:none}
      .bu-btn[aria-pressed="true"]{text-decoration:underline;font-weight:700}
      .message p,.message ul,.message ol,.message h4{margin:0 0 .5em}
    `;
    document.head.append(style);
  }

  function makeButton(label, onClick) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'bu-btn';
    button.textContent = label;
    button.addEventListener('click', onClick);
    return button;
  }

  /* ---------- App ---------- */

  function initialize() {
    if (typeof document === 'undefined') return;
    const byId = id => document.getElementById(id);
    const handoffToken = new URLSearchParams(window.location.search).get('handoff');
    let storage = null;
    try {
      storage = window.localStorage;
    } catch {
      // Storage can be blocked by browser privacy settings.
    }
    const handoff = storage ? readHandoff(storage, handoffToken) : null;
    const channel = createReaderCommandChannel(handoffToken);
    const contextCard = byId('bookContext');
    const contextText = byId('contextText');
    const includeContext = byId('includeContext');
    const question = byId('question');
    const title = byId('contextTitle');
    const location = byId('contextLocation');
    const status = byId('status');
    const form = byId('questionForm');
    const sendButton = byId('sendQuestion');
    const voiceButton = byId('voiceQuestion');
    const messagesElement = byId('messages');
    const settings = { speak: false, autoSend: false, ...readStored(SETTINGS_KEY, {}) };
    let bookKey = String(handoff?.title || '').trim().toLowerCase();
    let history = loadHistory(bookKey);
    let activeController = null;
    let recognition = null;

    const setStatus = (text, state = '') => {
      status.textContent = text;
      status.dataset.state = state;
    };

    const stopSpeaking = () => window.speechSynthesis?.cancel();

    const speak = text => {
      if (!window.speechSynthesis || typeof window.SpeechSynthesisUtterance !== 'function') {
        setStatus('Read-aloud is not supported by this browser.', 'error');
        return;
      }
      stopSpeaking();
      // Short chunks avoid browsers cutting off long utterances.
      const chunks = text.replace(/[*`#]/g, '').match(/[^.!?\n]+[.!?]*/g) || [];
      chunks.filter(chunk => chunk.trim()).forEach(chunk => {
        window.speechSynthesis.speak(new window.SpeechSynthesisUtterance(chunk.trim()));
      });
    };

    const scrollToLatest = () => {
      messagesElement.lastElementChild?.scrollIntoView?.({ block: 'nearest' });
    };

    const appendMessage = (role, text) => {
      const item = document.createElement('article');
      item.className = `message ${role}`;
      const body = document.createElement('div');
      body.className = 'message-body';
      if (role === 'assistant') renderMarkdown(body, text);
      else body.textContent = text;
      item.append(body);
      messagesElement.append(item);
      scrollToLatest();
      return { item, body };
    };

    const addAnswerActions = (item, answer, prompt) => {
      const bar = document.createElement('div');
      bar.className = 'bu-bar';
      bar.append(
        makeButton('Copy', async () => {
          try {
            await navigator.clipboard.writeText(answer);
            setStatus('Answer copied.');
          } catch {
            setStatus('Could not copy the answer.', 'error');
          }
        }),
        makeButton('Listen', () => speak(answer)),
        makeButton('Retry', () => {
          if (activeController) return;
          const last = history[history.length - 1];
          if (last?.role === 'assistant' && last.content === answer) history.splice(-2);
          ask(prompt);
        })
      );
      item.append(bar);
    };

    const setBusy = busy => {
      sendButton.disabled = busy;
      stopButton.hidden = !busy;
    };

    const runReaderCommand = async (prompt, command) => {
      appendMessage('user', prompt);
      setStatus('Waiting for the Reader to execute the command…');
      try {
        const result = await executeReaderCommand(command, channel);
        appendMessage('assistant', result.message || 'The Reader completed the command.');
        setStatus('Reader action confirmed.');
      } catch (error) {
        appendMessage('assistant', error.message);
        setStatus('The Reader could not confirm the action.', 'error');
      }
    };

    const fetchBookContext = async (readerQuestion, signal) => {
      setStatus('Getting text from the open book…');
      const recent = history
        .filter(message => message.role === 'user')
        .slice(-3)
        .map(message => message.content);
      let context = await requestReaderContext(channel, {
        ...readerQuestion,
        prompt: [...recent, readerQuestion.prompt].filter(Boolean).join('\n')
      }, signal);
      const currentKey = String(context.title || '').trim().toLowerCase();
      if (currentKey && bookKey && currentKey !== bookKey) {
        history = loadHistory(currentKey);
        if (recent.length) context = await requestReaderContext(channel, readerQuestion, signal);
      }
      if (currentKey) bookKey = currentKey;
      if (!String(context.text || '').trim()) {
        throw new Error('No readable text is available for that book request.');
      }
      return context;
    };

    async function ask(rawPrompt) {
      const prompt = String(rawPrompt || '').trim();
      if (!prompt) return;
      stopSpeaking();
      const readerQuestion = parseReaderBookQuestion(prompt);
      const command = readerQuestion ? null : parseReaderNavigationCommand(prompt);

      // "Stop reading" must work even while an answer is streaming.
      if (activeController) {
        if (command?.type === 'yourbook:stop-book-reading') {
          question.value = '';
          await runReaderCommand(prompt, command);
        }
        return;
      }
      question.value = '';

      const clarifications = {
        'yourbook:invalid-page-command': 'I couldn’t make out the page number. Please say “go to page 2.”',
        'yourbook:ambiguous-reading-command': 'Do you mean go to a page number, or scroll down by a specific number of full pages?'
      };
      if (command && clarifications[command.type]) {
        appendMessage('user', prompt);
        appendMessage('assistant', clarifications[command.type]);
        setStatus('Please clarify the reading position.', 'error');
        return;
      }

      activeController = new AbortController();
      const { signal } = activeController;
      setBusy(true);
      if (command) {
        await runReaderCommand(prompt, command);
        activeController = null;
        setBusy(false);
        question.focus();
        return;
      }

      appendMessage('user', prompt);
      const { item, body } = appendMessage('assistant', 'Thinking…');
      const passage = handoff?.passage || '';
      const useContext = Boolean(passage && includeContext.checked);
      let partial = '';
      let frame = null;
      const paint = () => {
        frame = null;
        renderMarkdown(body, partial);
        scrollToLatest();
      };
      try {
        const readerContext = readerQuestion ? await fetchBookContext(readerQuestion, signal) : null;
        setStatus('Writing…');
        const response = await fetchChat({
          messages: buildMessages(prompt, history, passage, useContext, readerContext),
          temperature: 0.5,
          max_tokens: 700
        }, signal, attempt => setStatus(`Service busy. Retrying (${attempt}/${MAX_RETRIES})…`));
        const answer = await readChatStream(response, text => {
          partial = text;
          if (frame === null) frame = window.requestAnimationFrame(paint);
        });
        if (frame !== null) window.cancelAnimationFrame(frame);
        partial = answer;
        paint();
        history.push({ role: 'user', content: prompt }, { role: 'assistant', content: answer });
        saveHistory(bookKey, history);
        addAnswerActions(item, answer, prompt);
        setStatus(readerContext
          ? `Answered using text from ${readerContext.title || 'the open book'}.`
          : useContext
            ? 'Answered using the passage you included.'
            : 'Answered without book text.');
        if (settings.speak) speak(answer);
      } catch (error) {
        if (frame !== null) window.cancelAnimationFrame(frame);
        if (signal.aborted && partial) {
          renderMarkdown(body, partial);
          history.push({ role: 'user', content: prompt }, { role: 'assistant', content: partial });
          saveHistory(bookKey, history);
          addAnswerActions(item, partial, prompt);
          setStatus('Stopped.');
        } else {
          item.remove();
          question.value = prompt;
          setStatus(signal.aborted ? 'Stopped.' : `Could not get an answer: ${error.message}`,
            signal.aborted ? '' : 'error');
        }
      } finally {
        activeController = null;
        setBusy(false);
        question.focus();
      }
    }

    /* Toolbar */
    injectStyles();
    const toolbar = document.createElement('div');
    toolbar.className = 'bu-bar';
    const stopButton = makeButton('Stop', () => activeController?.abort());
    stopButton.hidden = true;
    const makeToggle = (label, key) => {
      const button = makeButton(label, () => {
        settings[key] = !settings[key];
        button.setAttribute('aria-pressed', String(settings[key]));
        writeStored(SETTINGS_KEY, settings);
        if (key === 'speak' && !settings.speak) stopSpeaking();
      });
      button.setAttribute('aria-pressed', String(Boolean(settings[key])));
      return button;
    };
    toolbar.append(
      stopButton,
      makeToggle('Speak answers', 'speak'),
      makeToggle('Auto-send voice', 'autoSend'),
      makeButton('Clear chat', () => {
        activeController?.abort();
        stopSpeaking();
        history = [];
        saveHistory(bookKey, history);
        messagesElement.textContent = '';
        setStatus('Chat cleared.');
      })
    );
    form.before(toolbar);

    if (handoff?.passage) {
      contextCard.hidden = false;
      title.textContent = handoff.title || 'Passage from the Reader';
      location.textContent = handoff.page ? `Page ${handoff.page}` : '';
      contextText.textContent = handoff.passage;
      includeContext.checked = true;
      includeContext.disabled = false;
      const quickBar = document.createElement('div');
      quickBar.className = 'bu-bar';
      QUICK_ACTIONS.forEach(([label, prompt]) => {
        quickBar.append(makeButton(label, () => {
          includeContext.checked = true;
          ask(prompt);
        }));
      });
      toolbar.before(quickBar);
    } else {
      contextCard.hidden = true;
    }
    if (handoff?.prompt) question.value = handoff.prompt;

    history.forEach((message, index) => {
      const { item } = appendMessage(message.role, message.content);
      if (message.role === 'assistant') {
        addAnswerActions(item, message.content, history[index - 1]?.content || '');
      }
    });

    /* Input */
    form.addEventListener('submit', event => {
      event.preventDefault();
      ask(question.value);
    });
    question.addEventListener('keydown', event => {
      if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
        event.preventDefault();
        ask(question.value);
      }
    });
    document.addEventListener('keydown', event => {
      if (event.key !== 'Escape') return;
      activeController?.abort();
      stopSpeaking();
    });

    voiceButton?.addEventListener('click', () => {
      const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
      if (!Recognition) {
        setStatus('Voice input is not supported by this browser. You can type your question instead.', 'error');
        return;
      }
      if (recognition) {
        recognition.stop();
        return;
      }
      stopSpeaking();
      let transcript = '';
      let failed = false;
      recognition = new Recognition();
      recognition.lang = 'en-US';
      recognition.interimResults = true;
      recognition.maxAlternatives = 1;
      recognition.onresult = event => {
        transcript = Array.from(event.results, result => result[0].transcript).join('').trim();
        question.value = transcript;
      };
      recognition.onerror = event => {
        failed = true;
        setStatus(`Voice input failed: ${event.error || 'unknown error'}.`, 'error');
      };
      recognition.onend = () => {
        recognition = null;
        voiceButton.setAttribute('aria-pressed', 'false');
        if (failed) return;
        if (!transcript) return setStatus('I did not hear anything.');
        if (settings.autoSend) return ask(transcript);
        question.focus();
        setStatus('Review your question, then choose Ask to send it.');
      };
      try {
        recognition.start();
        voiceButton.setAttribute('aria-pressed', 'true');
        setStatus('Listening for your question…');
      } catch (error) {
        recognition = null;
        setStatus(`Voice input failed: ${error.message}.`, 'error');
      }
    });

    window.addEventListener('pagehide', event => {
      activeController?.abort();
      recognition?.abort();
      stopSpeaking();
      if (!event.persisted) channel?.close();
    });
  }

  if (typeof window !== 'undefined') {
    window.BookUnderstanding = Object.freeze({
      buildMessages,
      readHandoff,
      readChatStream,
      parseReaderNavigationCommand,
      parseReaderBookQuestion,
      createReaderCommandChannel,
      sendReaderNavigationCommand,
      executeReaderCommand,
      requestReaderContext
    });
    if (typeof document !== 'undefined' && document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', initialize, { once: true });
    } else if (typeof document !== 'undefined') {
      initialize();
    }
  }
})();