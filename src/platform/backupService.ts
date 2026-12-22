import { migrateDatabase } from '@/db/migrate';
import { LATEST_SCHEMA_VERSION } from '@/db/migrations';
import type {
  CaregiverRow,
  ChildPreferenceRow,
  ChildRow,
  DiaperEntryRow,
  EventRow,
  HouseholdSettingRow,
  NursingSegmentRow,
  ReminderRow,
  SqliteExecutor,
  VolumeEntryRow,
} from '@/db/types';
import type { WriteQueue } from '@/db/writeQueue';
import { decryptArchiveJson, encryptArchiveJson } from './crypto';

export const BACKUP_FORMAT_VERSION = 1;

export class ArchiveSchemaTooNewError extends Error {
  readonly schemaVersion: number;

  constructor(schemaVersion: number) {
    super(
      `Este backup foi criado por uma versão mais recente do app (banco de dados v${schemaVersion}). Atualize o Baby Tracker antes de restaurar.`,
    );
    this.name = 'ArchiveSchemaTooNewError';
    this.schemaVersion = schemaVersion;
  }
}

export class ArchiveValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArchiveValidationError';
  }
}

export interface HouseholdBackupCounts {
  householdSettings: number;
  children: number;
  caregivers: number;
  childPreferences: number;
  events: number;
  nursingSegments: number;
  volumeEntries: number;
  diaperEntries: number;
  reminders: number;
}

export interface HouseholdBackupPayload {
  formatVersion: number;
  schemaVersion: number;
  createdAt: string;
  counts: HouseholdBackupCounts;
  tables: {
    household_settings: HouseholdSettingRow[];
    children: ChildRow[];
    caregivers: CaregiverRow[];
    child_preferences: ChildPreferenceRow[];
    events: EventRow[];
    nursing_segments: NursingSegmentRow[];
    volume_entries: VolumeEntryRow[];
    diaper_entries: DiaperEntryRow[];
    reminders: ReminderRow[];
  };
}

export interface RestorePreview {
  createdAt: string;
  schemaVersion: number;
  childNames: string[];
  eventCount: number;
  activeTimerCount: number;
  reminderCount: number;
  earliestEventAt: string | null;
  latestEventAt: string | null;
  payload: HouseholdBackupPayload;
}

async function readAllTables(db: SqliteExecutor): Promise<HouseholdBackupPayload['tables']> {
  const household_settings = await db.getAllAsync<HouseholdSettingRow>(
    'SELECT key, value FROM household_settings ORDER BY key ASC',
  );
  const children = await db.getAllAsync<ChildRow>(
    'SELECT * FROM children ORDER BY created_at ASC, id ASC',
  );
  const caregivers = await db.getAllAsync<CaregiverRow>(
    'SELECT * FROM caregivers ORDER BY created_at ASC, id ASC',
  );
  const child_preferences = await db.getAllAsync<ChildPreferenceRow>(
    'SELECT * FROM child_preferences ORDER BY child_id ASC, sort_order ASC',
  );
  const events = await db.getAllAsync<EventRow>(
    'SELECT * FROM events ORDER BY start_at ASC, id ASC',
  );
  const nursing_segments = await db.getAllAsync<NursingSegmentRow>(
    'SELECT * FROM nursing_segments ORDER BY event_id ASC, segment_index ASC',
  );
  const volume_entries = await db.getAllAsync<VolumeEntryRow>(
    'SELECT * FROM volume_entries ORDER BY event_id ASC',
  );
  const diaper_entries = await db.getAllAsync<DiaperEntryRow>(
    'SELECT * FROM diaper_entries ORDER BY event_id ASC',
  );
  const rawReminders = await db.getAllAsync<ReminderRow>(
    'SELECT * FROM reminders ORDER BY created_at ASC, id ASC',
  );
  // Strip platform-specific notification IDs; regenerate on destination phone.
  const reminders = rawReminders.map((r) => ({
    ...r,
    native_schedule_id: null,
    needs_reconcile: r.enabled === 1 ? 1 : 0,
  }));

  return {
    household_settings,
    children,
    caregivers,
    child_preferences,
    events,
    nursing_segments,
    volume_entries,
    diaper_entries,
    reminders,
  };
}

export async function createHouseholdBackupPayload(
  db: SqliteExecutor,
  nowIso: string = new Date().toISOString(),
): Promise<HouseholdBackupPayload> {
  const tables = await db.withTransactionAsync(async () => {
    return await readAllTables(db);
  });

  return {
    formatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: LATEST_SCHEMA_VERSION,
    createdAt: nowIso,
    counts: {
      householdSettings: tables.household_settings.length,
      children: tables.children.length,
      caregivers: tables.caregivers.length,
      childPreferences: tables.child_preferences.length,
      events: tables.events.length,
      nursingSegments: tables.nursing_segments.length,
      volumeEntries: tables.volume_entries.length,
      diaperEntries: tables.diaper_entries.length,
      reminders: tables.reminders.length,
    },
    tables,
  };
}

export async function exportEncryptedBackup(
  db: SqliteExecutor,
  passphrase: string,
  nowIso: string = new Date().toISOString(),
): Promise<{ encryptedJson: string; payload: HouseholdBackupPayload }> {
  const payload = await createHouseholdBackupPayload(db, nowIso);
  const encryptedJson = await encryptArchiveJson(JSON.stringify(payload), passphrase);
  return { encryptedJson, payload };
}

async function insertPayloadIntoCleanDatabase(
  db: SqliteExecutor,
  tables: HouseholdBackupPayload['tables'],
): Promise<void> {
  const syncTables = await db.getAllAsync<{ name: string }>(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sync_conflicts', 'sync_outbox')",
  );
  const syncTableSet = new Set(syncTables.map((t) => t.name));
  if (syncTableSet.has('sync_conflicts')) {
    await db.runAsync('DELETE FROM sync_conflicts');
  }
  if (syncTableSet.has('sync_outbox')) {
    await db.runAsync('DELETE FROM sync_outbox');
  }

  await db.runAsync('DELETE FROM reminders');
  await db.runAsync('DELETE FROM diaper_entries');
  await db.runAsync('DELETE FROM volume_entries');
  await db.runAsync('DELETE FROM nursing_segments');
  await db.runAsync('DELETE FROM events');
  await db.runAsync('DELETE FROM child_preferences');
  await db.runAsync('DELETE FROM caregivers');
  await db.runAsync('DELETE FROM children');
  await db.runAsync('DELETE FROM household_settings');

  for (const row of tables.household_settings) {
    await db.runAsync('INSERT INTO household_settings (key, value) VALUES (?, ?)', [
      row.key,
      row.value,
    ]);
  }

  for (const row of tables.children) {
    await db.runAsync(
      `INSERT INTO children (id, display_name, birth_date, reporting_timezone, preferred_volume_unit, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.display_name,
        row.birth_date ?? null,
        row.reporting_timezone,
        row.preferred_volume_unit,
        row.created_at,
        row.updated_at,
      ],
    );
  }

  for (const row of tables.caregivers) {
    await db.runAsync(
      'INSERT INTO caregivers (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)',
      [row.id, row.display_name, row.created_at, row.updated_at],
    );
  }

  for (const row of tables.child_preferences) {
    await db.runAsync(
      `INSERT INTO child_preferences (child_id, activity_code, is_visible, is_pinned, sort_order)
       VALUES (?, ?, ?, ?, ?)`,
      [row.child_id, row.activity_code, row.is_visible, row.is_pinned, row.sort_order],
    );
  }

  for (const row of tables.events) {
    await db.runAsync(
      `INSERT INTO events (
        id, child_id, caregiver_id, activity_code, start_at, end_at, status,
        recorded_timezone, note, revision, last_operation_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        row.id,
        row.child_id,
        row.caregiver_id ?? null,
        row.activity_code,
        row.start_at,
        row.end_at ?? null,
        row.status,
        row.recorded_timezone,
        row.note ?? null,
        row.revision,
        row.last_operation_id ?? null,
        row.created_at,
        row.updated_at,
      ],
    );
  }

  for (const row of tables.nursing_segments) {
    await db.runAsync(
      `INSERT INTO nursing_segments (id, event_id, side, segment_index, start_at, end_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [row.id, row.event_id, row.side, row.segment_index, row.start_at, row.end_at ?? null],
    );
  }

  for (const row of tables.volume_entries) {
    await db.runAsync(
      `INSERT INTO volume_entries (event_id, amount_ml, entered_amount, entered_unit)
       VALUES (?, ?, ?, ?)`,
      [row.event_id, row.amount_ml, row.entered_amount, row.entered_unit],
    );
  }

  for (const row of tables.diaper_entries) {
    await db.runAsync(
      'INSERT INTO diaper_entries (event_id, is_wet, is_dirty) VALUES (?, ?, ?)',
      [row.event_id, row.is_wet, row.is_dirty],
    );
  }

  for (const row of tables.reminders) {
    await db.runAsync(
      `INSERT INTO reminders (
        id, child_id, activity_code, label, local_time, recurrence, enabled,
        use_generic_message, native_schedule_id, needs_reconcile, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)`,
      [
        row.id,
        row.child_id,
        row.activity_code,
        row.label ?? null,
        row.local_time,
        row.recurrence,
        row.enabled,
        row.use_generic_message,
        row.enabled === 1 ? 1 : 0,
        row.created_at,
        row.updated_at,
      ],
    );
  }
}

async function verifyTableCountsAndFk(
  db: SqliteExecutor,
  expected: HouseholdBackupCounts,
): Promise<void> {
  const fkErrors = await db.getAllAsync<Record<string, unknown>>('PRAGMA foreign_key_check;');
  if (fkErrors.length > 0) {
    throw new ArchiveValidationError('Há vínculos inválidos entre os registros do backup.');
  }

  const checkCount = async (table: string, exp: number) => {
    const row = await db.getFirstAsync<{ c: number }>(`SELECT COUNT(*) AS c FROM ${table}`);
    if ((row?.c ?? -1) !== exp) {
      throw new ArchiveValidationError(
        `Contagem incorreta em ${table}: esperado ${exp}, encontrado ${row?.c ?? 0}.`,
      );
    }
  };

  await checkCount('household_settings', expected.householdSettings);
  await checkCount('children', expected.children);
  await checkCount('caregivers', expected.caregivers);
  await checkCount('child_preferences', expected.childPreferences);
  await checkCount('events', expected.events);
  await checkCount('nursing_segments', expected.nursingSegments);
  await checkCount('volume_entries', expected.volumeEntries);
  await checkCount('diaper_entries', expected.diaperEntries);
  await checkCount('reminders', expected.reminders);
}

function assertValidBackupPayload(payload: HouseholdBackupPayload): void {
  if (!payload || typeof payload !== 'object') {
    throw new ArchiveValidationError('As informações do backup são inválidas.');
  }
  if (payload.formatVersion !== BACKUP_FORMAT_VERSION) {
    throw new ArchiveValidationError(
      `Versão do formato de backup incompatível: ${String(payload.formatVersion)}.`,
    );
  }
  if (!Number.isSafeInteger(payload.schemaVersion) || payload.schemaVersion < 1) {
    throw new ArchiveValidationError('A versão do banco de dados não consta no backup.');
  }
  if (payload.schemaVersion > LATEST_SCHEMA_VERSION) {
    throw new ArchiveSchemaTooNewError(payload.schemaVersion);
  }
  if (!payload.tables || !payload.counts) {
    throw new ArchiveValidationError('Faltam tabelas ou contagens no backup.');
  }
}

async function replaceDatabaseContentsInTransaction(
  liveDb: SqliteExecutor,
  payload: HouseholdBackupPayload,
): Promise<void> {
  await liveDb.withTransactionAsync(async () => {
    await insertPayloadIntoCleanDatabase(liveDb, payload.tables);
    await verifyTableCountsAndFk(liveDb, payload.counts);
    const check = await liveDb.getFirstAsync<{ quick_check: string }>('PRAGMA quick_check;');
    if (check?.quick_check?.toLowerCase() !== 'ok') {
      throw new ArchiveValidationError(
        'O banco de dados restaurado não passou na verificação de integridade.',
      );
    }
  });
}

export async function validateAndStageBackup(
  stagingDb: SqliteExecutor,
  encryptedJson: string,
  passphrase: string,
): Promise<RestorePreview> {
  const plaintext = await decryptArchiveJson(encryptedJson, passphrase);
  let payload: HouseholdBackupPayload;
  try {
    payload = JSON.parse(plaintext) as HouseholdBackupPayload;
  } catch {
    throw new ArchiveValidationError('O conteúdo do backup não é um JSON válido.');
  }

  assertValidBackupPayload(payload);

  const migResult = await migrateDatabase(stagingDb);
  if (migResult.status !== 'ready') {
    throw new ArchiveValidationError('Não foi possível preparar a restauração.');
  }

  await stagingDb.execAsync('PRAGMA foreign_keys = ON;');
  await stagingDb.withTransactionAsync(async () => {
    await insertPayloadIntoCleanDatabase(stagingDb, payload.tables);
    await verifyTableCountsAndFk(stagingDb, payload.counts);
  });

  const sortedStarts = payload.tables.events
    .map((e) => e.start_at)
    .sort((a, b) => a.localeCompare(b));

  return {
    createdAt: payload.createdAt,
    schemaVersion: payload.schemaVersion,
    childNames: payload.tables.children.map((c) => c.display_name),
    eventCount: payload.tables.events.length,
    activeTimerCount: payload.tables.events.filter((e) => e.status === 'active').length,
    reminderCount: payload.tables.reminders.length,
    earliestEventAt: sortedStarts[0] ?? null,
    latestEventAt: sortedStarts[sortedStarts.length - 1] ?? null,
    payload,
  };
}

export async function restoreFromPayload(input: {
  liveDb: SqliteExecutor;
  writeQueue: WriteQueue;
  payload: HouseholdBackupPayload;
}): Promise<void> {
  const { liveDb, writeQueue, payload } = input;
  assertValidBackupPayload(payload);

  await writeQueue.enqueue(async () => {
    const state = await liveDb.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
    const localVersion = state?.user_version ?? 0;
    if (localVersion < 1 || localVersion > LATEST_SCHEMA_VERSION) {
      throw new ArchiveValidationError(
        'A versão do banco de dados local precisa ser compatível com a do backup.',
      );
    }
    await liveDb.execAsync('PRAGMA foreign_keys = ON;');
    await replaceDatabaseContentsInTransaction(liveDb, payload);
  });
}

export async function commitStagedRestore(input: {
  liveDb: SqliteExecutor;
  writeQueue: WriteQueue;
  preview: RestorePreview;
  nowIso?: string;
}): Promise<{ rollbackSnapshot: HouseholdBackupPayload }> {
  const { liveDb, writeQueue, preview } = input;
  // Wait for earlier writes, then keep the snapshot and replacement together in the queue.
  return writeQueue.enqueue(async () => {
    const state = await liveDb.getFirstAsync<{ user_version: number }>('PRAGMA user_version;');
    const localVersion = state?.user_version ?? 0;
    if (localVersion < 1 || localVersion > LATEST_SCHEMA_VERSION) {
      throw new ArchiveValidationError('A versão do banco de dados local precisa ser compatível com a do backup.');
    }
    await liveDb.execAsync('PRAGMA foreign_keys = ON;');
    const rollbackSnapshot = await createHouseholdBackupPayload(
      liveDb,
      input.nowIso ?? new Date().toISOString(),
    );
    await replaceDatabaseContentsInTransaction(liveDb, preview.payload);
    return { rollbackSnapshot };
  });
}
