import type { SQLiteDatabase } from 'expo-sqlite';
import type { SqlValue, SqliteExecutor } from './types';

export function createExpoSqliteExecutor(db: SQLiteDatabase): SqliteExecutor {
  return {
    async execAsync(sql: string): Promise<void> {
      await db.execAsync(sql);
    },
    async runAsync(sql: string, params: SqlValue[] = []): Promise<{ changes: number }> {
      const result = await db.runAsync(sql, params);
      return { changes: result.changes };
    },
    async getFirstAsync<T>(sql: string, params: SqlValue[] = []): Promise<T | null> {
      return await db.getFirstAsync<T>(sql, params);
    },
    async getAllAsync<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
      return await db.getAllAsync<T>(sql, params);
    },
    async withTransactionAsync<T>(fn: () => Promise<T>): Promise<T> {
      let result!: T;
      await db.withTransactionAsync(async () => {
        result = await fn();
      });
      return result;
    },
  };
}
