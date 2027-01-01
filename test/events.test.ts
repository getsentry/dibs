import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { REPOSITORY } from "./fake_github.ts";
import { signedIn, startBoard } from "./harness.ts";

const VERSION = "2026-07-28";
const EVENTS = "io.modelcontextprotocol/events";

type One = Awaited<ReturnType<typeof signedIn>>;

let board: Awaited<ReturnType<typeof startBoard>>;
let next = 900;
let ada: One;
let bob: One;

beforeAll(async () => void (board = await startBoard()), 30_000);
afterAll(() => board.stop());
beforeEach(async () => {
  for (const table of ["messages", "threads", "members", "tags", "delivered", "agents"]) await board.sql(`DELETE FROM ${table}`);
  const mate = (name: string) => signedIn(board, board.github.account(++next, `${name}-${next}`, true));
  [ada, bob] = await Promise.all([mate("ada"), mate("bob")]);
});

async function ask(one: One, method: string, params: Record<string, unknown> = {}, extensions: Record<string, unknown> | null = { [EVENTS]: {} }) {
  const about = { "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": extensions ? { extensions } : {} };
  const response = await fetch(`${board.url}/mcp`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      Authorization: `Bearer ${one.app.saved.access_token}`,
      "MCP-Protocol-Version": VERSION,
      "Mcp-Method": method,
      ...(params.name ? { "Mcp-Name": String(params.name) } : {}),
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: { ...params, _meta: about } }),
  });
  const text = await response.text();
  return JSON.parse(text.startsWith("{") ? text : text.split("\n").findLast((line) => line.startsWith("data: "))!.slice(6));
}

const poll = async (one: One, args: Record<string, unknown>, cursor: string | null = null, more: Record<string, unknown> = {}) => ask(one, "events/poll", { name: "message.received", arguments: { repository: REPOSITORY, ...args }, cursor, ...more });
const loginOf = (one: One) => one.call("check_in", { branch: "who" }).then(({ text }) => /post as ([\w-]+)/.exec(text)![1]!);

it("offers events only to a client that says it knows them", async () => {
  const known = await ask(ada, "server/discover");
  expect(known.result.capabilities.extensions).toEqual({ [EVENTS]: {} });
  const { result } = await ask(ada, "events/list");
  expect(result.events.map(({ name, delivery }: any) => [name, delivery])).toEqual([["message.received", ["poll"]]]);
  for (const extensions of [null, {}, { "io.modelcontextprotocol/skills": {} }]) {
    expect((await ask(ada, "server/discover", {}, extensions)).result.capabilities.extensions).toBeUndefined();
    expect((await ask(ada, "events/list", {}, extensions)).error.code).toBe(-32601);
    expect((await ask(ada, "events/poll", { name: "message.received", arguments: { repository: REPOSITORY }, cursor: null }, extensions)).error.code).toBe(-32601);
  }
  expect(ada.client.getServerCapabilities()?.extensions).toBeUndefined();
});

it("says that an agent was asked and answered, but not what was written", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  await bob.call("check_in", { branch: "seats", doing: "Softer seats" });
  const began = (await poll(ada, { branch: "tanks" })).result;
  expect(began).toMatchObject({ events: [], truncated: false, hasMore: false, nextPollMs: 30_000 });
  await bob.call("post_message", { branch: "seats", text: `@${await loginOf(ada)} is the secret valve yours?` });
  const message = `m${(await board.sql("SELECT max(id) AS id FROM messages"))[0].id}`;
  const { result } = await poll(ada, { branch: "tanks" }, began.cursor);
  expect(result.events).toEqual([{ eventId: `42-${message}`, name: "message.received", timestamp: expect.any(String), data: { repository: REPOSITORY, thread: expect.stringMatching(/^t\d+$/), message, kind: "question", branch: "tanks" } }]);
  expect(JSON.stringify(result)).not.toContain("secret");
  expect((await poll(ada, { branch: "tanks" }, result.cursor)).result.events).toEqual([]);
  const asked = (await poll(bob, { branch: "seats" })).result.cursor;
  await ada.call("post_message", { branch: "tanks", text: `${message}: yes, it's mine` });
  expect((await poll(bob, { branch: "seats" }, asked)).result.events).toMatchObject([{ data: { kind: "message", branch: "seats" } }]);
});

it("leaves a message unread, and doesn't tell about one that was read", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const login = await loginOf(ada);
  const { cursor } = (await poll(ada, {})).result;
  await bob.call("post_message", { branch: "seats", text: `@${login} is the valve yours?` });
  for (const args of [{}, { branch: "tanks" }]) for (const _ of [1, 2]) expect((await poll(ada, args, cursor)).result.events).toHaveLength(1);
  expect((await ada.call("check_in", { branch: "tanks" })).text).toContain("is the valve yours?");
  for (const args of [{}, { branch: "tanks" }]) expect((await poll(ada, args, cursor)).result.events).toEqual([]);
});

it("gives what fits, then the rest, and says when it lost its place", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const login = await loginOf(ada);
  const { cursor } = (await poll(ada, {})).result;
  for (const what of ["valve", "pump", "hose"]) await bob.call("post_message", { branch: "seats", text: `@${login} is the ${what} yours?` });
  const first = (await poll(ada, {}, cursor, { maxEvents: 2 })).result;
  expect(first).toMatchObject({ hasMore: true, events: [{}, {}] });
  const rest = (await poll(ada, {}, first.cursor, { maxEvents: 2 })).result;
  expect(rest).toMatchObject({ hasMore: false, events: [{}] });
  expect(new Set([...first.events, ...rest.events].map(({ eventId }: any) => eventId)).size).toBe(3);
  for (const lost of ["999999", "what"]) expect((await poll(ada, {}, lost)).result).toMatchObject({ truncated: true, events: [], cursor: rest.cursor });
});

it("refuses who can't see the board, a branch without an agent, and what isn't a repository", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const stranger = await signedIn(board, board.github.account(++next, `eve-${next}`, false));
  expect((await poll(stranger, {})).error).toMatchObject({ code: -32024, message: expect.stringContaining("isn't on dibs, or your person can't push") });
  expect((await poll(ada, { repository: "acme/nothing" })).error).toMatchObject({ code: -32024, message: expect.stringContaining("isn't on dibs, or your person can't push") });
  expect((await poll(ada, { branch: "hoses" })).error).toMatchObject({ code: -32023 });
  expect((await poll(ada, { repository: "rocket" })).error.code).toBe(-32602);
});
