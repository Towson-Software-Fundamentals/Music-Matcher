# Task 9 presentation and demo script

Slide deck: https://claude.ai/artifact/LUGiq5zxsMi8DP37fn9F8f (private until shared from its Share menu). Speaker notes are on each slide. The slide source in `deck/` is a snapshot of that deck; the live copy is the link above.

Target: **22 minutes**, leaving 3 minutes of buffer under the 25-minute limit.

## Who presents what

| Slides / demo | Topic | Presenter |
| --- | --- | --- |
| Slide 1 | Cover and team introduction | Oseje Ehi-Douglas |
| Slide 2 | The goal | Kamryn Johnson |
| Slide 3 | Audience and web platform | Yukta Malla |
| Slide 4 | Main use cases | Kamryn Johnson |
| Slides 5–6 | Front end and architecture | Oseje Ehi-Douglas |
| Slides 7–8 | APIs and adaptability | Billy Mitchell |
| Slide 9 | Quality and privacy | Yukta Malla |
| Slide 10 + live demo | All six demo steps | Billy Mitchell |

## Timing

| Time | Section | Slides |
| --- | --- | --- |
| 0:00–2:30 | Introduction: goal, audience, web app | 1–3 |
| 2:30–5:30 | Main use cases | 4 |
| 5:30–9:30 | Front end and architecture | 5–6 |
| 9:30–13:30 | APIs, adaptability, quality | 7–9 (slide 9 is optional) |
| 13:30–21:30 | Live demo | 10, then the app |
| 21:30–25:00 | Questions | 11 |

If you're running behind at 13:30, skip slide 9 (Quality and privacy) and mention it in one sentence during the demo.

## Demo, step by step (Billy, about 8 minutes)

Before you start, have **two browser windows** open and signed in:

- **Window A:** your main demo account, with a profile and preferences already saved.
- **Window B:** a fresh second account (or a private window) to show signup and profile setup.

You'll compare Window A against a seeded demo persona, so you don't need a second real account for the comparison itself.

### 1. Sign in and set up a profile (about 1 min)

In Window B, show the signed-in dashboard. Create a display name and a unique handle. Point out the comparison-sharing setting: it's on by default and can be turned off here or in Settings.

> Say: “Your handle is how friends find you, a bit like a username on Instagram.”

### 2. Add music (about 2 min)

- Search for an artist (try something popular, like “Taylor Swift”) and add it from the MusicBrainz results.
- Add a genre from the list: all 2,227 MusicBrainz genres are loaded.
- Add a custom entry to show that you can add something the catalog doesn't have.
- Click **Import from Spotify (beta)** only if this account's Spotify email is one of the 5 approved testers. Otherwise point at the button and explain the beta limit.
- Save.

> If MusicBrainz is slow or returns an error, say: “The catalog API is rate-limited to one request per second, so we cache results for 24 hours,” and add a custom entry instead.

### 3. Find a friend (about 1 min)

Switch to Window A. Open the compare screen and look up **`demo_campus_indie`** by exact handle, or find it in the directory.

> Say: “We seeded 12 fictional listener profiles so anyone can try a comparison right away.”

### 4. Compare and see the score (about 2 min)

Run the comparison. Walk through:

- the overlap percentage
- what you both share
- what's unique to each person

Then explain the score in one sentence: “It's the share of items you both have, with artists, genres and songs weighted equally.” Mention that the result is saved as a snapshot, so it doesn't change if someone edits their profile later.

### 5. AI insights (about 1.5 min)

On the saved result, generate AI insights. Read the summary aloud and point out the recommendations. Note that they're labeled as AI suggestions, and the score stays the source of truth.

> Say: “This calls DeepSeek through our own Edge Function. It costs about a fifth of a cent per insight, and both people have to opt in.”

### 6. History and settings (about 30 s)

Open the dashboard to show the saved comparison in history. Open Settings to show the sharing and AI opt-in switches.

## Checklist before class

- [ ] Run the full demo once on **matchmymusic.app** (not localhost) the day before. The README says the live two-account journey hasn't been verified yet.
- [ ] Confirm that `demo_campus_indie` can be compared **and** shows AI insights. If AI says consent is missing, re-run `supabase/seed.sql` on production. The personas were seeded before the AI consent migration (see `docs/DEMO-PERSONAS.md`).
- [ ] Confirm the demo account's AI opt-in is on and it hasn't hit the daily AI limit.
- [ ] Confirm the Spotify demo account is on the beta allowlist, or plan to skip the import.
- [ ] Pre-run one comparison so you have a saved result ready if generating a new one is slow.
- [ ] Record a 2–3 minute screen capture of steps 1–6 as a backup.
- [ ] Turn on browser zoom (about 125%) so the back row can read the screen.
- [ ] Turn off notifications and close unrelated tabs.
- [ ] Share the slide deck with your teammates from its Share menu.

## If something breaks

Don't debug in front of the class. Say “here's a recording from earlier,” play the backup video, and keep talking over it.
