import type { SupabaseClient } from '@supabase/supabase-js';
import type { CaregiverRow, SqliteExecutor } from '@/db/types';
import type { WriteQueue } from '@/db/writeQueue';

export type HouseholdMemberRole = 'owner' | 'parent';

export interface HouseholdCaregiverSummary {
  id: string;
  display_name: string;
  created_at: string;
  updated_at: string;
}

export interface HouseholdMembership {
  userId: string;
  email: string | null;
  householdId: string;
  householdName: string;
  role: HouseholdMemberRole;
  caregiverId: string;
  caregiverName: string;
  caregivers: HouseholdCaregiverSummary[];
}

export const AUTH_SESSION_SETTING_KEYS = [
  'auth_user_id',
  'auth_email',
  'household_id',
  'household_name',
  'my_caregiver_id',
  'my_caregiver_name',
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export async function fetchHouseholdMembership(
  client: SupabaseClient,
  userId: string,
  email: string | null,
): Promise<HouseholdMembership | null> {
  const { data: memberRows, error: memberError } = await client
    .from('household_members')
    .select('*')
    .eq('user_id', userId)
    .limit(1);

  if (memberError) {
    throw memberError;
  }

  const memberRow = Array.isArray(memberRows) && isRecord(memberRows[0]) ? memberRows[0] : null;
  if (!memberRow || typeof memberRow.household_id !== 'string' || !memberRow.household_id.trim()) {
    return null;
  }

  const householdId = memberRow.household_id.trim();
  const role: HouseholdMemberRole = memberRow.role === 'owner' ? 'owner' : 'parent';

  const [householdRes, caregiversRes] = await Promise.all([
    client.from('households').select('*').eq('id', householdId).maybeSingle(),
    client
      .from('caregivers')
      .select('*')
      .eq('household_id', householdId)
      .is('deleted_at', null)
      .order('created_at', { ascending: true }),
  ]);

  if (householdRes.error) {
    throw householdRes.error;
  }
  if (caregiversRes.error) {
    throw caregiversRes.error;
  }

  const householdRow = isRecord(householdRes.data) ? householdRes.data : null;
  if (!householdRow) {
    return null;
  }

  const householdName =
    (typeof householdRow.name === 'string' && householdRow.name.trim()) ||
    (typeof householdRow.display_name === 'string' && householdRow.display_name.trim()) ||
    'Família';

  const nowIso = new Date().toISOString();
  const rawCaregivers = Array.isArray(caregiversRes.data)
    ? caregiversRes.data.filter(isRecord)
    : [];

  const caregivers: HouseholdCaregiverSummary[] = rawCaregivers
    .filter(
      (row) =>
        typeof row.id === 'string' &&
        row.id.trim().length > 0 &&
        typeof row.display_name === 'string' &&
        row.display_name.trim().length > 0,
    )
    .map((row) => ({
      id: String(row.id).trim(),
      display_name: String(row.display_name).trim(),
      created_at:
        typeof row.created_at === 'string' && row.created_at.trim()
          ? row.created_at.trim()
          : nowIso,
      updated_at:
        typeof row.updated_at === 'string' && row.updated_at.trim()
          ? row.updated_at.trim()
          : nowIso,
    }));

  const directCaregiverId =
    typeof memberRow.caregiver_id === 'string' && memberRow.caregiver_id.trim()
      ? memberRow.caregiver_id.trim()
      : null;

  const caregiverByUser = rawCaregivers.find(
    (row) => row.user_id === userId && typeof row.id === 'string' && row.id.trim().length > 0,
  );

  const resolvedCaregiverId =
    directCaregiverId ??
    (caregiverByUser && typeof caregiverByUser.id === 'string'
      ? caregiverByUser.id.trim()
      : null);

  if (!resolvedCaregiverId) {
    return null;
  }

  let myCaregiver = caregivers.find((c) => c.id === resolvedCaregiverId) ?? null;
  if (!myCaregiver) {
    const { data: singleCg, error: singleCgErr } = await client
      .from('caregivers')
      .select('*')
      .eq('id', resolvedCaregiverId)
      .maybeSingle();

    if (singleCgErr) {
      throw singleCgErr;
    }
    if (
      isRecord(singleCg) &&
      typeof singleCg.id === 'string' &&
      typeof singleCg.display_name === 'string' &&
      singleCg.display_name.trim().length > 0
    ) {
      myCaregiver = {
        id: singleCg.id.trim(),
        display_name: singleCg.display_name.trim(),
        created_at:
          typeof singleCg.created_at === 'string' && singleCg.created_at.trim()
            ? singleCg.created_at.trim()
            : nowIso,
        updated_at:
          typeof singleCg.updated_at === 'string' && singleCg.updated_at.trim()
            ? singleCg.updated_at.trim()
            : nowIso,
      };
      caregivers.push(myCaregiver);
    }
  }

  if (!myCaregiver) {
    return null;
  }

  return {
    userId,
    email,
    householdId,
    householdName,
    role,
    caregiverId: myCaregiver.id,
    caregiverName: myCaregiver.display_name,
    caregivers,
  };
}

export async function syncHouseholdMembershipLocally(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  membership: HouseholdMembership,
): Promise<void> {
  await writeQueue.enqueue(async () => {
    await db.withTransactionAsync(async () => {
      const nowIso = new Date().toISOString();
      const caregiversToSync = [...membership.caregivers];
      if (!caregiversToSync.some((cg) => cg.id === membership.caregiverId)) {
        caregiversToSync.push({
          id: membership.caregiverId,
          display_name: membership.caregiverName,
          created_at: nowIso,
          updated_at: nowIso,
        });
      }

      for (const cg of caregiversToSync) {
        await db.runAsync(
          `INSERT INTO caregivers (id, display_name, created_at, updated_at)
           VALUES (?, ?, ?, ?)
           ON CONFLICT(id) DO UPDATE SET
             display_name = excluded.display_name,
             updated_at = excluded.updated_at`,
          [cg.id, cg.display_name, cg.created_at, cg.updated_at],
        );
      }

      const settingsEntries: Array<[string, string]> = [
        ['auth_user_id', membership.userId],
        ['auth_email', membership.email ?? ''],
        ['household_id', membership.householdId],
        ['household_name', membership.householdName],
        ['my_caregiver_id', membership.caregiverId],
        ['my_caregiver_name', membership.caregiverName],
        ['active_caregiver_id', membership.caregiverId],
      ];

      for (const [key, value] of settingsEntries) {
        await db.runAsync(
          `INSERT INTO household_settings (key, value)
           VALUES (?, ?)
           ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
          [key, value],
        );
      }
    });
  });
}

export async function loadCachedMembership(
  db: SqliteExecutor,
  userId: string,
): Promise<HouseholdMembership | null> {
  const normalizedUserId = userId.trim();
  if (!normalizedUserId) {
    return null;
  }

  const placeholders = AUTH_SESSION_SETTING_KEYS.map(() => '?').join(', ');
  const rows = await db.getAllAsync<{ key: string; value: string }>(
    `SELECT key, value FROM household_settings WHERE key IN (${placeholders})`,
    [...AUTH_SESSION_SETTING_KEYS],
  );

  const map = new Map(rows.map((row) => [row.key, row.value]));
  const cachedUserId = map.get('auth_user_id')?.trim();
  const householdId = map.get('household_id')?.trim();
  const caregiverId = map.get('my_caregiver_id')?.trim();

  if (!cachedUserId || cachedUserId !== normalizedUserId || !householdId || !caregiverId) {
    return null;
  }

  const caregivers = await db.getAllAsync<CaregiverRow>(
    'SELECT id, display_name, created_at, updated_at FROM caregivers ORDER BY created_at ASC, id ASC',
  );
  const matchingCaregiver = caregivers.find((c) => c.id === caregiverId);
  const caregiverName =
    map.get('my_caregiver_name')?.trim() || matchingCaregiver?.display_name || 'Cuidador';
  const householdName = map.get('household_name')?.trim() || 'Família';
  const email = map.get('auth_email')?.trim() || null;

  return {
    userId: normalizedUserId,
    email,
    householdId,
    householdName,
    role: 'parent',
    caregiverId,
    caregiverName,
    caregivers,
  };
}

export async function getCachedAuthUserId(db: SqliteExecutor): Promise<string | null> {
  const row = await db.getFirstAsync<{ value: string }>(
    "SELECT value FROM household_settings WHERE key = 'auth_user_id'",
  );
  return row?.value?.trim() || null;
}

export async function clearLocalAuthSession(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
): Promise<void> {
  await writeQueue.enqueue(async () => {
    await db.withTransactionAsync(async () => {
      const placeholders = AUTH_SESSION_SETTING_KEYS.map(() => '?').join(', ');
      await db.runAsync(
        `DELETE FROM household_settings WHERE key IN (${placeholders})`,
        [...AUTH_SESSION_SETTING_KEYS],
      );
    });
  });
}

function extractErrorDetails(error: unknown): {
  message: string;
  code: string;
  name: string;
  status: number | null;
} {
  if (typeof error === 'string') {
    return { message: error.toLowerCase(), code: '', name: '', status: null };
  }
  if (error instanceof Error) {
    const rec = error as unknown as Record<string, unknown>;
    return {
      message: error.message.toLowerCase(),
      code: typeof rec.code === 'string' ? rec.code.toLowerCase() : '',
      name: error.name.toLowerCase(),
      status: typeof rec.status === 'number' ? rec.status : null,
    };
  }
  if (isRecord(error)) {
    return {
      message: typeof error.message === 'string' ? error.message.toLowerCase() : '',
      code: typeof error.code === 'string' ? error.code.toLowerCase() : '',
      name: typeof error.name === 'string' ? error.name.toLowerCase() : '',
      status: typeof error.status === 'number' ? error.status : null,
    };
  }
  return { message: '', code: '', name: '', status: null };
}

export function isNetworkAuthError(error: unknown): boolean {
  const { message, code, name, status } = extractErrorDetails(error);
  if (status === 0) return true;
  if (name.includes('authretryablefetcherror') || name.includes('fetcherror')) return true;
  if (code === 'network_error' || code === 'request_timeout') return true;
  return (
    message.includes('network request failed') ||
    message.includes('failed to fetch') ||
    message.includes('fetch failed') ||
    message.includes('networkerror') ||
    message.includes('network error') ||
    message.includes('load failed') ||
    message.includes('timed out') ||
    message.includes('timeout') ||
    message.includes('offline') ||
    message.includes('econnrefused') ||
    message.includes('enotfound')
  );
}

export function translateAuthError(error: unknown): string {
  const { message, code, status } = extractErrorDetails(error);

  if (
    code === 'invalid_credentials' ||
    message.includes('invalid login credentials') ||
    message.includes('invalid credentials') ||
    message.includes('invalid email or password')
  ) {
    return 'E-mail ou senha incorretos.';
  }

  if (isNetworkAuthError(error)) {
    return 'Sem conexão com a internet. Verifique sua rede e tente novamente.';
  }

  if (code === 'email_not_confirmed' || message.includes('email not confirmed')) {
    return 'Este e-mail ainda não foi confirmado. Verifique com o responsável pela conta da família.';
  }

  if (
    status === 429 ||
    code === 'over_request_rate_limit' ||
    message.includes('rate limit') ||
    message.includes('too many requests')
  ) {
    return 'Muitas tentativas em sequência. Aguarde alguns instantes e tente novamente.';
  }

  if (message.includes('missing email') || message.includes('validation_failed')) {
    return 'Informe um e-mail válido e sua senha para entrar.';
  }

  return 'Não foi possível autenticar agora. Tente novamente em instantes.';
}
