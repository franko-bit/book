import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');

function createSubtitleContext() {
  const context = { console, performance };
  runInNewContext(source, context);
  return context;
}

test('formats user and Amani speech as sequential SRT cues with timestamps', () => {
  const { formatVoiceConversationSubtitles } = createSubtitleContext();

  assert.equal(formatVoiceConversationSubtitles([
    { speaker: 'You', text: 'Read this page.', startMs: 1250, endMs: 2500 },
    { speaker: 'Amani', text: 'Of course.', startMs: 3000, endMs: 4100 }
  ]), [
    '1',
    '00:00:01,250 --> 00:00:02,500',
    'You: Read this page.',
    '',
    '2',
    '00:00:03,000 --> 00:00:04,100',
    'Amani: Of course.'
  ].join('\n'));
});

test('formats hour boundaries and assigns a visible duration to live speech', () => {
  const { formatVoiceConversationSubtitles } = createSubtitleContext();

  assert.equal(formatVoiceConversationSubtitles([
    { speaker: 'Book Reader', text: 'Still reading', startMs: 3599990 }
  ], 3600250), [
    '1',
    '00:59:59,990 --> 01:00:00,490',
    'Book Reader: Still reading'
  ].join('\n'));
});

test('returns an empty subtitle file for an empty conversation', () => {
  const { formatVoiceConversationSubtitles } = createSubtitleContext();

  assert.equal(formatVoiceConversationSubtitles([]), '');
  assert.equal(formatVoiceConversationSubtitles([{ speaker: 'Amani', text: '  ' }]), '');
});

test('uses the active Reader Assistant conversation when no timed voice cues exist', () => {
  const context = createSubtitleContext();
  context.window = {
    parent: {
      BookReaderAssistant: {
        state: { active: true },
        getConversationHistory: () => [
          { role: 'user', content: 'What is happening here?' },
          { role: 'assistant', content: 'The character is leaving.' }
        ]
      }
    }
  };

  assert.deepEqual(JSON.parse(JSON.stringify(context.getVoiceConversationSubtitleEntries())), [
    { speaker: 'You', text: 'What is happening here?', startMs: 0, endMs: 1600 },
    { speaker: 'Amani', text: 'The character is leaving.', startMs: 1850, endMs: 3450 }
  ]);
});

test('omits a user turn that is a speech-recognition echo of the preceding Amani reply', () => {
  const context = createSubtitleContext();
  context.window = {
    parent: {
      BookReaderAssistant: {
        state: { active: true },
        getConversationHistory: () => [
          { role: 'user', content: 'Go to page two.' },
          { role: 'assistant', content: 'Sure, navigating to page 2.' },
          { role: 'user', content: 'Sure navigating to page two two.' },
          { role: 'assistant', content: 'Going to page 2.' },
          { role: 'user', content: 'Going to page two.' }
        ]
      }
    }
  };

  const entries = context.getVoiceConversationSubtitleEntries();
  assert.deepEqual(Array.from(entries, entry => `${entry.speaker}: ${entry.text}`), [
    'You: Go to page two.',
    'Amani: Sure, navigating to page 2.',
    'Amani: Going to page 2.'
  ]);
});

test('records playback-relative timing and keeps only heard speech when interrupted', () => {
  const context = createSubtitleContext();
  let now = 1200;
  context.performance = { now: () => now };
  context.updateVoiceConversationControls = () => {};
  const voice = {
    subtitleStartedAt: 1000,
    subtitleEntries: [],
    activeSubtitle: null
  };

  context.startVoiceSubtitle(voice, 'Amani', 'Read this passage.', 10);
  now = 1800;
  context.finishVoiceSubtitle(voice, now, 14);

  assert.deepEqual(JSON.parse(JSON.stringify(voice.subtitleEntries)), [{
    speaker: 'Amani',
    text: 'Read',
    startMs: 200,
    endMs: 800
  }]);
});
