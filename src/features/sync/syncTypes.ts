import type {
  CaregiverRow,
  ChildPreferenceRow,
  ChildRow,
  DiaperEntryRow,
  EventRow,
  NursingSegmentRow,
  SyncConflictReason,
  SyncEntityType,
  SyncOutboxAction,
  VolumeEntryRow,
} from '@/db/types';
import { ValidationError } from '@/features/common/errors';

export function normalizeUtcIso(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new ValidationError('INVALID_SYNC_TIMESTAMP', 'Timestamp remoto inválido.');
  }
  return new Date(ms).toISOString();
}

export function normalizeNullableUtcIso(iso: string | null | undefined): string | null {
  if (iso === null || iso === undefined || iso === '') {
    return null;
  }
  return normalizeUtcIso(iso);
}

export interface SyncedEventBundle {
  event: EventRow;
  segments: NursingSegmentRow[];
  volume: VolumeEntryRow | null;
  diaper: DiaperEntryRow | null;
  deletedAt?: string | null;
  forcePush?: boolean;
}

export interface SyncedChildPreferencesPayload {
  childId: string;
  preferences: ChildPreferenceRow[];
}

export interface EnqueueOutboxInput {
  operationId: string;
  entityType: SyncEntityType;
  entityId: string;
  action: SyncOutboxAction;
  baseRevision: number | null;
  payloadJson: string;
  nowIso: string;
}

export interface RecordSyncConflictInput {
  id: string;
  entityType: 'event';
  entityId: string;
  operationId: string;
  localPayloadJson: string;
  remotePayloadJson: string;
  baseRevision: number | null;
  remoteRevision: number;
  reason: SyncConflictReason;
  createdAt: string;
}

export interface PushEventInput {
  operationId: string;
  action: SyncOutboxAction;
  baseRevision: number | null;
  force: boolean;
  event: EventRow;
  segments: NursingSegmentRow[];
  volume: VolumeEntryRow | null;
  diaper: DiaperEntryRow | null;
}

export type PushEventRemoteResult =
  | {
      status: 'applied' | 'duplicate';
      revision: number;
      updatedAt?: string;
    }
  | {
      status: 'conflict';
      remoteRevision: number;
      remote: SyncedEventBundle;
    };

export interface RemoteCaregiverRecord extends CaregiverRow {
  deleted_at?: string | null;
}

export interface RemoteChildRecord extends ChildRow {
  deleted_at?: string | null;
}

export interface RemoteEventRecord extends EventRow {
  deleted_at?: string | null;
}

export interface RemoteHouseholdSnapshot {
  fetchedAt: string;
  caregivers: RemoteCaregiverRecord[];
  children: RemoteChildRecord[];
  childPreferences: ChildPreferenceRow[];
  events: RemoteEventRecord[];
  nursingSegments: NursingSegmentRow[];
  volumeEntries: VolumeEntryRow[];
  diaperEntries: DiaperEntryRow[];
}

export interface SyncRemoteGateway {
  pushChild(householdId: string, child: ChildRow): Promise<void>;
  pushChildPreferences(
    householdId: string,
    childId: string,
    preferences: ChildPreferenceRow[],
  ): Promise<void>;
  pushCaregiver(
    householdId: string,
    caregiver: CaregiverRow,
    action: SyncOutboxAction,
  ): Promise<void>;
  pushEvent(householdId: string, input: PushEventInput): Promise<PushEventRemoteResult>;
  pullHouseholdData(
    householdId: string,
    sinceIso: string | null,
  ): Promise<RemoteHouseholdSnapshot>;
}

export interface SyncStatusSummary {
  pendingCount: number;
  openConflictCount: number;
  lastSyncAt: string | null;
}

export interface FullSyncResult {
  pushedCount: number;
  pulledCount: number;
  conflictCount: number;
  pendingCount: number;
  lastSyncAt: string | null;
  abortedByError?: boolean;
  lastError?: string | null;
  isNetworkError?: boolean;
}
