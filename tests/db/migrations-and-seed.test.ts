import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import { LATEST_SCHEMA_VERSION } from '@/db/migrations';
import { createNodeSqliteExecutor } from '@/db/testing/nodeSqliteAdapter';
import {
  applyMigrationsToDatabase,
  buildStarterDatabase,
  discoverMigrations,
} from '../../scripts/build-starter-db.mjs';

describe('SQLite migrations and starter seed parity', () => {
  it('matches assets/db/starter.db schema and built-in activity_types against fresh migration', async () => {
    const starterPath = path.resolve(process.cwd(), 'assets/db/starter.db');
    const seedRaw = new DatabaseSync(starterPath, { readOnly: true });
    const freshRaw = new DatabaseSync(':memory:');

    try {
      const freshExec = createNodeSqliteExecutor(freshRaw);
      const res = await migrateDatabase(freshExec);
      expect(res).toEqual({ status: 'ready', version: LATEST_SCHEMA_VERSION });

      const seedObjects = seedRaw
        .prepare(
          "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .all();
      const freshObjects = freshRaw
        .prepare(
          "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
        )
        .all();

      expect(seedObjects).toEqual(freshObjects);

      const seedActivities = seedRaw
        .prepare('SELECT * FROM activity_types ORDER BY default_sort_order ASC')
        .all();
      const freshActivities = freshRaw
        .prepare('SELECT * FROM activity_types ORDER BY default_sort_order ASC')
        .all();
      expect(seedActivities).toEqual(freshActivities);
      expect(seedActivities).toHaveLength(6);

      const seedVersion = seedRaw.prepare('PRAGMA user_version;').get() as { user_version: number };
      expect(seedVersion.user_version).toBe(LATEST_SCHEMA_VERSION);
    } finally {
      seedRaw.close();
      freshRaw.close();
    }
  });

  it('blocks writes and returns newer_schema when DB user_version exceeds app schema version', async () => {
    const raw = new DatabaseSync(':memory:');
    try {
      const exec = createNodeSqliteExecutor(raw);
      await migrateDatabase(exec);
      raw.exec('PRAGMA user_version = 99;');

      const res = await migrateDatabase(exec);
      expect(res).toEqual({
        status: 'newer_schema',
        dbVersion: 99,
        appVersion: LATEST_SCHEMA_VERSION,
      });
    } finally {
      raw.close();
    }
  });

  it('discovers and applies multiple numbered migrations in numeric order while ignoring index.ts', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bt-seed-test-'));
    const migDir = path.join(tmpDir, 'migrations');
    const outPath = path.join(tmpDir, 'out', 'starter.db');
    fs.mkdirSync(migDir, { recursive: true });

    try {
      const realMigrationsDir = path.resolve(process.cwd(), 'src/db/migrations');
      fs.copyFileSync(
        path.join(realMigrationsDir, '001_initial.ts'),
        path.join(migDir, '001_initial.ts'),
      );
      fs.copyFileSync(
        path.join(realMigrationsDir, 'index.ts'),
        path.join(migDir, 'index.ts'),
      );

      fs.writeFileSync(
        path.join(migDir, '002_care_journal.ts'),
        `export const MIGRATION_002_CARE_JOURNAL_SQL = \`
          CREATE TABLE care_journal (
            id TEXT PRIMARY KEY NOT NULL,
            child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
            title TEXT NOT NULL
          );
        \`;
        export const migration002 = { version: 2, name: '002_care_journal', upSql: MIGRATION_002_CARE_JOURNAL_SQL };
        `,
        'utf8',
      );

      // 010 vs 003 check: write 003 depending on care_journal created in 002
      fs.writeFileSync(
        path.join(migDir, '003_care_journal_idx.ts'),
        `export const MIGRATION_003_CARE_JOURNAL_IDX_SQL = \`
          ALTER TABLE care_journal ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
          CREATE INDEX idx_care_journal_child ON care_journal (child_id, pinned DESC);
        \`;
        export const migration003 = { version: 3, name: '003_care_journal_idx', upSql: MIGRATION_003_CARE_JOURNAL_IDX_SQL };
        `,
        'utf8',
      );

      const discovered = discoverMigrations(migDir);
      expect(discovered.map((m) => m.version)).toEqual([1, 2, 3]);
      expect(discovered.map((m) => m.filename)).toEqual([
        '001_initial.ts',
        '002_care_journal.ts',
        '003_care_journal_idx.ts',
      ]);

      const summary = buildStarterDatabase({
        migrationsDir: migDir,
        outputPath: outPath,
        rootDir: tmpDir,
      });
      expect(summary.integrity_check).toBe('ok');
      expect(summary.schemaVersion).toBe(3);
      expect(summary.activityTypes).toBe(6);

      // Parity check against migrating an in-memory DB step by step from migrateDatabase + pending migrations
      const builtRaw = new DatabaseSync(outPath, { readOnly: true });
      const memRaw = new DatabaseSync(':memory:');
      try {
        const memExec = createNodeSqliteExecutor(memRaw);
        const baseRes = await migrateDatabase(memExec);
        expect(baseRes).toEqual({ status: 'ready', version: LATEST_SCHEMA_VERSION });

        applyMigrationsToDatabase(memRaw, discovered.slice(1));

        const builtSchema = builtRaw
          .prepare(
            "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
          )
          .all();
        const memSchema = memRaw
          .prepare(
            "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name",
          )
          .all();

        expect(builtSchema).toEqual(memSchema);
        const memVersion = memRaw.prepare('PRAGMA user_version;').get() as { user_version: number };
        expect(memVersion.user_version).toBe(3);
      } finally {
        builtRaw.close();
        memRaw.close();
      }

      // Non-consecutive version gap must be rejected
      fs.unlinkSync(path.join(migDir, '002_care_journal.ts'));
      expect(() => discoverMigrations(migDir)).toThrow(/consecutive/);

      // Empty SQL must be rejected
      fs.writeFileSync(
        path.join(migDir, '002_empty.ts'),
        'export const MIGRATION_002_EMPTY_SQL = `   `;',
        'utf8',
      );
      expect(() => discoverMigrations(migDir)).toThrow(/non-empty/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
