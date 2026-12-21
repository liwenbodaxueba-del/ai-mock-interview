'use strict';

const path = require('node:path');
const fs = require('node:fs');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const DATA_DIR = path.join(__dirname, '..', 'data');
fs.mkdirSync(DATA_DIR, { recursive: true });

const db = new DatabaseSync(path.join(DATA_DIR, 'app.db'));
db.exec('PRAGMA journal_mode = WAL;');
db.exec('PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS questions (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL,
  text TEXT NOT NULL,
  dimension TEXT,
  good_points TEXT,
  suggest_seconds INTEGER DEFAULT 90,
  active INTEGER DEFAULT 1,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS rubric (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  weight REAL NOT NULL,
  anchor1 TEXT,
  anchor3 TEXT,
  anchor5 TEXT,
  position INTEGER
);

CREATE TABLE IF NOT EXISTS templates (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  prep_seconds INTEGER DEFAULT 30,
  answer_seconds INTEGER DEFAULT 90,
  question_count INTEGER DEFAULT 3,
  allow_retry INTEGER DEFAULT 0,
  strict_mode INTEGER DEFAULT 1,
  code TEXT UNIQUE,
  created_at TEXT
);

CREATE TABLE IF NOT EXISTS template_questions (
  template_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  position INTEGER DEFAULT 0,
  PRIMARY KEY (template_id, question_id)
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  template_id TEXT NOT NULL,
  student_name TEXT NOT NULL,
  student_no TEXT NOT NULL,
  status TEXT DEFAULT 'in_progress',
  started_at TEXT,
  finished_at TEXT
);

CREATE TABLE IF NOT EXISTS session_questions (
  session_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  PRIMARY KEY (session_id, position)
);

CREATE TABLE IF NOT EXISTS answers (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  question_id TEXT NOT NULL,
  position INTEGER NOT NULL,
  video_file TEXT,
  mime TEXT,
  duration REAL,
  bytes INTEGER,
  interrupted INTEGER DEFAULT 0,
  transcript TEXT,
  asr_status TEXT DEFAULT 'pending',
  metrics TEXT,
  created_at TEXT,
  UNIQUE (session_id, position)
);

CREATE TABLE IF NOT EXISTS scores (
  id TEXT PRIMARY KEY,
  answer_id TEXT NOT NULL,
  dimension TEXT NOT NULL,
  ai_score REAL,
  ai_reason TEXT,
  human_score REAL,
  human_comment TEXT,
  updated_at TEXT,
  UNIQUE (answer_id, dimension)
);

CREATE TABLE IF NOT EXISTS answer_summaries (
  answer_id TEXT PRIMARY KEY,
  total REAL,
  percent REAL,
  skeleton TEXT,
  flags TEXT,
  model TEXT,
  created_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_answers_session ON answers(session_id);
CREATE INDEX IF NOT EXISTS idx_sessions_template ON sessions(template_id);
`);

/* Migrations: interview kind (school = admissions, job = hiring) landed after v1. */
function ensureColumn(table, column, definition) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!cols.some((c) => c.name === column)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
  }
}

ensureColumn('questions', 'kind', "TEXT DEFAULT 'school'");
ensureColumn('rubric', 'kind', "TEXT DEFAULT 'school'");
ensureColumn('templates', 'kind', "TEXT DEFAULT 'school'");

/* lock_pool = 1 marks a template whose questions are a fixed script in a fixed order
   (no sampling, no bank repair) — used by cohort-specific interview sets. */
ensureColumn('templates', 'lock_pool', 'INTEGER DEFAULT 0');

/* Catalogue: what the candidate is interviewing for, chosen at the door instead of
   typing a magic code. A programme (school + degree + name) or a company (industry +
   name) may own a template; without one it falls back to that kind's general room. */
db.exec(`
CREATE TABLE IF NOT EXISTS programmes (
  id TEXT PRIMARY KEY,
  school TEXT NOT NULL,
  degree TEXT NOT NULL,
  name TEXT NOT NULL,
  template_id TEXT,
  active INTEGER DEFAULT 1,
  created_at TEXT,
  UNIQUE (school, degree, name)
);
CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY,
  industry TEXT NOT NULL,
  name TEXT NOT NULL,
  template_id TEXT,
  active INTEGER DEFAULT 1,
  created_at TEXT,
  UNIQUE (industry, name)
);
`);

/* A question pinned to a programme/company belongs to that target only and stays out
   of the general bank, so a general room can never serve an HCMA-specific prompt. */
ensureColumn('questions', 'programme_id', 'TEXT');
ensureColumn('questions', 'company_id', 'TEXT');

/* Sessions remember what was applied for, so records can be grouped by target. */
ensureColumn('sessions', 'track', "TEXT DEFAULT 'school'");
ensureColumn('sessions', 'programme_id', 'TEXT');
ensureColumn('sessions', 'company_id', 'TEXT');

function uid(n = 12) {
  return crypto.randomBytes(Math.ceil(n * 0.75)).toString('base64url').slice(0, n);
}

function now() {
  return new Date().toISOString();
}

function all(sql, ...params) {
  return db.prepare(sql).all(...params);
}

function get(sql, ...params) {
  return db.prepare(sql).get(...params);
}

function run(sql, ...params) {
  return db.prepare(sql).run(...params);
}

module.exports = { db, uid, now, all, get, run, DATA_DIR };
