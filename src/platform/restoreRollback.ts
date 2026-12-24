import { LATEST_SCHEMA_VERSION } from '@/db/migrations';
import { BACKUP_FORMAT_VERSION, type HouseholdBackupPayload } from './backupService';

export const PRE_RESTORE_ROLLBACK_FILENAME = 'baby_tracker_pre_restore_rollback.json';

export interface RollbackStorage {
  write(content: string): Promise<void>;
  read(): Promise<string | null>;
  remove(): Promise<void>;
}

const REQUIRED_TABLE_KEYS = [
  'household_settings',
  'children',
  'caregivers',
  'child_preferences',
  'events',
  'nursing_segments',
  'volume_entries',
  'diaper_entries',
  'reminders',
] as const;

const REQUIRED_COUNT_KEYS = [
  'householdSettings',
  'children',
  'caregivers',
  'childPreferences',
  'events',
  'nursingSegments',
  'volumeEntries',
  'diaperEntries',
  'reminders',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export function isValidRollbackPayload(value: unknown): value is HouseholdBackupPayload {
  if (!isRecord(value)) return false;
  if (value.formatVersion !== BACKUP_FORMAT_VERSION) return false;
  if (
    typeof value.schemaVersion !== 'number' ||
    !Number.isSafeInteger(value.schemaVersion) ||
    value.schemaVersion < 1 ||
    value.schemaVersion > LATEST_SCHEMA_VERSION
  ) {
    return false;
  }
  if (typeof value.createdAt !== 'string' || value.createdAt.length === 0) {
    return false;
  }
  if (!isRecord(value.tables) || !isRecord(value.counts)) {
    return false;
  }

  for (const tableKey of REQUIRED_TABLE_KEYS) {
    if (!Array.isArray(value.tables[tableKey])) {
      return false;
    }
  }

  for (const countKey of REQUIRED_COUNT_KEYS) {
    const countVal = value.counts[countKey];
    if (typeof countVal !== 'number' || !Number.isSafeInteger(countVal) || countVal < 0) {
      return false;
    }
  }

  return true;
}

export function createMemoryRollbackStorage(initialContent: string | null = null): RollbackStorage {
  let content = initialContent;
  return {
    async write(nextContent: string): Promise<void> {
      content = nextContent;
    },
    async read(): Promise<string | null> {
      return content;
    },
    async remove(): Promise<void> {
      content = null;
    },
  };
}

function isWebBrowserRuntime(): boolean {
  return typeof window !== 'undefined' && typeof document !== 'undefined';
}

function createExpoDocumentRollbackStorage(): RollbackStorage {
  const resolveFile = async () => {
    const FileSystem = await import('expo-file-system/legacy');
    const baseDir = FileSystem.documentDirectory;
    if (!baseDir) {
      throw new Error('Diretório privado do aplicativo indisponível para salvar o rollback.');
    }
    const normalizedBase = baseDir.endsWith('/') ? baseDir : `${baseDir}/`;
    return { FileSystem, uri: `${normalizedBase}${PRE_RESTORE_ROLLBACK_FILENAME}` };
  };

  return {
    async write(content: string): Promise<void> {
      if (isWebBrowserRuntime()) return;
      const { FileSystem, uri } = await resolveFile();
      await FileSystem.writeAsStringAsync(uri, content, {
        encoding: FileSystem.EncodingType.UTF8,
      });
    },
    async read(): Promise<string | null> {
      if (isWebBrowserRuntime()) return null;
      const { FileSystem, uri } = await resolveFile();
      const info = await FileSystem.getInfoAsync(uri);
      if (!info.exists) {
        return null;
      }
      return await FileSystem.readAsStringAsync(uri, {
        encoding: FileSystem.EncodingType.UTF8,
      });
    },
    async remove(): Promise<void> {
      if (isWebBrowserRuntime()) return;
      const { FileSystem, uri } = await resolveFile();
      const info = await FileSystem.getInfoAsync(uri);
      if (info.exists) {
        await FileSystem.deleteAsync(uri, { idempotent: true });
      }
    },
  };
}

const defaultRollbackStorage = createExpoDocumentRollbackStorage();

export async function savePreRestoreRollback(
  payload: HouseholdBackupPayload,
  storage: RollbackStorage = defaultRollbackStorage,
): Promise<void> {
  if (!isValidRollbackPayload(payload)) {
    throw new Error('Snapshot de rollback inválido.');
  }
  await storage.write(JSON.stringify(payload));
}

export async function loadPreRestoreRollback(
  storage: RollbackStorage = defaultRollbackStorage,
): Promise<HouseholdBackupPayload | null> {
  try {
    const raw = await storage.read();
    if (!raw) {
      return null;
    }
    const parsed: unknown = JSON.parse(raw);
    return isValidRollbackPayload(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export async function clearPreRestoreRollback(
  storage: RollbackStorage = defaultRollbackStorage,
): Promise<boolean> {
  try {
    await storage.remove();
    return true;
  } catch {
    return false;
  }
}
