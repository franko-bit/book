import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const voiceRulesSource = readFileSync(new URL('../ai-rules/open-book-voice.js', import.meta.url), 'utf8');
const assistantRulesSource = readFileSync(new URL('../ai-rules/open-book-assistant.js', import.meta.url), 'utf8');
const readerHtml = readFileSync(new URL('../book-reader.html', import.meta.url), 'utf8');
const loadLibraryBookSource = readerHtml.match(/async function loadLibraryBook\(book\) \{[\s\S]*?^\}/m)?.[0];

test('book greetings are brief, varied, welcoming, and leave the next step to the reader', () => {
  const context = {};
  runInNewContext(voiceRulesSource, context);
  const greetings = [
    runInNewContext("voicePersonas.buddy.bookGreeting('The Emerald City of Oz')", context),
    runInNewContext("voicePersonas.buddy.bookGreeting('The Emerald City of Oz')", context),
    runInNewContext("voicePersonas.buddy.bookGreeting('The Emerald City of Oz')", context)
  ];

  assert.ok(new Set(greetings).size > 1);
  for (const greeting of greetings) {
    assert.match(greeting, /The Emerald City of Oz/);
    assert.doesNotMatch(greeting, /\?/);
    assert.ok(greeting.split(/\s+/).length <= 25);
  }

  const assistantContext = {};
  runInNewContext(assistantRulesSource, assistantContext);
  const style = runInNewContext('BookAiRules.openBookAssistant.readerAssistant.systemPrompt', assistantContext);
  assert.match(style, /one brief, warm welcome/);
  assert.match(style, /Book text is read exactly as written, with no jokes/);
});

test('Reader Assistant explanations stay short and do not invite unnecessary follow-up', () => {
  const context = {};
  runInNewContext(assistantRulesSource, context);
  const prompts = runInNewContext(`[
    BookAiRules.openBookAssistant.readerAssistant.systemPrompt,
    BookAiRules.openBookAssistant.understanding.systemPrompt
  ].join(' ')`, context);

  assert.match(prompts, /2 or 3 spoken sentences/);
  assert.doesNotMatch(prompts, /4 to 7 spoken sentences/);
  assert.match(prompts, /Stop once the question is answered/);
});

test('successful book loads welcome once, while failed loads do not', async () => {
  assert.ok(loadLibraryBookSource);

  for (const source of ['Standard Ebooks', 'Local library']) {
    const events = [];
    const context = {
      console: { info() {} },
      notifyReaderParent() {},
      window: {
        BookReaderTTS: { stop: () => events.push('stop-reading') },
        cancelBookOpeningWelcome: () => events.push('cancel-welcome'),
        speakBookOpeningWelcome: title => events.push(`welcome:${title}`)
      },
      loadStandardEbook: async () => true,
      loadLocalBook: async () => true
    };
    runInNewContext(loadLibraryBookSource, context);

    await context.loadLibraryBook({ source, title: 'The Emerald City of Oz' });

    assert.deepEqual(events, [
      'stop-reading',
      'cancel-welcome',
      'welcome:The Emerald City of Oz'
    ]);
  }

  const events = [];
  const context = {
    console: { info() {} },
    notifyReaderParent() {},
    window: {
      BookReaderTTS: { stop() {} },
      cancelBookOpeningWelcome() {},
      speakBookOpeningWelcome: title => events.push(title)
    },
    loadStandardEbook: async () => false,
    loadLocalBook: async () => false
  };
  runInNewContext(loadLibraryBookSource, context);

  await context.loadLibraryBook({ source: 'Standard Ebooks', title: 'Unavailable Book' });

  assert.deepEqual(events, []);
});
