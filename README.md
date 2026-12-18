# Inquizzitah

Multiplayer trivia on Cloudflare Workers, Durable Objects, D1, and Workers AI.

Open the app, click **Start New Game**, and configure your game on the **Game Setup** page:
- **Number of rounds** (1–5) and **questions per round** (5–10)
- **Categories** (History, Geography, Science, Current Events, Music & Film, Local — uses browser geolocation with ZIP code fallback)
- **Difficulty** (Easy, Normal, Hard)
- **Host participation** (**Host will play** in Slot 1, or **Host will not play** as moderator with all 10 slots open)

Submitting the form opens the lobby immediately so the host can share the **Invite Link** or **QR Code** while Workers AI generates each round in the background (fetching fresh BBC & NPR RSS headlines for **Current Events**). Between rounds, everyone sees a **Round Summary & Leaderboard** before the host starts the next round.

- **Worker + static assets**: `public/` holds the unified frontend (`index.html`, `play.js`, `common.js`, `app.css`, and `inquizzitah-logo.jpg`).
- **Workers AI (`src/generate.ts` & `src/judge.ts`)**: generates custom round-by-round trivia questions and judges submitted free-text answers in batched calls, with host ruling overrides and player/team overrule support.
- **Durable Objects**: `GameRoom` (`src/room.ts`) manages live game state, seats 1–10, background generation, WebSockets, and question timer alarms. `HostRegistry` (`src/hosts.ts`) tracks one active hosted game per browser.
- **D1 (`inquizzitah`)**: logs games, answers, and final results (completely separate from `alt-trivia`).

## Local dev
```sh
npm install
npm run db:migrate:local
npm run dev                      # http://localhost:8787
npm run bots -- --players 4 --rounds 2 --qpr 5
npm run bots -- --players 4 --rounds 1 --qpr 5 --moderator
```

## Deploy
Infrastructure is configured for the `inquizzitah` Worker and `inquizzitah` D1 database (`workers.dev`), leaving `alt-trivia` untouched:
```sh
npm run deploy
```
