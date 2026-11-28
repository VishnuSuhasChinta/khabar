# Submission checklist (deadline: 30 Nov, 11:59 pm, one submission only)

| # | Item | Status | What's left for you |
|---|---|---|---|
| 1 | **Code on GitHub**, public, starts with no secret keys | Ready locally | Create a public repo and push. `npm start` works with no `.env`. Never commit `.env`. |
| 2 | **YouTube demo**, ≤ 3 min, public or unlisted | Script ready: `docs/demo-video-script.md` | Record it with your own voice, then upload it as Unlisted. |
| 3 | **Pitch deck PDF**: problem, users, dependencies, launch plan | `docs/Khabar-pitch-deck.pdf` (source: `docs/deck.html`) | Read it through and add team names if you have teammates. |
| 4 | **Live link** (optional bonus) | Not deployed | Optional: deploy the Dockerfile to Render / Railway / Fly with `SARVAM_API_KEY` set as a secret. Mic needs HTTPS, which these platforms give you. |

Rebuild the PDF after editing the deck:

    "C:\Program Files\Google\Chrome\Application\chrome.exe" --headless=new --no-pdf-header-footer --print-to-pdf=docs\Khabar-pitch-deck.pdf docs\deck.html
