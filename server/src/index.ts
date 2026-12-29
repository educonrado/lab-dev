import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyJwt from '@fastify/jwt';
import fastifyMultipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import fastifyWebsocket from '@fastify/websocket';
import { z } from 'zod';
import { config } from './config.js';
import { initDb, verifyPassword, type ExamRow, type ExerciseRow, type StudentRow } from './db.js';
import { parseStudentsCsv } from './csv.js';
import { runJavaEvaluation } from './runner/javaRunner.js';
import { WsHub } from './ws.js';

interface JwtPayload {
  role: 'admin' | 'student';
  sub: number;
  username?: string;
  examId?: number;
  sessionToken?: string;
}

declare module '@fastify/jwt' {
  interface FastifyJWT {
    payload: JwtPayload;
    user: JwtPayload;
  }
}

function getLanIps(): string[] {
  const ips: string[] = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

export function buildServer(dbPath = config.dbPath) {
  const db = initDb(dbPath);
  const wsHub = new WsHub();
  const app = Fastify({ logger: false });

  app.register(fastifyJwt, { secret: config.jwtSecret });
  app.register(fastifyMultipart, { limits: { fileSize: 5 * 1024 * 1024 } });
  app.register(fastifyWebsocket);

  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await req.jwtVerify();
      if (req.user.role !== 'admin') {
        return reply.code(403).send({ error: 'Acceso solo para docente.' });
      }
    } catch {
      return reply.code(401).send({ error: 'Sesión inválida o expirada.' });
    }
  };

  const requireStudent = async (req: FastifyRequest, reply: FastifyReply) => {
    try {
      await req.jwtVerify();
      if (req.user.role !== 'student' || !req.user.examId || !req.user.sessionToken) {
        return reply.code(403).send({ error: 'Acceso solo para estudiantes.' });
      }
      const session = db
        .prepare(
          'SELECT session_token, locked FROM exam_sessions WHERE exam_id = ? AND student_id = ?'
        )
        .get(req.user.examId, req.user.sub) as
        | { session_token: string; locked: number }
        | undefined;
      if (!session || session.session_token !== req.user.sessionToken) {
        return reply.code(401).send({
          error: 'Tu sesión fue cerrada o desbloqueada por el docente. Vuelve a iniciar sesión.',
        });
      }
    } catch {
      return reply.code(401).send({ error: 'Sesión inválida o expirada.' });
    }
  };

  const finalizeExpiredExams = () => {
    const expired = db
      .prepare(
        "SELECT id FROM exams WHERE status = 'OPEN' AND ends_at IS NOT NULL AND datetime(ends_at) <= datetime('now')"
      )
      .all() as Array<{ id: number }>;

    for (const ex of expired) {
      db.prepare("UPDATE exams SET status = 'FINISHED' WHERE id = ?").run(ex.id);
      wsHub.broadcastToAdmins({ type: 'EXAM_STATUS', examId: ex.id, status: 'FINISHED' });
      wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId: ex.id });
    }
  };

  const expireTimer = setInterval(finalizeExpiredExams, 5000);
  if (typeof expireTimer.unref === 'function') expireTimer.unref();

  const getMonitorSnapshot = (examId: number) => {
    finalizeExpiredExams();

    const rows = db
      .prepare(
        `SELECT
          s.id as studentId,
          s.email,
          s.cedula,
          s.full_name as fullName,
          es.locked,
          es.connected,
          es.away,
          es.infraction_count as infractionCount,
          es.last_event as lastEvent,
          es.last_seen_at as lastSeenAt,
          COALESCE(SUM(sub.score), 0) as totalScore,
          COALESCE(SUM(CASE WHEN sub.submitted = 1 THEN 1 ELSE 0 END), 0) as submittedCount,
          COALESCE(SUM(sub.passed_tests), 0) as passedTests,
          COALESCE(SUM(sub.total_tests), 0) as totalTests
        FROM exam_sessions es
        JOIN students s ON s.id = es.student_id
        LEFT JOIN submissions sub ON sub.exam_id = es.exam_id AND sub.student_id = es.student_id
        WHERE es.exam_id = ?
        GROUP BY s.id
        ORDER BY es.infraction_count DESC, es.away DESC, es.connected ASC, s.full_name ASC, s.email ASC`
      )
      .all(examId) as Array<{
      studentId: number;
      connected: number;
      away: number;
      infractionCount: number;
      totalScore: number;
      submittedCount: number;
      passedTests: number;
      totalTests: number;
    }>;

    const totalEnrolled = (
      db.prepare('SELECT COUNT(*) as c FROM students WHERE active = 1').get() as { c: number }
    ).c;

    const totalMaxPoints = (
      db
        .prepare(
          `SELECT COALESCE(SUM(e.points), 0) as pts
           FROM exam_exercises ee
           JOIN exercises e ON e.id = ee.exercise_id
           WHERE ee.exam_id = ?`
        )
        .get(examId) as { pts: number }
    ).pts;

    const joinedCount = rows.length;
    const submittedStudents = rows.filter((r) => r.submittedCount > 0);
    const finishedCount = submittedStudents.length;
    const activeNow = rows.filter((r) => r.connected === 1 && r.away === 0).length;
    const withAlerts = rows.filter((r) => r.infractionCount > 0).length;

    const scores = rows.map((r) => Number(r.totalScore || 0));
    const averageScore = scores.length > 0 ? scores.reduce((a, b) => a + b, 0) / scores.length : 0;
    const maxScore = scores.length > 0 ? Math.max(...scores) : 0;
    const minScore = scores.length > 0 ? Math.min(...scores) : 0;

    const totalPassed = rows.reduce((a, r) => a + Number(r.passedTests || 0), 0);
    const totalTestsRun = rows.reduce((a, r) => a + Number(r.totalTests || 0), 0);
    const accuracyPct = totalTestsRun > 0 ? Math.round((totalPassed / totalTestsRun) * 100) : 0;

    const events = db
      .prepare(
        `SELECT
          pe.id,
          pe.student_id as studentId,
          s.email,
          s.full_name as fullName,
          s.cedula,
          pe.event_type as eventType,
          pe.metadata,
          pe.created_at as createdAt
        FROM proctor_events pe
        JOIN students s ON s.id = pe.student_id
        WHERE pe.exam_id = ?
        ORDER BY pe.id DESC
        LIMIT 100`
      )
      .all(examId);

    return {
      students: rows,
      events,
      stats: {
        totalEnrolled,
        joinedCount,
        finishedCount,
        activeNow,
        withAlerts,
        averageScore,
        accuracyPct,
        maxScore,
        minScore,
        totalMaxPoints,
      },
    };
  };

  // --- Health / public status ---
  app.get('/api/status', async () => {
    finalizeExpiredExams();
    const openExam = db
      .prepare("SELECT id, title, status FROM exams WHERE status = 'OPEN' ORDER BY id DESC LIMIT 1")
      .get() as ExamRow | undefined;
    return {
      ok: true,
      hasOpenExam: Boolean(openExam),
      openExamTitle: openExam?.title ?? null,
    };
  });

  // --- Auth ---
  app.post('/api/auth/admin/login', async (req, reply) => {
    const schema = z.object({ username: z.string().min(1), password: z.string().min(1) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Datos incompletos.' });

    const admin = db
      .prepare('SELECT id, username, password_hash FROM admins WHERE username = ?')
      .get(parsed.data.username) as
      | { id: number; username: string; password_hash: string }
      | undefined;

    if (!admin || !verifyPassword(parsed.data.password, admin.password_hash)) {
      return reply.code(401).send({ error: 'Usuario o contraseña incorrectos.' });
    }

    const token = app.jwt.sign({ role: 'admin', sub: admin.id, username: admin.username });
    return { token, username: admin.username };
  });

  app.post('/api/auth/student/login', async (req, reply) => {
    const schema = z.object({
      email: z.string().email(),
      cedula: z.string().min(1),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: 'Ingresa un correo válido y tu número de cédula.' });
    }

    const openExam = db
      .prepare("SELECT id, title, status FROM exams WHERE status = 'OPEN' ORDER BY id DESC LIMIT 1")
      .get() as ExamRow | undefined;
    if (!openExam) {
      return reply.code(403).send({
        error: 'El ingreso a la evaluación aún no está habilitado por el docente.',
      });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const cedula = parsed.data.cedula.trim();
    const student = db
      .prepare('SELECT * FROM students WHERE lower(email) = ? AND cedula = ? AND active = 1')
      .get(email, cedula) as StudentRow | undefined;

    if (!student) {
      return reply.code(401).send({
        error: 'No estás catastrado o el correo y la cédula no coinciden.',
      });
    }

    const existing = db
      .prepare('SELECT locked, infraction_count FROM exam_sessions WHERE exam_id = ? AND student_id = ?')
      .get(openExam.id, student.id) as { locked: number; infraction_count: number } | undefined;

    if (existing && existing.locked === 1) {
      db.prepare(
        `INSERT INTO proctor_events (exam_id, student_id, event_type, metadata)
         VALUES (?, ?, 'RELOGIN_BLOCKED', 'Intento de reingreso con sesión bloqueada')`
      ).run(openExam.id, student.id);
      wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId: openExam.id });
      return reply.code(423).send({
        error:
          'Tu sesión está bloqueada porque ya ingresaste anteriormente. Solicita al docente que la desbloquee.',
      });
    }

    const sessionToken = crypto.randomUUID();
    if (existing) {
      db.prepare(
        `UPDATE exam_sessions
         SET session_token = ?, locked = 1, connected = 1, away = 0,
             last_event = 'REJOIN', last_seen_at = datetime('now')
         WHERE exam_id = ? AND student_id = ?`
      ).run(sessionToken, openExam.id, student.id);
      db.prepare(
        `INSERT INTO proctor_events (exam_id, student_id, event_type, metadata)
         VALUES (?, ?, 'REJOIN', 'Reingreso autorizado tras desbloqueo docente')`
      ).run(openExam.id, student.id);
    } else {
      db.prepare(
        `INSERT INTO exam_sessions (exam_id, student_id, session_token, locked, connected, away, last_event)
         VALUES (?, ?, ?, 1, 1, 0, 'JOIN')`
      ).run(openExam.id, student.id, sessionToken);
      db.prepare(
        `INSERT INTO proctor_events (exam_id, student_id, event_type, metadata)
         VALUES (?, ?, 'JOIN', 'Ingreso inicial a la evaluación')`
      ).run(openExam.id, student.id);
    }

    wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId: openExam.id });

    const token = app.jwt.sign({
      role: 'student',
      sub: student.id,
      examId: openExam.id,
      sessionToken,
    });

    return {
      token,
      student: { id: student.id, email: student.email, cedula: student.cedula, fullName: student.full_name },
      exam: openExam,
    };
  });

  // --- Admin: Students ---
  app.get('/api/admin/students', { preHandler: [requireAdmin] }, async () => {
    return db
      .prepare('SELECT id, email, cedula, full_name as fullName, active, created_at as createdAt FROM students ORDER BY id DESC')
      .all();
  });

  app.post('/api/admin/students/import', { preHandler: [requireAdmin] }, async (req, reply) => {
    const data = await req.file();
    if (!data) return reply.code(400).send({ error: 'Adjunta un archivo CSV.' });
    const buf = await data.toBuffer();
    const result = parseStudentsCsv(buf.toString('utf8'));

    const upsert = db.prepare(`
      INSERT INTO students (email, cedula, full_name, active)
      VALUES (?, ?, ?, 1)
      ON CONFLICT(email) DO UPDATE SET
        cedula = excluded.cedula,
        full_name = CASE WHEN excluded.full_name != '' THEN excluded.full_name ELSE students.full_name END,
        active = 1
    `);

    let imported = 0;
    const tx = db.transaction(() => {
      for (const s of result.valid) {
        try {
          upsert.run(s.email, s.cedula, s.fullName);
          imported++;
        } catch (err) {
          result.errors.push({
            row: 0,
            reason: `Conflicto al guardar ${s.email} / ${s.cedula}: ${(err as Error).message}`,
          });
        }
      }
    });
    tx();

    return { imported, errors: result.errors, totalValid: result.valid.length };
  });

  app.delete('/api/admin/students/:id', { preHandler: [requireAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    db.prepare('DELETE FROM students WHERE id = ?').run(Number(id));
    return { ok: true };
  });

  // --- Admin: Exercises ---
  app.get('/api/admin/exercises', { preHandler: [requireAdmin] }, async () => {
    return db.prepare('SELECT * FROM exercises ORDER BY id DESC').all();
  });

  app.post('/api/admin/exercises', { preHandler: [requireAdmin] }, async (req, reply) => {
    const schema = z.object({
      title: z.string().min(1),
      prompt_md: z.string().min(1),
      class_name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Nombre de clase Java inválido'),
      starter_code: z.string().min(1),
      visible_tests_java: z.string().default(''),
      hidden_tests_java: z.string().default(''),
      points: z.number().positive().default(10),
      time_limit_ms: z.number().int().min(1000).max(15000).default(5000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Datos inválidos' });

    const d = parsed.data;
    const info = db
      .prepare(
        `INSERT INTO exercises (title, prompt_md, class_name, starter_code, visible_tests_java, hidden_tests_java, points, time_limit_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(d.title, d.prompt_md, d.class_name, d.starter_code, d.visible_tests_java, d.hidden_tests_java, d.points, d.time_limit_ms);

    return db.prepare('SELECT * FROM exercises WHERE id = ?').get(info.lastInsertRowid);
  });

  app.put('/api/admin/exercises/:id', { preHandler: [requireAdmin] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const schema = z.object({
      title: z.string().min(1),
      prompt_md: z.string().min(1),
      class_name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/),
      starter_code: z.string().min(1),
      visible_tests_java: z.string().default(''),
      hidden_tests_java: z.string().default(''),
      points: z.number().positive().default(10),
      time_limit_ms: z.number().int().min(1000).max(15000).default(5000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Datos inválidos' });

    const d = parsed.data;
    db.prepare(
      `UPDATE exercises
       SET title=?, prompt_md=?, class_name=?, starter_code=?, visible_tests_java=?, hidden_tests_java=?, points=?, time_limit_ms=?
       WHERE id=?`
    ).run(d.title, d.prompt_md, d.class_name, d.starter_code, d.visible_tests_java, d.hidden_tests_java, d.points, d.time_limit_ms, Number(id));

    return db.prepare('SELECT * FROM exercises WHERE id = ?').get(Number(id));
  });

  app.delete('/api/admin/exercises/:id', { preHandler: [requireAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    db.prepare('DELETE FROM exercises WHERE id = ?').run(Number(id));
    return { ok: true };
  });

  app.post('/api/admin/exercises/test-draft', { preHandler: [requireAdmin] }, async (req, reply) => {
    const schema = z.object({
      class_name: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/, 'Nombre de clase Java inválido'),
      code: z.string().min(1),
      visible_tests_java: z.string().default(''),
      hidden_tests_java: z.string().default(''),
      time_limit_ms: z.number().int().min(1000).max(15000).default(5000),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: parsed.error.issues[0]?.message || 'Datos inválidos' });

    const d = parsed.data;
    const testFiles: Array<{ name: string; code: string }> = [];
    if (d.visible_tests_java.trim()) {
      testFiles.push({ name: `${d.class_name}VisibleTest`, code: d.visible_tests_java });
    }
    if (d.hidden_tests_java.trim()) {
      testFiles.push({ name: `${d.class_name}HiddenTest`, code: d.hidden_tests_java });
    }

    const outcome = await runJavaEvaluation({
      className: d.class_name,
      studentCode: d.code,
      testFiles,
      timeLimitMs: d.time_limit_ms,
    });

    return outcome;
  });

  // --- Admin: Exams ---
  app.get('/api/admin/exams', { preHandler: [requireAdmin] }, async () => {
    const exams = db.prepare('SELECT * FROM exams ORDER BY id DESC').all() as ExamRow[];
    return exams.map((exam) => {
      const exerciseIds = (
        db
          .prepare('SELECT exercise_id FROM exam_exercises WHERE exam_id = ? ORDER BY sort_order ASC')
          .all(exam.id) as Array<{ exercise_id: number }>
      ).map((r) => r.exercise_id);
      return { ...exam, exerciseIds };
    });
  });

  app.post('/api/admin/exams', { preHandler: [requireAdmin] }, async (req, reply) => {
    const schema = z.object({
      title: z.string().min(1),
      duration_minutes: z.number().int().min(5).max(360).default(60),
      shuffle_questions: z.boolean().default(true),
      questions_per_student: z.number().int().min(0).max(100).default(0),
      exerciseIds: z.array(z.number().int().positive()).default([]),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Datos inválidos.' });

    const info = db
      .prepare(
        "INSERT INTO exams (title, status, duration_minutes, shuffle_questions, questions_per_student) VALUES (?, 'CLOSED', ?, ?, ?)"
      )
      .run(
        parsed.data.title,
        parsed.data.duration_minutes,
        parsed.data.shuffle_questions ? 1 : 0,
        parsed.data.questions_per_student
      );
    const examId = Number(info.lastInsertRowid);
    const ins = db.prepare('INSERT INTO exam_exercises (exam_id, exercise_id, sort_order) VALUES (?, ?, ?)');
    parsed.data.exerciseIds.forEach((eid, idx) => ins.run(examId, eid, idx + 1));
    return {
      id: examId,
      title: parsed.data.title,
      status: 'CLOSED',
      duration_minutes: parsed.data.duration_minutes,
      shuffle_questions: parsed.data.shuffle_questions ? 1 : 0,
      questions_per_student: parsed.data.questions_per_student,
      exerciseIds: parsed.data.exerciseIds,
    };
  });

  app.put('/api/admin/exams/:id/settings', { preHandler: [requireAdmin] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const schema = z.object({
      shuffle_questions: z.boolean().optional(),
      questions_per_student: z.number().int().min(0).max(100).optional(),
    });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Configuración inválida.' });

    const examId = Number(id);
    if (parsed.data.shuffle_questions !== undefined) {
      db.prepare('UPDATE exams SET shuffle_questions = ? WHERE id = ?').run(
        parsed.data.shuffle_questions ? 1 : 0,
        examId
      );
    }
    if (parsed.data.questions_per_student !== undefined) {
      db.prepare('UPDATE exams SET questions_per_student = ? WHERE id = ?').run(
        parsed.data.questions_per_student,
        examId
      );
    }
    return { ok: true };
  });

  app.put('/api/admin/exams/:id/duration', { preHandler: [requireAdmin] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const schema = z.object({ duration_minutes: z.number().int().min(5).max(360) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Duración inválida (5 a 360 min).' });

    const examId = Number(id);
    db.prepare('UPDATE exams SET duration_minutes = ? WHERE id = ?').run(parsed.data.duration_minutes, examId);
    const exam = db.prepare('SELECT status, started_at FROM exams WHERE id = ?').get(examId) as ExamRow | undefined;
    if (exam?.status === 'OPEN') {
      db.prepare(
        "UPDATE exams SET ends_at = datetime(COALESCE(started_at, datetime('now')), '+' || ? || ' minutes') WHERE id = ?"
      ).run(parsed.data.duration_minutes, examId);
    }
    return { ok: true, duration_minutes: parsed.data.duration_minutes };
  });

  app.put('/api/admin/exams/:id/exercises', { preHandler: [requireAdmin] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const schema = z.object({ exerciseIds: z.array(z.number().int().positive()) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Lista de ejercicios inválida.' });

    const examId = Number(id);
    const tx = db.transaction(() => {
      db.prepare('DELETE FROM exam_exercises WHERE exam_id = ?').run(examId);
      const ins = db.prepare('INSERT INTO exam_exercises (exam_id, exercise_id, sort_order) VALUES (?, ?, ?)');
      parsed.data.exerciseIds.forEach((eid, idx) => ins.run(examId, eid, idx + 1));
    });
    tx();
    return { ok: true };
  });

  app.patch('/api/admin/exams/:id/status', { preHandler: [requireAdmin] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const schema = z.object({ status: z.enum(['CLOSED', 'OPEN', 'FINISHED']) });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Estado inválido.' });

    const examId = Number(id);
    if (parsed.data.status === 'OPEN') {
      const exCount = db
        .prepare('SELECT COUNT(*) as c FROM exam_exercises WHERE exam_id = ?')
        .get(examId) as { c: number };
      if (exCount.c === 0) {
        return reply.code(400).send({
          error: 'No puedes abrir una evaluación sin preguntas. Selecciona al menos un ejercicio primero.',
        });
      }
      // Close any other open exam so only one exam is open at a time
      db.prepare("UPDATE exams SET status = 'CLOSED' WHERE status = 'OPEN' AND id != ?").run(examId);
      db.prepare(
        `UPDATE exams
         SET status = 'OPEN',
             started_at = COALESCE(started_at, datetime('now')),
             ends_at = datetime(COALESCE(started_at, datetime('now')), '+' || COALESCE(duration_minutes, 60) || ' minutes')
         WHERE id = ?`
      ).run(examId);
    } else if (parsed.data.status === 'FINISHED') {
      db.prepare("UPDATE exams SET status = 'FINISHED', ends_at = datetime('now') WHERE id = ?").run(examId);
    } else {
      db.prepare("UPDATE exams SET status = 'CLOSED' WHERE id = ?").run(examId);
    }

    wsHub.broadcastToAdmins({ type: 'EXAM_STATUS', examId, status: parsed.data.status });
    return { ok: true, status: parsed.data.status };
  });

  app.get('/api/admin/exams/:id/monitor', { preHandler: [requireAdmin] }, async (req) => {
    const { id } = req.params as { id: string };
    return getMonitorSnapshot(Number(id));
  });

  app.post('/api/admin/exams/:id/students/:studentId/unlock', { preHandler: [requireAdmin] }, async (req) => {
    const { id, studentId } = req.params as { id: string; studentId: string };
    const examId = Number(id);
    const sid = Number(studentId);
    db.prepare(
      `UPDATE exam_sessions SET locked = 0, connected = 0, away = 0, last_event = 'UNLOCKED_BY_ADMIN', last_seen_at = datetime('now')
       WHERE exam_id = ? AND student_id = ?`
    ).run(examId, sid);
    db.prepare(
      `INSERT INTO proctor_events (exam_id, student_id, event_type, metadata)
       VALUES (?, ?, 'UNLOCKED_BY_ADMIN', 'Docente desbloqueó el reingreso')`
    ).run(examId, sid);
    wsHub.disconnectStudent(examId, sid, 'El docente reinició tu sesión. Vuelve a iniciar sesión.');
    wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId });
    return { ok: true };
  });

  app.get('/api/admin/exams/:id/export', { preHandler: [requireAdmin] }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const examId = Number(id);
    const rows = db
      .prepare(
        `SELECT
          s.cedula,
          s.email,
          s.full_name as fullName,
          COALESCE(SUM(sub.score), 0) as totalScore,
          COALESCE(SUM(CASE WHEN sub.submitted = 1 THEN 1 ELSE 0 END), 0) as submittedCount,
          COALESCE(es.infraction_count, 0) as infractions
        FROM students s
        LEFT JOIN exam_sessions es ON es.student_id = s.id AND es.exam_id = ?
        LEFT JOIN submissions sub ON sub.student_id = s.id AND sub.exam_id = ?
        GROUP BY s.id
        ORDER BY s.full_name ASC, s.email ASC`
      )
      .all(examId, examId) as Array<{
      cedula: string;
      email: string;
      fullName: string;
      totalScore: number;
      submittedCount: number;
      infractions: number;
    }>;

    const escapeCsv = (v: string | number) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const header = 'cedula,correo,nombre,puntaje_total,ejercicios_enviados,infracciones';
    const lines = rows.map((r) =>
      [r.cedula, r.email, r.fullName, r.totalScore.toFixed(2), r.submittedCount, r.infractions]
        .map(escapeCsv)
        .join(',')
    );
    const csv = [header, ...lines].join('\r\n');

    reply.header('Content-Type', 'text/csv; charset=utf-8');
    reply.header('Content-Disposition', `attachment; filename="resultados-examen-${examId}.csv"`);
    return '\uFEFF' + csv;
  });

  const extractVisibleTestNames = (javaCode: string): string[] => {
    const names: string[] = [];
    // Captures optional @DisplayName("...") placed before or after @Test
    const re =
      /(?:@DisplayName\s*\(\s*"([^"]+)"\s*\)\s*)?@Test(?:\s*\([^)]*\))?(?:\s*@DisplayName\s*\(\s*"([^"]+)"\s*\))?\s+(?:public\s+)?void\s+([A-Za-z_][A-Za-z0-9_]*)\s*\(/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(javaCode)) !== null) {
      const displayName = (m[1] || m[2] || '').trim();
      names.push(displayName || `${m[3]}()`);
    }
    return names;
  };

  const ensureStudentExercises = (exam: ExamRow, studentId: number) => {
    const existing = db
      .prepare('SELECT COUNT(*) as c FROM exam_student_exercises WHERE exam_id = ? AND student_id = ?')
      .get(exam.id, studentId) as { c: number };
    if (existing.c > 0) return;

    const allRows = db
      .prepare('SELECT exercise_id FROM exam_exercises WHERE exam_id = ? ORDER BY sort_order ASC')
      .all(exam.id) as Array<{ exercise_id: number }>;
    const ids = allRows.map((r) => r.exercise_id);
    if (ids.length === 0) return;

    if (exam.shuffle_questions) {
      for (let i = ids.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1));
        [ids[i], ids[j]] = [ids[j], ids[i]];
      }
    }

    const limit =
      exam.questions_per_student && exam.questions_per_student > 0
        ? Math.min(exam.questions_per_student, ids.length)
        : ids.length;
    const picked = ids.slice(0, limit);

    const ins = db.prepare(
      'INSERT OR IGNORE INTO exam_student_exercises (exam_id, student_id, exercise_id, sort_order) VALUES (?, ?, ?, ?)'
    );
    const tx = db.transaction(() => {
      picked.forEach((eid, idx) => ins.run(exam.id, studentId, eid, idx + 1));
    });
    tx();
  };

  // --- Student ---
  app.get('/api/student/exam', { preHandler: [requireStudent] }, async (req, reply) => {
    const examId = req.user.examId!;
    const studentId = req.user.sub;

    const exam = db
      .prepare(
        'SELECT id, title, status, duration_minutes, shuffle_questions, questions_per_student, started_at, ends_at FROM exams WHERE id = ?'
      )
      .get(examId) as ExamRow | undefined;
    if (!exam) return reply.code(404).send({ error: 'Evaluación no encontrada.' });

    ensureStudentExercises(exam, studentId);

    const rows = db
      .prepare(
        `SELECT e.id, e.title, e.prompt_md, e.class_name, e.starter_code, e.visible_tests_java,
                e.points, e.time_limit_ms,
                sub.code as saved_code, sub.submitted, sub.passed_tests, sub.total_tests, sub.score, sub.last_result_json
         FROM exam_student_exercises ese
         JOIN exercises e ON e.id = ese.exercise_id
         LEFT JOIN submissions sub
           ON sub.exam_id = ese.exam_id AND sub.exercise_id = e.id AND sub.student_id = ese.student_id
         WHERE ese.exam_id = ? AND ese.student_id = ?
         ORDER BY ese.sort_order ASC`
      )
      .all(examId, studentId) as Array<any>;

    const exercises = rows.map(({ visible_tests_java, ...rest }) => ({
      ...rest,
      visibleTestNames: extractVisibleTestNames(visible_tests_java || ''),
    }));

    return { exam, exercises };
  });

  app.post('/api/student/finish', { preHandler: [requireStudent] }, async (req) => {
    const examId = req.user.examId!;
    const studentId = req.user.sub;
    const body = (req.body as { codes?: Record<string, string> }) || {};
    const codesMap = body.codes || {};

    const exam = db
      .prepare(
        'SELECT id, title, status, duration_minutes, shuffle_questions, questions_per_student, started_at, ends_at FROM exams WHERE id = ?'
      )
      .get(examId) as ExamRow | undefined;
    if (exam) {
      ensureStudentExercises(exam, studentId);
    }

    const exList = db
      .prepare(
        `SELECT e.*, sub.code as saved_code
         FROM exam_student_exercises ese
         JOIN exercises e ON e.id = ese.exercise_id
         LEFT JOIN submissions sub
           ON sub.exam_id = ese.exam_id AND sub.exercise_id = e.id AND sub.student_id = ese.student_id
         WHERE ese.exam_id = ? AND ese.student_id = ?
         ORDER BY ese.sort_order ASC`
      )
      .all(examId, studentId) as Array<ExerciseRow & { saved_code: string | null }>;

    let totalScore = 0;
    let totalMaxPoints = 0;
    const summary: Array<{
      exerciseId: number;
      title: string;
      compiled: boolean;
      passedTests: number;
      totalTests: number;
      score: number;
      maxPoints: number;
    }> = [];

    for (const ex of exList) {
      totalMaxPoints += ex.points;
      const code = codesMap[String(ex.id)] ?? ex.saved_code ?? ex.starter_code;
      const testFiles: Array<{ name: string; code: string }> = [];
      if (ex.visible_tests_java.trim()) {
        testFiles.push({ name: `${ex.class_name}VisibleTest`, code: ex.visible_tests_java });
      }
      if (ex.hidden_tests_java.trim()) {
        testFiles.push({ name: `${ex.class_name}HiddenTest`, code: ex.hidden_tests_java });
      }

      const outcome = await runJavaEvaluation({
        className: ex.class_name,
        studentCode: code,
        testFiles,
        timeLimitMs: ex.time_limit_ms,
      });

      const score =
        outcome.compiled && outcome.totalTests > 0
          ? (outcome.passedTests / outcome.totalTests) * ex.points
          : 0;
      totalScore += score;

      db.prepare(
        `INSERT INTO submissions (exam_id, student_id, exercise_id, code, submitted, passed_tests, total_tests, score, last_result_json, updated_at)
         VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, datetime('now'))
         ON CONFLICT(exam_id, student_id, exercise_id) DO UPDATE SET
           code = excluded.code,
           submitted = 1,
           passed_tests = excluded.passed_tests,
           total_tests = excluded.total_tests,
           score = excluded.score,
           last_result_json = excluded.last_result_json,
           updated_at = datetime('now')`
      ).run(
        examId,
        studentId,
        ex.id,
        code,
        outcome.passedTests,
        outcome.totalTests,
        score,
        JSON.stringify({ compiled: outcome.compiled, passedTests: outcome.passedTests, totalTests: outcome.totalTests, durationMs: outcome.durationMs })
      );

      summary.push({
        exerciseId: ex.id,
        title: ex.title,
        compiled: outcome.compiled,
        passedTests: outcome.passedTests,
        totalTests: outcome.totalTests,
        score,
        maxPoints: ex.points,
      });
    }

    db.prepare(
      `INSERT INTO proctor_events (exam_id, student_id, event_type, metadata)
       VALUES (?, ?, 'SUBMIT', ?)`
    ).run(examId, studentId, `Finalizó la evaluación: ${totalScore.toFixed(2)} / ${totalMaxPoints.toFixed(2)} pts`);

    wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId });

    return { ok: true, totalScore, totalMaxPoints, summary };
  });

  app.post('/api/student/save', { preHandler: [requireStudent] }, async (req, reply) => {
    const schema = z.object({ exerciseId: z.number().int().positive(), code: z.string() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Datos inválidos.' });

    db.prepare(
      `INSERT INTO submissions (exam_id, student_id, exercise_id, code, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(exam_id, student_id, exercise_id) DO UPDATE SET
         code = excluded.code,
         updated_at = datetime('now')`
    ).run(req.user.examId!, req.user.sub, parsed.data.exerciseId, parsed.data.code);

    return { ok: true };
  });

  app.post('/api/student/run', { preHandler: [requireStudent] }, async (req, reply) => {
    const schema = z.object({ exerciseId: z.number().int().positive(), code: z.string() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Datos inválidos.' });

    const ex = db
      .prepare(
        `SELECT e.* FROM exam_exercises ee
         JOIN exercises e ON e.id = ee.exercise_id
         WHERE ee.exam_id = ? AND e.id = ?`
      )
      .get(req.user.examId!, parsed.data.exerciseId) as ExerciseRow | undefined;
    if (!ex) return reply.code(404).send({ error: 'Ejercicio no asignado a esta evaluación.' });

    // Persist latest code
    db.prepare(
      `INSERT INTO submissions (exam_id, student_id, exercise_id, code, updated_at)
       VALUES (?, ?, ?, ?, datetime('now'))
       ON CONFLICT(exam_id, student_id, exercise_id) DO UPDATE SET
         code = excluded.code,
         updated_at = datetime('now')`
    ).run(req.user.examId!, req.user.sub, ex.id, parsed.data.code);

    const testFiles = ex.visible_tests_java.trim()
      ? [{ name: `${ex.class_name}VisibleTest`, code: ex.visible_tests_java }]
      : [];

    const outcome = await runJavaEvaluation({
      className: ex.class_name,
      studentCode: parsed.data.code,
      testFiles,
      timeLimitMs: ex.time_limit_ms,
    });

    return outcome;
  });

  app.post('/api/student/submit', { preHandler: [requireStudent] }, async (req, reply) => {
    const schema = z.object({ exerciseId: z.number().int().positive(), code: z.string() });
    const parsed = schema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'Datos inválidos.' });

    const ex = db
      .prepare(
        `SELECT e.* FROM exam_exercises ee
         JOIN exercises e ON e.id = ee.exercise_id
         WHERE ee.exam_id = ? AND e.id = ?`
      )
      .get(req.user.examId!, parsed.data.exerciseId) as ExerciseRow | undefined;
    if (!ex) return reply.code(404).send({ error: 'Ejercicio no asignado a esta evaluación.' });

    const testFiles = [];
    if (ex.visible_tests_java.trim()) {
      testFiles.push({ name: `${ex.class_name}VisibleTest`, code: ex.visible_tests_java });
    }
    if (ex.hidden_tests_java.trim()) {
      testFiles.push({ name: `${ex.class_name}HiddenTest`, code: ex.hidden_tests_java });
    }

    const outcome = await runJavaEvaluation({
      className: ex.class_name,
      studentCode: parsed.data.code,
      testFiles,
      timeLimitMs: ex.time_limit_ms,
    });

    const score =
      outcome.compiled && outcome.totalTests > 0
        ? (outcome.passedTests / outcome.totalTests) * ex.points
        : 0;

    db.prepare(
      `INSERT INTO submissions (exam_id, student_id, exercise_id, code, submitted, passed_tests, total_tests, score, last_result_json, updated_at)
       VALUES (?, ?, ?, ?, 1, ?, ?, ?, ?, datetime('now'))
       ON CONFLICT(exam_id, student_id, exercise_id) DO UPDATE SET
         code = excluded.code,
         submitted = 1,
         passed_tests = excluded.passed_tests,
         total_tests = excluded.total_tests,
         score = excluded.score,
         last_result_json = excluded.last_result_json,
         updated_at = datetime('now')`
    ).run(
      req.user.examId!,
      req.user.sub,
      ex.id,
      parsed.data.code,
      outcome.passedTests,
      outcome.totalTests,
      score,
      JSON.stringify({ compiled: outcome.compiled, passedTests: outcome.passedTests, totalTests: outcome.totalTests, durationMs: outcome.durationMs })
    );

    db.prepare(
      `INSERT INTO proctor_events (exam_id, student_id, event_type, metadata)
       VALUES (?, ?, 'SUBMIT', ?)`
    ).run(
      req.user.examId!,
      req.user.sub,
      `Envió "${ex.title}": ${outcome.passedTests}/${outcome.totalTests} pruebas (${score.toFixed(2)} pts)`
    );

    wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId: req.user.examId! });

    return {
      ...outcome,
      score,
      maxPoints: ex.points,
      // Do not leak hidden test names/details to student
      tests: [],
      runtimeOutput: outcome.compiled
        ? `Evaluación enviada. Pruebas aprobadas: ${outcome.passedTests} / ${outcome.totalTests}. Puntaje: ${score.toFixed(2)} / ${ex.points}.`
        : outcome.runtimeOutput,
    };
  });

  // --- WebSockets ---
  app.register(async function (wsApp) {
    wsApp.get('/ws/admin', { websocket: true }, (socket, req) => {
      const token = (req.query as { token?: string }).token || '';
      try {
        const decoded = app.jwt.verify<JwtPayload>(token);
        if (decoded.role !== 'admin') {
          socket.close();
          return;
        }
        wsHub.addAdmin(socket);
      } catch {
        socket.close();
      }
    });

    wsApp.get('/ws/student', { websocket: true }, (socket, req) => {
      const token = (req.query as { token?: string }).token || '';
      let decoded: JwtPayload;
      try {
        decoded = app.jwt.verify<JwtPayload>(token);
        if (decoded.role !== 'student' || !decoded.examId) {
          socket.close();
          return;
        }
      } catch {
        socket.close();
        return;
      }

      const examId = decoded.examId;
      const studentId = decoded.sub;
      wsHub.addStudent(examId, studentId, socket);

      db.prepare(
        `UPDATE exam_sessions SET connected = 1, last_seen_at = datetime('now') WHERE exam_id = ? AND student_id = ?`
      ).run(examId, studentId);
      wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId });

      const INFRACTION_TYPES = new Set([
        'LEAVE_TAB',
        'BLUR',
        'EXIT_FULLSCREEN',
        'COPY_BLOCKED',
        'PASTE_BLOCKED',
        'CUT_BLOCKED',
        'DROP_BLOCKED',
      ]);

      socket.on('message', (raw: Buffer | string) => {
        try {
          const msg = JSON.parse(raw.toString()) as { type?: string; detail?: string };
          if (!msg.type) return;

          if (msg.type === 'HEARTBEAT') {
            db.prepare(
              `UPDATE exam_sessions SET connected = 1, last_seen_at = datetime('now') WHERE exam_id = ? AND student_id = ?`
            ).run(examId, studentId);
            return;
          }

          if (msg.type === 'FOCUS_RESTORED') {
            db.prepare(
              `UPDATE exam_sessions SET away = 0, last_event = 'FOCUS_RESTORED', last_seen_at = datetime('now')
               WHERE exam_id = ? AND student_id = ?`
            ).run(examId, studentId);
            wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId });
            return;
          }

          if (INFRACTION_TYPES.has(msg.type)) {
            const setAway = msg.type === 'LEAVE_TAB' || msg.type === 'BLUR' || msg.type === 'EXIT_FULLSCREEN';
            db.prepare(
              `UPDATE exam_sessions
               SET infraction_count = infraction_count + 1,
                   away = CASE WHEN ? = 1 THEN 1 ELSE away END,
                   last_event = ?,
                   last_seen_at = datetime('now')
               WHERE exam_id = ? AND student_id = ?`
            ).run(setAway ? 1 : 0, msg.type, examId, studentId);

            db.prepare(
              `INSERT INTO proctor_events (exam_id, student_id, event_type, metadata)
               VALUES (?, ?, ?, ?)`
            ).run(examId, studentId, msg.type, msg.detail ?? null);

            wsHub.broadcastToAdmins({
              type: 'ALERT',
              examId,
              studentId,
              eventType: msg.type,
              detail: msg.detail ?? '',
            });
          }
        } catch {
          // ignore malformed messages
        }
      });

      socket.on('close', () => {
        db.prepare(
          `UPDATE exam_sessions SET connected = 0, away = 1, last_event = 'DISCONNECT', last_seen_at = datetime('now')
           WHERE exam_id = ? AND student_id = ?`
        ).run(examId, studentId);
        db.prepare(
          `INSERT INTO proctor_events (exam_id, student_id, event_type, metadata)
           VALUES (?, ?, 'DISCONNECT', 'Se cerró o perdió la conexión del navegador')`
        ).run(examId, studentId);
        wsHub.broadcastToAdmins({ type: 'MONITOR_UPDATE', examId });
      });
    });
  });

  // --- Serve built React frontend in production ---
  if (fs.existsSync(config.webDistPath)) {
    app.register(fastifyStatic, {
      root: config.webDistPath,
      prefix: '/',
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws/')) {
        return reply.code(404).send({ error: 'Ruta no encontrada.' });
      }
      return reply.sendFile('index.html');
    });
  }

  return app;
}

const isMain =
  process.argv[1] &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isMain) {
  const app = buildServer();
  app.listen({ port: config.port, host: config.host }).then(() => {
    const ips = getLanIps();
    console.log(`\n✅ Plataforma Evaluación Java 25 iniciada`);
    console.log(`   Local:   http://localhost:${config.port}`);
    for (const ip of ips) {
      console.log(`   Red LAN: http://${ip}:${config.port}`);
    }
    console.log(`   Admin:   usuario "${config.defaultAdminUser}" (credenciales configuradas en .env)\n`);
  });
}
