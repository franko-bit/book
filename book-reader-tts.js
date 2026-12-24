(function initializeBookReaderTts(window) {
  const MAX_UTTERANCE_CHARS = 800;
  let generation = 0;
  let active = false;
  let activeController = null;
  let activeAudio = null;
  let activeBrowserPlayback = false;
  let finishActivePlayback = null;
  let resumeActivePlayback = null;
  let resumeWaiter = null;
  let paused = false;

  function splitText(text) {
    const chunks = [];
    for (let start = 0; start < text.length;) {
      let end = Math.min(start + MAX_UTTERANCE_CHARS, text.length);
      if (end < text.length) {
        const boundary = text.lastIndexOf(' ', end - 1);
        if (boundary > start) end = boundary + 1;
      }
      chunks.push({ text: text.slice(start, end), start, end });
      start = end;
    }
    return chunks;
  }

  function playAudio(audio, audioUrl, onPlaybackStarted, playbackRate) {
    return new Promise((resolve, reject) => {
      let settled = false;
      let playbackStarted = false;
      const markPlaybackStarted = (resumed = false) => {
        if (playbackStarted && !resumed) return;
        playbackStarted = true;
        onPlaybackStarted?.();
      };
      const finish = error => {
        if (settled) return;
        settled = true;
        audio.onended = null;
        audio.onerror = null;
        audio.onplaying = null;
        if (activeAudio === audio) activeAudio = null;
        if (finishActivePlayback === stopPlayback) finishActivePlayback = null;
        if (resumeActivePlayback === resumePlayback) resumeActivePlayback = null;
        window.URL.revokeObjectURL(audioUrl);
        if (error) reject(error);
        else resolve();
      };
      const stopPlayback = () => {
        audio.pause();
        finish();
      };
      const resumePlayback = () => {
        try {
          const playback = audio.play();
          if (playback && typeof playback.then === 'function') {
            playback.then(() => markPlaybackStarted(true), finish);
          } else {
            markPlaybackStarted(true);
          }
        } catch (error) {
          finish(error);
        }
      };

      activeAudio = audio;
      audio.playbackRate = playbackRate;
      finishActivePlayback = stopPlayback;
      resumeActivePlayback = resumePlayback;
      audio.onended = () => finish();
      audio.onerror = () => finish(new Error('ElevenLabs audio playback failed.'));
      audio.onplaying = markPlaybackStarted;

      try {
        const playback = audio.play();
        if (playback && typeof playback.then === 'function') {
          playback.then(markPlaybackStarted, finish);
        } else {
          markPlaybackStarted();
        }
      } catch (error) {
        finish(error);
      }
    });
  }

  async function speakChunk(text, runGeneration, onPlaybackStarted, options) {
    const controller = new window.AbortController();
    activeController = controller;
    try {
      const response = await window.fetch('/api/tts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          text,
          language: options.languageCode || 'en-US',
          provider: window.BookAiRules?.openBookAssistant?.ttsProvider || 'elevenlabs'
        }),
        signal: controller.signal
      });
      if (runGeneration !== generation || controller.signal.aborted) return false;
      if (!response.ok) {
        let detail = '';
        try {
          const data = await response.json();
          detail = data.error || data.details || '';
        } catch {
          if (typeof response.text === 'function') {
            detail = await response.text().catch(() => '');
          }
        }
        throw new Error(detail || `Speech service returned HTTP ${response.status}`);
      }

      const audioBlob = await response.blob();
      if (runGeneration !== generation || controller.signal.aborted) return false;
      const audioUrl = window.URL.createObjectURL(audioBlob);
      if (runGeneration !== generation) {
        window.URL.revokeObjectURL(audioUrl);
        return false;
      }
      await playAudio(new window.Audio(audioUrl), audioUrl, () => {
        if (runGeneration === generation) onPlaybackStarted?.();
      }, options.playbackRate);
      return true;
    } catch (error) {
      if (runGeneration !== generation || error.name === 'AbortError') return false;
      if (!window.YourBookBrowserTTS?.speak) throw error;
      activeBrowserPlayback = true;
      try {
        await window.YourBookBrowserTTS.speak(text, {
          language: options.languageCode || 'en-US',
          rate: options.playbackRate,
          signal: controller.signal,
          onStart: () => {
            if (runGeneration === generation) onPlaybackStarted?.();
          }
        });
        return true;
      } catch (browserError) {
        if (runGeneration !== generation || browserError.name === 'AbortError') return false;
        throw new Error(`${error.message}. Browser speech fallback failed: ${browserError.message}`);
      } finally {
        activeBrowserPlayback = false;
      }
    } finally {
      if (activeController === controller) activeController = null;
    }
  }

  function stop() {
    generation += 1;
    active = false;
    paused = false;
    activeBrowserPlayback = false;
    const waiter = resumeWaiter;
    resumeWaiter = null;
    waiter?.();
    activeController?.abort();
    activeController = null;
    finishActivePlayback?.();
  }

  function pause() {
    if (!active || paused) return false;
    paused = true;
    if (activeAudio) activeAudio.pause();
    else if (activeBrowserPlayback) window.YourBookBrowserTTS?.pause?.();
    else activeController?.abort();
    return true;
  }

  function resume() {
    if (!active || !paused) return false;
    paused = false;
    if (activeBrowserPlayback) window.YourBookBrowserTTS?.resume?.();
    else resumeActivePlayback?.();
    const waiter = resumeWaiter;
    resumeWaiter = null;
    waiter?.();
    return true;
  }

  function getPlaybackPosition() {
    if (!activeAudio) return null;
    const currentTime = Number(activeAudio.currentTime);
    const duration = Number(activeAudio.duration);
    return {
      currentTime: Number.isFinite(currentTime) && currentTime >= 0 ? currentTime : null,
      duration: Number.isFinite(duration) && duration >= 0 ? duration : null
    };
  }

  function waitUntilResumed(runGeneration) {
    if (runGeneration !== generation) return Promise.resolve(false);
    if (!paused) return Promise.resolve(true);
    return new Promise(resolve => {
      resumeWaiter = () => resolve(runGeneration === generation);
    });
  }

  async function start(pages, onPage, {
    startSegment = 0,
    onSegment,
    onPlaybackStarted,
    languageCode = '',
    requireLanguage = false,
    playbackRate = 1
  } = {}) {
    if (!Array.isArray(pages) || pages.length === 0) {
      throw new Error('This book has no pages to read.');
    }
    if (!Number.isSafeInteger(startSegment) || startSegment < 0) {
      throw new Error('The requested reading position is invalid.');
    }
    const normalizedPlaybackRate = Number(playbackRate);
    if (!Number.isFinite(normalizedPlaybackRate) || normalizedPlaybackRate < 0.5 || normalizedPlaybackRate > 2) {
      throw new Error('Playback speed must be between 0.5x and 2x.');
    }
    if (requireLanguage && !String(languageCode).trim()) {
      throw new Error('A target language is required for translated speech playback.');
    }

    stop();
    const runGeneration = generation;
    active = true;
    try {
      for (let index = 0; index < pages.length; index += 1) {
        if (runGeneration !== generation) return 'cancelled';
        if (!await waitUntilResumed(runGeneration)) return 'cancelled';
        if (typeof onPage === 'function') await onPage(index + 1, pages.length);
        if (runGeneration !== generation) return 'cancelled';

        const segments = splitText(String(pages[index] ?? ''));
        const firstSegment = index === 0 ? startSegment : 0;
        if (firstSegment > segments.length) {
          throw new Error('The requested reading position is no longer available.');
        }
        for (let segmentIndex = firstSegment; segmentIndex < segments.length; segmentIndex += 1) {
          if (runGeneration !== generation) return 'cancelled';
          const segment = segments[segmentIndex];
          if (segment.text.trim()) {
            let segmentCompleted = false;
            while (!segmentCompleted) {
              if (!await waitUntilResumed(runGeneration)) return 'cancelled';
              if (runGeneration !== generation) return 'cancelled';
              if (typeof onSegment === 'function') {
                onSegment(
                  index + 1,
                  segmentIndex,
                  segment.text,
                  segments.length,
                  segment.start,
                  segment.end
                );
              }
              segmentCompleted = await speakChunk(segment.text, runGeneration, onPlaybackStarted, {
                languageCode: String(languageCode).trim(),
                playbackRate: normalizedPlaybackRate
              });
            }
          }
          if (runGeneration !== generation) return 'cancelled';
        }
      }
      return 'completed';
    } finally {
      if (runGeneration === generation) active = false;
    }
  }

  window.BookReaderTTS = Object.freeze({
    start,
    pause,
    resume,
    getPlaybackPosition,
    stop,
    get active() {
      return active;
    },
    get paused() {
      return paused;
    }
  });
})(window);
