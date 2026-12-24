(function initializeYourBookBrowserTts(window) {
  let generation = 0;
  let activePlayback = null;
  const synthesis = window.speechSynthesis;

  function makeAbortError() {
    const error = new Error('Browser speech was cancelled.');
    error.name = 'AbortError';
    return error;
  }

  function getMatchingVoice(language, voices) {
    const requested = String(language || 'en-US').trim().toLowerCase().replace(/_/g, '-');
    const base = requested.split('-')[0];
    const exact = voices.find(voice => String(voice.lang || '').toLowerCase() === requested);
    if (exact) return exact;
    if (requested === 'en-ng') {
      return voices.find(voice => (
        String(voice.lang || '').toLowerCase() === 'en-ng'
        || /nigerian/i.test(`${voice.name || ''} ${voice.voiceURI || ''}`)
      )) || null;
    }
    return voices.find(voice => (
      String(voice.lang || '').toLowerCase().split('-')[0] === base
    )) || null;
  }

  async function getVoices(signal) {
    const voices = synthesis.getVoices();
    if (voices.length || typeof synthesis.addEventListener !== 'function') return voices;
    await new Promise((resolve, reject) => {
      let timeout;
      const cleanup = () => {
        clearTimeout(timeout);
        synthesis.removeEventListener('voiceschanged', onVoicesChanged);
        signal?.removeEventListener('abort', onAbort);
      };
      const onVoicesChanged = () => {
        cleanup();
        resolve();
      };
      const onAbort = () => {
        cleanup();
        reject(makeAbortError());
      };
      timeout = setTimeout(() => {
        cleanup();
        resolve();
      }, 1500);
      synthesis.addEventListener('voiceschanged', onVoicesChanged, { once: true });
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) onAbort();
    });
    return synthesis.getVoices();
  }

  function cancelCurrent(error = makeAbortError()) {
    const playback = activePlayback;
    activePlayback = null;
    playback?.finish(error);
    synthesis?.cancel();
  }

  async function speak(text, {
    language = window.navigator?.language || 'en-US',
    rate = 1,
    signal,
    onStart,
    onBoundary
  } = {}) {
    if (!synthesis || typeof window.SpeechSynthesisUtterance !== 'function') {
      throw new Error('Browser speech synthesis is unavailable.');
    }
    if (signal?.aborted) throw makeAbortError();
    const currentGeneration = ++generation;
    cancelCurrent();
    const voices = await getVoices(signal);
    if (signal?.aborted || currentGeneration !== generation) throw makeAbortError();
    const voice = getMatchingVoice(language, voices);
    if (!voice) {
      throw new Error(
        `No browser voice is available for ${language}. Install or enable a matching browser voice, or configure a compatible TTS provider.`
      );
    }
    const utterance = new window.SpeechSynthesisUtterance(String(text || ''));
    utterance.lang = voice.lang;
    utterance.voice = voice;
    utterance.rate = Math.min(2, Math.max(0.5, Number(rate) || 1));

    await new Promise((resolve, reject) => {
      let settled = false;
      const finish = error => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        if (activePlayback?.utterance === utterance) activePlayback = null;
        if (error) reject(error);
        else resolve();
      };
      const onAbort = () => {
        finish(makeAbortError());
        synthesis.cancel();
      };
      utterance.onstart = () => onStart?.();
      utterance.onboundary = event => onBoundary?.(event);
      utterance.onend = () => finish();
      utterance.onerror = event => finish(
        ['canceled', 'interrupted'].includes(event.error)
          ? makeAbortError()
          : new Error(`Browser speech failed (${event.error || 'unknown error'}).`)
      );
      activePlayback = { utterance, finish };
      signal?.addEventListener('abort', onAbort, { once: true });
      if (signal?.aborted) {
        onAbort();
        return;
      }
      synthesis.speak(utterance);
    });
  }

  window.YourBookBrowserTTS = Object.freeze({
    speak,
    cancel() {
      generation += 1;
      cancelCurrent();
    },
    pause() {
      synthesis?.pause();
    },
    resume() {
      synthesis?.resume();
    }
  });
})(window);
