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
      for (const file of fs.readdirSync(realMigrationsDir)) {
        const srcFile = path.join(realMigrationsDir, file);
        if (fs.statSync(srcFile).isFile()) {
          fs.copyFileSync(srcFile, path.join(migDir, file));
        }
      }

      const nextV1 = LATEST_SCHEMA_VERSION + 1;
      const nextV2 = LATEST_SCHEMA_VERSION + 2;
      const pad3 = (n: number) => String(n).padStart(3, '0');

      fs.writeFileSync(
        path.join(migDir, `${pad3(nextV1)}_care_journal.ts`),
        `export const MIGRATION_${pad3(nextV1)}_CARE_JOURNAL_SQL = \`
          CREATE TABLE care_journal (
            id TEXT PRIMARY KEY NOT NULL,
            child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
            title TEXT NOT NULL
          );
        \`;
        export const migrationCareJournal = { version: ${nextV1}, name: '${pad3(nextV1)}_care_journal', upSql: MIGRATION_${pad3(nextV1)}_CARE_JOURNAL_SQL };
        `,
        'utf8',
      );

      fs.writeFileSync(
        path.join(migDir, `${pad3(nextV2)}_care_journal_idx.ts`),
        `export const MIGRATION_${pad3(nextV2)}_CARE_JOURNAL_IDX_SQL = \`
          ALTER TABLE care_journal ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
          CREATE INDEX idx_care_journal_child ON care_journal (child_id, pinned DESC);
        \`;
        export const migrationCareJournalIdx = { version: ${nextV2}, name: '${pad3(nextV2)}_care_journal_idx', upSql: MIGRATION_${pad3(nextV2)}_CARE_JOURNAL_IDX_SQL };
        `,
        'utf8',
      );

      const discovered = discoverMigrations(migDir);
      expect(discovered.map((m) => m.version)).toEqual([1, 2, nextV1, nextV2]);
      expect(discovered.some((m) => m.filename === 'index.ts')).toBe(false);

      const summary = buildStarterDatabase({
        migrationsDir: migDir,
        outputPath: outPath,
        rootDir: tmpDir,
      });
      expect(summary.integrity_check).toBe('ok');
      expect(summary.schemaVersion).toBe(nextV2);
      expect(summary.activityTypes).toBe(6);

      // Parity check against migrating an in-memory DB step by step from migrateDatabase + pending migrations
      const builtRaw = new DatabaseSync(outPath, { readOnly: true });
      const memRaw = new DatabaseSync(':memory:');
      try {
        const memExec = createNodeSqliteExecutor(memRaw);
        const baseRes = await migrateDatabase(memExec);
        expect(baseRes).toEqual({ status: 'ready', version: LATEST_SCHEMA_VERSION });

        applyMigrationsToDatabase(memRaw, discovered.slice(LATEST_SCHEMA_VERSION));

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
        expect(memVersion.user_version).toBe(nextV2);
      } finally {
        builtRaw.close();
        memRaw.close();
      }

      // Non-consecutive version gap must be rejected
      fs.unlinkSync(path.join(migDir, `${pad3(nextV1)}_care_journal.ts`));
      expect(() => discoverMigrations(migDir)).toThrow(/consecutive/);

      // Empty SQL must be rejected
      fs.writeFileSync(
        path.join(migDir, `${pad3(nextV1)}_empty.ts`),
        `export const MIGRATION_${pad3(nextV1)}_EMPTY_SQL = \`   \`;`,
        'utf8',
      );
      expect(() => discoverMigrations(migDir)).toThrow(/non-empty/);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
