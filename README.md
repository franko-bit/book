# Reader AI Stack Setup

This project uses the following core technologies:

- `PDF.js` for PDF rendering and text extraction
- `MonkeyOCRv2` for scanned/image-only PDF OCR
- `Piper` for local text-to-speech playback

## Download / Integration

### PDF.js

You can include PDF.js from a CDN or download it locally.

CDN example:
```html
<script src="https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.6.172/pdf.min.js"></script>
<script>pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.6.172/pdf.worker.min.js';</script>
```

If you want a local copy, download the PDF.js distribution from https://mozilla.github.io/pdf.js/getting_started/ and place the files in your project.

### MonkeyOCRv2

`MonkeyOCRv2` is an OCR model/service. The model weights and inference code can be downloaded from the Hugging Face model hub at `https://huggingface.co/models`.

Example workflow:
- Render the PDF page to a canvas with `PDF.js`
- Export the image using `canvas.toDataURL()` or `canvas.toBlob()`
- Send the image to `MonkeyOCRv2` for OCR
- Store the returned text by page

Typical download approach:
```bash
pip install huggingface_hub
huggingface-cli login
huggingface-cli repo clone <MODEL_ID>
```

If the model is not a repo, use the `huggingface_hub` Python client to fetch weights or inference files.

### Piper TTS

Piper uses a pretrained ONNX voice locally. The supported audiobook presets are `lessac` (medium/high), `ryan` (medium/high), and `amy` (medium). Review the voice model card before commercial use.

Install the Python dependencies and start the local service:

```bash
pip install -r local_inference/requirements.txt
python download_piper_voice.py --voice lessac --quality high
uvicorn local_inference.app:app --host 127.0.0.1 --port 8000
```

To choose another voice, use `--voice ryan --quality high` or `--voice amy --quality medium`. The default model path is `local_inference/voices/reader01/en_US-lessac-high.onnx`; set `PIPER_MODEL` before starting Uvicorn if you download to another location. The matching JSON file is downloaded beside the model.

Check the service with `http://127.0.0.1:8000/health`, then start the Node backend in a second terminal:

```bash
npm install
npm start
```

The existing Node `/api/tts` endpoint uses Piper by default (`TTS_PROVIDER=piper`) and forwards the generated WAV to the reader. Generated WAV files are cached in `local_inference/generated/` by voice model and text hash. Set `TTS_PROVIDER=elevenlabs` only when you explicitly want the cloud provider.

The default Piper settings are tuned for calm reading: `PIPER_LENGTH_SCALE=1.08` slows the narration slightly, while the noise settings preserve natural variation. Adjust `PIPER_LENGTH_SCALE` between `1.0` and `1.2` if you want faster or more relaxed pacing. Restart the Python service after changing these values.

## Deploy to Render

The included `render.yaml` creates two services:

- `book-reader`: the public Node reader
- `piper-tts`: the private Python Piper service

Create a new Render Blueprint from this repository. Render will build the Piper service, download Lessac High, and connect the Node service to Piper through `LOCAL_TTS_URL`. Add `GROQ_API_KEY` and the Cloudinary values as secret environment variables in Render; `.env` is not uploaded automatically.

The free plan has limited CPU and services can spin down when idle, so first audio may take longer. Its filesystem is ephemeral, meaning generated audio cache can be lost after a redeploy. Use a paid persistent disk or external object storage when you need durable audiobook caching.

## Groq API

This project uses Groq for AI question answering. The API key is stored in `.env`.

To start the backend server:
```bash
npm install
npm start
```

The frontend calls `/api/groq` and the backend forwards requests to Groq with the key.

## Chat-first experience

The reader opens on a chat-style home with shortcuts for the book library, reading help, speaking practice, and continuing a recent PDF. Reading and speaking actions stay in the conversation; choosing a book opens the existing reader. The chat supports simple explanations, comprehension questions, learner-written summaries, and speaking prompts for storytelling, teaching, opinions, defending an opinion, and real-life application. Activities can use the selected book when requested; general topics stay independent of it. All chat requests, including text and images, use the server-side `/api/chat` NVIDIA endpoint and require `NVIDIA_API_KEY`. NVIDIA replies stream into the chat as they arrive; interrupted responses remain visible, and temporary provider failures trigger a short cooldown rather than repeated slow requests. Chat failures are reported rather than silently switching providers. NVIDIA settings can be set in `.env` using the names in `.env.example`. Other legacy Groq-backed endpoints remain separate. Book-specific questions send the current page excerpt and selected text to NVIDIA; PDF uploads may also be sent to Cloudinary when configured.

The chat can attach JPEG, PNG, or WebP images, such as a photographed book page or diagram. Images are resized in the browser (up to 1024 pixels on the longest side and 2 MB) and sent to NVIDIA for the current request. Images are not stored in chat history or uploaded to Cloudinary by this feature.

Timed public-speaking practice includes optional preparation time, a practice timer, browser captions where supported, and optional recording when browser permissions allow it. Recording is off by default. When a learner explicitly opts in for a microphone exercise, an audio-only recording is sent to Groq's Whisper transcription service for a transcript and word timestamps; the app server processes it in memory and does not save it. The report can estimate speaking pace and pauses from those timestamps and assess clarity and structure from the transcript. These are estimates, not pronunciation, confidence, emotion, or vocal-quality analysis, and recognition accuracy varies with the microphone, language, accent, and background noise. The learner can replay and download the recording from the report; it is held in the current page and released when they leave. Camera-only recordings remain local and are not analyzed or uploaded. Reading positions and completed-session details are stored locally in the browser. Recent uploaded PDFs also need to remain available to the Node server to resume.

The home page is a focused communication-practice app with Public Speaking and Professional Communication catalogs. Learners choose a skill, scenario, focus, and experience level, then practice through a turn-based AI role-play or type responses. The home page’s **Talk with AI by voice** button opens a dedicated, full-screen voice room with an animated waveform; it starts listening automatically and offers microphone and end controls. The learning chat’s voice suggestion opens the same voice-only screen. Practice role-plays and their feedback use the server-side `/api/groq` endpoint and require `GROQ_API_KEY` (or `GROQ_API_KEY_BACKUP`); general learning chat uses `/api/chat` and `NVIDIA_API_KEY`. Voice turns use a short, dedicated `/api/chat/voice` route: it tries the configured Groq text model first and falls back to NVIDIA with thinking disabled and a short timeout. Interrupting a voice reply aborts its in-flight request without putting NVIDIA into a cooldown; general chat keeps its existing NVIDIA behavior. API credentials are not entered or stored in the browser. Voice conversation uses browser speech recognition for learner turns and browser speech synthesis for spoken replies. Replies stream sentence-by-sentence; early partial text can start speaking before a sentence ends. Learners can speak over the AI to interrupt; when speech-boundary events are available, the conversation context keeps only the portion already spoken. Turn-taking uses browser speech recognition rather than semantic pause detection. Browser support and recognition data handling vary; the browser or its speech provider may process voice under its own policies, and the recognized transcript/context is sent to the configured Groq or NVIDIA service. The practice app does not save microphone audio. Practice history and preferences are stored locally; conversation transcripts are kept only for the current page and are not saved to history. Feedback assesses text evidence only: vocal delivery, pace, pauses, and body language are not analyzed.

Public-speaking exercises also use explicit voice-only, camera-only, or voice-and-camera modes. Setup explains the required permissions and shows a camera preview when needed; learners can pause or stop, request an optional transcript-based live coaching tip, and review their performance. Local recording for replay/download is a separate opt-in from sending the recording to Groq for transcription and timing estimates; opting into local recording alone never uploads audio. Storytelling reports compare the original recording and captions with an AI-edited version that preserves meaning and improves grammar, punctuation, and spoken flow; wording and punctuation edits are highlighted. The edited story is narrated through the configured speech service and shown with captions. When both recordings are available, the browser compares their audio locally and describes differences in voice level, pitch, pace, pauses, and rhythm in everyday language; the audio is not uploaded for these comparisons. Because the improved story is read by a generated voice, its differences do not show that the learner’s own delivery changed. The app does not judge pronunciation or infer emotion from tone. The original recording is optional, can be played and downloaded from the report, and is not retained by the practice app; external AI and speech services may have their own processing and retention policies. When audio analysis is opted in for voice-and-camera sessions, only audio is sent for transcription, never video. Camera exercises provide a preview and self-reflection, not automated gaze, posture, gesture, movement, expression, or emotion analysis. Speech-recognition support and data handling depend on the browser.

The original book library and PDF reader remain available through the Library tab within the communication app. The old `/reader` URL redirects to the unified learning home so stale reader links do not restore the retired layout. The Library tab opens the redesigned, searchable book shelf. Selecting a book opens the full PDF/text reader inline on the same practice page, with its reader controls and contextual tools, and provides a button to return to the library. Opened book files are saved in the browser Cache API when storage is available, so later visits can reuse them without another download.

## Notes

- `PDF.js` is the only actual downloaded JavaScript library included in the frontend.
- `MonkeyOCRv2` is an external OCR model and requires model integration; Piper runs locally through `local_inference/app.py`.
- The chat-first home is implemented in `chat.js`; the reader and its PDF UI remain in `indx.html`.
