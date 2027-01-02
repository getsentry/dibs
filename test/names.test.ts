import { afterAll, beforeAll, expect, it } from "vitest";
import { Board } from "../src/board.ts";
import type { Env } from "../src/env.ts";
import type { Storage } from "../src/host.ts";
import { MemoryDatabase } from "../src/hosts/postgres/memory_database.ts";
import { handleFor } from "../src/names.ts";
import { NINETIES } from "../src/nineties.ts";
import { sessionOf } from "../src/sessions.ts";
import { tagsIn } from "../src/tags.ts";
import { REPOSITORY } from "./fake_github.ts";
import { signedIn, startBoard, type TestBoard } from "./harness.ts";

let board: TestBoard;
beforeAll(async () => void (board = await startBoard()));
afterAll(() => board.stop());

it("has about a thousand names, each once and easy to type", () => {
  expect(NINETIES.length).toBeGreaterThan(900);
  expect(new Set(NINETIES).size).toBe(NINETIES.length);
  for (const name of NINETIES) expect(name).toMatch(/^(?=.{2,18}$)[a-z0-9]+(?:-[a-z0-9]+)*$/);
});

it("gives the same name for the same session, spreads them, and takes the next free one", () => {
  const names = Array.from({ length: 300 }, (_, at) => handleFor(`session-${at}`, new Set()));
  expect(names).toEqual(Array.from({ length: 300 }, (_, at) => handleFor(`session-${at}`, new Set())));
  expect(new Set(names).size).toBeGreaterThan(240);
  const taken = new Set<string>();
  for (let at = 0; at < NINETIES.length; at++) taken.add(handleFor("one", taken));
  expect(taken.size).toBe(NINETIES.length);
  expect(NINETIES).toContain(handleFor("one", taken));
});

it("reads a tag of an agent", () => {
  expect(tagsIn("@ada/crash and @bob/Sonic: see @types/node, @ada/crash/x, `@ada/crash` and @carol")).toEqual([
    { login: "ada", handle: "crash", topic: undefined },
    { login: "bob", handle: "sonic", topic: undefined },
    { login: "types", handle: "node", topic: undefined },
    { login: "carol", handle: undefined, topic: undefined },
  ]);
});

it("knows a session by its conversation, then by the app's own number, then by the MCP session", async () => {
  const both = (meta: unknown, headers: Record<string, string> = {}) => sessionOf(new Request("http://x/mcp", { headers }), { method: "tools/call", params: { _meta: meta } });
  const session = async (meta: unknown, header?: string) => (await both(meta, header ? { "Mcp-Session-Id": header } : {})).session;
  const byHeader = await session({}, "a");
  expect(byHeader).toMatch(/^[0-9a-f]{24}$/);
  expect(await session({ baggage: "x=1, gen_ai.conversation.id=a;p=1" }, "b")).toBe(byHeader);
  expect(await session({ baggage: "gen_ai.conversation.id=%61" })).toBe(byHeader);
  expect(await session({ "x-codex-turn-metadata": { thread_id: "a" }, threadId: "c" }, "b")).toBe(byHeader);
  expect(await session({ threadId: "a" }, "b")).toBe(byHeader);
  for (const meta of [undefined, {}, { baggage: 7 }, { baggage: "gen_ai.conversation.id=%" }, { threadId: {} }]) expect(await session(meta)).toBeUndefined();
  const family = { session: byHeader, parent: await session({}, "p") };
  const baggage = "gen_ai.conversation.id=a,gen_ai.conversation.parent_id=p";
  expect(await both({ baggage })).toEqual(family);
  expect(await both({}, { baggage })).toEqual(family);
  expect(await both({ "x-codex-turn-metadata": { thread_id: "a", parent_thread_id: "p" } })).toEqual(family);
  expect(await both({ baggage: "gen_ai.conversation.id=a,gen_ai.conversation.parent_id=a" })).toEqual({ session: byHeader });
  expect(await both({ baggage: "gen_ai.conversation.parent_id=p" }, { "Mcp-Session-Id": "a" })).toEqual({ session: byHeader });
});

it("tells two sessions on one branch apart, and sends each only its own messages", async () => {
  const ada = await signedIn(board, board.github.account(1, "ada", true));
  const bob = await signedIn(board, board.github.account(2, "bob", true));
  const token = ada.app.saved.access_token;
  const old = async (body: object, session?: string) => {
    const response = await fetch(`${board.url}/mcp`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": "2025-06-18", ...(session ? { "Mcp-Session-Id": session } : {}) },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...body }),
    });
    return { session: response.headers.get("Mcp-Session-Id"), text: await response.text() };
  };
  const start = async () => (await old({ method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "old", version: "1" } } })).session!;
  const checkIn = async (session?: string, branch = "main") => (await old({ method: "tools/call", params: { name: "check_in", arguments: { repository: REPOSITORY, branch } } }, session)).text;
  const nameIn = (text: string) => / as @(ada\/[a-z0-9-]+),/.exec(text)![1]!;
  const sessions = [await start(), await start()] as const;
  expect(sessions[0]).not.toBe(sessions[1]);
  const names = [nameIn(await checkIn(sessions[0])), nameIn(await checkIn(sessions[1]))] as const;
  expect(names[0]).not.toBe(names[1]);
  expect(nameIn(await checkIn(sessions[0]))).toBe(names[0]);
  await bob.call("post_message", { branch: "engine", text: `@${names[1]} only you` });
  expect(await checkIn(sessions[0])).not.toContain("tagged you");
  expect(await checkIn(sessions[1])).toMatch(/tagged you[^]*only you/);
  expect(nameIn(await checkIn())).toBe(names[1]);
  const unnamed = nameIn(await checkIn(undefined, "wings"));
  expect(nameIn(await checkIn(sessions[0], "wings"))).toBe(unnamed);
  expect(names).not.toContain(nameIn(await checkIn(sessions[1], "wings")));
});

it("tells a new session on a branch of the one before it, and that one who has dibs", async () => {
  const eve = await signedIn(board, board.github.account(3, "eve", true));
  const checkIn = async (session: string) => (await eve.client.callTool({ name: "check_in", arguments: { repository: REPOSITORY, branch: "main", doing: "Welding the airlock hinges" }, _meta: { baggage: `gen_ai.conversation.id=${session}` } }) as any).content[0].text as string;
  await checkIn("one");
  const later = await checkIn("two");
  expect(later).toContain("An agent of your person was on your branch before: if its session ended, or it was you, carry on with its work.");
  expect(later).not.toContain("they have dibs");
  expect(await checkIn("one")).not.toContain("was on your branch before");
});

it("names the agents of a board from before, keeps their numbers, and then lets sessions share a branch", () => {
  const database = new MemoryDatabase();
  const open = () => new Board({ id: 1, sql: database, transaction: (act: () => unknown) => act() } as unknown as Storage, {} as Env);
  open();
  database.exec("DROP TABLE agents");
  database.exec(`CREATE TABLE agents (id INTEGER PRIMARY KEY AUTOINCREMENT, person INTEGER NOT NULL, login TEXT NOT NULL, branch TEXT NOT NULL, name TEXT NOT NULL, doing TEXT NOT NULL DEFAULT '', called_at INTEGER NOT NULL,
    arrived_after INTEGER NOT NULL, seen_commit TEXT NOT NULL DEFAULT '', seen_commit_at INTEGER NOT NULL DEFAULT 0, UNIQUE (person, branch), UNIQUE (person, name))`);
  const now = Date.now();
  for (const [id, person, name] of [[3, 1, "ada:"], [7, 1, "ada:~2"], [8, 2, "bob:"]] as const)
    database.exec("INSERT INTO agents (id, person, login, branch, name, doing, called_at, arrived_after) VALUES (?, ?, ?, ?, ?, 'Tanks', ?, 0)", id, person, name.slice(0, 3), `b${id}`, name, now);
  database.exec("INSERT INTO threads (id, name, last_at) VALUES (50, 't50', ?)", now);
  database.exec("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (50, 90, 1, 'ada:', 'Hi', ?)", now);
  open();
  const agents = () => database.exec<{ id: number; name: string; doing: string }>("SELECT id, name, doing FROM agents ORDER BY id").toArray();
  const first = agents();
  expect(first).toEqual([3, 7, 8].map((id) => ({ id, name: expect.stringMatching(id === 8 ? /^bob\/[a-z0-9-]+:$/ : /^ada\/[a-z0-9-]+:$/), doing: "Tanks" })));
  expect(new Set(first.map(({ name }) => name)).size).toBe(3);
  open();
  expect(agents()).toEqual(first);
  for (const session of ["a", "b"]) database.exec("INSERT INTO agents (person, login, branch, session, name, called_at, arrived_after) VALUES (1, 'ada', 'main', ?1, 'ada/' || ?1 || ':', ?2, 0)", session, now);
  expect(agents().slice(3).map(({ id }) => id)).toEqual([91, 92]);
});
