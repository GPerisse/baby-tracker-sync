export interface Migration {
  version: number;
  name: string;
  upSql: string;
}

export const LATEST_SCHEMA_VERSION = 1;

export const MIGRATION_001_INITIAL_SQL = `
CREATE TABLE IF NOT EXISTS household_settings (
  key TEXT PRIMARY KEY NOT NULL,
  value TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS children (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  birth_date TEXT,
  reporting_timezone TEXT NOT NULL,
  preferred_volume_unit TEXT NOT NULL DEFAULT 'ml' CHECK (preferred_volume_unit IN ('ml', 'fl_oz')),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS caregivers (
  id TEXT PRIMARY KEY NOT NULL,
  display_name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS activity_types (
  code TEXT PRIMARY KEY NOT NULL,
  default_label_key TEXT NOT NULL,
  is_timed INTEGER NOT NULL DEFAULT 0 CHECK (is_timed IN (0, 1)),
  default_pinned INTEGER NOT NULL DEFAULT 1 CHECK (default_pinned IN (0, 1)),
  default_sort_order INTEGER NOT NULL
);

INSERT OR IGNORE INTO activity_types (code, default_label_key, is_timed, default_pinned, default_sort_order) VALUES
  ('bottle', 'activity.bottle', 0, 1, 1),
  ('nursing', 'activity.nursing', 1, 1, 2),
  ('diaper', 'activity.diaper', 0, 1, 3),
  ('sleep', 'activity.sleep', 1, 1, 4),
  ('pumping', 'activity.pumping', 0, 0, 5),
  ('note', 'activity.note', 0, 0, 6);

CREATE TABLE IF NOT EXISTS child_preferences (
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  activity_code TEXT NOT NULL REFERENCES activity_types(code) ON DELETE RESTRICT,
  is_visible INTEGER NOT NULL DEFAULT 1 CHECK (is_visible IN (0, 1)),
  is_pinned INTEGER NOT NULL DEFAULT 1 CHECK (is_pinned IN (0, 1)),
  sort_order INTEGER NOT NULL,
  PRIMARY KEY (child_id, activity_code)
);

CREATE TABLE IF NOT EXISTS events (
  id TEXT PRIMARY KEY NOT NULL,
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  caregiver_id TEXT REFERENCES caregivers(id) ON DELETE SET NULL,
  activity_code TEXT NOT NULL REFERENCES activity_types(code) ON DELETE RESTRICT,
  start_at TEXT NOT NULL,
  end_at TEXT,
  status TEXT NOT NULL CHECK (status IN ('active', 'completed')),
  recorded_timezone TEXT NOT NULL,
  note TEXT,
  revision INTEGER NOT NULL DEFAULT 1,
  last_operation_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK (end_at IS NULL OR end_at >= start_at)
);

CREATE INDEX IF NOT EXISTS idx_events_child_start
  ON events (child_id, start_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_events_child_activity_start
  ON events (child_id, activity_code, start_at DESC, id DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_events_one_active_timer
  ON events (child_id, activity_code)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS nursing_segments (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  side TEXT NOT NULL CHECK (side IN ('left', 'right')),
  segment_index INTEGER NOT NULL,
  start_at TEXT NOT NULL,
  end_at TEXT,
  CHECK (end_at IS NULL OR end_at >= start_at)
);

CREATE INDEX IF NOT EXISTS idx_nursing_segments_event
  ON nursing_segments (event_id, segment_index ASC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_nursing_one_open_segment
  ON nursing_segments (event_id)
  WHERE end_at IS NULL;

CREATE TABLE IF NOT EXISTS volume_entries (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  amount_ml REAL NOT NULL CHECK (amount_ml >= 0),
  entered_amount REAL NOT NULL CHECK (entered_amount >= 0),
  entered_unit TEXT NOT NULL CHECK (entered_unit IN ('ml', 'fl_oz'))
);

CREATE TABLE IF NOT EXISTS diaper_entries (
  event_id TEXT PRIMARY KEY NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  is_wet INTEGER NOT NULL DEFAULT 0 CHECK (is_wet IN (0, 1)),
  is_dirty INTEGER NOT NULL DEFAULT 0 CHECK (is_dirty IN (0, 1)),
  CHECK (is_wet = 1 OR is_dirty = 1)
);

CREATE TABLE IF NOT EXISTS reminders (
  id TEXT PRIMARY KEY NOT NULL,
  child_id TEXT NOT NULL REFERENCES children(id) ON DELETE CASCADE,
  activity_code TEXT NOT NULL REFERENCES activity_types(code) ON DELETE RESTRICT,
  label TEXT,
  local_time TEXT NOT NULL,
  recurrence TEXT NOT NULL DEFAULT 'daily' CHECK (recurrence IN ('daily', 'weekdays', 'once')),
  enabled INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0, 1)),
  use_generic_message INTEGER NOT NULL DEFAULT 0 CHECK (use_generic_message IN (0, 1)),
  native_schedule_id TEXT,
  needs_reconcile INTEGER NOT NULL DEFAULT 0 CHECK (needs_reconcile IN (0, 1)),
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`;

export const migration001Initial: Migration = {
  version: 1,
  name: '001_initial',
  upSql: MIGRATION_001_INITIAL_SQL,
};
