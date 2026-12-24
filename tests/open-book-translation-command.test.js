import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../ai-rules/open-book-assistant.js', import.meta.url), 'utf8');

function getParser() {
  const context = {};
  runInNewContext(source, context);
  const parseInContext = context.BookAiRules.openBookAssistant.parseTranslationCommand;
  return transcript => {
    const result = parseInContext(transcript);
    return result === undefined ? undefined : JSON.parse(JSON.stringify(result));
  };
}

function getVoiceLanguageParser() {
  const context = {};
  runInNewContext(source, context);
  const parseInContext = context.BookAiRules.openBookAssistant.parseVoiceLanguage;
  return transcript => {
    const result = parseInContext(transcript);
    return result === undefined ? undefined : JSON.parse(JSON.stringify(result));
  };
}

test('spoken language preferences recognize a first choice and explicit changes', () => {
  const parse = getVoiceLanguageParser();
  assert.deepEqual(parse('French'), { label: 'French', code: 'fr-FR' });
  assert.deepEqual(parse('English'), { label: 'English (United States)', code: 'en-US' });
  assert.deepEqual(parse('Let’s speak Kinyarwanda instead'), { label: 'Kinyarwanda', code: 'rw-RW' });
  assert.deepEqual(parse('I prefer Spanish'), { label: 'Spanish', code: 'es-ES' });
  assert.equal(parse('The French translation is lovely.'), null);
});

test('translation commands distinguish page, chapter, paragraph and whole-book scopes', () => {
  const parse = getParser();
  assert.deepEqual(parse('Translate page 5 into French'), {
    type: 'page',
    pageNumber: 5,
    targetLanguage: 'French'
  });
  assert.deepEqual(parse('Could you translate chapter twenty one into Kinyarwanda?'), {
    type: 'chapter',
    chapterNumber: 21,
    targetLanguage: 'Kinyarwanda'
  });
  assert.deepEqual(parse('Translate the last paragraph into Spanish'), {
    type: 'paragraph',
    direction: 'last',
    targetLanguage: 'Spanish'
  });
  assert.deepEqual(parse('Translate the entire book into English (Nigeria)'), {
    type: 'book',
    targetLanguage: 'English (Nigeria)'
  });
});

test('translation commands clarify missing or unsupported target languages', () => {
  const parse = getParser();
  assert.deepEqual(parse('Translate this page'), {
    error: 'Which language should I translate it into?'
  });
  assert.match(parse('Translate this page into Klingon').error, /translation option/);
  assert.equal(parse('What does translate mean?'), null);
});
