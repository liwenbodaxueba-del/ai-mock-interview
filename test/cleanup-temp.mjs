// Removes only sessions created by automated checks (student_no prefixed E2E-/CAT-/CHK-)
// plus the throwaway company used to verify the catalogue cascade.
// The teacher's own sessions are never touched.
import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

const root = path.dirname(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
const dbPath = path.join(root, '..', 'data', 'app.db');
const videoDir = path.join(root, '..', 'data', 'videos');
const db = new DatabaseSync(dbPath);

const rows = db
  .prepare(
    `SELECT id, student_name, student_no FROM sessions
     WHERE student_no LIKE 'E2E-%' OR student_no LIKE 'CAT-%' OR student_no LIKE 'CHK-%'`
  )
  .all();

let files = 0;
for (const s of rows) {
  const answers = db.prepare('SELECT id, video_file FROM answers WHERE session_id = ?').all(s.id);
  for (const a of answers) {
    if (a.video_file) {
      const p = path.join(videoDir, a.video_file);
      if (fs.existsSync(p)) { fs.rmSync(p); files += 1; }
    }
    db.prepare('DELETE FROM scores WHERE answer_id = ?').run(a.id);
    db.prepare('DELETE FROM answer_summaries WHERE answer_id = ?').run(a.id);
  }
  db.prepare('DELETE FROM answers WHERE session_id = ?').run(s.id);
  db.prepare('DELETE FROM session_questions WHERE session_id = ?').run(s.id);
  db.prepare('DELETE FROM sessions WHERE id = ?').run(s.id);
}

const comp = db.prepare("DELETE FROM companies WHERE name = '字节跳动' AND industry = '互联网'").run();

const left = db
  .prepare('SELECT student_name, student_no, started_at FROM sessions ORDER BY started_at')
  .all();

console.log(JSON.stringify({ removedSessions: rows.length, removedFiles: files, removedCompanies: comp.changes, left }, null, 2));
