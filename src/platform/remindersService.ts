import { ptBR } from '@/i18n/ptBR';
import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import type {
  ActivityCode,
  ReminderRecurrence,
  ReminderRow,
  SqliteExecutor,
} from '@/db/types';
import type { WriteQueue } from '@/db/writeQueue';
import { defaultDomainDeps, type DomainDeps } from '@/features/common/clock';
import { ValidationError } from '@/features/common/errors';

const isWeb = Platform.OS === 'web';

if (!isWeb) {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

export interface ReminderWithChild extends ReminderRow {
  child_name: string;
}

export type PermissionState = 'granted' | 'denied' | 'undetermined';

export async function getReminderPermissionState(): Promise<PermissionState> {
  if (isWeb) return 'undetermined';
  try {
    const perms = await Notifications.getPermissionsAsync();
    if (perms.granted) return 'granted';
    return perms.canAskAgain === false ? 'denied' : 'undetermined';
  } catch {
    return 'denied';
  }
}

export async function requestReminderPermissions(): Promise<boolean> {
  if (isWeb) return false;
  try {
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('care-reminders', {
        name: 'Lembretes de cuidados',
        importance: Notifications.AndroidImportance.DEFAULT,
      });
    }
    const current = await Notifications.getPermissionsAsync();
    if (current.granted) return true;
    const requested = await Notifications.requestPermissionsAsync();
    return requested.granted;
  } catch {
    return false;
  }
}

export async function listReminders(db: SqliteExecutor): Promise<ReminderWithChild[]> {
  return await db.getAllAsync<ReminderWithChild>(
    `SELECT r.*, c.display_name AS child_name
     FROM reminders r
     JOIN children c ON c.id = r.child_id
     ORDER BY r.local_time ASC, r.created_at ASC`,
  );
}

function parseHhMm(localTime: string): { hour: number; minute: number } {
  const match = /^(\d{1,2}):(\d{2})$/.exec(localTime.trim());
  if (!match) {
    throw new ValidationError('INVALID_TIME', 'Digite a hora no formato HH:MM (24 horas).', 'localTime');
  }
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
    throw new ValidationError('INVALID_TIME', 'A hora deve estar entre 00:00 e 23:59.', 'localTime');
  }
  return { hour, minute };
}

function formatReminderBody(
  reminder: ReminderWithChild,
): { title: string; body: string } {
  if (reminder.use_generic_message === 1) {
    return {
      title: 'Lembrete de cuidados',
      body: 'Você tem um lembrete agendado no Baby Tracker.',
    };
  }
  const activityLabel =
    reminder.label?.trim() ||
    ptBR.activities[reminder.activity_code];
  return {
    title: `${reminder.child_name} · ${activityLabel}`,
    body: `Lembrete de ${activityLabel.toLowerCase()}.`,
  };
}

export async function createReminder(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  input: {
    childId: string;
    activityCode: ActivityCode;
    label?: string | null;
    localTime: string;
    recurrence: ReminderRecurrence;
    useGenericMessage: boolean;
  },
  deps: DomainDeps = defaultDomainDeps,
): Promise<{ reminder: ReminderRow; permissionGranted: boolean }> {
  const { hour, minute } = parseHhMm(input.localTime);
  const normalizedTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
  const nowIso = deps.clock().toISOString();
  const id = deps.uuid();

  const granted = await requestReminderPermissions();

  const reminder = await writeQueue.enqueue(async () => {
    await db.runAsync(
      `INSERT INTO reminders (
        id, child_id, activity_code, label, local_time, recurrence, enabled,
        use_generic_message, native_schedule_id, needs_reconcile, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 1, ?, NULL, 1, ?, ?)`,
      [
        id,
        input.childId,
        input.activityCode,
        input.label?.trim() || null,
        normalizedTime,
        input.recurrence,
        input.useGenericMessage ? 1 : 0,
        nowIso,
        nowIso,
      ],
    );
    const row = await db.getFirstAsync<ReminderRow>('SELECT * FROM reminders WHERE id = ?', [id]);
    if (!row) throw new Error('Não foi possível carregar o lembrete criado.');
    return row;
  });

  if (granted) {
    await reconcileReminders(db, writeQueue);
  }

  return { reminder, permissionGranted: granted };
}

export async function toggleReminderEnabled(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  reminderId: string,
  enabled: boolean,
  deps: DomainDeps = defaultDomainDeps,
): Promise<{ permissionGranted: boolean }> {
  let granted = true;
  if (enabled) {
    granted = await requestReminderPermissions();
  }
  const nowIso = deps.clock().toISOString();

  await writeQueue.enqueue(async () => {
    await db.runAsync(
      `UPDATE reminders
       SET enabled = ?, needs_reconcile = 1, updated_at = ?
       WHERE id = ?`,
      [enabled ? 1 : 0, nowIso, reminderId],
    );
  });

  await reconcileReminders(db, writeQueue);
  return { permissionGranted: granted };
}

export async function deleteReminder(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
  reminderId: string,
): Promise<void> {
  const existing = await db.getFirstAsync<ReminderRow>('SELECT * FROM reminders WHERE id = ?', [
    reminderId,
  ]);
  if (!isWeb && existing?.native_schedule_id) {
    await Notifications.cancelScheduledNotificationAsync(existing.native_schedule_id).catch(
      (err: unknown) => {
        if (typeof __DEV__ !== 'undefined' && __DEV__) {
          console.warn('[Reminders] Falha ao cancelar notificação:', err);
        }
      },
    );
  }
  await writeQueue.enqueue(async () => {
    await db.runAsync('DELETE FROM reminders WHERE id = ?', [reminderId]);
  });
}

export async function previewReminderNotification(input: {
  childName: string;
  useGenericMessage: boolean;
}): Promise<boolean> {
  if (isWeb) return false;
  const granted = await requestReminderPermissions();
  if (!granted) return false;

  await Notifications.scheduleNotificationAsync({
    content: input.useGenericMessage
      ? { title: 'Lembrete de cuidados', body: 'Prévia da mensagem discreta na tela de bloqueio.' }
      : { title: `${input.childName} · Lembrete de cuidados`, body: 'Prévia do lembrete agendado.' },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.TIME_INTERVAL,
      seconds: 2,
    },
  });
  return true;
}

export async function replaceReminderSchedules(db: SqliteExecutor, writeQueue: WriteQueue) {
  if (isWeb) {
    return { scheduled: 0, permissionGranted: false };
  }
  await Notifications.cancelAllScheduledNotificationsAsync();
  return reconcileReminders(db, writeQueue);
}

export async function reconcileReminders(
  db: SqliteExecutor,
  writeQueue: WriteQueue,
): Promise<{ scheduled: number; permissionGranted: boolean }> {
  if (isWeb) {
    return { scheduled: 0, permissionGranted: false };
  }
  const perm = await getReminderPermissionState();
  const reminders = await listReminders(db);

  if (perm !== 'granted') {
    return { scheduled: 0, permissionGranted: false };
  }

  // An installed update can inherit English notification content from the previous release.
  const pending = reminders.some((rem) => rem.enabled && rem.native_schedule_id)
    ? await Notifications.getAllScheduledNotificationsAsync().catch(() => [])
    : [];
  const requests = new Map(pending.map((request) => [request.identifier, request.content]));
  let scheduledCount = 0;

  for (const rem of reminders) {
    const pendingContent = rem.native_schedule_id ? requests.get(rem.native_schedule_id) : undefined;
    const { title, body } = formatReminderBody(rem);
    const contentChanged = pendingContent && (pendingContent.title !== title || pendingContent.body !== body);
    const needsSchedule = !rem.native_schedule_id || rem.needs_reconcile === 1 || contentChanged;
    if (rem.native_schedule_id && (rem.enabled === 0 || needsSchedule)) {
      await Notifications.cancelScheduledNotificationAsync(rem.native_schedule_id).catch(
        () => undefined,
      );
    }

    if (rem.enabled === 0) {
      if (rem.native_schedule_id !== null || rem.needs_reconcile === 1) {
        await writeQueue.enqueue(
          async () => {
            await db.runAsync(
              'UPDATE reminders SET native_schedule_id = NULL, needs_reconcile = 0 WHERE id = ?',
              [rem.id],
            );
          },
          { notify: false },
        );
      }
      continue;
    }

    if (needsSchedule) {
      const { hour, minute } = parseHhMm(rem.local_time);

      let scheduleId: string | null = null;
      try {
        if (rem.recurrence === 'once') {
          const target = new Date();
          target.setHours(hour, minute, 0, 0);
          if (target.getTime() <= Date.now()) {
            target.setDate(target.getDate() + 1);
          }
          scheduleId = await Notifications.scheduleNotificationAsync({
            content: { title, body },
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes.DATE,
              date: target,
            },
          });
        } else {
          scheduleId = await Notifications.scheduleNotificationAsync({
            content: { title, body },
            trigger: {
              type: Notifications.SchedulableTriggerInputTypes.DAILY,
              hour,
              minute,
            },
          });
        }
        scheduledCount += 1;
      } catch {
        scheduleId = null;
      }

      await writeQueue.enqueue(
        async () => {
          await db.runAsync(
            'UPDATE reminders SET native_schedule_id = ?, needs_reconcile = ? WHERE id = ?',
            [scheduleId, scheduleId ? 0 : 1, rem.id],
          );
        },
        { notify: false },
      );
    } else {
      scheduledCount += 1;
    }
  }

  return { scheduled: scheduledCount, permissionGranted: true };
}
