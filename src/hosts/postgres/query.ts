export type Query = <Of = Record<string, any>>(text: string, values?: unknown[]) => Promise<Of[]>;

const TABLES = [
  `CREATE TABLE IF NOT EXISTS dibs_encrypted_objects (
     kind TEXT NOT NULL, id BIGINT NOT NULL, version UUID NOT NULL, data BYTEA NOT NULL, alarm_at BIGINT, PRIMARY KEY (kind, id))`,
  "CREATE INDEX IF NOT EXISTS dibs_encrypted_objects_alarm ON dibs_encrypted_objects (alarm_at)",
  `CREATE TABLE IF NOT EXISTS dibs_encrypted_key_values (
     key TEXT COLLATE "C" PRIMARY KEY, data BYTEA NOT NULL, expires_at BIGINT)`,
  "CREATE INDEX IF NOT EXISTS dibs_encrypted_key_values_expiry ON dibs_encrypted_key_values (expires_at)",
  "CREATE UNLOGGED TABLE IF NOT EXISTS dibs_calls (id TEXT PRIMARY KEY, since BIGINT NOT NULL, count INTEGER NOT NULL)",
];
const MOST_TRIES = 5;

export async function createTables(query: Query) {
  for (const table of TABLES) {
    for (let tries = 1; ; tries++) {
      try {
        await query(table);
        break;
      } catch (error) {
        if (tries === MOST_TRIES) throw error;
        await new Promise((resolve) => setTimeout(resolve, 50 * tries));
      }
    }
  }
}
