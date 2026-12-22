import type { Migration } from './001_initial';

export const MIGRATION_002_SYNC_SQL = `
CREATE TABLE IF NOT EXISTS sync_outbox (
  operation_id TEXT PRIMARY KEY NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('child', 'child_preferences', 'caregiver', 'event')),
  entity_id TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('upsert', 'delete')),
  base_revision INTEGER,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'conflict', 'failed')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sync_outbox_status_created
  ON sync_outbox (status, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_sync_outbox_entity
  ON sync_outbox (entity_type, entity_id);

CREATE TABLE IF NOT EXISTS sync_conflicts (
  id TEXT PRIMARY KEY NOT NULL,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('event')),
  entity_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  local_payload_json TEXT NOT NULL,
  remote_payload_json TEXT NOT NULL,
  base_revision INTEGER,
  remote_revision INTEGER NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('revision_conflict', 'competing_active_timer')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'resolved')),
  created_at TEXT NOT NULL,
  resolved_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_conflicts_status_created
  ON sync_conflicts (status, created_at DESC);
`;

export const migration002Sync: Migration = {
  version: 2,
  name: '002_sync',
  upSql: MIGRATION_002_SYNC_SQL,
};
