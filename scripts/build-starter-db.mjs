import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const defaultRootDir = path.resolve(__dirname, '..');
const defaultMigrationsDir = path.join(defaultRootDir, 'src/db/migrations');
const defaultOutputPath = path.join(defaultRootDir, 'assets/db/starter.db');

const MIGRATION_FILE_PATTERN = /^(\d+)_.+\.ts$/;

/**
 * @typedef {Object} DiscoveredMigration
 * @property {number} version
 * @property {string} name
 * @property {string} filename
 * @property {string} constantName
 * @property {string} upSql
 */

/**
 * @param {string} [migrationsDir]
 * @returns {DiscoveredMigration[]}
 */
export function discoverMigrations(migrationsDir = defaultMigrationsDir) {
  const entries = fs.readdirSync(migrationsDir);
  /** @type {DiscoveredMigration[]} */
  const discovered = [];

  for (const filename of entries) {
    const fileMatch = MIGRATION_FILE_PATTERN.exec(filename);
    if (!fileMatch) continue;

    const fullPath = path.join(migrationsDir, filename);
    if (!fs.statSync(fullPath).isFile()) continue;

    const prefixVersion = Number(fileMatch[1]);
    const source = fs.readFileSync(fullPath, 'utf8');

    const versionPropMatch = source.match(/\bversion:\s*(\d+)\b/);
    const declaredVersion = versionPropMatch ? Number(versionPropMatch[1]) : null;
    if (declaredVersion !== null && declaredVersion !== prefixVersion) {
      throw new Error(
        `Migration version mismatch in ${filename}: prefix is ${prefixVersion}, declared version is ${declaredVersion}`,
      );
    }
    const version = declaredVersion ?? prefixVersion;

    const sqlMatch = source.match(/export const (MIGRATION_[A-Z0-9_]+_SQL)\s*=\s*`([\s\S]*?)`;/);
    if (!sqlMatch || !sqlMatch[2].trim()) {
      throw new Error(`Could not extract non-empty MIGRATION_*_SQL from ${filename}`);
    }

    discovered.push({
      version,
      name: filename.replace(/\.ts$/, ''),
      filename,
      constantName: sqlMatch[1],
      upSql: sqlMatch[2],
    });
  }

  discovered.sort((a, b) => a.version - b.version);

  if (discovered.length === 0) {
    throw new Error(`No numbered migration files found in ${migrationsDir}`);
  }

  for (let i = 0; i < discovered.length; i += 1) {
    const expectedVersion = i + 1;
    if (discovered[i].version !== expectedVersion) {
      throw new Error(
        `Migrations must have strictly consecutive versions starting at 1: expected ${expectedVersion}, got ${discovered[i].version} (${discovered[i].filename})`,
      );
    }
  }

  return discovered;
}

/**
 * @param {DatabaseSync} db
 * @param {DiscoveredMigration[]} migrations
 * @returns {{ integrity_check: string; schemaVersion: number }}
 */
export function applyMigrationsToDatabase(db, migrations) {
  db.exec('PRAGMA foreign_keys = ON;');

  for (const migration of migrations) {
    db.exec('BEGIN IMMEDIATE;');
    try {
      db.exec(migration.upSql);
      db.exec(`PRAGMA user_version = ${migration.version};`);
      db.exec('COMMIT;');
    } catch (migrationErr) {
      try {
        db.exec('ROLLBACK;');
      } catch (rollbackErr) {
        throw new AggregateError(
          [migrationErr, rollbackErr],
          `Migration ${migration.filename} failed and rollback also failed`,
        );
      }
      throw migrationErr;
    }
  }

  const integrity = /** @type {{ integrity_check?: string } | undefined} */ (
    db.prepare('PRAGMA integrity_check;').get()
  );
  if (!integrity || integrity.integrity_check !== 'ok') {
    throw new Error(`SQLite integrity_check failed: ${JSON.stringify(integrity)}`);
  }

  const fkErrors = db.prepare('PRAGMA foreign_key_check;').all();
  if (fkErrors.length > 0) {
    throw new Error(`SQLite foreign_key_check failed: ${JSON.stringify(fkErrors)}`);
  }

  const userVersion = /** @type {{ user_version: number }} */ (
    db.prepare('PRAGMA user_version;').get()
  );

  return {
    integrity_check: integrity.integrity_check,
    schemaVersion: userVersion.user_version,
  };
}

/**
 * @param {{ migrationsDir?: string; outputPath?: string; rootDir?: string }} [options]
 */
export function buildStarterDatabase(options = {}) {
  const rootDir = options.rootDir ?? defaultRootDir;
  const migrationsDir = options.migrationsDir ?? defaultMigrationsDir;
  const outputPath = options.outputPath ?? defaultOutputPath;

  const migrations = discoverMigrations(migrationsDir);

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  for (const suffix of ['', '-wal', '-shm']) {
    const target = `${outputPath}${suffix}`;
    if (fs.existsSync(target)) {
      fs.unlinkSync(target);
    }
  }

  const db = new DatabaseSync(outputPath);
  try {
    const applied = applyMigrationsToDatabase(db, migrations);
    const activityCount = /** @type {{ c: number }} */ (
      db.prepare('SELECT COUNT(*) AS c FROM activity_types;').get()
    );
    const childCount = /** @type {{ c: number }} */ (
      db.prepare('SELECT COUNT(*) AS c FROM children;').get()
    );

    return {
      starterDb: path.relative(rootDir, outputPath),
      integrity_check: applied.integrity_check,
      schemaVersion: applied.schemaVersion,
      activityTypes: Number(activityCount.c),
      children: Number(childCount.c),
    };
  } finally {
    db.close();
  }
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === __filename;
if (isMain) {
  const summary = buildStarterDatabase();
  console.log(JSON.stringify(summary));
}
