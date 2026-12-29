import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const ROOT_DIR = path.resolve(__dirname, '../..');
const envPath = path.join(ROOT_DIR, '.env');

if (fs.existsSync(envPath)) {
  process.loadEnvFile(envPath);
}

function requiredEnv(name: string): string {
  const value = process.env[name];
  if (!value?.trim()) {
    throw new Error(`Missing required environment variable: ${name}`);
  }
  return value;
}

const jwtSecret = requiredEnv('JWT_SECRET');
if (jwtSecret.length < 32) {
  throw new Error('JWT_SECRET must be at least 32 characters long.');
}

export const config = {
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '0.0.0.0',
  jwtSecret,
  dbPath: process.env.DB_PATH || path.join(ROOT_DIR, 'data', 'exam.db'),
  webDistPath: path.join(ROOT_DIR, 'web', 'dist'),
  junitJarPath:
    process.env.JUNIT_JAR_PATH ||
    path.join(ROOT_DIR, 'lib', 'junit-platform-console-standalone.jar'),
  javaRelease: process.env.JAVA_RELEASE || '25',
  maxConcurrentRuns: Math.max(1, Number(process.env.MAX_CONCURRENT_RUNS || 4)),
  defaultTimeLimitMs: Math.max(1000, Number(process.env.DEFAULT_TIME_LIMIT_MS || 5000)),
  defaultAdminUser: requiredEnv('ADMIN_USER'),
  defaultAdminPass: requiredEnv('ADMIN_PASS'),
};
