import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { SQLiteProvider, useSQLiteContext, type SQLiteDatabase } from 'expo-sqlite';
import { createExpoSqliteExecutor } from './expoSqliteAdapter';
import { migrateDatabase, type MigrationResult } from './migrate';
import type { SqliteExecutor } from './types';
import { WriteQueue } from './writeQueue';

interface DatabaseContextValue {
  db: SqliteExecutor;
  rawDb: SQLiteDatabase | null;
  writeQueue: WriteQueue;
  migrationResult: MigrationResult;
  dataVersion: number;
  recheckDatabase: () => Promise<void>;
}

const DatabaseContext = createContext<DatabaseContextValue | null>(null);

const STARTER_DB_ASSET = require('../../assets/db/starter.db');

function InnerDatabaseProvider({ children }: { children: React.ReactNode }) {
  const rawDb = useSQLiteContext();
  const db = useMemo(() => createExpoSqliteExecutor(rawDb), [rawDb]);
  const writeQueue = useMemo(() => new WriteQueue(), []);
  const [migrationResult, setMigrationResult] = useState<MigrationResult | null>(null);
  const [dataVersion, setDataVersion] = useState(0);

  useEffect(() => {
    const unsubscribe = writeQueue.subscribe((version) => {
      setDataVersion(version);
    });
    return unsubscribe;
  }, [writeQueue]);

  const recheckDatabase = useCallback(async () => {
    const result = await migrateDatabase(db);
    setMigrationResult(result);
  }, [db]);

  useEffect(() => {
    let active = true;
    migrateDatabase(db)
      .then((result) => {
        if (active) {
          setMigrationResult(result);
        }
      })
      .catch((err: unknown) => {
        if (active) {
          setMigrationResult({
            status: 'migration_failed',
            error: err instanceof Error ? err.message : String(err),
          });
        }
      });
    return () => {
      active = false;
    };
  }, [db]);

  if (!migrationResult) {
    return null;
  }

  return (
    <DatabaseContext.Provider
      value={{
        db,
        rawDb,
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

export function DatabaseProvider({ children }: { children: React.ReactNode }) {
  const handleInit = useCallback(async (db: SQLiteDatabase) => {
    await db.execAsync('PRAGMA foreign_keys = ON;');
  }, []);

  return (
    <SQLiteProvider
      databaseName="care.db"
      assetSource={{ assetId: STARTER_DB_ASSET, forceOverwrite: false }}
      onInit={handleInit}
    >
      <InnerDatabaseProvider>{children}</InnerDatabaseProvider>
    </SQLiteProvider>
  );
}

export function useDatabase(): DatabaseContextValue {
  const ctx = useContext(DatabaseContext);
  if (!ctx) {
    throw new Error('useDatabase must be used inside DatabaseProvider');
  }
  return ctx;
}
