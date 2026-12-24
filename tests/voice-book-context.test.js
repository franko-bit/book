import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const rulesSource = readFileSync(new URL('../ai-rules/open-book-voice.js', import.meta.url), 'utf8');
const voiceSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const source = `${rulesSource}\n${voiceSource}`;

function createBookContext() {
  const pages = Array.from({ length: 10 }, (_, index) => {
    const pageNumber = index + 1;
    const body = `The author explains why example ${pageNumber} matters to readers. `.repeat(55);
    const marker = pageNumber === 7 ? 'SpecificPageSevenFinalParagraphMarker.' : '';
    return `Page ${pageNumber} opening. ${body}${marker}`;
  });
  const context = {
    console,
    AbortController,
    AbortSignal,
    performance
  };
  runInNewContext(source, context);
  context.pdfState = {
    title: 'Test Book',
    doc: {},
    currentPage: 2,
    pageText: pages
  };
  context.currentDisplayPage = 2;
  context.chatConversation = [];
  return context;
}

test('merges partially loaded page arrays without shifting page indices', () => {
  const context = createBookContext();
  context.pdfState.pageText = ['State page one is complete.', '', 'x'];
  context.fullText = [
    'Fallback page one.',
    'Page two from full text.',
    'A longer page three from full text.',
    'Page four only in full text.'
  ];

  assert.deepEqual(Array.from(context.getVoiceBookPages()), [
    'State page one is complete.',
    'Page two from full text.',
    'A longer page three from full text.',
    'Page four only in full text.'
  ]);
});

test('explicit page questions prioritize and include the requested page content', () => {
  const context = createBookContext();

  const bookContext = context.buildVoiceBookContext('What does page seven say?');
  const requestedPagePosition = bookContext.indexOf('page 7:');
  const currentPagePosition = bookContext.indexOf('Current visible reader page');

  assert.notEqual(requestedPagePosition, -1);
  assert.ok(requestedPagePosition < currentPagePosition);
  assert.match(bookContext, /SpecificPageSevenFinalParagraphMarker/);
  assert.match(bookContext, /page 2:/);
});

test('active read-aloud omits reading state from the AI system prompt', () => {
  const context = createBookContext();
  let readingBlockCalls = 0;
  context.buildPersonaPromptBlock = () => '';
  context.getVoicePersona = () => ({});
  context.getVoiceAccent = () => ({ promptTail: '' });
  context.readVoiceName = () => '';
  context.buildReadingPromptBlock = () => {
    readingBlockCalls += 1;
    return 'Reader position and excerpt';
  };

  const activePrompt = context.buildVoiceSystemPrompt({ reader: { active: true } });
  assert.equal(readingBlockCalls, 0);
  assert.doesNotMatch(activePrompt, /Reader position and excerpt/);

  const inactivePrompt = context.buildVoiceSystemPrompt({ reader: { active: false } });
  assert.equal(readingBlockCalls, 1);
  assert.match(inactivePrompt, /Reader position and excerpt/);
});

test('ordinary voice chat omits book pages while explicit analysis includes them', async () => {
  const context = createBookContext();
  const requests = [];
  context.buildVoiceSystemPrompt = () => 'Reader companion instructions.';
  context.requestVoiceStream = async messages => {
    requests.push(messages);
    return { text: 'I’m here with you.', truncated: false };
  };

  await context.requestVoiceCompletion('How are you?', { bookDiscussion: true });
  assert.doesNotMatch(requests[0][0].content, /Evidence from the book|SpecificPageSevenFinalParagraphMarker/);

  await context.requestVoiceCompletion('Explain page seven to me.', { bookDiscussion: true });
  assert.match(requests[1][0].content, /Evidence from the book/);
  assert.match(requests[1][0].content, /SpecificPageSevenFinalParagraphMarker/);
});

test('active read-aloud state alone does not block a user question from reaching the AI', async () => {
  const context = createBookContext();
  const requests = [];
  context.requestVoiceStream = async (messages, options) => {
    requests.push({ messages, options });
    return { text: 'I can answer that.', truncated: false };
  };
  context.buildVoiceSystemPrompt = () => 'Reader companion instructions.';
  context.voiceFixture = {
    enabled: true,
    bookDiscussion: true,
    reader: { active: true }
  };
  runInNewContext('voiceConversation = voiceFixture;', context);

  await context.requestVoiceCompletion('How are you?', { bookDiscussion: true });

  assert.equal(requests.length, 1);
  assert.equal(requests[0].options.readingTurn, false);
  assert.equal(requests[0].messages.at(-1).content, 'How are you?');
});

test('proactive voice turns do not attach book pages', async () => {
  const context = createBookContext();
  let request;
  context.buildVoiceSystemPrompt = () => 'Reader companion instructions.';
  context.requestVoiceStream = async messages => {
    request = messages;
    return { text: 'I noticed something interesting.', truncated: false };
  };

  await context.requestVoiceCompletion('[App cue: the reader has been quiet.]', {
    bookDiscussion: true,
    proactive: true
  });

  assert.doesNotMatch(request[0].content, /Evidence from the book|SpecificPageSevenFinalParagraphMarker/);
});
