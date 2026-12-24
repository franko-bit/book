import test from 'node:test';
import assert from 'node:assert/strict';
import { preserveVoiceSystemPrompt } from '../voice-message-window.js';

test('preserves the system prompt and book evidence while limiting voice history', () => {
  const system = { role: 'system', content: 'Book evidence: page 18 says this.' };
  const history = Array.from({ length: 14 }, (_, index) => ({
    role: index % 2 ? 'assistant' : 'user',
    content: `turn ${index + 1}`
  }));

  const messages = preserveVoiceSystemPrompt([system, ...history]);

  assert.equal(messages.length, 12);
  assert.deepEqual(messages[0], system);
  assert.deepEqual(messages.slice(1), history.slice(-11));
});

test('limits message history when no leading system prompt is provided', () => {
  const history = Array.from({ length: 14 }, (_, index) => ({
    role: 'user',
    content: `turn ${index + 1}`
  }));

  assert.deepEqual(preserveVoiceSystemPrompt(history), history.slice(-12));
});
