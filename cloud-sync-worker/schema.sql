CREATE TABLE IF NOT EXISTS players (
  uid INTEGER PRIMARY KEY AUTOINCREMENT,
  key_hash TEXT NOT NULL,
  key_salt TEXT NOT NULL,
  quota_bytes INTEGER NOT NULL,
  used_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  playtime_ms INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS auth_failures (
  uid INTEGER PRIMARY KEY,
  failures INTEGER NOT NULL,
  last_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  drive_id TEXT UNIQUE NOT NULL,
  archive_key TEXT NOT NULL,
  revision INTEGER NOT NULL,
  size INTEGER NOT NULL,
  created_time TEXT NOT NULL,
  modified_time TEXT NOT NULL,
  archive_name TEXT NOT NULL,
  device_id TEXT NOT NULL,
  drive_name TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS files_owner_archive ON files(player_id, archive_key, revision DESC);
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);CREATE TABLE IF NOT EXISTS nicknames (
  nickname_key TEXT PRIMARY KEY,
  nickname TEXT NOT NULL,
  uid INTEGER NOT NULL UNIQUE,
  claimed_at TEXT NOT NULL
);CREATE TABLE IF NOT EXISTS playtime_meter (
  uid INTEGER PRIMARY KEY,
  budget_ms INTEGER NOT NULL,
  last_report_at INTEGER NOT NULL,
  legacy_pending_ms INTEGER NOT NULL DEFAULT 0,
  reports INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS playtime_devices (
  uid INTEGER NOT NULL,
  device_id TEXT NOT NULL,
  local_seen_ms INTEGER NOT NULL,
  PRIMARY KEY(uid, device_id)
);CREATE UNIQUE INDEX IF NOT EXISTS files_owner_revision ON files(player_id, archive_key, revision);
CREATE TABLE IF NOT EXISTS upload_sessions (
  id TEXT PRIMARY KEY,
  player_id TEXT NOT NULL,
  archive_key TEXT NOT NULL,
  archive_name TEXT NOT NULL,
  device_id TEXT NOT NULL,
  revision INTEGER NOT NULL,
  size INTEGER NOT NULL,
  drive_name TEXT NOT NULL,
  session_uri TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL,
  result_json TEXT NOT NULL DEFAULT '',
  created_time TEXT NOT NULL
);
