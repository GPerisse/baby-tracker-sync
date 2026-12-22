import type {
  ActivityCode,
  ActivityTypeRow,
  CaregiverRow,
  ChildPreferenceRow,
  ChildRow,
  SqliteExecutor,
  ThemeMode,
  VolumeUnit,
} from '@/db/types';
import type { WriteQueue } from '@/db/writeQueue';
import { defaultDomainDeps, type DomainDeps } from '@/features/common/clock';
import { NotFoundError, ValidationError } from '@/features/common/errors';
import { enqueueOutboxEntry } from '@/features/sync/outboxRepository';
import { getDeviceTimeZone, parseDateKey } from '@/features/time/timezone';

export interface ChildShortcutPreference extends ChildPreferenceRow {
  default_label_key: string;
  is_timed: number;
}

export interface HouseholdSettingsMap {
  theme_mode: ThemeMode;
  selected_child_id: string | null;
  active_caregiver_id: string | null;
  default_volume_unit: VolumeUnit;
  shortcuts_prompt_dismissed: boolean;
  handoff_since_preset: 'midnight' | '6h' | '8h' | '12h';
}

export async function getHouseholdSetting(
  db: SqliteExecutor,
  key: string,
): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    'SELECT value FROM household_settings WHERE key = ?',
    [key],
  );
  return row?.value ?? null;
}

export async function setHouseholdSetting(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  key: string,
  value: string,
): Promise<void> {
  await writeQueue.enqueue(async () => {
    await db.runAsync(
      `INSERT INTO household_settings (key, value) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      [key, value],
    );
  });
}

export async function getHouseholdSettings(
  db: SqliteExecutor,
): Promise<HouseholdSettingsMap> {
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    'SELECT key, value FROM household_settings',
  );
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const themeRaw = map.get('theme_mode');
  const theme_mode: ThemeMode =
    themeRaw === 'day' || themeRaw === 'night' || themeRaw === 'system' ? themeRaw : 'system';
  const unitRaw = map.get('default_volume_unit');
  const default_volume_unit: VolumeUnit = unitRaw === 'fl_oz' ? 'fl_oz' : 'ml';
  const presetRaw = map.get('handoff_since_preset');
  const handoff_since_preset =
    presetRaw === '6h' || presetRaw === '8h' || presetRaw === '12h' || presetRaw === 'midnight'
      ? presetRaw
      : 'midnight';

  return {
    theme_mode,
    selected_child_id: map.get('selected_child_id')?.trim() || null,
    active_caregiver_id: map.get('active_caregiver_id')?.trim() || null,
    default_volume_unit,
    shortcuts_prompt_dismissed: map.get('shortcuts_prompt_dismissed') === '1',
    handoff_since_preset,
  };
}

export async function listChildren(db: SqliteExecutor): Promise<ChildRow[]> {
  return await db.getAllAsync<ChildRow>(
    'SELECT * FROM children ORDER BY created_at ASC, id ASC',
  );
}

export async function getChildById(
  db: SqliteExecutor,
  childId: string,
): Promise<ChildRow | null> {
  return await db.getFirstAsync<ChildRow>('SELECT * FROM children WHERE id = ?', [childId]);
}

export async function getSelectedChild(db: SqliteExecutor): Promise<ChildRow | null> {
  const selectedId = await getHouseholdSetting(db, 'selected_child_id');
  if (selectedId) {
    const found = await getChildById(db, selectedId);
    if (found) return found;
  }
  const first = await db.getFirstAsync<ChildRow>(
    'SELECT * FROM children ORDER BY created_at ASC, id ASC LIMIT 1',
  );
  return first;
}

export async function setSelectedChild(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  childId: string,
): Promise<void> {
  const child = await getChildById(db, childId);
  if (!child) {
    throw new NotFoundError('CHILD_NOT_FOUND', 'Criança não encontrada.');
  }
  await setHouseholdSetting(db, writeQueue, 'selected_child_id', childId);
}

function validateBirthDate(value: string | null): void {
  if (!value) return;
  try {
    parseDateKey(value);
  } catch {
    throw new ValidationError('INVALID_BIRTH_DATE', 'Digite uma data de nascimento válida (DD/MM/AAAA).', 'birthDate');
  }
}

export interface CreateChildInput {
  displayName: string;
  birthDate?: string | null;
  reportingTimezone?: string;
  preferredVolumeUnit?: VolumeUnit;
  childId?: string;
}

export async function createChild(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: CreateChildInput,
  deps: DomainDeps = defaultDomainDeps,
): Promise<ChildRow> {
  const displayName = input.displayName.trim();
  if (!displayName) {
    throw new ValidationError('NAME_REQUIRED', 'Digite o nome da criança.', 'displayName');
  }
  const birthDate = input.birthDate?.trim() || null;
  validateBirthDate(birthDate);

  const nowIso = deps.clock().toISOString();
  const id = input.childId ?? deps.uuid();
  const timezone = input.reportingTimezone?.trim() || getDeviceTimeZone();
  const unit: VolumeUnit = input.preferredVolumeUnit ?? 'ml';

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      await db.runAsync(
        `INSERT INTO children (id, display_name, birth_date, reporting_timezone, preferred_volume_unit, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, displayName, birthDate, timezone, unit, nowIso, nowIso],
      );

      const activityTypes = await db.getAllAsync<ActivityTypeRow>(
        'SELECT * FROM activity_types ORDER BY default_sort_order ASC',
      );
      for (const act of activityTypes) {
        await db.runAsync(
          `INSERT INTO child_preferences (child_id, activity_code, is_visible, is_pinned, sort_order)
           VALUES (?, ?, 1, ?, ?)`,
          [id, act.code, act.default_pinned, act.default_sort_order],
        );
      }

      const existingSelected = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM household_settings WHERE key = 'selected_child_id'",
      );
      if (!existingSelected) {
        await db.runAsync(
          `INSERT INTO household_settings (key, value) VALUES ('selected_child_id', ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          [id],
        );
      }

      const created = await db.getFirstAsync<ChildRow>('SELECT * FROM children WHERE id = ?', [id]);
      if (!created) {
        throw new Error('Não foi possível carregar o perfil da criança.');
      }

      const createdPrefs = await db.getAllAsync<ChildPreferenceRow>(
        'SELECT * FROM child_preferences WHERE child_id = ? ORDER BY sort_order ASC, activity_code ASC',
        [id],
      );

      await enqueueOutboxEntry(db, {
        operationId: deps.uuid(),
        entityType: 'child',
        entityId: created.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: JSON.stringify(created),
        nowIso,
      });

      await enqueueOutboxEntry(db, {
        operationId: deps.uuid(),
        entityType: 'child_preferences',
        entityId: created.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: JSON.stringify({ childId: created.id, preferences: createdPrefs }),
        nowIso,
      });

      return created;
    });
  });
}

export interface UpdateChildInput {
  displayName?: string;
  birthDate?: string | null;
  reportingTimezone?: string;
  preferredVolumeUnit?: VolumeUnit;
}

export async function updateChild(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  childId: string,
  patch: UpdateChildInput,
  deps: DomainDeps = defaultDomainDeps,
): Promise<ChildRow> {
  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      const existing = await db.getFirstAsync<ChildRow>('SELECT * FROM children WHERE id = ?', [
        childId,
      ]);
      if (!existing) {
        throw new NotFoundError('CHILD_NOT_FOUND', 'Criança não encontrada.');
      }

      const displayName =
        patch.displayName !== undefined ? patch.displayName.trim() : existing.display_name;
      if (!displayName) {
        throw new ValidationError('NAME_REQUIRED', 'Digite o nome da criança.', 'displayName');
      }

      const birthDate =
        patch.birthDate !== undefined ? patch.birthDate?.trim() || null : existing.birth_date;
      validateBirthDate(birthDate);

      const reportingTimezone =
        patch.reportingTimezone !== undefined
          ? patch.reportingTimezone.trim() || existing.reporting_timezone
          : existing.reporting_timezone;

      const preferredVolumeUnit =
        patch.preferredVolumeUnit !== undefined
          ? patch.preferredVolumeUnit
          : existing.preferred_volume_unit;

      const nowIso = deps.clock().toISOString();
      await db.runAsync(
        `UPDATE children
         SET display_name = ?, birth_date = ?, reporting_timezone = ?, preferred_volume_unit = ?, updated_at = ?
         WHERE id = ?`,
        [displayName, birthDate, reportingTimezone, preferredVolumeUnit, nowIso, childId],
      );

      const updated = await db.getFirstAsync<ChildRow>('SELECT * FROM children WHERE id = ?', [
        childId,
      ]);
      if (!updated) {
        throw new NotFoundError('CHILD_NOT_FOUND', 'Criança não encontrada.');
      }

      await enqueueOutboxEntry(db, {
        operationId: deps.uuid(),
        entityType: 'child',
        entityId: updated.id,
        action: 'upsert',
        baseRevision: 1,
        payloadJson: JSON.stringify(updated),
        nowIso,
      });

      return updated;
    });
  });
}

export async function listCaregivers(db: SqliteExecutor): Promise<CaregiverRow[]> {
  return await db.getAllAsync<CaregiverRow>(
    'SELECT * FROM caregivers ORDER BY created_at ASC, id ASC',
  );
}

export async function createCaregiver(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  displayName: string,
  deps: DomainDeps = defaultDomainDeps,
): Promise<CaregiverRow> {
  const trimmed = displayName.trim();
  if (!trimmed) {
    throw new ValidationError('NAME_REQUIRED', 'Digite o nome do cuidador.', 'displayName');
  }
  const nowIso = deps.clock().toISOString();
  const id = deps.uuid();

  return await writeQueue.enqueue(async () => {
    return await db.withTransactionAsync(async () => {
      await db.runAsync(
        'INSERT INTO caregivers (id, display_name, created_at, updated_at) VALUES (?, ?, ?, ?)',
        [id, trimmed, nowIso, nowIso],
      );
      const created = await db.getFirstAsync<CaregiverRow>(
        'SELECT * FROM caregivers WHERE id = ?',
        [id],
      );
      if (!created) throw new Error('Não foi possível carregar o cuidador.');

      await enqueueOutboxEntry(db, {
        operationId: deps.uuid(),
        entityType: 'caregiver',
        entityId: created.id,
        action: 'upsert',
        baseRevision: null,
        payloadJson: JSON.stringify(created),
        nowIso,
      });

      return created;
    });
  });
}

export async function deleteCaregiver(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  caregiverId: string,
  deps: DomainDeps = defaultDomainDeps,
): Promise<void> {
  const nowIso = deps.clock().toISOString();
  await writeQueue.enqueue(async () => {
    await db.withTransactionAsync(async () => {
      const existing = await db.getFirstAsync<CaregiverRow>(
        'SELECT * FROM caregivers WHERE id = ?',
        [caregiverId],
      );
      await db.runAsync('DELETE FROM caregivers WHERE id = ?', [caregiverId]);
      const active = await db.getFirstAsync<{ value: string }>(
        "SELECT value FROM household_settings WHERE key = 'active_caregiver_id'",
      );
      if (active?.value === caregiverId) {
        await db.runAsync("DELETE FROM household_settings WHERE key = 'active_caregiver_id'");
      }
      if (existing) {
        await enqueueOutboxEntry(db, {
          operationId: deps.uuid(),
          entityType: 'caregiver',
          entityId: existing.id,
          action: 'delete',
          baseRevision: 1,
          payloadJson: JSON.stringify(existing),
          nowIso,
        });
      }
    });
  });
}

export async function getChildShortcuts(
  db: SqliteExecutor,
  childId: string,
): Promise<ChildShortcutPreference[]> {
  return await db.getAllAsync<ChildShortcutPreference>(
    `SELECT cp.*, at.default_label_key, at.is_timed
     FROM child_preferences cp
     JOIN activity_types at ON at.code = cp.activity_code
     WHERE cp.child_id = ?
     ORDER BY cp.sort_order ASC, cp.activity_code ASC`,
    [childId],
  );
}

export async function updateChildShortcuts(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  childId: string,
  items: Array<{ activityCode: ActivityCode; isPinned: boolean; isVisible: boolean; sortOrder: number }>,
  deps: DomainDeps = defaultDomainDeps,
): Promise<void> {
  const nowIso = deps.clock().toISOString();
  await writeQueue.enqueue(async () => {
    await db.withTransactionAsync(async () => {
      for (const item of items) {
        await db.runAsync(
          `UPDATE child_preferences
           SET is_pinned = ?, is_visible = ?, sort_order = ?
           WHERE child_id = ? AND activity_code = ?`,
          [item.isPinned ? 1 : 0, item.isVisible ? 1 : 0, item.sortOrder, childId, item.activityCode],
        );
      }

      const updatedPrefs = await db.getAllAsync<ChildPreferenceRow>(
        'SELECT * FROM child_preferences WHERE child_id = ? ORDER BY sort_order ASC, activity_code ASC',
        [childId],
      );

      await enqueueOutboxEntry(db, {
        operationId: deps.uuid(),
        entityType: 'child_preferences',
        entityId: childId,
        action: 'upsert',
        baseRevision: 1,
        payloadJson: JSON.stringify({ childId, preferences: updatedPrefs }),
        nowIso,
      });
    });
  });
}
