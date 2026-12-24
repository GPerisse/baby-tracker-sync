import * as SQLite from 'expo-sqlite';
import { createExpoSqliteExecutor } from './expoSqliteAdapter';
import type { SqliteExecutor } from './types';

export async function withStagingSqliteDatabase<T>(
  fn: (stagingDb: SqliteExecutor) => Promise<T>,
): Promise<T> {
  const stagingName = `restore_staging_${Date.now()}.db`;
  let rawStaging: SQLite.SQLiteDatabase | null = null;
  try {
    rawStaging = await SQLite.openDatabaseAsync(stagingName);
    const stagingExec = createExpoSqliteExecutor(rawStaging);
    return await fn(stagingExec);
  } finally {
    if (rawStaging) {
      await rawStaging.closeAsync().catch((closeErr: unknown) => {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Backup] Falha ao fechar banco temporário:', closeErr);
        }
      });
    }
    await SQLite.deleteDatabaseAsync(stagingName).catch((delErr: unknown) => {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[Backup] Falha ao apagar banco temporário:', delErr);
      }
    });
  }
}
