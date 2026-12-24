import type { SqliteExecutor } from './types';

export async function withStagingSqliteDatabase<T>(
  _fn: (stagingDb: SqliteExecutor) => Promise<T>,
): Promise<T> {
  throw new Error(
    'A restauração por arquivo local está disponível no aplicativo instalado no Android.',
  );
}
