-- Migration 00002_sessions: persisted MCP working-memory sessions.

DEFINE TABLE IF NOT EXISTS working_sessions SCHEMALESS;
DEFINE INDEX IF NOT EXISTS idx_working_session_ns_id ON TABLE working_sessions COLUMNS namespace, sessionId UNIQUE;
DEFINE INDEX IF NOT EXISTS idx_working_session_ns ON TABLE working_sessions COLUMNS namespace;
DEFINE INDEX IF NOT EXISTS idx_working_session_status ON TABLE working_sessions COLUMNS status;
DEFINE INDEX IF NOT EXISTS idx_working_session_expires ON TABLE working_sessions COLUMNS expiresAtMs;

DEFINE TABLE IF NOT EXISTS working_session_turns SCHEMALESS;
DEFINE INDEX IF NOT EXISTS idx_working_turn_internal_seq ON TABLE working_session_turns COLUMNS sessionInternalId, seq UNIQUE;
DEFINE INDEX IF NOT EXISTS idx_working_turn_ns ON TABLE working_session_turns COLUMNS namespace;