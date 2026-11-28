# Khabar · the family's running note from the hospital bed

**Theme: Healthcare access** · Built for *India Runs on Voice* (Scaler × Wispr Flow)

When someone in an Indian family is admitted to hospital, relatives take turns sitting by the bed. The doctor's round happens once, with whoever is in the chair, and the next relative usually never hears what was said. Khabar keeps **one running note for the whole family**. Each person who arrives sees what the doctor said, what is due next and what to watch for. Everything is done **by speaking**, in Telugu, Hindi, Indian English or any mix of them.

The doctor never has to touch the app.

## What you can do by voice

| Today, people… | With Khabar you… |
|---|---|
| Call five relatives one by one to repeat what the doctor said | Tap **Doctor is here**, ask permission, and the round is recorded and turned into a short note |
| Forget half of it by evening | **Hold the mic** and say what the doctor told you, in any language mix |
| Type questions into WhatsApp and wait | Ask **"Scan eppudu?"** by voice and get the answer from the saved notes only |
| Leave a paper slip for the next person | Say a **handover note** when you leave |
| Fill in patient details | Say "Lakshmi Devi, City General, ward 4B, bed 12" to start a stay |

The next relative opens the shared link (or enters the 6-digit code from WhatsApp) and sees **"Since you were last here"**.

## Safety rules (enforced in code, not just in the prompt)

Khabar only writes down what was said. A plain-code guard (`lib/safety.js`) runs on every note line:

1. **No source, no line.** Every line must point to the transcript segment it came from. Lines without one are dropped.
2. **Numbers must have been heard.** If a line has a number that is not in the audio transcript (as digits or as a spoken word like *rendu* / *do* / *two*), the line is marked **Not sure** with a warning.
3. **Every number, time and dose gets a "Check" chip**, and every line has a ▶ **Play** button that plays the original words.
4. **Every medicine line says "Confirm with nurse".**
5. **Conflicts are shown, never resolved.** If two notes mention the same medicine or test with different numbers (e.g. insulin 8 units vs 6 units), both are flagged and the family is asked to check with the nurse.
6. **Questions are answered only from saved notes.** If the answer isn't there: *"This is not in the family's notes. Please ask the nurse."* Any number in an AI answer that isn't in the cited notes causes the answer to fall back to showing the notes themselves.

## Run it (no keys needed)

Requires Node 20+. There are **no dependencies** to install.

```bash
git clone <this repo>
cd khabar
npm start          # or: node server.js
# open http://localhost:8080
```

Or with Docker:

```bash
docker compose up --build
# open http://localhost:8080
```

With no keys, Khabar runs in **demo mode**:
- Speech is shown live using the browser's own speech recognition (Chrome / Edge / Android Chrome). The audio is still recorded and saved.
- Note lines are your **exact sentences**, sorted into sections by Telugu / Hindi / English keyword rules (`lib/rules.js`).
- Questions are answered with multilingual keyword search over the notes (`lib/ask.js`).
- Tap **Try a sample stay** on the home screen to see a filled-in note without a microphone.

### Live mode (Sarvam)

Copy `.env.example` to `.env` and set `SARVAM_API_KEY`. Then:
- Audio is transcribed by **Sarvam `saaras:v3`** in `codemix` mode (Telugu + Hindi + English in one sentence), with timestamps so each note line plays back exactly the right part of the recording. Long doctor rounds are recorded in 25-second chunks to fit the real-time API.
- One AI step (**Sarvam `sarvam-105b`** by default, any OpenAI-compatible model via `LLM_*`) turns the transcript into the note with a fixed JSON format and strict rules (`NOTE_PROMPT` in `lib/ai.js`).
- If either AI call fails, Khabar falls back to the demo-mode path, and the recording is never lost.

| Variable | Default | Purpose |
|---|---|---|
| `SARVAM_API_KEY` | *(empty → demo mode)* | Sarvam speech-to-text and chat |
| `SARVAM_STT_MODEL` | `saaras:v3` | Speech-to-text model (`saaras:v4` also works) |
| `SARVAM_STT_MODE` | `codemix` | `transcribe`, `codemix`, `verbatim`, `translit`, `translate` |
| `LLM_MODEL` | `sarvam-105b` | Model for the note step |
| `LLM_BASE_URL` / `LLM_API_KEY` | Sarvam | Use any OpenAI-compatible endpoint instead |
| `PORT` | `8080` | |
| `DATA_DIR` | `./data` | Where stays (JSON) and audio are saved |

## Works with no signal

Hospital wards often have poor signal. Recordings made offline are kept on the phone (IndexedDB) and uploaded automatically when the phone is back online. The app shell is cached by a service worker, so Khabar opens without signal. Uploads are idempotent, so a retried upload never creates a duplicate note.

## How it is built

```
Phone (mobile web app, no install)
  ├─ MediaRecorder → audio chunks (≤25 s)          ── offline? → IndexedDB queue
  ├─ Browser speech recognition (live text, demo)
  ▼
Node server (server.js, zero dependencies)
  ├─ Sarvam speech-to-text  saaras:v3, codemix, timestamps
  ├─ Note step              sarvam-105b, JSON, strict rules   (fallback: keyword rules)
  ├─ Safety guard           lib/safety.js  (sources, numbers, checks, nurse, conflicts)
  └─ One JSON file per stay + audio files   (DATA_DIR)
```

```
server.js          HTTP API + static files
lib/ai.js          Sarvam STT, the note prompt, Q&A prompt
lib/safety.js      The guard: drop unsourced lines, verify numbers, Check chips, conflicts
lib/rules.js       Telugu/Hindi/English keyword rules (demo mode and fallback)
lib/ask.js         Answer questions only from the saved notes
lib/text.js        Indic digits, spoken number words (en/hi/te), tokenizing
lib/store.js       File storage, one JSON per stay
public/            The mobile web app (vanilla JS, PWA)
test/              node --test
```

### API

| Method | Path | |
|---|---|---|
| `GET` | `/api/config` | live/demo mode |
| `POST` | `/api/stays` | create a stay → 6-digit code |
| `GET` | `/api/stays/:code` | the whole note, with conflicts |
| `POST` | `/api/audio` | upload one audio chunk (raw body) |
| `POST` | `/api/stays/:code/entries` | add a doctor round / retelling / handover |
| `POST` | `/api/stays/:code/ask` | answer a question from the notes |
| `POST` | `/api/parse-stay` | patient / hospital / ward / bed from speech |
| `POST` | `/api/transcribe` | short clip → text (live mode) |
| `POST` | `/api/sample` | create a sample stay |

## Tests

```bash
npm test
```

They cover the guard (dropping unsourced lines, catching changed numbers, Telugu and Devanagari digits, spoken number words), conflict detection, the multilingual rules, and question answering.

## Known limits

- **Speaker labels.** Sarvam's diarization (telling the doctor apart from family) is only in its batch API. This build uses the real-time API, so lines are labelled by *how* they were added (doctor's round vs. told by family) rather than by speaker.
- **Demo-mode live text** depends on the browser. Chrome handles one language at a time (the language you pick in the top bar). Mixed speech needs the Sarvam key.
- **Access is by code.** Anyone with the 6-digit code can read and add to a stay. That's fine for a pilot. A real launch needs phone-number sign-in and a way to expire stays.
- Not a medical device. Khabar never gives medical advice.

## License

MIT
