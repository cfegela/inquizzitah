// Replaces the question bank in D1 with the contents of questions.json.
// Usage: node scripts/sync-questions.mjs --local | --remote
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { execFileSync } from 'node:child_process';

const target = process.argv.includes('--remote') ? '--remote' : '--local';
const questions = JSON.parse(readFileSync(new URL('../questions.json', import.meta.url), 'utf8'));

const sql = (v) => (v == null ? 'NULL' : `'${String(v).replaceAll("'", "''")}'`);
const lines = ['DELETE FROM questions;'];
questions.forEach((q, i) => {
  if (!q.prompt || !q.answer || !q.category) throw new Error(`Question ${i + 1} is missing prompt/answer/category`);
  lines.push(
    `INSERT INTO questions (category, prompt, answer, accepted, notes, source, sort_order, active) VALUES (` +
      [sql(q.category), sql(q.prompt), sql(q.answer), sql(JSON.stringify(q.accepted ?? [])), sql(q.notes ?? ''),
       sql(q.source ?? null), i + 1, q.active === false ? 0 : 1].join(', ') + `);`,
  );
});

mkdirSync('.wrangler', { recursive: true });
const file = '.wrangler/questions-sync.sql';
writeFileSync(file, lines.join('\n') + '\n');
console.log(`Syncing ${questions.length} questions (${target})…`);
execFileSync('npx', ['wrangler', 'd1', 'execute', 'inquizzitah', target, '--file', file, '-y'], { stdio: 'inherit' });
