import { DatabaseSync } from 'node:sqlite';
import type { SqlValue, SqliteExecutor } from '../types';

export function createNodeSqliteExecutor(db: DatabaseSync): SqliteExecutor {
  let inTransaction = false;

  return {
    async execAsync(sql: string): Promise<void> {
      db.exec(sql);
    },
    async runAsync(sql: string, params: SqlValue[] = []): Promise<{ changes: number }> {
      const stmt = db.prepare(sql);
      const res = stmt.run(...params);
      return { changes: Number(res.changes ?? 0) };
    },
    async getFirstAsync<T>(sql: string, params: SqlValue[] = []): Promise<T | null> {
      const stmt = db.prepare(sql);
      const row = stmt.get(...params) as T | undefined;
      return row ?? null;
    },
    async getAllAsync<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
      const stmt = db.prepare(sql);
      return stmt.all(...params) as T[];
    },
    async withTransactionAsync<T>(fn: () => Promise<T>): Promise<T> {
      if (inTransaction) {
        return await fn();
      }
      inTransaction = true;
      db.exec('BEGIN IMMEDIATE;');
      try {
        const result = await fn();
        db.exec('COMMIT;');
        return result;
      } catch (err) {
        try {
          db.exec('ROLLBACK;');
        } catch {
          // ignore rollback error if already rolled back
        }
        throw err;
      } finally {
        inTransaction = false;
      }
    },
  };
}
