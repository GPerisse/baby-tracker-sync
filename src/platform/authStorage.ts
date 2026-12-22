export const MAX_AUTH_STORAGE_CHUNK_SIZE = 1800;

export interface RawStorageBackend {
  getItem(key: string): Promise<string | null> | string | null;
  setItem(key: string, value: string): Promise<void> | void;
  removeItem(key: string): Promise<void> | void;
}

export interface ChunkedAuthStorage {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
}

const utf8Encoder = new TextEncoder();

function chunkCountKey(key: string): string {
  return `${key}.__chunks`;
}

function chunkItemKey(key: string, index: number): string {
  return `${key}.__chunk_${index}`;
}

function splitValueIntoChunks(value: string, maxChunkSize: number): string[] {
  if (value.length === 0) {
    return [''];
  }

  const chunks: string[] = [];
  let current = '';
  let currentBytes = 0;

  for (const codePoint of value) {
    const codePointBytes = utf8Encoder.encode(codePoint).byteLength;
    if (
      current.length > 0 &&
      (current.length + codePoint.length > maxChunkSize ||
        currentBytes + codePointBytes > maxChunkSize)
    ) {
      chunks.push(current);
      current = codePoint;
      currentBytes = codePointBytes;
    } else {
      current += codePoint;
      currentBytes += codePointBytes;
    }
  }

  if (current.length > 0) {
    chunks.push(current);
  }

  return chunks;
}

function parseChunkCount(raw: string | null): number {
  if (raw === null) return 0;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    return 0;
  }
  return parsed;
}

export function createMemoryStorageBackend(): RawStorageBackend {
  const store = new Map<string, string>();
  return {
    async getItem(key: string): Promise<string | null> {
      return store.get(key) ?? null;
    },
    async setItem(key: string, value: string): Promise<void> {
      store.set(key, value);
    },
    async removeItem(key: string): Promise<void> {
      store.delete(key);
    },
  };
}

export function createChunkedStorageAdapter(
  backend: RawStorageBackend,
  maxChunkSize: number = MAX_AUTH_STORAGE_CHUNK_SIZE,
): ChunkedAuthStorage {
  return {
    async getItem(key: string): Promise<string | null> {
      const countRaw = await backend.getItem(chunkCountKey(key));
      if (countRaw !== null) {
        const count = parseChunkCount(countRaw);
        if (count === 0) {
          return null;
        }
        const parts: string[] = [];
        for (let i = 0; i < count; i += 1) {
          const part = await backend.getItem(chunkItemKey(key, i));
          if (part === null) {
            return null;
          }
          parts.push(part);
        }
        return parts.join('');
      }
      return await backend.getItem(key);
    },

    async setItem(key: string, value: string): Promise<void> {
      const previousCount = parseChunkCount(await backend.getItem(chunkCountKey(key)));
      const chunks = splitValueIntoChunks(value, maxChunkSize);

      if (chunks.length === 1) {
        await backend.setItem(key, chunks[0]);
        if (previousCount > 0) {
          for (let i = 0; i < previousCount; i += 1) {
            await backend.removeItem(chunkItemKey(key, i));
          }
          await backend.removeItem(chunkCountKey(key));
        }
        return;
      }

      for (let i = 0; i < chunks.length; i += 1) {
        await backend.setItem(chunkItemKey(key, i), chunks[i]);
      }
      await backend.setItem(chunkCountKey(key), String(chunks.length));
      await backend.removeItem(key);

      for (let i = chunks.length; i < previousCount; i += 1) {
        await backend.removeItem(chunkItemKey(key, i));
      }
    },

    async removeItem(key: string): Promise<void> {
      const previousCount = parseChunkCount(await backend.getItem(chunkCountKey(key)));
      for (let i = 0; i < previousCount; i += 1) {
        await backend.removeItem(chunkItemKey(key, i));
      }
      if (previousCount > 0) {
        await backend.removeItem(chunkCountKey(key));
      } else {
        const rawCountEntry = await backend.getItem(chunkCountKey(key));
        if (rawCountEntry !== null) {
          await backend.removeItem(chunkCountKey(key));
        }
      }
      await backend.removeItem(key);
    },
  };
}

function sanitizeSecureStoreKey(key: string): string {
  const sanitized = key.replace(/[^a-zA-Z0-9._-]/g, '_');
  return sanitized.length > 0 ? sanitized : '_empty_key_';
}

function getWebLocalStorageBackend(): RawStorageBackend | null {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return null;
    }
    const probeKey = '__bt_storage_probe__';
    window.localStorage.setItem(probeKey, '1');
    window.localStorage.removeItem(probeKey);
    return {
      getItem(key: string): string | null {
        return window.localStorage.getItem(key);
      },
      setItem(key: string, value: string): void {
        window.localStorage.setItem(key, value);
      },
      removeItem(key: string): void {
        window.localStorage.removeItem(key);
      },
    };
  } catch {
    return null;
  }
}

function createPlatformBackend(): RawStorageBackend {
  const fallbackMemory = createMemoryStorageBackend();
  const isNodeRuntime =
    typeof process !== 'undefined' &&
    typeof process.versions === 'object' &&
    process.versions !== null &&
    typeof process.versions.node === 'string';

  if (isNodeRuntime) {
    return fallbackMemory;
  }

  let resolvedPromise: Promise<RawStorageBackend> | null = null;

  const resolveNativeOrWebBackend = async (): Promise<RawStorageBackend> => {
    try {
      const rn = await import('react-native');
      if (rn.Platform.OS === 'web') {
        return getWebLocalStorageBackend() ?? fallbackMemory;
      }
      const SecureStore = await import('expo-secure-store');
      const available = await SecureStore.isAvailableAsync();
      if (!available) {
        return fallbackMemory;
      }
      return {
        async getItem(key: string): Promise<string | null> {
          return await SecureStore.getItemAsync(sanitizeSecureStoreKey(key));
        },
        async setItem(key: string, value: string): Promise<void> {
          await SecureStore.setItemAsync(sanitizeSecureStoreKey(key), value);
        },
        async removeItem(key: string): Promise<void> {
          await SecureStore.deleteItemAsync(sanitizeSecureStoreKey(key));
        },
      };
    } catch {
      return getWebLocalStorageBackend() ?? fallbackMemory;
    }
  };

  const getBackend = (): Promise<RawStorageBackend> => {
    if (!resolvedPromise) {
      resolvedPromise = resolveNativeOrWebBackend();
    }
    return resolvedPromise;
  };

  return {
    async getItem(key: string): Promise<string | null> {
      const target = await getBackend();
      return await target.getItem(key);
    },
    async setItem(key: string, value: string): Promise<void> {
      const target = await getBackend();
      await target.setItem(key, value);
    },
    async removeItem(key: string): Promise<void> {
      const target = await getBackend();
      await target.removeItem(key);
    },
  };
}

export const authStorage: ChunkedAuthStorage = createChunkedStorageAdapter(
  createPlatformBackend(),
);
