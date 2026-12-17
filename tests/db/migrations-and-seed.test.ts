import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrateDatabase } from '@/db/migrate';
import { LATEST_SCHEMA_VERSION } from '@/db/migrations';
import { createNodeSqliteExecutor } from '@/db/testing/nodeSqliteAdapter';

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
});
