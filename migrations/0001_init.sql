CREATE TABLE questions (
  id          INTEGER PRIMARY KEY,
  category    TEXT    NOT NULL,              -- 'History' | 'Flora & Fauna' | 'Geology'
  prompt      TEXT    NOT NULL,
  answer      TEXT    NOT NULL,              -- canonical answer shown at reveal
  accepted    TEXT    NOT NULL DEFAULT '[]', -- JSON array of alternate answers that count as exact matches
  notes       TEXT    NOT NULL DEFAULT '',   -- guidance for the AI judge
  source      TEXT,                          -- where the fact came from
  sort_order  INTEGER NOT NULL DEFAULT 0,
  active      INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE games (
  code        TEXT PRIMARY KEY,
  created_at  INTEGER NOT NULL,
  started_at  INTEGER,
  finished_at INTEGER
);

CREATE TABLE answers (
  game_code    TEXT    NOT NULL,
  question_id  INTEGER NOT NULL,
  player_id    TEXT    NOT NULL,
  player_name  TEXT    NOT NULL,
  answer       TEXT    NOT NULL,
  verdict      TEXT    NOT NULL,             -- correct | incorrect | pending
  judged_by    TEXT    NOT NULL,             -- match | ai | host | none
  points       INTEGER NOT NULL,
  submitted_at INTEGER NOT NULL,
  PRIMARY KEY (game_code, question_id, player_id)
);

CREATE TABLE results (
  game_code   TEXT    NOT NULL,
  player_id   TEXT    NOT NULL,
  player_name TEXT    NOT NULL,
  score       INTEGER NOT NULL,
  rank        INTEGER NOT NULL,
  PRIMARY KEY (game_code, player_id)
);
