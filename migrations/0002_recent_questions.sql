CREATE TABLE IF NOT EXISTS recent_questions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  category   TEXT    NOT NULL,
  prompt     TEXT    NOT NULL,
  answer     TEXT    NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_recent_questions_created ON recent_questions (created_at DESC);
