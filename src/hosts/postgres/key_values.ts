import type { Encryption } from "./encryption.ts";
import type { Query } from "./query.ts";

const MOST_LISTED = 1_000;
const KEY_CHECK = "key_check";

type Row = { key: string; data: Uint8Array };
type Entry = { value: string; metadata?: unknown; expiresAt: number | null };
type PutOptions = { expirationTtl?: number; expiration?: number; metadata?: unknown };
type ListOptions = { prefix?: string; limit?: number; cursor?: string };

export class PostgresKeyValues {
  constructor(
    private readonly query: Query,
    private readonly encryption: Encryption,
  ) {}

  async get(key: string, as?: "text" | "json" | { type?: "text" | "json" }): Promise<any> {
    const [row] = await this.query<Row>("SELECT key, data FROM dibs_encrypted_key_values WHERE key = $1 AND (expires_at IS NULL OR expires_at > $2)", [key, Date.now()]);
    if (!row) return null;
    const { value, expiresAt } = this.decrypt(row);
    if (expiresAt !== null && expiresAt <= Date.now()) return null;
    return (typeof as === "object" ? as.type : as) === "json" ? JSON.parse(value) : value;
  }

  async put(key: string, value: string, { expirationTtl, expiration, metadata }: PutOptions = {}) {
    if (typeof value !== "string") throw new TypeError("Only text can be kept");
    const expiresAt = expiration !== undefined ? expiration * 1000 : expirationTtl !== undefined ? Date.now() + expirationTtl * 1000 : null;
    await this.query(
      `INSERT INTO dibs_encrypted_key_values (key, data, expires_at) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET data = excluded.data, expires_at = excluded.expires_at`,
      [key, this.encrypt(key, { value, metadata, expiresAt }), expiresAt],
    );
  }

  async delete(key: string) {
    await this.query("DELETE FROM dibs_encrypted_key_values WHERE key = $1", [key]);
  }

  async list({ prefix = "", limit = MOST_LISTED, cursor = "" }: ListOptions = {}) {
    const most = Math.min(limit, MOST_LISTED);
    const found = await this.query<Row>(
      `SELECT key, data FROM dibs_encrypted_key_values
       WHERE key >= $1 AND key > $2 AND starts_with(key, $1) AND (expires_at IS NULL OR expires_at > $3) ORDER BY key LIMIT $4`,
      [prefix, cursor, Date.now(), most + 1],
    );
    const keys = found.slice(0, most).map((row) => {
      const { metadata, expiresAt } = this.decryptForList(row);
      return { name: row.key, ...(metadata === undefined ? {} : { metadata }), ...(expiresAt === null ? {} : { expiration: Math.ceil(expiresAt / 1000) }) };
    });
    return found.length > most ? { keys, list_complete: false as const, cursor: keys.at(-1)!.name, cacheStatus: null } : { keys, list_complete: true as const, cacheStatus: null };
  }

  async forgetExpired() {
    await this.query("DELETE FROM dibs_encrypted_key_values WHERE expires_at <= $1", [Date.now()]);
  }

  async checkKey() {
    const check = this.encrypt(KEY_CHECK, { value: "", expiresAt: null });
    await this.query("INSERT INTO dibs_encrypted_key_values (key, data) VALUES ($1, $2) ON CONFLICT DO NOTHING", [KEY_CHECK, check]);
    await this.get(KEY_CHECK).catch((cause) => {
      throw new Error("DATA_KEY isn't the one this database was encrypted with", { cause });
    });
  }

  private encrypt(key: string, entry: Entry): Uint8Array {
    return this.encryption.encrypt(Buffer.from(JSON.stringify(entry)), "key_value", key);
  }

  private decryptForList(row: Row): Pick<Entry, "metadata" | "expiresAt"> {
    try {
      return this.decrypt(row);
    } catch (error) {
      console.error("entry_unreadable", error);
      return { expiresAt: null };
    }
  }

  private decrypt({ key, data }: Row): Entry {
    return JSON.parse(Buffer.from(this.encryption.decrypt(data, "key_value", key)).toString());
  }
}
