# AI behavior rules

These browser-loaded JavaScript files contain the editable prompt, persona, and command-matching rules. Edit the values in the relevant file; leave the application code responsible for applying them.

- `landing-book-finder.js` — landing-page Book Finder greeting and conversation prompt. Its search/discovery boundary applies only to the landing assistant.
- `open-book-assistant.js` — page/book question and navigation patterns, Reader voice command vocabulary, and book-evidence/response instructions for the Reader assistant and Understanding page.
- `open-book-voice.js` — opened-book voice companion identity, response instructions, book-discussion behavior, and special-turn rules.

The opened-book Reader, Reader voice assistant, and Understanding page are separate experiences. The landing Book Finder rules do not control or configure them.

The command patterns determine which phrases are recognized; command effects are implemented in `voice-reader-control.js`, `book-reader-assistant.js`, and `book-reader.html`. For example, browser TTS and scrolling behavior belong to the Reader, not to the prompt text.

The conversational TTS provider is selected in each experience’s rules file; it currently defaults to ElevenLabs. Browser speech is retained as a fallback for assistant replies. Book-page read-aloud remains on the Reader’s existing browser TTS path.
