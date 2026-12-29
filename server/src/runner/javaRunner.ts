import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { config } from '../config.js';

export interface RunTestResult {
  name: string;
  passed: boolean;
  message?: string;
}

export interface JavaRunOutcome {
  compiled: boolean;
  timedOut: boolean;
  compilerOutput: string;
  runtimeOutput: string;
  passedTests: number;
  totalTests: number;
  tests: RunTestResult[];
  durationMs: number;
}

export interface JavaRunRequest {
  className: string;
  studentCode: string;
  testFiles: Array<{ name: string; code: string }>;
  timeLimitMs?: number;
}

class AsyncSemaphore {
  private running = 0;
  private queue: Array<() => void> = [];

  constructor(private readonly max: number) {}

  async run<T>(task: () => Promise<T>): Promise<T> {
    if (this.running >= this.max) {
      await new Promise<void>((resolve) => this.queue.push(resolve));
    }
    this.running++;
    try {
      return await task();
    } finally {
      this.running--;
      const next = this.queue.shift();
      if (next) next();
    }
  }
}

const semaphore = new AsyncSemaphore(config.maxConcurrentRuns);

function killProcessTree(pid: number | undefined) {
  if (!pid) return;
  if (process.platform === 'win32') {
    spawn('taskkill', ['/pid', String(pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    try {
      process.kill(-pid, 'SIGKILL');
    } catch {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // already exited
      }
    }
  }
}

function execWithTimeout(
  command: string,
  args: string[],
  cwd: string,
  timeoutMs: number
): Promise<{ code: number | null; stdout: string; stderr: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: process.platform !== 'win32',
    });

    let stdout = '';
    let stderr = '';
    let timedOut = false;
    let settled = false;

    const MAX_OUT = 64 * 1024;

    child.stdout.on('data', (chunk: Buffer) => {
      if (stdout.length < MAX_OUT) stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      if (stderr.length < MAX_OUT) stderr += chunk.toString('utf8');
    });

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(child.pid);
    }, timeoutMs);

    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ code, stdout, stderr, timedOut });
    };

    child.on('error', (err) => {
      stderr += `\nError al ejecutar ${command}: ${err.message}`;
      finish(1);
    });
    child.on('close', (code) => finish(code));
  });
}

function extractTestClassName(code: string, fallback: string): string {
  const match = code.match(/public\s+class\s+([A-Za-z_][A-Za-z0-9_]*)/);
  return match ? match[1] : fallback;
}

function parseJUnitOutput(output: string): {
  passedTests: number;
  totalTests: number;
  tests: RunTestResult[];
} {
  const tests: RunTestResult[] = [];
  // Matches JUnit 5 tree lines with ASCII ('--, +--) or Unicode (└─, ├─) themes,
  // both with method() and with @DisplayName (spaces, accents, no parentheses).
  const lineRe = /^\s*[|│\s]*[├└+'`-]+[─-]+\s+(.+?)\s+\[(OK|X|S)\]\s*(.*)$/;
  const rows: Array<{ indent: number; name: string; status: string; msg?: string }> = [];

  for (const rawLine of output.split(/\r?\n/)) {
    const line = rawLine.replace(/\u001b\[[0-9;]*m/g, '');
    const m = line.match(lineRe);
    if (m) {
      const prefix = line.slice(0, line.indexOf(m[1]));
      const name = m[1].trim();
      const status = m[2];
      const msg = m[3]?.trim() || undefined;
      if (
        name === 'JUnit Jupiter' ||
        name === 'JUnit Vintage' ||
        name === 'JUnit Platform Suite'
      ) {
        continue;
      }
      rows.push({ indent: prefix.length, name, status, msg });
    }
  }

  // Filter out class container rows (those immediately followed by a deeper-indented row)
  for (let i = 0; i < rows.length; i++) {
    const curr = rows[i];
    const next = rows[i + 1];
    if (next && next.indent > curr.indent) {
      continue;
    }
    if (curr.status !== 'S') {
      tests.push({ name: curr.name, passed: curr.status === 'OK', message: curr.msg });
    }
  }

  // Fallback to summary counts if tree lines weren't matched
  const foundMatch = output.match(/\[\s*(\d+)\s+tests found\s*\]/);
  const succMatch = output.match(/\[\s*(\d+)\s+tests successful\s*\]/);
  const totalTests = foundMatch ? Number(foundMatch[1]) : tests.length;
  const passedTests = succMatch
    ? Number(succMatch[1])
    : tests.filter((t) => t.passed).length;

  return { passedTests, totalTests, tests };
}

export async function runJavaEvaluation(req: JavaRunRequest): Promise<JavaRunOutcome> {
  return semaphore.run(async () => {
    const start = Date.now();
    const safeClassName = req.className.replace(/[^A-Za-z0-9_]/g, '') || 'Solucion';
    const timeLimitMs = Math.max(1000, Math.min(15000, req.timeLimitMs ?? config.defaultTimeLimitMs));
    const tmpDir = path.join(os.tmpdir(), `java-eval-${crypto.randomUUID()}`);
    const outDir = path.join(tmpDir, 'out');

    try {
      await fs.mkdir(outDir, { recursive: true });
      const studentFile = path.join(tmpDir, `${safeClassName}.java`);
      await fs.writeFile(studentFile, req.studentCode, 'utf8');

      const filesToCompile = [studentFile];
      for (let i = 0; i < req.testFiles.length; i++) {
        const tf = req.testFiles[i];
        if (!tf.code.trim()) continue;
        const testClass = extractTestClassName(tf.code, `${tf.name}${i}`);
        const testPath = path.join(tmpDir, `${testClass}.java`);
        await fs.writeFile(testPath, tf.code, 'utf8');
        filesToCompile.push(testPath);
      }

      // Check JUnit jar presence
      let hasJunit = true;
      try {
        await fs.access(config.junitJarPath);
      } catch {
        hasJunit = false;
      }

      const compileArgs = ['-encoding', 'UTF-8', '-d', outDir];
      if (config.javaRelease) {
        compileArgs.push('--release', config.javaRelease);
      }
      if (hasJunit && filesToCompile.length > 1) {
        compileArgs.push('-cp', config.junitJarPath);
      }
      compileArgs.push(...filesToCompile);

      const compileRes = await execWithTimeout('javac', compileArgs, tmpDir, 7000);
      if (compileRes.code !== 0 || compileRes.timedOut) {
        return {
          compiled: false,
          timedOut: compileRes.timedOut,
          compilerOutput:
            (compileRes.stderr || compileRes.stdout || 'Error de compilación.').trim(),
          runtimeOutput: '',
          passedTests: 0,
          totalTests: 0,
          tests: [],
          durationMs: Date.now() - start,
        };
      }

      if (!hasJunit) {
        return {
          compiled: true,
          timedOut: false,
          compilerOutput: 'Compilación exitosa.',
          runtimeOutput:
            `No se encontró JUnit 5 en ${config.junitJarPath}. Coloca junit-platform-console-standalone.jar en la carpeta lib/ para ejecutar las pruebas unitarias.`,
          passedTests: 0,
          totalTests: 0,
          tests: [],
          durationMs: Date.now() - start,
        };
      }

      const runArgs = [
        '-Xmx128m',
        '-Djava.awt.headless=true',
        '-jar',
        config.junitJarPath,
        'execute',
        '-cp',
        outDir,
        '--scan-class-path',
        '--disable-banner',
        '--details=tree',
        '--details-theme=ascii',
      ];

      const runRes = await execWithTimeout('java', runArgs, tmpDir, timeLimitMs);
      const combined = `${runRes.stdout}\n${runRes.stderr}`.trim();

      if (runRes.timedOut) {
        return {
          compiled: true,
          timedOut: true,
          compilerOutput: 'Compilación exitosa.',
          runtimeOutput: `Tiempo límite excedido (${timeLimitMs} ms). Verifica que no exista un bucle infinito.`,
          passedTests: 0,
          totalTests: 0,
          tests: [],
          durationMs: Date.now() - start,
        };
      }

      const parsed = parseJUnitOutput(combined);
      return {
        compiled: true,
        timedOut: false,
        compilerOutput: 'Compilación exitosa.',
        runtimeOutput: combined,
        passedTests: parsed.passedTests,
        totalTests: parsed.totalTests,
        tests: parsed.tests,
        durationMs: Date.now() - start,
      };
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true }).catch(() => {});
    }
  });
}
