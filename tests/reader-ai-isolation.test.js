import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const voiceSource = readFileSync(new URL('../voice-conversation.js', import.meta.url), 'utf8');
const readerHtml = readFileSync(new URL('../book-reader.html', import.meta.url), 'utf8');

test('Reader loads reading support without loading the legacy AI chat controller', () => {
  assert.match(readerHtml, /<script src="reader-progress\.js"><\/script>/);
  assert.ok(readerHtml.indexOf('/ai-rules/open-book-assistant.js')
    < readerHtml.indexOf('voice-reader-control.js'));
  assert.ok(readerHtml.indexOf('/ai-rules/open-book-voice.js')
    < readerHtml.indexOf('voice-conversation.js'));
  assert.doesNotMatch(readerHtml, /<script src="chat\.js"><\/script>/);
  assert.doesNotMatch(readerHtml, /chat\.js/);
});

test('Reader voice completion is blocked before any AI endpoint request', async () => {
  const start = voiceSource.indexOf('async function requestVoiceStream(');
  const end = voiceSource.indexOf('function buildVoiceSystemPrompt(', start);
  let requests = 0;
  const context = {
    window: { location: { pathname: '/book-reader.html' } },
    fetch: async () => {
      requests += 1;
    }
  };
  runInNewContext(voiceSource.slice(start, end), context);

  await assert.rejects(
    context.requestVoiceStream([], {}, 100),
    /AI analysis is available on the Understanding page/
  );
  assert.equal(requests, 0);
});
