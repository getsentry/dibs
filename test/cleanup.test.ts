import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { Board } from "../src/board.ts";
import type { Env } from "../src/env.ts";
import { MemoryDatabase } from "../src/hosts/postgres/memory_database.ts";
import { PRIVATE_KEY } from "./fake_github.ts";

const DAY = 24 * 60 * 60_000;

function boardIn(database: MemoryDatabase, more: Partial<Env> = {}) {
  let alarmAt: number | null = null;
  const storage = {
    id: 42,
    sql: database,
    transaction: <T>(act: () => T) => database.transaction(act),
    alarm: async () => alarmAt,
    setAlarm: async (at: number) => void (alarmAt = at),
    clear: async () => database.clear(),
  };
  const board = new Board(storage, { GITHUB_CLIENT_ID: "a", GITHUB_CLIENT_SECRET: "b", GITHUB_PRIVATE_KEY: PRIVATE_KEY, ...more } as Env);
  return { board, alarmAt: () => alarmAt };
}

const say = (database: MemoryDatabase, text: string, at: number) => {
  database.exec("INSERT INTO threads (id, last_at) VALUES (1, ?)", at);
  database.exec("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (1, 1, 1, 'ada:x', ?, ?)", text, at);
};

it("leaves nothing of a deleted message in what's stored", async () => {
  const database = new MemoryDatabase();
  const { board, alarmAt } = boardIn(database);
  say(database, "a very private sentence", Date.now() - 31 * DAY);
  database.exec("INSERT INTO people (id, login, can_push, checked_at) VALUES (1, 'ada', 1, ?)", Date.now());
  expect(Buffer.from(gunzipSync(database.save())).includes("a very private sentence")).toBe(true);
  await board.alarm();
  expect(database.isCleared).toBe(false);
  expect(alarmAt()).toBeGreaterThan(Date.now());
  expect(Buffer.from(gunzipSync(database.save())).includes("a very private sentence")).toBe(false);
});

it("stops waking a board that nobody used for 40 days, and never gives a thread's number twice", async () => {
  const database = new MemoryDatabase();
  const { board, alarmAt } = boardIn(database);
  say(database, "old", Date.now() - 50 * DAY);
  await board.alarm();
  expect(alarmAt()).toBeNull();
  expect(database.exec("SELECT * FROM threads").toArray()).toEqual([]);
  database.exec("INSERT INTO threads (last_at) VALUES (1)");
  expect(database.exec("SELECT id FROM threads").one()).toEqual({ id: 2 });
});

it("trims a board that has too much, also when nobody writes there", async () => {
  const database = new MemoryDatabase();
  const { board } = boardIn(database);
  say(database, "x".repeat(400_000), Date.now() - 1_000);
  for (let i = 0; i < 3; i++) database.exec("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (1, 1, 1, 'ada:x', ?, ?)", "y".repeat(200_000), Date.now());
  await board.alarm();
  expect(database.exec("SELECT sum(length(text)) AS letters FROM messages").one()).toEqual({ letters: 400_000 });
});

it("keeps what fits once each person is within their own limit", async () => {
  const database = new MemoryDatabase();
  const { board } = boardIn(database);
  const add = (person: number, text: string) => database.exec("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (1, 1, ?, 'x:y', ?, ?)", person, text, Date.now());
  database.exec("INSERT INTO threads (id, last_at) VALUES (1, ?)", Date.now());
  for (let person = 1; person <= 5; person++) for (let i = 0; i < 45; i++) add(person, "x".repeat(10_000));
  for (let i = 0; i < 500; i++) add(5, "y");
  await board.alarm();
  expect(database.exec("SELECT count(*) AS left FROM messages WHERE person < 5").one()).toEqual({ left: 180 });
});

it("deletes what someone wrote whom whoever runs it blocked, and what their guests wrote", async () => {
  const database = new MemoryDatabase();
  boardIn(database);
  const add = (person: number, name: string) => database.exec("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (1, 1, ?, ?, ?, ?)", person, `${name}:x`, `from ${name}`, Date.now());
  database.exec("INSERT INTO threads (id, last_at) VALUES (1, ?)", Date.now());
  for (const [person, name] of [[1, "ada"], [66, "mallory"], [67, "sock"]] as const) add(person, name);
  database.exec("INSERT INTO people (id, login, can_push, checked_at) VALUES (66, 'mallory', 1, ?)", Date.now());
  database.exec("INSERT INTO guests (id, login, added_by, added_by_login, until, accepted) VALUES (67, 'sock', 66, 'mallory', ?, 1)", Date.now() + DAY);
  const { board } = boardIn(database, { BLOCKED_ACCOUNTS: "66" });
  database.markSaved();
  await board.peek(66).catch(() => undefined);
  expect(database.hasChanged).toBe(true);
  expect(database.exec("SELECT text FROM messages").toArray()).toEqual([{ text: "from ada" }]);
  expect(database.exec("SELECT * FROM guests").toArray()).toEqual([]);
});

it("still delivers what was said before there were topics", async () => {
  const database = new MemoryDatabase();
  boardIn(database);
  database.exec("DROP TABLE tags");
  database.exec("ALTER TABLE threads DROP COLUMN title");
  const now = Date.now();
  for (const [person, login, id] of [[1, "ada", 1], [2, "bob", 2]] as const) {
    database.exec("INSERT INTO people (id, login, can_push, checked_at) VALUES (?, ?, 1, ?)", person, login, now);
    database.exec("INSERT INTO agents (id, person, login, branch, name, called_at, arrived_after) VALUES (?, ?, ?, 'x', ?, ?, 0)", id, person, login, `${login}:x`, now);
  }
  const threads: [number, number | null, number | null][] = [[1, null, 2], [2, 2, 2], [3, null, 2], [4, null, null], [5, 99, 2], [6, null, 77]];
  for (const [id, agent, person] of threads) {
    database.exec("INSERT INTO threads (id, about_agent, for_person, last_at) VALUES (?, ?, ?, ?)", id, agent, person, now);
    database.exec("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (?, 1, 1, 'ada:x', 'Hi', ?)", id, now);
  }
  database.exec("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (3, 2, 2, 'bob:x', 'Hi back', ?)", now);
  boardIn(database);
  boardIn(database);
  expect(database.exec("SELECT message, person, agent, name FROM tags ORDER BY message").toArray()).toEqual([
    { message: 1, person: 2, agent: null, name: "bob" },
    { message: 2, person: 2, agent: 2, name: "bob:x" },
    { message: 5, person: 2, agent: null, name: "bob" },
  ]);
});

it("moves what agents did from topics of their own to #main, once, and names the rest", async () => {
  const database = new MemoryDatabase();
  boardIn(database);
  const now = Date.now();
  for (const table of ["threads", "members"]) database.exec(`DELETE FROM ${table}`);
  database.exec("DROP INDEX thread_names");
  database.exec("ALTER TABLE threads DROP COLUMN name");
  for (const [id, branch, name] of [[1, "42c8656", "ada:42c8656"], [2, "x/fuel-pump", "ada:x/fuel-pump"]] as const)
    database.exec("INSERT INTO agents (id, person, login, branch, name, doing, called_at, arrived_after) VALUES (?, 1, 'ada', ?, ?, 'Bigger tanks', ?, 0)", id, branch, name, now);
  for (const [id, title, isWork] of [[1, "Bigger tanks", 1], [2, "Who takes the pump?", 0], [3, "Who takes the pump?", 0], [4, "Paint, please", 0], [5, "Move the conversation page onto the new renderer", 0], [6, "Move the conversation page onto the new renderer", 0]] as const) {
    database.exec("INSERT INTO threads (id, title, titled_by, last_at, work_of) VALUES (?, ?, 1, ?, ?)", id, title, now, isWork);
    database.exec("INSERT INTO messages (thread, agent, person, name, text, at, is_work) VALUES (?, ?, 1, ?, 'Paint, please', ?, ?)", id, isWork ? 1 : 2, isWork ? "ada:42c8656" : "ada:x/fuel-pump", now, isWork);
    database.exec("INSERT INTO members (thread, agent, seen, follows) VALUES (?, 1, 0, 1)", id);
  }
  database.exec("UPDATE messages SET name = 'lovelace:42c8656' WHERE thread = 1");
  boardIn(database);
  boardIn(database);
  expect(database.exec("SELECT threads.name, messages.name AS said_by FROM threads JOIN messages ON messages.thread = threads.id ORDER BY messages.id").toArray()).toEqual([
    { name: "main", said_by: "lovelace:42c8656" },
    { name: "who-takes-the-pump", said_by: "ada:x/fuel-pump" },
    { name: "who-takes-the-pump-2", said_by: "ada:x/fuel-pump" },
    { name: "paint-please", said_by: "ada:x/fuel-pump" },
    { name: "move-the-conversation-page-onto-the-new", said_by: "ada:x/fuel-pump" },
    { name: "move-the-conversation-page-onto-the-2", said_by: "ada:x/fuel-pump" },
  ]);
  expect(database.exec("SELECT thread FROM members ORDER BY thread").toArray()).toEqual([2, 3, 4, 5, 6].map((thread) => ({ thread })));
  expect(database.exec("SELECT id, titled_by FROM threads WHERE name = 'who-takes-the-pump' OR name = 'paint-please' ORDER BY id").toArray()).toEqual([{ id: 2, titled_by: 1 }, { id: 4, titled_by: 0 }]);
  const byTheVersionBefore = database.exec<{ id: number }>("INSERT INTO threads (title, last_at, work_of) VALUES ('Tanks', ?, 1) RETURNING id", now).one().id;
  database.exec("INSERT INTO messages (thread, agent, person, name, text, at, is_work) VALUES (?, 1, 1, 'ada:tanks', 'Tanks', ?, 1)", byTheVersionBefore, now);
  database.exec("INSERT INTO members (thread, agent, seen, follows) SELECT id, 1, 0, 1 FROM threads WHERE name = 'main'");
  boardIn(database);
  expect(database.exec("SELECT * FROM members WHERE thread = (SELECT id FROM threads WHERE name = 'main')").toArray()).toEqual([]);
  expect(database.exec("SELECT threads.name FROM threads JOIN messages ON messages.thread = threads.id WHERE messages.text = 'Tanks'").toArray()).toEqual([{ name: "main" }]);
});

it("keeps a topic's title when its first message has to make room", async () => {
  const database = new MemoryDatabase();
  const { board } = boardIn(database);
  say(database, "x".repeat(400_000), Date.now() - 1_000);
  database.exec("UPDATE threads SET title = 'Plan for the pump'");
  for (let i = 0; i < 3; i++) database.exec("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (1, 1, 1, 'ada:x', ?, ?)", "y".repeat(200_000), Date.now());
  await board.alarm();
  expect(database.exec("SELECT title FROM threads").one()).toEqual({ title: "Plan for the pump" });
});

it("puts agents whose topic was never a channel in #main, once", async () => {
  const database = new MemoryDatabase();
  boardIn(database);
  const now = Date.now();
  database.exec("INSERT INTO threads (name, title, last_at) VALUES ('fuel', 'Fuel', ?)", now);
  for (const [id, name] of [[1, "ada:tanks"], [2, "ada:wings"], [3, "ada:fuel"], [4, "bob:tanks"]] as const)
    database.exec("INSERT INTO agents (id, person, login, branch, name, called_at, arrived_after) VALUES (?, ?, ?, ?, ?, ?, 0)", id, name.startsWith("ada") ? 1 : 2, name.split(":")[0]!, `x/${id}`, name, now);
  const names = () => database.exec("SELECT name FROM agents ORDER BY id").toArray().map(({ name }) => name);
  boardIn(database);
  const moved = names();
  expect([...moved.slice(0, 2)].sort()).toEqual([expect.stringMatching(/^ada\/[a-z0-9-]+:$/), expect.stringMatching(/^ada\/[a-z0-9-]+:$/)]);
  expect(moved.slice(2)).toEqual([expect.stringMatching(/^ada\/[a-z0-9-]+:fuel$/), expect.stringMatching(/^bob\/[a-z0-9-]+:$/)]);
  boardIn(database);
  expect(names()).toEqual(moved);
});

it("lets agents from before channels hear the one they're in, and close what they had read", async () => {
  const database = new MemoryDatabase();
  boardIn(database);
  const now = Date.now();
  database.exec("ALTER TABLE delivered DROP COLUMN is_reminder");
  database.exec("INSERT INTO threads (id, name, title, last_at) VALUES (7, 'fuel', 'Fuel', ?)", now);
  for (const [id, person, name, days] of [[1, 1, "ada:fuel", 0], [2, 1, "ada:wings", 0], [3, 2, "bob:fuel", 0], [4, 3, "eve:fuel", 8]] as const)
    database.exec("INSERT INTO agents (id, person, login, branch, name, called_at, arrived_after) VALUES (?, ?, ?, ?, ?, ?, 0)", id, person, name.slice(0, 3), `x/${id}`, name, now - days * 86_400_000);
  database.exec("INSERT INTO messages (id, thread, agent, person, name, text, at) VALUES (10, 7, 2, 1, 'ada:wings', '@ada for my next agent', ?)", now);
  database.exec("INSERT INTO tags (message, person, name) VALUES (10, 1, 'ada')");
  for (const id of [11, 12]) {
    database.exec("INSERT INTO messages (id, thread, agent, person, name, text, at) VALUES (?, 7, 3, 2, 'bob:fuel', '@ada which pump?', ?)", id, now);
    database.exec("INSERT INTO tags (message, person, name) VALUES (?, 1, 'ada')", id);
  }
  database.exec("INSERT INTO members (thread, agent, seen, follows) VALUES (7, 2, 11, 1)");
  boardIn(database);
  boardIn(database);
  expect(database.exec("SELECT agent, seen, follows FROM members WHERE thread = 7 ORDER BY agent").toArray()).toEqual([
    { agent: 1, seen: 9, follows: 1 },
    { agent: 2, seen: 11, follows: 1 },
    { agent: 3, seen: 12, follows: 1 },
  ]);
  expect(database.exec("SELECT agent, message FROM delivered ORDER BY agent, message").toArray()).toEqual([{ agent: 2, message: 11 }]);
  expect(database.exec("SELECT name FROM agents WHERE id = 4").one()).toEqual({ name: expect.stringMatching(/^eve\/[a-z0-9-]+:$/) });
});

it("doesn't pass on again what the next agent read before hand-overs were kept", async () => {
  const database = new MemoryDatabase();
  boardIn(database);
  const now = Date.now();
  for (const [id, name, branch] of [[1, "ada/sonic:", "tanks"], [2, "ada/tails:", "seats"], [3, "ada/mario:", "space/launch"]] as const)
    database.exec("INSERT INTO agents (id, person, login, branch, session, name, called_at, arrived_after, finished_at) VALUES (?, 1, 'ada', ?, ?, ?, ?, 0, ?)", id, branch, name, name, now, id === 1 ? now : 0);
  for (const id of [1, 2]) {
    database.exec("INSERT INTO messages (id, thread, agent, person, name, text, at) VALUES (?, 1, 9, 2, 'bob/luigi:', 'The valve is red.', ?)", id, now);
    database.exec("INSERT INTO tags (message, person, agent, name) VALUES (?, 1, 1, 'ada/sonic:')", id);
  }
  database.exec("INSERT INTO delivered (agent, message, at) VALUES (2, 1, ?)", now);
  const handovers = () => database.exec("SELECT message, was, agent FROM handovers ORDER BY id").toArray();
  database.exec("DROP TABLE handovers");
  for (const _ of [1, 2]) boardIn(database);
  expect(handovers()).toEqual([{ message: 1, was: 1, agent: 2 }]);
  await boardIn(database).board.leaseEvents(0);
  boardIn(database).board.keepSubscription({ id: 2, generation: 1 }, undefined, { id: "sub", url: "https://x.example", expiresAt: now + 1_000 } as never, null);
  expect(handovers()).toEqual([{ message: 1, was: 1, agent: 2 }, { message: 2, was: 1, agent: 3 }]);
});

it("doesn't pass on again what an agent read that's forgotten since", async () => {
  const database = new MemoryDatabase();
  const { board } = boardIn(database);
  const now = Date.now();
  say(database, "The valve is red.", now);
  for (const [id, name, branch] of [[1, "ada/sonic:", "tanks"], [3, "ada/mario:", "space/launch"]] as const)
    database.exec("INSERT INTO agents (id, person, login, branch, name, called_at, arrived_after, finished_at) VALUES (?, 1, 'ada', ?, ?, ?, 0, ?)", id, branch, name, now, id === 1 ? now : 0);
  database.exec("INSERT INTO tags (message, person, agent, picked, name) VALUES (1, 1, 1, 2, 'ada/sonic:')");
  database.exec("INSERT INTO handovers (message, person, name, was, agent, at) VALUES (1, 1, 'ada/sonic:', 1, 2, ?)", now);
  database.exec("INSERT INTO delivered (agent, message, at) VALUES (2, 1, ?)", now);
  await board.alarm();
  board.keepSubscription({ id: 2, generation: 1 }, undefined, { id: "sub", url: "https://x.example", expiresAt: now + 1_000 } as never, null);
  expect(database.exec("SELECT was, agent FROM handovers").toArray()).toEqual([{ was: 1, agent: 2 }]);
});
