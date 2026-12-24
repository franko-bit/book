(async function clearBookContentCaches() {
  if (!('caches' in window)) return;

  const cacheNames = await window.caches.keys();
  const bookCacheNames = cacheNames.filter(name => name.startsWith('eloquence-book-'));
  const results = await Promise.all(bookCacheNames.map(name => window.caches.delete(name)));
  if (results.some(deleted => !deleted)) {
    throw new Error('One or more legacy book caches could not be deleted.');
  }
  if (bookCacheNames.length) {
    console.info(`Cleared ${bookCacheNames.length} legacy book cache(s).`);
  }
})().catch(error => {
  console.error('Could not clear previously cached book data:', error);
});
