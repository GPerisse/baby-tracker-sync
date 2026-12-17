import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const migrationPath = path.join(rootDir, 'src/db/migrations/001_initial.ts');
const outputDir = path.join(rootDir, 'assets/db');
const outputPath = path.join(outputDir, 'starter.db');

const migrationSource = fs.readFileSync(migrationPath, 'utf8');
const match = migrationSource.match(
  /export const MIGRATION_001_INITIAL_SQL = `([\s\S]*?)`;/,
);
if (!match) {
  throw new Error('Could not extract MIGRATION_001_INITIAL_SQL from 001_initial.ts');
}

const sql = match[1];
const versionMatch = migrationSource.match(/export const LATEST_SCHEMA_VERSION = (\d+);/);
const schemaVersion = versionMatch ? Number(versionMatch[1]) : 1;

fs.mkdirSync(outputDir, { recursive: true });
for (const suffix of ['', '-wal', '-shm']) {
  const target = `${outputPath}${suffix}`;
  if (fs.existsSync(target)) {
    fs.unlinkSync(target);
  }
}

const db = new DatabaseSync(outputPath);
try {
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('BEGIN IMMEDIATE;');
  db.exec(sql);
  db.exec(`PRAGMA user_version = ${schemaVersion};`);
  db.exec('COMMIT;');

  const integrity = db.prepare('PRAGMA integrity_check;').get();
  if (!integrity || integrity.integrity_check !== 'ok') {
    throw new Error(`SQLite integrity_check failed: ${JSON.stringify(integrity)}`);
  }

  const fkErrors = db.prepare('PRAGMA foreign_key_check;').all();
  if (fkErrors.length > 0) {
    throw new Error(`SQLite foreign_key_check failed: ${JSON.stringify(fkErrors)}`);
  }

  const userVersion = db.prepare('PRAGMA user_version;').get();
  const activityCount = db.prepare('SELECT COUNT(*) AS c FROM activity_types;').get();
  const childCount = db.prepare('SELECT COUNT(*) AS c FROM children;').get();

  console.log(
    JSON.stringify({
      starterDb: path.relative(rootDir, outputPath),
      integrity_check: integrity.integrity_check,
      schemaVersion: userVersion.user_version,
      activityTypes: activityCount.c,
      children: childCount.c,
    }),
  );
} finally {
  db.close();
}
