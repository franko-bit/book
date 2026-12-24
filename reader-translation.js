(function (global) {
  const DEFAULT_LANGUAGE_OPTIONS = [
    { name: 'Arabic', code: 'ar' },
    { name: 'Bengali', code: 'bn' },
    { name: 'Chinese (Simplified)', code: 'zh' },
    { name: 'Chinese (Traditional)', code: 'zh' },
    { name: 'Danish', code: 'da' },
    { name: 'Dutch', code: 'nl' },
    { name: 'English', code: 'en' },
    { name: 'English (Nigeria)', code: 'en-NG' },
    { name: 'Finnish', code: 'fi' },
    { name: 'French', code: 'fr' },
    { name: 'German', code: 'de' },
    { name: 'Greek', code: 'el' },
    { name: 'Hausa', code: 'ha' },
    { name: 'Hebrew', code: 'he' },
    { name: 'Hindi', code: 'hi' },
    { name: 'Indonesian', code: 'id' },
    { name: 'Igbo', code: 'ig' },
    { name: 'Italian', code: 'it' },
    { name: 'Japanese', code: 'ja' },
    { name: 'Kinyarwanda', code: 'rw' },
    { name: 'Korean', code: 'ko' },
    { name: 'Malay', code: 'ms' },
    { name: 'Norwegian', code: 'no' },
    { name: 'Persian', code: 'fa' },
    { name: 'Polish', code: 'pl' },
    { name: 'Portuguese', code: 'pt' },
    { name: 'Punjabi', code: 'pa' },
    { name: 'Romanian', code: 'ro' },
    { name: 'Russian', code: 'ru' },
    { name: 'Spanish', code: 'es' },
    { name: 'Swahili', code: 'sw' },
    { name: 'Swedish', code: 'sv' },
    { name: 'Tamil', code: 'ta' },
    { name: 'Telugu', code: 'te' },
    { name: 'Thai', code: 'th' },
    { name: 'Turkish', code: 'tr' },
    { name: 'Ukrainian', code: 'uk' },
    { name: 'Urdu', code: 'ur' },
    { name: 'Vietnamese', code: 'vi' },
    { name: 'Yoruba', code: 'yo' }
  ];
  const LANGUAGE_OPTIONS = global.BookAiRules?.openBookAssistant?.translationLanguages
    || DEFAULT_LANGUAGE_OPTIONS;
  const LANGUAGES = LANGUAGE_OPTIONS.map(language => language.name);
  const LANGUAGE_CODES = new Map(LANGUAGE_OPTIONS.map(language => [language.name, language.code]));
  let lastTranslation = null;
  const translationHistory = [];
  let translateAndDisplayImpl = null;
  let clearTranslationImpl = null;


  function buildTranslationMessages(text, language) {
    return [
      {
        role: 'system',
        content: `Translate the user's selected passage into ${language}. Preserve its meaning, tone, names, and paragraph breaks. Return only the translation.`
      },
      { role: 'user', content: text }
    ];
  }

  async function readTranslationResponse(response) {
    if (!response.ok) {
      let detail = '';
      try {
        const data = await response.json();
        detail = data.error?.message || data.error || data.details || '';
      } catch {
        detail = await response.text().catch(() => '');
      }

      const retryAfter = Number(response.headers?.get('retry-after'));
      const retryMessage = response.status === 429
        ? Number.isFinite(retryAfter) && retryAfter > 0
          ? ` Try again in about ${Math.ceil(retryAfter)} seconds.`
          : ' Please try again shortly.'
        : '';
      throw new Error(`${detail || `Translation service returned HTTP ${response.status}`}${retryMessage}`);
    }

    const contentType = response.headers?.get('content-type') || '';
    let translation = '';
    if (contentType.includes('text/event-stream')) {
      if (!response.body) throw new Error('Streaming is unavailable in this browser.');
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      const consumeFrame = frame => {
        const data = frame.split(/\r?\n/)
          .filter(line => line.startsWith('data:'))
          .map(line => line.slice(5).trim())
          .join('\n');
        if (!data || data === '[DONE]') return;
        const event = JSON.parse(data);
        if (event.error) throw new Error(event.error.message || String(event.error));
        const delta = event.choices?.[0]?.delta?.content;
        if (typeof delta === 'string') translation += delta;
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
    } else {
      const data = await response.json();
      translation = String(data.choices?.[0]?.message?.content || data.text || data.reply || '');
    }

    if (!translation.trim()) throw new Error('The translation service returned an empty result.');
    return translation.trim();
  }

  async function translateText(text, language, fetchImpl = global.fetch) {
    const source = String(text || '').trim();
    if (!source) throw new Error('Select text to translate.');
    if (!LANGUAGES.includes(language)) throw new Error('Choose a supported translation language.');
    if (typeof fetchImpl !== 'function') throw new Error('Translation is unavailable because fetch is not supported.');

    const response = await fetchImpl('/api/groq', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: buildTranslationMessages(source, language),
        max_tokens: Math.min(8000, Math.max(512, Math.ceil(source.length / 2))),
        temperature: 0.1
      })
    });
    return readTranslationResponse(response);
  }

  function initializeInlineTranslation() {
    const picker = global.document.getElementById('translationPicker');
    const languageSelect = global.document.getElementById('translationLanguage');
    if (!picker || !languageSelect) return;

    const statusElement = global.document.getElementById('translationStatus');
    const originalButton = global.document.getElementById('translationShowOriginalBtn');
    const translatedButton = global.document.getElementById('translationShowTranslatedBtn');
    const readTranslationButton = global.document.getElementById('translationReadBtn');
    const readOriginalButton = global.document.getElementById('translationReadOriginalBtn');
    const closeButton = global.document.getElementById('translationCloseBtn');
    let selectedPassage = '';
    let selectedContext = {};
    let requestController = null;
    let activeTrigger = null;

    const closePicker = () => {
      requestController?.abort();
      requestController = null;
      picker.hidden = true;
      if (activeTrigger?.isConnected) activeTrigger.focus();
    };

    const showPicker = (text, context = {}) => {
      selectedPassage = String(text || '').trim();
      if (!selectedPassage) throw new Error('Select text to translate.');
      selectedContext = { ...context };
      if (!selectedContext.selectionRange && global.getSelection?.()?.rangeCount) {
        const range = global.getSelection().getRangeAt(0);
        if (range.toString().trim() === selectedPassage) {
          selectedContext.selectionRange = range.cloneRange();
        }
      }
      requestController?.abort();
      requestController = null;
      activeTrigger = global.document.activeElement;
      statusElement.textContent = '';
      languageSelect.disabled = false;
      languageSelect.selectedIndex = 0;
      picker.hidden = false;
      const trigger = global.document.getElementById('translateSelectionBtn');
      if (trigger) {
        const bounds = trigger.getBoundingClientRect();
        picker.style.left = `${Math.max(12, Math.min(bounds.left, global.innerWidth - 352))}px`;
        picker.style.top = `${Math.min(bounds.bottom + 8, global.innerHeight - picker.offsetHeight - 12)}px`;
      }
      languageSelect.focus();
    };

    global.openReaderTranslation = (text, context = {}) => {
      try {
        showPicker(text, context);
      } catch (error) {
        global.showToast?.(error.message, 'error');
      }
    };

    const notifyTranslationResult = translation => {
      const context = translation.context || {};
      const message = {
        type: 'yourbook:translation-result',
        ...(context.requestId ? { requestId: context.requestId } : {}),
        targetLanguage: translation.targetLanguage,
        scope: context.scope || 'selection',
        ...(Number.isSafeInteger(Number(context.pageNumber)) ? { pageNumber: Number(context.pageNumber) } : {}),
        ...(Number.isSafeInteger(Number(context.chapterNumber)) ? { chapterNumber: Number(context.chapterNumber) } : {}),
        segmentCount: translation.segments.length
      };
      if (global.parent !== global) {
        global.parent.postMessage(message, global.location.origin);
      } else {
        global.dispatchEvent(new CustomEvent('yourbook:reader-message', { detail: message }));
      }
    };

    const findTextRange = (root, text) => {
      if (!root || !text || typeof global.document.createTreeWalker !== 'function') return null;
      const walker = global.document.createTreeWalker(root, 4);
      const nodes = [];
      let combined = '';
      let node = walker.nextNode();
      while (node) {
        nodes.push({ node, start: combined.length, text: node.nodeValue || '' });
        combined += node.nodeValue || '';
        node = walker.nextNode();
      }
      const start = combined.indexOf(text);
      if (start < 0) return null;
      const end = start + text.length;
      const startNode = nodes.find(item => start >= item.start && start <= item.start + item.text.length);
      const endNode = nodes.find(item => end > item.start && end <= item.start + item.text.length);
      if (!startNode || !endNode) return null;
      const range = global.document.createRange();
      range.setStart(startNode.node, start - startNode.start);
      range.setEnd(endNode.node, end - endNode.start);
      return range;
    };

    const findTranslationRoot = context => {
      const pageNumber = Number(context.pageNumber);
      if (!Number.isSafeInteger(pageNumber) || pageNumber < 1) return null;
      const page = global.ensureBookPageRendered?.(pageNumber)
        || global.document.querySelector?.(`.page-block[data-page="${pageNumber}"]`);
      if (!page) return null;
      const paragraphIndex = Number(context.paragraphIndex);
      if (Number.isSafeInteger(paragraphIndex)) {
        return page.querySelector(`.page-body > [data-paragraph-index="${paragraphIndex}"]`);
      }
      return page.querySelector('.page-body');
    };

    const splitSelectionSegment = item => {
      const range = item.context?.selectionRange;
      if (!range || typeof global.document.querySelectorAll !== 'function'
        || typeof range.intersectsNode !== 'function') return [item];
      const segments = [];
      for (const paragraph of global.document.querySelectorAll('.page-block .page-body > p')) {
        if (!range.intersectsNode(paragraph)) continue;
        const paragraphRange = global.document.createRange();
        paragraphRange.setStart(
          paragraph.contains(range.startContainer) ? range.startContainer : paragraph,
          paragraph.contains(range.startContainer) ? range.startOffset : 0
        );
        paragraphRange.setEnd(
          paragraph.contains(range.endContainer) ? range.endContainer : paragraph,
          paragraph.contains(range.endContainer) ? range.endOffset : paragraph.childNodes.length
        );
        const text = paragraphRange.toString().trim();
        if (text) {
          segments.push({
            text,
            context: {
              ...item.context,
              pageNumber: Number(paragraph.dataset.pageNumber || item.context.pageNumber),
              paragraphIndex: Number(paragraph.dataset.paragraphIndex),
              selectionRange: paragraphRange
            }
          });
        }
      }
      return segments.length ? segments : [item];
    };

    const prepareInlineTranslation = segment => {
      if (typeof global.document.querySelector !== 'function') return { skip: true, segment };
      const context = segment.context || {};
      const key = `${context.pageNumber || ''}:${Number.isSafeInteger(Number(context.paragraphIndex)) ? context.paragraphIndex : ''}:${segment.originalText}`;
      const existing = Array.from(global.document.querySelectorAll('.reader-translation-inline'))
        .find(wrapper => wrapper.dataset.translationKey === key);
      if (existing) return { existing, segment, key };

      const root = findTranslationRoot(context);
      const selectionRange = context.selectionRange;
      const range = selectionRange?.startContainer?.isConnected
        ? selectionRange
        : findTextRange(root, segment.originalText);
      if (!root || !range || !root.contains(range.commonAncestorContainer)) {
        throw new Error('Could not locate the original passage in the open book to display its translation.');
      }
      return { root, range, segment, key };
    };

    const applyInlineTranslation = plan => {
      if (plan.skip) return;
      const { segment, key, existing } = plan;
      const context = segment.context || {};
      if (existing) {
        const translatedText = existing.querySelector('.translation-translated');
        translatedText.textContent = segment.translatedText;
        translatedText.setAttribute('lang', LANGUAGE_CODES.get(context.targetLanguage) || '');
        existing.classList.add('is-translated');
        return;
      }
      const wrapper = global.document.createElement('span');
      wrapper.className = 'reader-translation-inline is-translated';
      wrapper.dataset.translationKey = plan.key;
      const original = global.document.createElement('span');
      original.className = 'translation-original';
      original.setAttribute('aria-hidden', 'true');
      original.appendChild(plan.range.extractContents());
      const translated = global.document.createElement('span');
      translated.className = 'translation-translated';
      translated.textContent = segment.translatedText;
      translated.setAttribute('lang', LANGUAGE_CODES.get(context.targetLanguage) || '');
      wrapper.append(original, translated);
      plan.range.insertNode(wrapper);
    };

    const setInlineTranslationView = view => {
      if (typeof global.document.querySelectorAll !== 'function') return;
      const showTranslation = view === 'translated';
      global.document.querySelectorAll('.reader-translation-inline').forEach(wrapper => {
        wrapper.classList.toggle('is-translated', showTranslation);
        wrapper.querySelector('.translation-original')?.setAttribute('aria-hidden', String(showTranslation));
        wrapper.querySelector('.translation-translated')?.setAttribute('aria-hidden', String(!showTranslation));
      });
    };

    const notifyTranslationStatus = text => {
      statusElement.textContent = text;
      if (picker.hidden) global.showToast?.(text, 'success', 2500);
    };

    const translateSegmentsAndDisplay = async (items, language, context = {}, throwOnError = false) => {
      const segmentsToTranslate = (Array.isArray(items) ? items : [])
        .map(item => ({
          text: String(item?.text || '').trim(),
          context: { ...(item?.context || {}) }
        }))
        .filter(item => item.text);
      const preparedSegments = segmentsToTranslate.flatMap(splitSelectionSegment);
      if (!preparedSegments.length) throw new Error('No readable book text was found to translate.');
      requestController?.abort();
      const controller = new AbortController();
      requestController = controller;
      const originalText = preparedSegments.map(segment => segment.text).join('\n\n');
      try {
        const translatedSegments = [];
        for (let index = 0; index < preparedSegments.length; index += 1) {
          if (requestController !== controller) return;
          const item = preparedSegments[index];
          statusElement.textContent = preparedSegments.length > 1
            ? `Translating part ${index + 1} of ${preparedSegments.length} to ${language}…`
            : `Translating to ${language}…`;
          const translation = await translateText(item.text, language, (url, options) => (
            global.fetch(url, { ...options, signal: controller.signal })
          ));
          if (requestController !== controller) return;
          translatedSegments.push({
            originalText: item.text,
            translatedText: translation,
            context: { ...item.context, targetLanguage: language }
          });
        }

        translatedSegments.map(prepareInlineTranslation).forEach(applyInlineTranslation);
        setInlineTranslationView('translated');
        lastTranslation = {
          originalText,
          translatedText: translatedSegments.map(segment => segment.translatedText).join('\n\n'),
          targetLanguage: language,
          languageCode: LANGUAGE_CODES.get(language),
          context: { ...context },
          segments: translatedSegments
        };
        translationHistory.push(lastTranslation);
        if (translationHistory.length > 50) translationHistory.shift();
        originalButton.hidden = false;
        translatedButton.hidden = false;
        readTranslationButton.hidden = false;
        readOriginalButton.hidden = false;
        notifyTranslationStatus(`Translated in place to ${language}.`);
        notifyTranslationResult(lastTranslation);
        return lastTranslation;
      } catch (error) {
        if (error.name !== 'AbortError' && requestController === controller) {
          statusElement.textContent = error.message;
        }
        if (throwOnError) throw error;
      } finally {
        if (requestController === controller) requestController = null;
      }
    };

    LANGUAGES.forEach(language => {
      const option = global.document.createElement('option');
      option.value = language;
      option.textContent = language;
      languageSelect.append(option);
    });
    languageSelect.addEventListener('change', () => {
      if (languageSelect.value) {
        void translateSegmentsAndDisplay(
          [{ text: selectedPassage, context: selectedContext }],
          languageSelect.value,
          selectedContext,
          true
        ).catch(error => {
          statusElement.textContent = error.message;
        });
      }
    });
    closeButton.addEventListener('click', closePicker);
    originalButton.addEventListener('click', () => setInlineTranslationView('original'));
    translatedButton.addEventListener('click', () => setInlineTranslationView('translated'));
    readTranslationButton.addEventListener('click', async () => {
      try {
        const status = await global.ReaderTranslation.readLastTranslation();
        statusElement.textContent = status === 'completed'
          ? `Finished reading the ${lastTranslation.targetLanguage} translation.`
          : 'Translation reading stopped.';
      } catch (error) {
        statusElement.textContent = error.message;
      }
    });
    readOriginalButton.addEventListener('click', async () => {
      try {
        const status = await global.ReaderTranslation.readLastOriginal();
        statusElement.textContent = status === 'completed'
          ? 'Finished reading the original passage.'
          : 'Original passage reading stopped.';
      } catch (error) {
        statusElement.textContent = error.message;
      }
    });

    translateAndDisplayImpl = async (text, language, context = {}) => {
      if (!LANGUAGES.includes(language)) throw new Error('Choose a supported translation language.');
      const items = Array.isArray(text) ? text : [{ text: String(text || ''), context }];
      return translateSegmentsAndDisplay(items, language, context, true);
    };
    clearTranslationImpl = () => {
      requestController?.abort();
      requestController = null;
      global.document.querySelectorAll('.reader-translation-inline').forEach(wrapper => {
        wrapper.replaceWith(...wrapper.querySelector('.translation-original').childNodes);
      });
      lastTranslation = null;
      originalButton.hidden = true;
      translatedButton.hidden = true;
      readTranslationButton.hidden = true;
      readOriginalButton.hidden = true;
    };
  }

  const api = {
    languages: LANGUAGES.slice(),
    languageOptions: LANGUAGE_OPTIONS.map(language => ({ ...language })),
    buildTranslationMessages,
    readTranslationResponse,
    translateText,
    translateAndDisplay(text, language, context) {
      if (!translateAndDisplayImpl) throw new Error('Inline translation is unavailable.');
      return translateAndDisplayImpl(text, language, context);
    },
    clear() {
      clearTranslationImpl?.();
      lastTranslation = null;
      translationHistory.length = 0;
    },
    getLastTranslation() {
      return lastTranslation ? {
        ...lastTranslation,
        context: { ...lastTranslation.context }
      } : null;
    },
    getHistory() {
      return translationHistory.map(translation => ({
        ...translation,
        context: { ...translation.context },
        segments: translation.segments.map(segment => ({
          ...segment,
          context: { ...segment.context }
        }))
      }));
    },
    async readLastTranslation({ playbackRate = 1, startPageIndex = 0, startSegment = 0 } = {}) {
      if (!lastTranslation) throw new Error('Translate a passage before asking the Reader to read it.');
      if (!global.BookReaderTTS) throw new Error('The Book Reader speech service is unavailable.');
      if (!lastTranslation.languageCode) throw new Error('The translation language has no speech language code.');
      if (!Number.isSafeInteger(startPageIndex) || startPageIndex < 0
        || startPageIndex >= lastTranslation.segments.length) {
        throw new Error('The saved translated reading position is no longer available.');
      }

      return playLastTranslation(
        lastTranslation.segments.slice(startPageIndex).map(segment => segment.translatedText),
        lastTranslation.languageCode,
        playbackRate,
        'translation',
        startSegment,
        startPageIndex
      );
    },
    async readLastOriginal({ playbackRate = 1, startPageIndex = 0, startSegment = 0 } = {}) {
      if (!lastTranslation) throw new Error('Translate a passage before asking for its original text.');
      if (!global.BookReaderTTS) throw new Error('The Book Reader speech service is unavailable.');
      if (!Number.isSafeInteger(startPageIndex) || startPageIndex < 0
        || startPageIndex >= lastTranslation.segments.length) {
        throw new Error('The saved original reading position is no longer available.');
      }
      return playLastTranslation(
        lastTranslation.segments.slice(startPageIndex).map(segment => segment.originalText),
        '',
        playbackRate,
        'translation-original',
        startSegment,
        startPageIndex
      );
    }
  };

  async function playLastTranslation(textSegments, languageCode, playbackRate, readerPath, startSegment, startPageIndex) {
      const runId = Number(global.readerPlaybackRun || 0) + 1;
      global.readerPlaybackRun = runId;
      let activePageNumber = Number(lastTranslation.context.pageNumber) || null;
      const notify = (state, details = {}) => {
        const message = {
          type: 'yourbook:reader-tts-state',
          state,
          runId,
          readerPath,
          ...(activePageNumber ? { pageNumber: activePageNumber } : {}),
          ...details
        };
        if (global.parent !== global) {
          global.parent.postMessage(message, global.location.origin);
        } else {
          global.dispatchEvent(new CustomEvent('yourbook:reader-message', { detail: message }));
        }
      };

      notify('started');
      try {
        const result = await global.BookReaderTTS.start(
          textSegments,
          null,
          {
            languageCode,
            requireLanguage: readerPath === 'translation',
            playbackRate,
            startSegment,
            onSegment: (pageIndex, segmentIndex, text, segmentCount) => {
              const translationIndex = startPageIndex + pageIndex - 1;
              const context = lastTranslation.segments[translationIndex]?.context || {};
              activePageNumber = Number(context.pageNumber) || activePageNumber;
              notify('segment', {
                segmentIndex,
                segmentCount,
                translationIndex,
                text,
                ...(activePageNumber ? { pageNumber: activePageNumber } : {})
              });
            },
            onPlaybackStarted: () => notify('playing')
          }
        );
        notify(result === 'completed' ? 'completed' : 'stopped');
        return result;
      } catch (error) {
        notify('error', { message: error.message });
        throw error;
      }
  }

  global.ReaderTranslation = Object.freeze(api);

  if (global.document) {
    if (global.document.readyState === 'loading') {
      global.document.addEventListener('DOMContentLoaded', initializeInlineTranslation, { once: true });
    } else {
      initializeInlineTranslation();
    }
  }
})(window);
