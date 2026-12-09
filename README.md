# ALT Trivia Game

**Live:** https://alt-trivia.cfegela.workers.dev (host screen at [`/host`](https://alt-trivia.cfegela.workers.dev/host))

Multiplayer trivia for the Adirondack Land Trust holiday party. The host puts `/host` on the big screen and players join by scanning the QR code (or visiting `/play?g=CODE`). Players type free-text answers, and Workers AI judges them.

- **Worker + static assets**: `public/` holds the host screen (`host.html`), player phone page (`play.html`) and landing page.
- **Durable Object** (`src/room.ts`): one per game. It holds live state and the player WebSockets, and runs the 60-second timer as an alarm. The server clock is authoritative.
- **D1**: question bank, plus a log of games, answers and final results.
- **Workers AI** (`src/judge.ts`): exact and near-exact matches against `accepted` are scored instantly. Everything else goes to the AI in one batched call per question. If the AI fails, answers are marked "needs ruling" and the host clicks to decide.

## Game rules
- Up to 40 players. Late joiners are allowed (they start at 0).
- 60 seconds per question. The question ends early once every connected player has answered.
- Correct answers score 100 points, plus up to 50 points for speed.
- On the reveal screen the host can click any answer to flip its ruling. Scores update live.
- Host keyboard: **Space / Enter / →** starts the game or goes to the next question.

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
echo "HOST_PIN=1225" > .dev.vars
npm run dev                # http://localhost:8787/host
npm run bots -- --players 40   # load test: 40 bots play a full game
```
Workers AI always calls Cloudflare, even in local dev, so local testing uses a small amount of AI usage.

## Deploy
The D1 database (`alt-trivia`) and the `HOST_PIN` secret already exist. To ship changes:
```sh
npm run deploy
npm run db:migrate:remote        # only when migrations/ changes
npm run questions:remote         # only when questions.json changes
npx wrangler secret put HOST_PIN # to change the host PIN
```

To set up a fresh Cloudflare account instead: run `npx wrangler d1 create alt-trivia`, put the new `database_id` into `wrangler.jsonc`, then run the migrate, questions, secret and deploy steps above.
The join link and QR code are built from whatever domain the page is served on, so adding a custom domain later needs no code changes.
