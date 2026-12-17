import { ALL_MIGRATIONS, LATEST_SCHEMA_VERSION } from './migrations';
import type { SqliteExecutor } from './types';

export type MigrationResult =
  | { status: 'ready'; version: number }
  | { status: 'corrupt'; message: string }
  | { status: 'newer_schema'; dbVersion: number; appVersion: number }
  | { status: 'migration_failed'; error: string };

export async function migrateDatabase(db: SqliteExecutor): Promise<MigrationResult> {
  try {
    await db.execAsync('PRAGMA foreign_keys = ON;');

    const checkRow = await db.getFirstAsync<{ quick_check: string }>('PRAGMA quick_check;');
    if (!checkRow || checkRow.quick_check.toLowerCase() !== 'ok') {
      return {
        status: 'corrupt',
        message: checkRow?.quick_check ?? 'SQLite integrity check failed.',
      };
    }

    const versionRow = await db.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
    const currentVersion = versionRow?.user_version ?? 0;

    if (currentVersion > LATEST_SCHEMA_VERSION) {
      return {
        status: 'newer_schema',
        dbVersion: currentVersion,
        appVersion: LATEST_SCHEMA_VERSION,
      };
    }

    const pending = ALL_MIGRATIONS.filter((m) => m.version > currentVersion).sort(
      (a, b) => a.version - b.version,
    );

    for (const migration of pending) {
      try {
        await db.withTransactionAsync(async () => {
          await db.execAsync(migration.upSql);
          await db.execAsync(`PRAGMA user_version = ${migration.version};`);
        });
      } catch (err) {
        return {
          status: 'migration_failed',
          error: err instanceof Error ? err.message : String(err),
        };
      }
    }

    return { status: 'ready', version: LATEST_SCHEMA_VERSION };
  } catch (err) {
    return {
      status: 'migration_failed',
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
