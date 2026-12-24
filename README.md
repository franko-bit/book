# YourBook

YourBook is focused on opening and reading books, and helping readers understand them with an AI book companion.

## Run locally

1. Copy `.env.example` to `.env` and add the provider credentials you use.
2. Install the Node dependencies and start the app:

   ```sh
   npm install
   npm start
   ```
3. Open `http://localhost:3000`.

The book catalog and Reader work without a book-upload feature. The server serves existing local PDFs from `uploads/` and book files from the configured catalogs.

## The two experiences

- **Library and Reader:** `/` opens the book library and Book Finder. Selecting a book opens `/book-reader.html`, which handles PDF loading, page navigation, bookmarks, notes, highlights, and reading. Reader playback uses the original extracted book text and ElevenLabs; reading commands do not generate replacement text with AI.
- **Multilingual reading:** Amani asks new readers which language they prefer to speak, remembers that choice on the device, and accepts spoken language changes. Select text and choose a target language to replace it visually in place; original text remains available to restore, and page, paragraph, sentence, chapter, and book translations are kept separate from source content. Amani responds in the selected language; speech uses the configured ElevenLabs voice without changing voices based on that language.
- **AI book companion:** `/book-understanding.html` provides book overviews, explanations, discussion, and answers. The Reader can hand off a selected passage or page for the reader to review; an AI request is sent only after the reader submits it.

The landing Book Finder and voice chat use Groq. The companion uses NVIDIA chat. Set `GROQ_API_KEY` and `NVIDIA_API_KEY` in `.env` for those services. Cloudinary credentials are optional and used to load the configured catalog.

## Text-to-speech

The Node `/api/tts` route uses the configured ElevenLabs voice and model when available, and can fall back to Piper. The conversation language is not sent as ElevenLabs language metadata and does not change the selected voice; only Amani's reply text is synthesized. If server speech fails, browser speech synthesis uses the requested language when the browser exposes a voice for it, without silently using an unrelated language. This fallback is available for Book Finder, Amani, Reader Assistant, and Book Reader playback.

To run Piper locally:

```sh
pip install -r local_inference/requirements.txt
python download_piper_voice.py --voice lessac --quality high
uvicorn local_inference.app:app --host 127.0.0.1 --port 8000
```

In another terminal, set `TTS_PROVIDER=piper` in `.env` and run `npm start`. The default Piper model is `local_inference/voices/reader01/en_US-lessac-high.onnx`. The Render blueprint defaults to ElevenLabs; add `ELEVENLABS_API` and `ELEVENLABS_VOICE_ID` as Render environment secrets. The private Piper service remains configured as a fallback.

## Project structure

- `practice.html` and `book-library.js`: book library and Book Finder.
- `book-reader.html`, `book-reader-tts.js`, `voice-conversation.js`, and `voice-reader-control.js`: Reader, browser TTS, narration, and local voice commands.
- `book-understanding.html` and `book-understanding.js`: AI book companion.
- `reader-understanding-bridge.js`: explicit Reader-to-companion handoff.
- `backend.js`: catalog, book-file, AI, and speech endpoints.
- `local_inference/`: optional Piper speech service.
- `libs/pdfjs/`: bundled PDF.js renderer and worker.

Run the automated checks with:

```sh
node --test tests/*.test.js
```
