import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { migrateDatabase, type MigrationResult } from './migrate';
import type { SqliteExecutor } from './types';
import { openWebDatabase, type WebDatabaseExecutor } from './webDatabase';
import { WriteQueue } from './writeQueue';

interface DatabaseContextValue {
  db: SqliteExecutor;
  rawDb: null;
  writeQueue: WriteQueue;
  migrationResult: MigrationResult;
  dataVersion: number;
  recheckDatabase: () => Promise<void>;
}

const DatabaseContext = createContext<DatabaseContextValue | null>(null);

export function DatabaseProvider({ children }: { children: React.ReactNode }) {
  const writeQueue = useMemo(() => new WriteQueue(), []);
  const [db, setDb] = useState<WebDatabaseExecutor | null>(null);
  const [migrationResult, setMigrationResult] = useState<MigrationResult | null>(null);
  const [dataVersion, setDataVersion] = useState(0);

  useEffect(() => {
    const unsubscribe = writeQueue.subscribe((version) => {
      setDataVersion(version);
    });
    return unsubscribe;
  }, [writeQueue]);

  useEffect(() => {
    let active = true;
    let openedDb: WebDatabaseExecutor | null = null;

    void (async () => {
      try {
        openedDb = await openWebDatabase();
        const result = await migrateDatabase(openedDb);
        if (!active) {
          openedDb.close();
          return;
        }
        setDb(openedDb);
        setMigrationResult(result);
      } catch (err) {
        if (!active) return;
        setMigrationResult({
          status: 'migration_failed',
          error:
            err instanceof Error
              ? err.message
              : 'Não foi possível iniciar o banco local na Web.',
        });
      }
    })();

    return () => {
      active = false;
      if (openedDb) {
        openedDb.close();
      }
    };
  }, []);

  const recheckDatabase = useCallback(async () => {
    if (!db) return;
    const result = await migrateDatabase(db);
    setMigrationResult(result);
  }, [db]);

  if (!migrationResult || !db) {
    return null;
  }

  return (
    <DatabaseContext.Provider
      value={{
        db,
        rawDb: null,
        writeQueue,
        migrationResult,
        dataVersion,
        recheckDatabase,
      }}
    >
      {children}
    </DatabaseContext.Provider>
  );
}

export function useDatabase(): DatabaseContextValue {
  const ctx = useContext(DatabaseContext);
  if (!ctx) {
    throw new Error('useDatabase must be used inside DatabaseProvider');
  }
  return ctx;
}
