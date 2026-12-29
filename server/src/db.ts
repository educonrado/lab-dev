import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import Database from 'better-sqlite3';
import { config } from './config.js';

export type ExamStatus = 'CLOSED' | 'OPEN' | 'FINISHED';

export interface StudentRow {
  id: number;
  email: string;
  cedula: string;
  full_name: string;
  active: number;
}

export interface ExerciseRow {
  id: number;
  title: string;
  prompt_md: string;
  class_name: string;
  starter_code: string;
  visible_tests_java: string;
  hidden_tests_java: string;
  points: number;
  time_limit_ms: number;
  created_at: string;
}

export interface ExamRow {
  id: number;
  title: string;
  status: ExamStatus;
  duration_minutes: number;
  shuffle_questions: number;
  questions_per_student: number;
  created_at: string;
  started_at: string | null;
  ends_at: string | null;
}

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [salt, key] = stored.split(':');
  if (!salt || !key) return false;
  const derived = crypto.scryptSync(password, salt, 64).toString('hex');
  return crypto.timingSafeEqual(Buffer.from(key, 'hex'), Buffer.from(derived, 'hex'));
}

export function initDb(dbPath = config.dbPath): Database.Database {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new Database(dbPath);
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');

  db.exec(`
    CREATE TABLE IF NOT EXISTS admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS students (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      email TEXT NOT NULL UNIQUE,
      cedula TEXT NOT NULL UNIQUE,
      full_name TEXT NOT NULL DEFAULT '',
      active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exercises (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      prompt_md TEXT NOT NULL,
      class_name TEXT NOT NULL,
      starter_code TEXT NOT NULL,
      visible_tests_java TEXT NOT NULL,
      hidden_tests_java TEXT NOT NULL DEFAULT '',
      points REAL NOT NULL DEFAULT 10,
      time_limit_ms INTEGER NOT NULL DEFAULT 5000,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS exams (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'CLOSED' CHECK (status IN ('CLOSED', 'OPEN', 'FINISHED')),
      duration_minutes INTEGER NOT NULL DEFAULT 60,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      started_at TEXT,
      ends_at TEXT
    );

    CREATE TABLE IF NOT EXISTS exam_exercises (
      exam_id INTEGER NOT NULL,
      exercise_id INTEGER NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      points_override REAL,
      PRIMARY KEY (exam_id, exercise_id),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS exam_sessions (
      exam_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      session_token TEXT NOT NULL,
      locked INTEGER NOT NULL DEFAULT 1,
      connected INTEGER NOT NULL DEFAULT 0,
      away INTEGER NOT NULL DEFAULT 0,
      infraction_count INTEGER NOT NULL DEFAULT 0,
      last_seen_at TEXT NOT NULL DEFAULT (datetime('now')),
      last_event TEXT NOT NULL DEFAULT 'JOIN',
      PRIMARY KEY (exam_id, student_id),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS submissions (
      exam_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      exercise_id INTEGER NOT NULL,
      code TEXT NOT NULL,
      submitted INTEGER NOT NULL DEFAULT 0,
      passed_tests INTEGER NOT NULL DEFAULT 0,
      total_tests INTEGER NOT NULL DEFAULT 0,
      score REAL NOT NULL DEFAULT 0,
      last_result_json TEXT,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      PRIMARY KEY (exam_id, student_id, exercise_id),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS proctor_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      exam_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      event_type TEXT NOT NULL,
      metadata TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS exam_student_exercises (
      exam_id INTEGER NOT NULL,
      student_id INTEGER NOT NULL,
      exercise_id INTEGER NOT NULL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (exam_id, student_id, exercise_id),
      FOREIGN KEY (exam_id) REFERENCES exams(id) ON DELETE CASCADE,
      FOREIGN KEY (student_id) REFERENCES students(id) ON DELETE CASCADE,
      FOREIGN KEY (exercise_id) REFERENCES exercises(id) ON DELETE CASCADE
    );
  `);

  // Safe migrations for existing databases
  try {
    db.exec(`ALTER TABLE exams ADD COLUMN duration_minutes INTEGER NOT NULL DEFAULT 60`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE exams ADD COLUMN shuffle_questions INTEGER NOT NULL DEFAULT 1`);
  } catch {
    // column already exists
  }
  try {
    db.exec(`ALTER TABLE exams ADD COLUMN questions_per_student INTEGER NOT NULL DEFAULT 0`);
  } catch {
    // column already exists
  }

  // Seed default admin if none exists
  const adminCount = db.prepare('SELECT COUNT(*) as c FROM admins').get() as { c: number };
  if (adminCount.c === 0) {
    db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run(
      config.defaultAdminUser,
      hashPassword(config.defaultAdminPass)
    );
  }

  // Seed one sample Java 25 exercise & closed exam if empty
  const exCount = db.prepare('SELECT COUNT(*) as c FROM exercises').get() as { c: number };
  if (exCount.c === 0) {
    const info = db
      .prepare(
        `INSERT INTO exercises (title, prompt_md, class_name, starter_code, visible_tests_java, hidden_tests_java, points, time_limit_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        'Suma de dos números',
        `Implementa el método \`public static int sumar(int a, int b)\` en la clase \`Calculadora\`.\n\n### Ejemplos\n- \`sumar(2, 3)\` → \`5\`\n- \`sumar(-1, 4)\` → \`3\``,
        'Calculadora',
        `public class Calculadora {\n    public static int sumar(int a, int b) {\n        // Escribe tu solución aquí\n        return 0;\n    }\n}\n`,
        `import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\npublic class CalculadoraVisibleTest {\n    @Test\n    void sumaPositivos() {\n        assertEquals(5, Calculadora.sumar(2, 3));\n    }\n\n    @Test\n    void sumaConNegativo() {\n        assertEquals(3, Calculadora.sumar(-1, 4));\n    }\n}\n`,
        `import org.junit.jupiter.api.Test;\nimport static org.junit.jupiter.api.Assertions.assertEquals;\n\npublic class CalculadoraHiddenTest {\n    @Test\n    void sumaCeros() {\n        assertEquals(0, Calculadora.sumar(0, 0));\n    }\n\n    @Test\n    void sumaNegativos() {\n        assertEquals(-15, Calculadora.sumar(-8, -7));\n    }\n}\n`,
        10,
        5000
      );

    const examInfo = db
      .prepare(`INSERT INTO exams (title, status) VALUES (?, 'CLOSED')`)
      .run('Evaluación Parcial — Fundamentos de Java 25');

    db.prepare(
      `INSERT INTO exam_exercises (exam_id, exercise_id, sort_order) VALUES (?, ?, 1)`
    ).run(examInfo.lastInsertRowid, info.lastInsertRowid);
  }

  return db;
}
