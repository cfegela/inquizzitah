# ALT Trivia Game

**Live:** https://alttrivia.org. It's also at https://alt-trivia.cfegela.workers.dev.

Multiplayer trivia for the Adirondack Land Trust holiday party. On the big screen, open alttrivia.org and click **Host a new game**. That creates a room and opens the host screen (`/host?room=<id>`) with a QR code and invite link. Teams scan the QR code (or open the link), enter a team name, wait in the lobby, and type free-text answers, which Workers AI judges.

- **Worker + static assets**: `public/` holds the team phone page (`index.html`) and the host screen (`host.html`).
- **Durable Objects**: `GameRoom` (`src/room.ts`) is one room per game, keyed by its id. It holds live game state and the WebSockets, and runs the question timer (60 seconds, `QUESTION_SECONDS` in `wrangler.jsonc`) as an alarm; the server clock is authoritative. `HostRegistry` (`src/hosts.ts`) is one per host browser and remembers the game it's hosting.
- **D1**: question bank, plus a log of games, answers and final results.
- **Workers AI** (`src/judge.ts`): exact and near-exact matches against `accepted` are scored instantly. Everything else goes to the AI in one batched call per question. If the AI fails, answers are marked "needs ruling" and the host clicks to decide.

## Game rules
- **Rooms:** anyone can host; each game is its own room, so games never block each other. Each browser can host one active game at a time (tracked with an anonymous cookie); hosting again offers to return to the current game or end it and start a new one. The host token is saved in that browser, so the host screen survives a refresh, and the landing page offers **Return to your game**.
- **Ending:** the host can press **End game** at any time. Mid-game it jumps straight to the final results on the big screen and every phone (answers to a question that hasn't been judged yet don't count); then **Close game** sends everyone to a "Game over" card with a button back home. In the lobby, **End game** just closes the room. Teams can **Leave game** from their phone and rejoin later from the invite link as the same team. A team the host removes can't rejoin from that phone. Rooms are wiped automatically 24 hours after their last activity.
- A refresh on a phone rejoins automatically (the team id is saved per room).
- Up to 10 teams (one phone per team), with team names up to 30 characters. Late joiners are allowed (they start at 0).
- 60 seconds per question. The question always runs the full time, so answers are never revealed early; the host can press **End question now** to cut it short.
- Scoring is by place: the first team to answer correctly scores as many points as there were teams when the host pressed **Start game**, the second team one fewer, and so on (never below 1). Wrong or missing answers score 0. A wrong answer doesn't use up a place, and places are settled at the reveal, so the order is by submit time among the correct answers.
- On the reveal screen the host can click any answer to flip its ruling. Scores update live.
- A team whose answer was ruled incorrect can tap **Overrule judge** on its phone during the reveal. That counts the answer as correct and awards the place its submit time earns among the correct answers (teams behind it each drop one place). Once per answer, and not against a ruling the host made; the host can still flip it back.
- Each question first appears on the big screen and every team's phone with the timer stopped; the host clicks **Start timer** when everyone has read it, and answering opens then.
- Host keyboard: **Space / Enter / →** starts the game, starts the timer, or goes to the next question.
- The big screen beeps once a second for the last 10 seconds of each question (browsers only play sound after a click or key press on the page, so the host's **Start game** click turns it on).

## Questions
Edit `questions.json` (`accepted` = alternate spellings for instant matching; `notes` = guidance for the AI judge), then:
```sh
npm run questions:local    # local dev DB
npm run questions:remote   # production DB
```
Games that are already running keep the questions they started with.

## Local dev
```sh
npm install
npm run db:migrate:local && npm run questions:local
npm run dev                # http://localhost:8787
npm run bots -- --players 10   # load test: 10 bots play a full game
```
Workers AI always calls Cloudflare, even in local dev, so local testing uses a small amount of AI usage.

## Deploy
The D1 database (`alt-trivia`) and the custom domain (`alttrivia.org`, in `wrangler.jsonc`) are already set up. To ship changes:
```sh
npm run deploy
npm run db:migrate:remote        # only when migrations/ changes
npm run questions:remote         # only when questions.json changes
```

To set up a fresh Cloudflare account instead: run `npx wrangler d1 create alt-trivia`, put the new `database_id` into `wrangler.jsonc`, then run the migrate, questions and deploy steps above.
