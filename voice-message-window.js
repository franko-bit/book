function preserveVoiceSystemPrompt(messages, limit = 12) {
  const incoming = Array.isArray(messages) ? messages : [];
  const hasSystemPrompt = incoming[0]?.role === 'system';
  const systemPrompt = hasSystemPrompt ? [incoming[0]] : [];
  const conversation = incoming.slice(systemPrompt.length).filter(message => message?.role !== 'system');
  const historyLimit = Math.max(0, limit - systemPrompt.length);
  const recent = historyLimit > 0 ? conversation.slice(-historyLimit) : [];
  return [...systemPrompt, ...recent];
}

export { preserveVoiceSystemPrompt };
