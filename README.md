# Movie Sentence Cards

Learn English from the films you love, so you can watch them without subtitles.

Upload a film's English subtitle file (.srt or .vtt). The app splits it into chapters (20 minutes by default) and turns every line of dialogue into a flashcard. Each chapter is a small game: **Sort → Learn → Exam → Watch it**.

## Features

- **Sort** sentences in rounds of 25: *I don't know it* / *I understand it but can't write it* / *I know it*. Known sentences go to a personal bank and never come back, in any film.
- **Levels**: Discover (flip card, translation, key phrases, "practise saying it" slow / medium / loud), then Practice (meaning, listening, building the sentence, filling the gap, writing).
- **Writing practice** based on research: look-cover-write, dictation, translate back, word-by-word correction, a spelling drill for tricky words, and a scene rewrite (dictogloss).
- **Exam** per chapter (90% to pass), then **Watch it**: watch the chapter without subtitles and rate how much you understood.
- **Phrase bank**, **My progress** page (XP, streak, 7-day chart), private chapter notes.
- **Free translations**: add a subtitle file in your language (matched by time, with automatic time-shift fix), paste the answer of any AI using the built-in prompt (with notes and key phrases), or use Chrome's built-in translator.

## How it's built

| Part | What |
|---|---|
| Front end | `index.html`: plain HTML, CSS and JavaScript, no framework and no build step |
| Back end | `server.js`: Node.js 22+, no npm packages (`node:http`, `node:sqlite`, `node:crypto`) |
| Database | SQLite, one file: `DATA_DIR/app.db` |
| Login | username + password (hashed with scrypt), session cookie (HttpOnly), 10 failed tries per IP per 15 min |
| Voice | the actor's real voice: the film's sound, taken out in the browser with [Mediabunny](https://mediabunny.dev) (`vendor/`, MPL-2.0) and stored on the server; otherwise the browser's built-in voice, or Claude's voice inside Claude |
| Sync | best: Sync by listening. Whisper ([transformers.js](https://huggingface.co/docs/transformers.js), `vendor/`, Apache-2.0) runs in the browser, writes down every word with its time, and each line is found among the words (exact start and end per line). The model (about 40-80 MB) is downloaded from Hugging Face the first time. Also: automatic sync from where people talk (like ffsubsync), and Sync by tapping |
| Songs | a Songs tab: add lyrics (.lrc with times, or pasted text), one card per line, chorus counted once, the singer's voice from the mp3, and a Fill the lyrics listening game |
| Translations | subtitle file in your language, "Copy the AI prompt" + paste, Chrome's translator, Google Translate link |

The same `index.html` runs in three places and picks its storage by itself:
1. **Inside Claude** (as a Claude artifact): Claude's hosted database, voice and translations.
2. **On your server** (`server.js`): your SQLite database, with login.
3. **Opened as a plain file** or on a static host: the browser's localStorage (this device only).

### Database

```
users    (id, username, pass, created)
sessions (token_hash, user_id, expires)
docs     (user_id, key, value JSON, updated)
```

Each user's progress is a set of JSON documents in `docs`:

| key | holds |
|---|---|
| `m-<movie>` | movie: title, chapters, passed exams, watch scores, notes |
| `p-<movie>-<n>` | the cards of chapter n: sentence, translation, sort answer, learned, review dates, writing level |
| `bank` | My known sentences (shared by all movies) |
| `phrases` | My phrases |
| `tricky` | tricky words for the spelling drill |
| `profile` | XP, streak, daily goal, daily log |

### API

`GET /api/me`, `POST /api/register`, `POST /api/login`, `POST /api/logout`, `GET /api/movies`, `GET|PUT|DELETE /api/doc/<key>`, `GET /health`.

Film audio: `PUT /api/audio/<movie>/chunk?at=<offset>` (5 MB pieces, resumable), `POST /api/audio/<movie>/done?size=<bytes>`, `GET /api/audio/<movie>` (supports Range, so laptop and phone can jump to any line), `DELETE /api/audio/<movie>`. Files live in `DATA_DIR/audio/<user>/<movie>.m4a` (mono AAC 64 kbps, about 30 MB per hour of film).

## Deploy on Hostinger with Coolify

1. In Coolify: **+ New → Application → Private repository (with GitHub App)**, pick `movie-sentence-cards`, branch `main`.
2. **Build pack: Dockerfile.** Port: **3000**.
3. **Storage → Add volume:** destination path **`/data`**. This is where the database and backups live; without it, a redeploy wipes your progress.
4. **Domain:** set yours, for example `https://cards.yourdomain.com` (Coolify gets the HTTPS certificate).
5. **Deploy.** Open the domain and **create your account**. The first account can always be created; after that, sign-up is closed.
6. Optional environment variables:
   - `ALLOW_SIGNUP=true` lets other people create accounts.
   - `BACKUP_DAYS=7` is how many daily backups to keep.

To update later: push to `main` and press **Redeploy** (or turn on auto-deploy).

## Backups and moving to another host

- **Daily backup:** the server writes `/data/backups/app-YYYY-MM-DD.db` once a day and keeps the last 7. Coolify can also back up the `/data` volume to S3.
- **Export / Import:** on *My movies*, **Export my progress** downloads one `.json` with everything (movies, cards, known sentences, phrases, tricky words, XP). On any other copy of the app (another server, Claude, or this browser) log in and press **Import progress**.
- **Copy the database:** copy `/data/app.db` to the new server's `/data`. Accounts come with it.
- **Film audio** is not in the daily backup or the Export file (it can be large). Copy `/data/audio/` too when you move, or add the audio again from the film.

## Run it on your computer

```
node server.js            # Node 22.13 or newer
# open http://localhost:3000
```

Data goes to `./data` (set `DATA_DIR` to change it).

## Try it

Upload `test/office-10.srt` (10 lines) or `test/office-test.srt` (72 lines).
