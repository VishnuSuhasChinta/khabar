# Khabar · demo video script (≤ 3:00)

**Goal:** show the product working, by voice, in mixed Telugu/Hindi/English. Record the phone screen (or Chrome DevTools in mobile view) plus your voice. Upload to YouTube as **Unlisted**.

## Before you record

1. Put your Sarvam key in `.env` (`SARVAM_API_KEY=...`) so mixed speech works. Without a key, use Chrome and set the top-bar language to match what you speak.
2. `npm start`, then open `http://<your-laptop-ip>:8080` on your phone. Mic access needs HTTPS or localhost. The easiest option is to record on the laptop in Chrome with DevTools device mode (iPhone 12 Pro). To use a real phone, run `npx localtunnel --port 8080` or `cloudflared tunnel --url http://localhost:8080` to get an HTTPS link.
3. Have a second person play the doctor (or play a recorded clip from another phone).
4. Have a second browser profile or phone ready as "the next relative".

## Shot list

| Time | Screen | What you say / do |
|---|---|---|
| 0:00–0:15 | Title card, or you at a hospital-like chair | "When my grandmother was admitted, five of us took turns at the bed. The doctor came once a day, and whoever was there had to call everyone else. Things got lost. Khabar fixes that, by voice." |
| 0:15–0:35 | Home → **Start a hospital stay** | Hold the mic: *"Patient Lakshmi Devi, City General Hospital, ward 4B, bed 12."* Fields fill in. Tap Create. Show the 6-digit code and tap **Share on WhatsApp** (show the message, don't send). |
| 0:35–1:10 | **Doctor is here** | Show the consent screen in Telugu. Say the line to the "doctor". Tap **Doctor said yes**. The doctor speaks a mixed sentence, e.g. *"Insulin 8 units dinner mundu ivvandi. Repu morning 9 baje CT scan undi, raatri 10 tarvata emi tinakudadu. Fever 101 kanna ekkuva aithe nurse ki cheppandi."* Tap stop. |
| 1:10–1:35 | Note result | Point out: sorted into **What is due / Watch for / Medicines**. **Check** chips on every number. **Confirm with nurse** on the insulin line. Tap **▶ Play** on the CT line and let it play the doctor's own words. |
| 1:35–1:55 | **Tell what doctor said** (hold mic) | As a different relative: *"Doctor garu insulin 6 units ani cheppinattu gurtu."* Show the red **These notes do not match** banner: "Khabar won't pick one. It tells us to ask the nurse." |
| 1:55–2:20 | Second phone/profile: **Join with code** | Enter the code. Show **Since you were last here**. Tap **Ask**, hold the mic: *"Scan eppudu?"* The answer comes from the notes with a Play button. Then ask something not in the notes: *"Can she eat biryani?"* or *"Physiotherapy eppudu?"* → **"This is not in the family's notes. Please ask the nurse."** |
| 2:20–2:35 | **Leaving** | Hold the mic: *"Nanna-amma ki dinner 8 ki ayyindi, CT kosam 10 tarvata emi ivvaledu."* It shows up as a handover note. |
| 2:35–2:50 | Airplane mode (optional) | Record something while offline → **Saved on this phone**. Turn the network back on → **A saved recording was uploaded.** |
| 2:50–3:00 | Closing card | "Khabar only writes down what was said. It never gives medical advice, never changes a number, and never picks between two instructions. Every family member hears the doctor, even if they weren't in the chair." |

## Tips

- Keep it under 3:00. Speed up the waiting parts 2×.
- Show the language toggle (EN / తెలుగు / हिंदी) once.
- If live speech-to-text misreads something during the take, keep it in. A **Not sure** chip or a **Check** chip shows the safety design working.
