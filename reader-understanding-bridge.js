(() => {
  const HANDOFF_PREFIX = 'book-understanding-handoff:';
  const COMMAND_CHANNEL_PREFIX = 'book-understanding-command:';
  const MAX_PASSAGE_CHARS = 12000;
  let commandChannel = null;
  let commandChannelToken = '';

  function currentPage() {
    if (typeof pdfState === 'undefined') return null;
    const page = pdfState.doc ? pdfState.currentPage : currentDisplayPage;
    return Number.isInteger(Number(page)) && Number(page) > 0 ? Number(page) : null;
  }

  function prepareHandoff(options = {}) {
    const page = currentPage();
    const selected = String(options.passage || '').trim();
    let passage = selected;
    if (!passage && options.includePage === true && typeof getCurrentPageContext === 'function') {
      passage = String(getCurrentPageContext() || '').trim();
    }
    const handoff = {
      version: 1,
      source: options.source || 'reader',
      title: typeof pdfState !== 'undefined' ? String(pdfState.title || '') : '',
      page,
      prompt: String(options.prompt || '').trim().slice(0, 4000),
      passage: passage.slice(0, MAX_PASSAGE_CHARS)
    };
    const token = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    localStorage.setItem(`${HANDOFF_PREFIX}${token}`, JSON.stringify(handoff));
    return token;
  }

  function openToken(token) {
    const url = `/book-understanding.html?handoff=${encodeURIComponent(token)}`;
    if (typeof window.BroadcastChannel === 'function' && commandChannelToken !== token) {
      commandChannel?.close();
      commandChannel = new window.BroadcastChannel(`${COMMAND_CHANNEL_PREFIX}${token}`);
      commandChannelToken = token;
      commandChannel.onmessage = event => {
        const command = event.data;
        if (command?.type === 'yourbook:get-book-context') {
          if (typeof command.requestId !== 'string'
            || !['page', 'overview', 'relevant'].includes(command.scope)
            || (command.scope === 'page'
              && (!Number.isSafeInteger(command.pageNumber) || command.pageNumber < 1))) return;
          if (command.navigate === true
            && !window.handleBookReaderCommand?.({
              type: 'yourbook:navigate-book-page',
              pageNumber: command.pageNumber
            })) {
            commandChannel.postMessage({
              type: 'yourbook:book-context',
              requestId: command.requestId,
              error: 'The requested page is not available in the open book.'
            });
            return;
          }
          const context = window.getBookUnderstandingContext?.(command);
          commandChannel.postMessage({
            type: 'yourbook:book-context',
            requestId: command.requestId,
            ...(context || { error: 'The open Reader could not provide book text.' })
          });
          return;
        }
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
        if (!command || !allowed.has(command.type) || typeof command.requestId !== 'string') return;
        if (['yourbook:read-book-page', 'yourbook:navigate-book-page'].includes(command.type)
          && (!Number.isSafeInteger(command.pageNumber) || command.pageNumber < 1)) return;
        if (command.type === 'yourbook:read-relative-book-page'
          && !['next', 'previous'].includes(command.direction)) return;
        if (command.type === 'yourbook:navigate-relative-book-page'
          && (!['next', 'previous'].includes(command.direction)
            || !Number.isSafeInteger(command.pageCount)
            || command.pageCount < 1)) return;
        const accepted = window.handleBookReaderCommand?.(command);
        if (accepted === false) {
          commandChannel.postMessage({
            type: 'yourbook:reader-command-result',
            requestId: command.requestId,
            success: false,
            message: 'The Reader could not execute that command.'
          });
        }
      };
    }
    const tab = window.open(url, '_blank', 'noopener');
    if (!tab) {
      commandChannel?.close();
      commandChannel = null;
      commandChannelToken = '';
      if (typeof showToast === 'function') {
        showToast('Your question is ready. Allow pop-ups for this site, then choose Understand again.', 'error', 5000);
      }
      return false;
    }
    return true;
  }

  function openBookUnderstanding(options = {}) {
    try {
      const token = prepareHandoff(options);
      return openToken(token);
    } catch (error) {
      console.error('Could not prepare the Reader handoff:', error);
      if (typeof showToast === 'function') showToast('The passage could not be shared with Understanding.', 'error');
      return false;
    }
  }

  window.addEventListener('yourbook:reader-message', event => {
    const message = event.detail || {};
    if (typeof message.requestId !== 'string' || !commandChannel) return;
    let result = null;
    if (message.type === 'yourbook:reader-navigation-state') {
      if (message.state === 'navigated') {
        result = { success: true, message: `Moved to page ${message.pageNumber}.` };
      } else if (message.state === 'error') {
        result = { success: false, message: message.message || 'The Reader could not navigate to that page.' };
      }
    } else if (message.type === 'yourbook:reader-tts-state') {
      if (message.state === 'playing') {
        result = {
          success: true,
          message: message.pageNumber
            ? `The Reader is now reading page ${message.pageNumber}.`
            : 'The Reader has started reading.'
        };
      } else if (message.state === 'error') {
        result = { success: false, message: message.message || 'The Reader could not start reading.' };
      } else if (message.state === 'stopped' || message.state === 'paused') {
        result = { success: true, message: 'The Reader stopped reading.' };
      }
    }
    if (result) {
      commandChannel.postMessage({
        type: 'yourbook:reader-command-result',
        requestId: message.requestId,
        ...result
      });
    }
  });

  window.prepareBookUnderstandingHandoff = prepareHandoff;
  window.openBookUnderstanding = openBookUnderstanding;
  window.addEventListener('pagehide', () => commandChannel?.close(), { once: true });
})();
