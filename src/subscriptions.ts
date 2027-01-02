import type { WebhookSubscriptionRecord } from "@modelcontextprotocol/server/ext/events";
import type { Caller } from "./env.ts";
import type { Sql } from "./host.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const LEASE_MS = MINUTE;
const RENEWED_MS = MINUTE;
const RETRY_MS = [5 * SECOND, 20 * SECOND, 5 * MINUTE];
const MOST_EACH = 200;
const MOST_EACH_AT_ONCE = 2;
const LAPSED_MS = 24 * 60 * MINUTE;

export type Place = { message: number; handover: number };

export type Subscription = { id: string; person: Caller; branch: string; record: WebhookSubscriptionRecord; told: Place; tries: number };

type Row = { id: string; person: number; generation: number; branch: string; session: string; record: string; told: number; told_handover: number; tries: number };

const asSubscription = ({ id, person, generation, branch, session, record, told, told_handover, tries }: Row): Subscription => ({ id, person: { id: person, generation, session }, branch, record: JSON.parse(record), told: { message: told, handover: told_handover }, tries });

export class Subscriptions {
  constructor(private readonly sql: Sql) {}

  createTable() {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS subscriptions (
        id TEXT PRIMARY KEY, person INTEGER NOT NULL, generation INTEGER NOT NULL, branch TEXT NOT NULL, record TEXT NOT NULL, expires_at INTEGER NOT NULL,
        told INTEGER NOT NULL, tries INTEGER NOT NULL DEFAULT 0, next_at INTEGER NOT NULL DEFAULT 0, leased_until INTEGER NOT NULL DEFAULT 0, renewed_at INTEGER NOT NULL DEFAULT 0);
    `);
  }

  find(person: number, id: string): WebhookSubscriptionRecord | undefined {
    const row = this.sql.exec<Row>("SELECT * FROM subscriptions WHERE id = ? AND person = ?", id, person).toArray()[0];
    return row && asSubscription(row).record;
  }

  hasAddress(person: number, url: string): boolean {
    return this.sql.exec("SELECT 1 FROM subscriptions WHERE person = ? AND expires_at > ? AND json_extract(record, '$.url') = ? LIMIT 1", person, Date.now(), url).toArray().length > 0;
  }

  isFor(person: number, branch: string, session: string): boolean {
    return this.sql.exec("SELECT 1 FROM subscriptions WHERE person = ?1 AND ((branch = ?2 AND session IN ('', ?3)) OR (branch != '' AND ?3 != '' AND session = ?3)) AND expires_at > ?4 LIMIT 1", person, branch, session, Date.now()).toArray().length > 0;
  }

  isFull(person: number): boolean {
    return this.sql.exec<{ count: number }>("SELECT count(*) AS count FROM subscriptions WHERE person = ? AND expires_at > ?", person, Date.now()).one().count >= MOST_EACH;
  }

  keep({ id: person, generation, session = "" }: Caller, branch: string, record: WebhookSubscriptionRecord, told: Place, isCareful: boolean) {
    this.sql.exec(
      `INSERT INTO subscriptions (id, person, generation, branch, record, expires_at, told, tries, session, told_handover) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?10, ?11, ?12)
       ON CONFLICT (id) DO UPDATE SET generation = excluded.generation, session = excluded.session, record = excluded.record, expires_at = excluded.expires_at,
         next_at = CASE WHEN renewed_at > ?8 THEN next_at ELSE 0 END, renewed_at = CASE WHEN renewed_at > ?8 THEN renewed_at ELSE ?9 END`,
      record.id,
      person,
      generation,
      branch,
      JSON.stringify(record),
      record.expiresAt,
      told.message,
      Date.now() - RENEWED_MS,
      Date.now(),
      isCareful ? 1 : 0,
      session,
      told.handover,
    );
    this.sql.exec("DELETE FROM subscriptions WHERE id IN (SELECT id FROM subscriptions WHERE person = ? ORDER BY expires_at DESC LIMIT -1 OFFSET ?)", person, MOST_EACH);
  }

  remove(id: string): boolean {
    this.sql.exec("DELETE FROM subscriptions WHERE id = ? AND expires_at > ?", id, Date.now());
    return true;
  }

  known(id: string): Subscription | undefined {
    const row = this.sql.exec<Row>("SELECT * FROM subscriptions WHERE id = ?", id).toArray()[0];
    return row && asSubscription(row);
  }

  due(newest: Place): Subscription[] {
    const now = Date.now();
    return this.sql.exec<Row>("SELECT * FROM subscriptions WHERE (told < ? OR told_handover < ?) AND max(next_at, leased_until) <= ? AND expires_at > ?", newest.message, newest.handover, now, now).toArray().map(asSubscription);
  }

  nextAt(newest: Place): number | null {
    return this.sql.exec<{ at: number | null }>("SELECT min(max(next_at, leased_until)) AS at FROM subscriptions WHERE (told < ? OR told_handover < ?) AND expires_at > ?", newest.message, newest.handover, Date.now()).one().at;
  }

  lease(newest: Place, most: number): Subscription[] {
    const taken = new Map(this.sql.exec<{ person: number; count: number }>("SELECT person, count(*) AS count FROM subscriptions WHERE leased_until > ? GROUP BY person", Date.now()).toArray().map(({ person, count }) => [person, count]));
    const leased = this.due(newest).filter(({ person: { id } }) => {
      const count = taken.get(id) ?? 0;
      taken.set(id, count + 1);
      return count < MOST_EACH_AT_ONCE;
    });
    for (const { id } of leased.slice(0, most)) this.sql.exec("UPDATE subscriptions SET leased_until = ? WHERE id = ?", Date.now() + LEASE_MS, id);
    return leased.slice(0, most);
  }

  settle(id: string, told: Place | undefined, hasFailed: boolean) {
    const tries = this.known(id)?.tries ?? 0;
    const nextAt = hasFailed ? Date.now() + RETRY_MS[Math.min(tries, RETRY_MS.length - 1)]! : 0;
    this.sql.exec("UPDATE subscriptions SET told = max(told, ?), told_handover = max(told_handover, ?), tries = ?, next_at = ?, leased_until = 0 WHERE id = ?", told?.message ?? 0, told?.handover ?? 0, hasFailed ? tries + 1 : 0, nextAt, id);
  }

  forgetOf(people: number[]) {
    this.sql.exec("DELETE FROM subscriptions WHERE person IN (SELECT value FROM json_each(?))", JSON.stringify(people));
  }

  forgetExpired() {
    this.sql.exec("DELETE FROM subscriptions WHERE expires_at <= ?", Date.now() - LAPSED_MS);
  }
}
