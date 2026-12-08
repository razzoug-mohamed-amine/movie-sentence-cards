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

## Tech

One file, `index.html`: plain HTML, CSS and JavaScript, no framework and no build step.

It was made as a Claude artifact. Inside Claude it uses Claude's hosted database (per-user progress), text-to-speech and Claude translations. Opened anywhere else, it falls back to the browser's localStorage: progress stays on that device, and the voice and Claude translations are off.

## Try it

Open `index.html` in a browser and upload `test/office-10.srt` (10 lines) or `test/office-test.srt` (72 lines).
