(() => {
  const STOP_WORDS = new Set([
    'about', 'after', 'again', 'also', 'are', 'because', 'been', 'before', 'being', 'between',
    'book', 'could', 'did', 'does', 'during', 'each', 'from', 'have', 'having', 'into', 'just',
    'more', 'most', 'other', 'over', 'same', 'should', 'some', 'such', 'than', 'that', 'their',
    'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through', 'what', 'when', 'where',
    'which', 'while', 'with', 'would', 'your'
  ]);
  const MAX_PASSAGE_LENGTH = 1000;

  function normalize(text) {
    return String(text || '')
      .normalize('NFKD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase();
  }

  function tokenize(text) {
    return normalize(text).match(/[\p{L}\p{N}]{2,}/gu) || [];
  }

  function splitSentences(text) {
    return String(text || '').replace(/\s+/g, ' ').trim().match(/[^.!?]+[.!?]+|[^.!?]+$/g) || [];
  }

  function splitLongSentence(sentence) {
    const pieces = [];
    let remaining = String(sentence || '').trim();
    while (remaining.length > MAX_PASSAGE_LENGTH) {
      let end = remaining.lastIndexOf(' ', MAX_PASSAGE_LENGTH);
      if (end < MAX_PASSAGE_LENGTH * 0.6) end = MAX_PASSAGE_LENGTH;
      pieces.push(remaining.slice(0, end).trim());
      remaining = remaining.slice(end).trim();
    }
    if (remaining) pieces.push(remaining);
    return pieces;
  }

  function makePassages(pages) {
    const passages = [];
    pages.forEach((pageText, pageIndex) => {
      const paragraphs = String(pageText || '').split(/\n\s*\n+/).map(item => item.trim()).filter(Boolean);
      paragraphs.forEach(paragraph => {
        let current = '';
        splitSentences(paragraph).flatMap(splitLongSentence).forEach(sentence => {
          const next = current ? `${current} ${sentence}` : sentence;
          if (current && next.length > MAX_PASSAGE_LENGTH) {
            passages.push({ pageNumber: pageIndex + 1, text: current });
            current = sentence;
          } else {
            current = next;
          }
        });
        if (current) passages.push({ pageNumber: pageIndex + 1, text: current });
      });
    });
    return passages;
  }

  function createChapters(chapters, pageCount) {
    const supplied = (Array.isArray(chapters) ? chapters : [])
      .map((chapter, index) => ({
        title: String(chapter?.title || '').trim(),
        page: Number(chapter?.page),
        index
      }))
      .filter(chapter => chapter.title && !/^page\s+\d+$/i.test(chapter.title));
    const positioned = supplied.filter(chapter =>
      Number.isSafeInteger(chapter.page) && chapter.page >= 1 && chapter.page <= pageCount);

    if (!positioned.length && supplied.length) {
      return supplied.map((chapter, index) => ({
        title: chapter.title,
        startPage: Math.floor(index * pageCount / supplied.length) + 1,
        endPage: Math.max(
          Math.floor(index * pageCount / supplied.length) + 1,
          Math.floor((index + 1) * pageCount / supplied.length)
        )
      }));
    }

    if (positioned.length) {
      const ordered = positioned.sort((left, right) => left.page - right.page || left.index - right.index);
      const result = [];
      if (ordered[0].page > 1) {
        result.push({ title: 'Opening section', startPage: 1, endPage: ordered[0].page - 1 });
      }
      ordered.forEach((chapter, index) => {
        const nextPage = ordered[index + 1]?.page || pageCount + 1;
        result.push({
          title: chapter.title,
          startPage: chapter.page,
          endPage: Math.max(chapter.page, nextPage - 1)
        });
      });
      return result;
    }

    const pagesPerSection = 8;
    const result = [];
    for (let startPage = 1; startPage <= pageCount; startPage += pagesPerSection) {
      const endPage = Math.min(pageCount, startPage + pagesPerSection - 1);
      result.push({ title: `Pages ${startPage}-${endPage}`, startPage, endPage });
    }
    return result;
  }

  function create(pages, chapterHeadings = []) {
    const pageTexts = Array.isArray(pages) ? pages.map(page => String(page || '')) : [];
    const passages = makePassages(pageTexts);
    const documentFrequency = new Map();

    passages.forEach(passage => {
      passage.normalized = normalize(passage.text);
      passage.termCounts = new Map();
      tokenize(passage.text).forEach(term => {
        passage.termCounts.set(term, (passage.termCounts.get(term) || 0) + 1);
      });
      passage.termCounts.forEach((_count, term) => {
        documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1);
      });
    });

    const chapters = createChapters(chapterHeadings, pageTexts.length);
    const chaptersByPage = new Map();
    const passagesByChapter = chapters.map(() => []);
    chapters.forEach((chapter, chapterIndex) => {
      for (let page = chapter.startPage; page <= chapter.endPage; page += 1) {
        const pageChapters = chaptersByPage.get(page) || [];
        pageChapters.push(chapterIndex);
        chaptersByPage.set(page, pageChapters);
      }
    });
    passages.forEach(passage => {
      const pageChapters = chaptersByPage.get(passage.pageNumber) || [];
      passage.chapterIndex = pageChapters[pageChapters.length - 1] ?? -1;
      pageChapters.forEach(chapterIndex => passagesByChapter[chapterIndex].push(passage));
    });
    const chapterSummaryCache = new Map();

    function search(query, { currentPage = 1, limit = 10, maxChars = 10000 } = {}) {
      const terms = [...new Set(tokenize(query).filter(term => !STOP_WORDS.has(term)))];
      if (!terms.length) return [];
      const normalizedQuery = normalize(query).trim();
      const ranked = passages.map(passage => {
        let score = 0;
        let matchedTerms = 0;
        terms.forEach(term => {
          const count = passage.termCounts.get(term) || 0;
          if (!count) return;
          matchedTerms += 1;
          const frequency = documentFrequency.get(term) || 1;
          score += (1 + Math.log(count)) * Math.log(1 + passages.length / frequency);
        });
        if (terms.length) score *= 0.5 + matchedTerms / terms.length;
        if (normalizedQuery.length > 4 && passage.normalized.includes(normalizedQuery)) score += 12;
        return {
          passage,
          score,
          distance: Math.abs(passage.pageNumber - Number(currentPage || 1))
        };
      });
      ranked.sort((left, right) =>
        right.score - left.score || left.distance - right.distance || left.passage.pageNumber - right.passage.pageNumber);

      const matches = [];
      let usedChars = 0;
      for (const candidate of ranked) {
        if (matches.length >= limit || (terms.length && candidate.score === 0)) break;
        const chapter = chapters[candidate.passage.chapterIndex];
        const heading = chapter ? ` — ${chapter.title}` : '';
        const excerpt = `Page ${candidate.passage.pageNumber}${heading}:\n${candidate.passage.text}`;
        if (usedChars + excerpt.length > maxChars) continue;
        matches.push(excerpt);
        usedChars += excerpt.length;
      }
      return matches;
    }

    function summarizeChapters(maxChars = 11000) {
      const charLimit = Math.max(1, Number(maxChars) || 11000);
      if (chapterSummaryCache.has(charLimit)) return chapterSummaryCache.get(charLimit);
      if (!chapters.length) return 'No chapter or page text was available for a book-wide summary.';
      const targetChars = Math.max(1, Math.floor(charLimit / chapters.length));
      const summaries = chapters.map((chapter, chapterIndex) => {
        const chapterPassages = passagesByChapter[chapterIndex];
        const sentences = chapterPassages.flatMap(passage => splitSentences(passage.text)
          .map(text => ({ text: text.trim(), pageNumber: passage.pageNumber })))
          .filter(sentence => sentence.text.length >= 24);
        if (!sentences.length) return `${chapter.title} (pages ${chapter.startPage}-${chapter.endPage}): No readable text extracted.`;

        const selected = [];
        const add = sentence => {
          if (sentence && !selected.some(item => item.text === sentence.text)) selected.push(sentence);
        };
        add(sentences[0]);
        const sentenceScores = sentences.map((sentence, index) => {
          const terms = [...new Set(tokenize(sentence.text).filter(term => !STOP_WORDS.has(term)))];
          const rarity = terms.reduce((total, term) => {
            const frequency = documentFrequency.get(term) || 1;
            return total + Math.log(1 + passages.length / frequency);
          }, 0);
          const properNames = (sentence.text.match(/\b[A-Z][a-z]{2,}\b/g) || []).length;
          const progress = index / Math.max(1, sentences.length - 1);
          const centerBias = 1 - Math.abs(progress - 0.5);
          return { sentence, score: rarity + properNames * 1.5 + centerBias * 2 };
        }).sort((left, right) => right.score - left.score);
        add(sentenceScores[0]?.sentence);
        add(sentenceScores[1]?.sentence);
        add(sentences[sentences.length - 1]);
        const header = `${chapter.title} (pages ${chapter.startPage}-${chapter.endPage}): `;
        const summary = selected.map(item => item.text).join(' ');
        return `${header}${summary}`.slice(0, targetChars);
      });
      const summary = summaries.join('\n\n').slice(0, charLimit);
      chapterSummaryCache.set(charLimit, summary);
      return summary;
    }

    return Object.freeze({
      pageCount: pageTexts.length,
      passageCount: passages.length,
      chapterCount: chapters.length,
      search,
      summarizeChapters
    });
  }

  globalThis.BookContextIndex = Object.freeze({ create });
})();
