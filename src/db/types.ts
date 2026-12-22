export type SqlValue = string | number | null;

export interface SqliteExecutor {
  execAsync(sql: string): Promise<void>;
  runAsync(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  getFirstAsync<T>(sql: string, params?: SqlValue[]): Promise<T | null>;
  getAllAsync<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
  withTransactionAsync<T>(fn: () => Promise<T>): Promise<T>;
}

export type VolumeUnit = 'ml' | 'fl_oz';
export type ThemeMode = 'system' | 'day' | 'night';
export type ActivityCode = 'bottle' | 'nursing' | 'diaper' | 'sleep' | 'pumping' | 'note';
export type NursingSide = 'left' | 'right';
export type EventStatus = 'active' | 'completed';
export type ReminderRecurrence = 'daily' | 'weekdays' | 'once';

export interface ChildRow {
  id: string;
  display_name: string;
  birth_date: string | null;
  reporting_timezone: string;
  preferred_volume_unit: VolumeUnit;
  created_at: string;
  updated_at: string;
}

export interface CaregiverRow {
  id: string;
  display_name: string;
  created_at: string;
  updated_at: string;
}

export interface ActivityTypeRow {
  code: ActivityCode;
  default_label_key: string;
  is_timed: number;
  default_pinned: number;
  default_sort_order: number;
}

export interface ChildPreferenceRow {
  child_id: string;
  activity_code: ActivityCode;
  is_visible: number;
  is_pinned: number;
  sort_order: number;
}

export interface EventRow {
  id: string;
  child_id: string;
  caregiver_id: string | null;
  activity_code: ActivityCode;
  start_at: string;
  end_at: string | null;
  status: EventStatus;
  recorded_timezone: string;
  note: string | null;
  revision: number;
  last_operation_id: string | null;
  created_at: string;
  updated_at: string;
}

export interface NursingSegmentRow {
  id: string;
  event_id: string;
  side: NursingSide;
  segment_index: number;
  start_at: string;
  end_at: string | null;
}

export interface VolumeEntryRow {
  event_id: string;
  amount_ml: number;
  entered_amount: number;
  entered_unit: VolumeUnit;
}

export interface DiaperEntryRow {
  event_id: string;
  is_wet: number;
  is_dirty: number;
}

export interface ReminderRow {
  id: string;
  child_id: string;
  activity_code: ActivityCode;
  label: string | null;
  local_time: string;
  recurrence: ReminderRecurrence;
  enabled: number;
  use_generic_message: number;
  native_schedule_id: string | null;
  needs_reconcile: number;
  created_at: string;
  updated_at: string;
}

export interface HouseholdSettingRow {
  key: string;
  value: string;
}

export type SyncEntityType = 'child' | 'child_preferences' | 'caregiver' | 'event';
export type SyncOutboxAction = 'upsert' | 'delete';
export type SyncOutboxStatus = 'pending' | 'conflict' | 'failed';
export type SyncConflictReason = 'revision_conflict' | 'competing_active_timer';
export type SyncConflictStatus = 'open' | 'resolved';

export interface SyncOutboxRow {
  operation_id: string;
  entity_type: SyncEntityType;
  entity_id: string;
  action: SyncOutboxAction;
  base_revision: number | null;
  payload_json: string;
  status: SyncOutboxStatus;
  attempts: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
}

export interface SyncConflictRow {
  id: string;
  entity_type: 'event';
  entity_id: string;
  operation_id: string;
  local_payload_json: string;
  remote_payload_json: string;
  base_revision: number | null;
  remote_revision: number;
  reason: SyncConflictReason;
  status: SyncConflictStatus;
  created_at: string;
  resolved_at: string | null;
}
