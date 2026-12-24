const READING_PROGRESS_PREFIX = 'readerPosition:';
let progressSaveTimer = null;
let readingSaveErrorShown = false;

function hasActiveBook() {
  return Boolean(pdfState.title && pdfState.totalPages > 0);
}

function saveReadingPosition() {
  if (!hasActiveBook() || window.readerProgressSaveSuppressed) return;
  const title = pdfState.title || bookTitleDisplay.textContent.trim();
  const page = pdfState.doc ? pdfState.currentPage : currentDisplayPage;
  if (!title || !Number.isFinite(page) || page < 1) return;
  clearTimeout(progressSaveTimer);
  progressSaveTimer = setTimeout(() => {
    if (window.readerProgressSaveSuppressed) return;
    try {
      localStorage.setItem(`${READING_PROGRESS_PREFIX}${encodeURIComponent(title)}`, JSON.stringify({
        page,
        totalPages: pdfState.totalPages,
        updatedAt: Date.now()
      }));
      readingSaveErrorShown = false;
    } catch (error) {
      console.error('Reading position could not be saved:', error);
      if (!readingSaveErrorShown) showToast('Reading progress could not be saved on this device.', 'error', 5000);
      readingSaveErrorShown = true;
    }
  }, 500);
}

function restoreReadingPosition() {
  if (!hasActiveBook()) return;
  const title = pdfState.title || bookTitleDisplay.textContent.trim();
  let saved;
  let voiceState;
  try {
    saved = safeParseJson(localStorage.getItem(`${READING_PROGRESS_PREFIX}${encodeURIComponent(title)}`), null);
  } catch (error) {
    console.error('Reading position could not be loaded:', error);
    showToast('Saved reading progress could not be loaded.', 'error', 5000);
    return;
  }
  try {
    const voiceReadingStates = safeParseJson(localStorage.getItem('voiceReadingState'), {}) || {};
    voiceState = voiceReadingStates[`book:${pdfState.bookId || title}`] || null;
  } catch (error) {
    console.warn('Voice reading position could not be checked:', error);
    voiceState = null;
  }
  const savedPage = Number(saved?.page) || 1;
  const voicePages = [Number(voiceState?.pos?.page), Number(voiceState?.stoppedAt?.page)];
  if (Number(voiceState?.at) >= Number(saved?.updatedAt) && voicePages.includes(savedPage)) return;
  const page = Math.min(Math.max(1, savedPage), pdfState.totalPages);
  if (page === 1) return;
  let target = document.querySelector(`.page-block[data-page="${page}"]`);
  if (!target && window.renderBookPageWindow) {
    window.renderBookPageWindow(page);
    target = document.querySelector(`.page-block[data-page="${page}"]`);
  }
  if (!target) return;
  currentDisplayPage = page;
  if (pdfState.doc) pdfState.currentPage = page;
  target.scrollIntoView({ block: 'start', behavior: 'auto' });
  updatePageIndicator();
}

window.saveReadingPosition = saveReadingPosition;
window.restoreReadingPosition = restoreReadingPosition;
