import initSqlJs, { type Database, type SqlJsStatic } from 'sql.js';
import type { SqlValue, SqliteExecutor } from './types';

export const WEB_IDB_NAME = 'baby-tracker-sqlite';
export const WEB_IDB_STORE = 'snapshots';
export const WEB_IDB_KEY = 'primary';

export interface SnapshotStore {
  load(): Promise<Uint8Array | null>;
  save(snapshot: Uint8Array): Promise<void>;
}

export interface WebDatabaseExecutor extends SqliteExecutor {
  withExclusiveTransactionAsync<T>(fn: () => Promise<T>): Promise<T>;
  exportSnapshot(): Uint8Array;
  close(): void;
}

export interface OpenWebDatabaseOptions {
  snapshotStore?: SnapshotStore;
  locateFile?: (file: string) => string;
  wasmBinary?: ArrayBuffer;
}

export function createMemorySnapshotStore(initial: Uint8Array | null = null): SnapshotStore {
  let latest = initial ? new Uint8Array(initial) : null;
  return {
    async load(): Promise<Uint8Array | null> {
      return latest ? new Uint8Array(latest) : null;
    },
    async save(snapshot: Uint8Array): Promise<void> {
      latest = new Uint8Array(snapshot);
    },
  };
}

function openSnapshotIdb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponível neste navegador.'));
      return;
    }
    const request = indexedDB.open(WEB_IDB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(WEB_IDB_STORE)) {
        db.createObjectStore(WEB_IDB_STORE);
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error('Não foi possível abrir o IndexedDB.'));
  });
}

export function createIndexedDbSnapshotStore(): SnapshotStore {
  return {
    async load(): Promise<Uint8Array | null> {
      const idb = await openSnapshotIdb();
      try {
        return await new Promise<Uint8Array | null>((resolve, reject) => {
          const tx = idb.transaction(WEB_IDB_STORE, 'readonly');
          const store = tx.objectStore(WEB_IDB_STORE);
          const req = store.get(WEB_IDB_KEY);
          req.onsuccess = () => {
            const value: unknown = req.result;
            if (value instanceof Uint8Array) {
              resolve(new Uint8Array(value));
            } else if (value instanceof ArrayBuffer) {
              resolve(new Uint8Array(value));
            } else {
              resolve(null);
            }
          };
          req.onerror = () =>
            reject(req.error ?? new Error('Não foi possível ler o snapshot no IndexedDB.'));
        });
      } finally {
        idb.close();
      }
    },

    async save(snapshot: Uint8Array): Promise<void> {
      const idb = await openSnapshotIdb();
      try {
        await new Promise<void>((resolve, reject) => {
          const tx = idb.transaction(WEB_IDB_STORE, 'readwrite');
          const store = tx.objectStore(WEB_IDB_STORE);
          store.put(new Uint8Array(snapshot), WEB_IDB_KEY);
          tx.oncomplete = () => resolve();
          tx.onerror = () =>
            reject(tx.error ?? new Error('Não foi possível salvar o snapshot no IndexedDB.'));
          tx.onabort = () =>
            reject(tx.error ?? new Error('Transação abortada ao salvar no IndexedDB.'));
        });
      } finally {
        idb.close();
      }
    },
  };
}

function isMutatingSql(sql: string): boolean {
  const trimmed = sql.trim().toUpperCase();
  if (trimmed.startsWith('SELECT') || trimmed.startsWith('EXPLAIN')) {
    return false;
  }
  if (trimmed.startsWith('PRAGMA')) {
    return trimmed.includes('USER_VERSION') && trimmed.includes('=');
  }
  return true;
}

let cachedSqlJsPromise: Promise<SqlJsStatic> | null = null;

async function loadSqlJs(options?: OpenWebDatabaseOptions): Promise<SqlJsStatic> {
  if (options?.locateFile || options?.wasmBinary) {
    return await initSqlJs({
      ...(options.locateFile ? { locateFile: options.locateFile } : {}),
      ...(options.wasmBinary ? { wasmBinary: options.wasmBinary } : {}),
    });
  }
  if (!cachedSqlJsPromise) {
    cachedSqlJsPromise = initSqlJs({
      locateFile: () => '/sql-wasm.wasm',
    }).catch((err: unknown) => {
      cachedSqlJsPromise = null;
      throw err;
    });
  }
  return await cachedSqlJsPromise;
}

export function createSqlJsExecutor(
  rawDb: Database,
  snapshotStore?: SnapshotStore,
): WebDatabaseExecutor {
  let inTransaction = false;
  let persistChain: Promise<void> = Promise.resolve();

  const persistSnapshot = (): Promise<void> => {
    if (!snapshotStore) {
      return Promise.resolve();
    }
    const bytes = rawDb.export();
    const next = persistChain.then(
      () => snapshotStore.save(bytes),
      () => snapshotStore.save(bytes),
    );
    persistChain = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };

  const withTransaction = async <T>(fn: () => Promise<T>): Promise<T> => {
    if (inTransaction) {
      return await fn();
    }
    inTransaction = true;
    rawDb.exec('BEGIN IMMEDIATE;');
    try {
      const result = await fn();
      rawDb.exec('COMMIT;');
      inTransaction = false;
      await persistSnapshot();
      return result;
    } catch (err) {
      try {
        rawDb.exec('ROLLBACK;');
      } catch (rollbackErr) {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[WebDB] Falha ao reverter transação:', rollbackErr);
        }
      }
      inTransaction = false;
      throw err;
    }
  };

  return {
    async execAsync(sql: string): Promise<void> {
      rawDb.exec(sql);
      if (!inTransaction && isMutatingSql(sql)) {
        await persistSnapshot();
      }
    },

    async runAsync(sql: string, params: SqlValue[] = []): Promise<{ changes: number }> {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params);
        }
        stmt.step();
      } finally {
        stmt.free();
      }
      const changes = rawDb.getRowsModified();
      if (!inTransaction) {
        await persistSnapshot();
      }
      return { changes };
    },

    async getFirstAsync<T>(sql: string, params: SqlValue[] = []): Promise<T | null> {
      const stmt = rawDb.prepare(sql);
      try {
        if (params.length > 0) {
          stmt.bind(params);
        }
        if (!stmt.step()) {
          return null;
        }
        return stmt.getAsObject() as T;
      } finally {
        stmt.free();
      }
    },

    async getAllAsync<T>(sql: string, params: SqlValue[] = []): Promise<T[]> {
      const stmt = rawDb.prepare(sql);
      const rows: T[] = [];
      try {
        if (params.length > 0) {
          stmt.bind(params);
        }
        while (stmt.step()) {
          rows.push(stmt.getAsObject() as T);
        }
      } finally {
        stmt.free();
      }
      return rows;
    },

    withTransactionAsync: withTransaction,
    withExclusiveTransactionAsync: withTransaction,

    exportSnapshot(): Uint8Array {
      return rawDb.export();
    },

    close(): void {
      rawDb.close();
    },
  };
}

export async function openWebDatabase(
  options?: OpenWebDatabaseOptions,
): Promise<WebDatabaseExecutor> {
  const store = options?.snapshotStore ?? createIndexedDbSnapshotStore();
  const [SQL, existingSnapshot] = await Promise.all([
    loadSqlJs(options),
    store.load().catch((err: unknown) => {
      if (typeof __DEV__ !== 'undefined' && __DEV__) {
        console.warn('[WebDB] Falha ao ler snapshot salvo; iniciando banco limpo:', err);
      }
      return null;
    }),
  ]);

  const rawDb =
    existingSnapshot && existingSnapshot.byteLength > 0
      ? new SQL.Database(existingSnapshot)
      : new SQL.Database();

  rawDb.exec('PRAGMA foreign_keys = ON;');
  return createSqlJsExecutor(rawDb, store);
}
