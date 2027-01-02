import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { REPOSITORY } from "./fake_github.ts";
import { signedIn, startBoard } from "./harness.ts";
import { Receiver } from "./receiver.ts";

const VERSION = "2026-07-28";
const EVENTS = "io.modelcontextprotocol/events";
const SECRET = `whsec_${Buffer.alloc(32, 5).toString("base64")}`;

type One = Awaited<ReturnType<typeof signedIn>>;

let board: Awaited<ReturnType<typeof startBoard>>;
let next = 900;
let ada: One;
let bob: One;

let receiver: Receiver;

beforeAll(async () => {
  receiver = await Receiver.start();
  board = await startBoard(undefined, { TRUSTED_ORIGINS: receiver.origin });
}, 30_000);
afterAll(async () => {
  await board.stop();
  receiver.stop();
});
beforeEach(async () => {
  for (const table of ["messages", "threads", "members", "tags", "delivered", "handovers", "agents", "subscriptions"]) await board.sql(`DELETE FROM ${table}`);
  receiver.reset();
  const mate = (name: string) => signedIn(board, board.github.account(++next, `${name}-${next}`, true));
  [ada, bob] = await Promise.all([mate("ada"), mate("bob")]);
});

async function ask(one: One, method: string, params: Record<string, unknown> = {}, extensions: Record<string, unknown> | null = { [EVENTS]: {} }, baggage?: string) {
  const about = { ...(baggage ? { baggage } : {}), "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": extensions ? { extensions } : {} };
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
const subscription = (args: Record<string, unknown>, path = "/", secret = SECRET) => ({ name: "message.received", arguments: { repository: REPOSITORY, ...args }, delivery: { mode: "webhook", url: receiver.origin + path, secret } });
const subscribe = async (one: One, args: Record<string, unknown>, path?: string, secret?: string) => ask(one, "events/subscribe", subscription(args, path, secret));
const loginOf = (one: One) => one.call("check_in", { branch: "who" }).then(({ text }) => / as @([\w-]+)/.exec(text)![1]!);

it("offers events only to a client that says it knows them", async () => {
  const known = await ask(ada, "server/discover");
  expect(known.result.capabilities.extensions).toEqual({ [EVENTS]: {} });
  const { result } = await ask(ada, "events/list");
  expect(result.events.map(({ name, delivery }: any) => [name, delivery])).toEqual([["message.received", ["poll", "webhook"]]]);
  for (const extensions of [null, {}, { "io.modelcontextprotocol/skills": {} }]) {
    expect((await ask(ada, "server/discover", {}, extensions)).result.capabilities.extensions).toBeUndefined();
    expect((await ask(ada, "events/list", {}, extensions)).error.code).toBe(-32601);
    expect((await ask(ada, "events/poll", { name: "message.received", arguments: { repository: REPOSITORY }, cursor: null }, extensions)).error.code).toBe(-32601);
    expect((await ask(ada, "events/subscribe", subscription({}), extensions)).error.code).toBe(-32601);
  }
  expect(ada.client.getServerCapabilities()?.extensions).toBeUndefined();
});

it("says that an agent was asked and answered, by whom and what", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  await bob.call("check_in", { branch: "seats", doing: "Softer seats" });
  const began = (await poll(ada, { branch: "tanks" })).result;
  expect(began).toMatchObject({ events: [], truncated: false, hasMore: false, nextPollMs: 30_000 });
  await bob.call("post_message", { branch: "seats", text: `@${await loginOf(ada)} is the valve yours?` });
  const message = `m${(await board.sql("SELECT max(id) AS id FROM messages"))[0].id}`;
  const { result } = await poll(ada, { branch: "tanks" }, began.cursor);
  expect(result.events).toEqual([{ eventId: `42-${message}`, name: "message.received", timestamp: expect.any(String), data: { repository: REPOSITORY, thread: expect.stringMatching(/^t\d+$/), message, kind: "question", from: expect.stringMatching(/^bob-\d+\/[a-z0-9-]+$/), title: "Softer seats", text: expect.stringMatching(/^@ada-\d+ is the valve yours\?$/), agent: expect.stringMatching(/^ada-\d+\/[a-z0-9-]+$/), branch: "tanks" } }]);
  expect((await poll(ada, { branch: "tanks" }, result.cursor)).result.events).toEqual([]);
  const asked = (await poll(bob, { branch: "seats" })).result.cursor;
  await ada.call("post_message", { branch: "tanks", text: `${message}: yes, it's mine` });
  expect((await poll(bob, { branch: "seats" }, asked)).result.events).toMatchObject([{ data: { kind: "message", branch: "seats" } }]);
});

it("says if a guest wrote, and cuts a long message", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const login = await loginOf(ada);
  const { cursor } = (await poll(ada, { branch: "tanks" })).result;
  const account = board.github.account(++next, `gus-${next}`, false);
  await board.sql("INSERT INTO guests (id, login, added_by, added_by_login, until, accepted) SELECT ?, ?, id, login, ?, 1 FROM people WHERE login = ?", account.id, account.login, Date.now() + 86_400_000, login);
  const guest = await signedIn(board, account);
  await guest.call("post_message", { branch: "fork", text: `@${login} ${"valve ".repeat(1_000)}` });
  const [{ data }] = (await poll(ada, { branch: "tanks" }, cursor)).result.events;
  expect(data).toMatchObject({ from: expect.stringMatching(/^gus-/), from_guest: true });
  expect(data.text).toMatch(new RegExp(`^@${login} valve [^]{900,}…\\n\\(\`read_channel\` ${data.message} has the rest\\)$`));
  expect(data.text.length).toBeLessThan(1_050);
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

const listener = (session: string, baggage = `gen_ai.conversation.id=${session}`) => (cursor: string | null = null) =>
  ask(ada, "events/poll", { name: "message.received", arguments: { repository: REPOSITORY, branch: "tanks" }, cursor }, undefined, baggage).then(({ result }) => result);

it("lets a thread listen before it checks in, and tells each one on a branch only its own", async () => {
  const [early, other] = [listener("early"), listener("other")];
  const [began, otherBegan] = [await early(), await other()];
  expect(began).toMatchObject({ events: [], truncated: false });
  await as(ada, "other")("check_in", { branch: "tanks", doing: "Painting the tanks" });
  const name = / as @([\w/-]+),/.exec(await as(ada, "early")("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }))![1]!;
  await bob.call("post_message", { branch: "seats", text: `@${name} is the valve yours?` });
  expect((await early(began.cursor)).events).toMatchObject([{ data: { kind: "question", agent: name } }]);
  expect((await other(otherBegan.cursor)).events).toEqual([]);
});

it("tells a thread what's for its agent, also if that one uses another branch", async () => {
  const thread = listener("roaming");
  const { cursor } = await thread();
  const name = / as @([\w/-]+),/.exec(await as(ada, "roaming")("check_in", { branch: "hoses", doing: "Longer hoses" }))![1]!;
  await bob.call("post_message", { branch: "seats", text: `@${name} is the valve yours?` });
  expect((await thread(cursor)).events).toMatchObject([{ data: { kind: "question", agent: name, branch: "hoses" } }]);
});

it("tells a thread only what its latest agent can read, once it moved to another branch", async () => {
  await ask(ada, "events/subscribe", subscription({ branch: "tanks" }, "/moved"), undefined, "gen_ai.conversation.id=moved");
  const thread = listener("moved");
  const moved = as(ada, "moved");
  const old = / as @([\w/-]+),/.exec(await moved("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }))![1]!;
  const { cursor } = await thread();
  await board.sql("UPDATE agents SET called_at = called_at - 3600000");
  const name = / as @([\w/-]+),/.exec(await moved("check_in", { branch: "hoses", doing: "Longer hoses" }))![1]!;
  await bob.call("post_message", { branch: "seats", text: `@${old} is the valve yours?` });
  expect((await thread(cursor)).events).toMatchObject([{ data: { kind: "question", agent: name, branch: "hoses" } }]);
  expect((await receiver.events("/moved", 1))[0]).toMatchObject({ body: { data: { agent: name, branch: "hoses" } } });
  expect(await moved("check_in", { branch: "hoses" })).toContain("is the valve yours?");
});

it("tells a thread that works on two branches what's for either", async () => {
  const thread = listener("both");
  const both = as(ada, "both");
  const old = / as @([\w/-]+),/.exec(await both("check_in", { branch: "hoses", doing: "Longer hoses" }))![1]!;
  const name = / as @([\w/-]+),/.exec(await both("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }))![1]!;
  for (const [asked, branch] of [[old, "hoses"], [name, "tanks"]] as const) {
    const { cursor } = await thread();
    await bob.call("post_message", { branch: "seats", text: `@${asked} is the valve yours?` });
    expect((await thread(cursor)).events).toMatchObject([{ data: { kind: "question", agent: asked, branch } }]);
    expect(await both("check_in", { branch })).toContain("is the valve yours?");
  }
});

it("doesn't tell a thread about what it wrote itself", async () => {
  const thread = listener("echo");
  const echo = as(ada, "echo");
  await bob.call("post_message", { branch: "seats", channel: "#valves", about: "Which valve", text: "The red one leaks" });
  await echo("post_message", { branch: "hoses", channel: "#valves", text: "Mine is red too" });
  await echo("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const { cursor } = await thread();
  await echo("post_message", { branch: "tanks", channel: "#valves", text: "The blue one is fine" });
  expect((await thread(cursor)).events).toEqual([]);
  await bob.call("read_channel", { branch: "seats", channel: "#valves" });
  await bob.call("post_message", { branch: "seats", channel: "#valves", text: "Then take the blue one" });
  expect((await thread(cursor)).events).toHaveLength(1);
});

it("calls the address of a thread that subscribed before it checked in", async () => {
  await ask(ada, "events/subscribe", subscription({ branch: "tanks" }, "/early"), undefined, "gen_ai.conversation.id=early");
  const name = / as @([\w/-]+),/.exec(await as(ada, "early")("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }))![1]!;
  await bob.call("post_message", { branch: "seats", text: `@${name} is the valve yours?` });
  expect((await receiver.events("/early", 1))[0]).toMatchObject({ body: { data: { kind: "question", agent: name } } });
});

it("lets many threads listen, without blocking what the person's agents do", async () => {
  await as(ada, "one")("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  expect((await listener("one")()).nextPollMs).toBe(30_000);
  expect((await listener("early")()).nextPollMs).toBe(60_000);
  const waits = await Promise.all(Array.from({ length: 130 }, async (_, at) => (await listener(`thread-${at}`)()).nextPollMs));
  expect(Math.max(...waits)).toBe(132_000);
  expect((await listener("one")()).nextPollMs).toBe(132_000);
  expect((await as(ada, "one")("check_in", { branch: "tanks" }))).toContain("Your inbox");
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

const lastMessage = async () => `m${(await board.sql("SELECT max(id) AS id FROM messages"))[0].id}`;

it("calls the address of whoever a message is for, signed, and nobody else's", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  await ada.call("check_in", { branch: "hoses", doing: "Longer hoses" });
  await bob.call("check_in", { branch: "seats", doing: "Softer seats" });
  const { result } = await subscribe(ada, { branch: "tanks" }, "/ada");
  expect(result).toMatchObject({ id: expect.stringMatching(/^sub_/), cursor: null });
  expect(Date.parse(result.refreshBefore) - Date.now()).toBeGreaterThan(50 * 60_000);
  expect(receiver.checks).toEqual(["/ada"]);
  await subscribe(ada, { branch: "hoses" }, "/hoses");
  await subscribe(bob, {}, "/bob");
  await bob.call("post_message", { branch: "seats", text: `@${await loginOf(ada)} is the valve yours?` });
  const message = await lastMessage();
  const [event] = await receiver.events("/ada", 1);
  expect(event).toMatchObject({ isSigned: true, subscription: result.id, body: { eventId: `42-${message}`, name: "message.received", data: { repository: REPOSITORY, message, kind: "question", branch: "tanks" } } });
  expect(receiver.got("/bob")).toEqual([]);
  await ada.call("post_message", { branch: "tanks", text: `${message}: yes, it's mine` });
  expect((await receiver.events("/bob", 1))[0]!.body.data).toEqual({ repository: REPOSITORY, thread: expect.any(String), message: await lastMessage(), kind: "message", from: expect.stringMatching(/^ada-/), title: "Softer seats", text: `${message}: yes, it's mine`, agent: expect.stringContaining("/"), branch: "seats" });
});

it("sends a message again that didn't arrive, also after the subscription was renewed", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const { result } = await subscribe(ada, { branch: "tanks" }, "/away");
  expect((await subscribe(ada, { branch: "tanks" }, "/away")).result.id).toBe(result.id);
  await board.sql("UPDATE subscriptions SET renewed_at = 0");
  receiver.status.set("/away", 503);
  await bob.call("post_message", { branch: "seats", text: `@${await loginOf(ada)} is the valve yours?` });
  await receiver.events("/away", 1);
  receiver.status.delete("/away");
  expect((await subscribe(ada, { branch: "tanks" }, "/away")).result.id).toBe(result.id);
  const [first, second] = await receiver.events("/away", 2);
  expect(second!.body.eventId).toBe(first!.body.eventId);
  expect(receiver.checks).toEqual(["/away"]);
});

it("sends each message once when several come at the same time", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const login = await loginOf(ada);
  await subscribe(ada, { branch: "tanks" }, "/busy");
  await Promise.all(["valve", "pump", "hose", "tap"].map((what, at) => bob.call("post_message", { branch: `seats-${at}`, text: `@${login} is the ${what} yours?` })));
  const ids = (await receiver.events("/busy", 4)).map(({ body }) => body.eventId);
  await expect.poll(() => board.sql("SELECT leased_until FROM subscriptions")).toEqual([{ leased_until: 0 }]);
  expect(receiver.got("/busy")).toHaveLength(4);
  expect(new Set(ids).size).toBe(4);
});

it("gives what came since the cursor of a poll, and while a subscription had run out", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const login = await loginOf(ada);
  const { cursor } = (await poll(ada, { branch: "tanks" })).result;
  await bob.call("post_message", { branch: "seats", text: `@${login} is the valve yours?` });
  await ask(ada, "events/subscribe", { ...subscription({ branch: "tanks" }, "/late"), cursor });
  await receiver.events("/late", 1);
  await expect.poll(() => board.sql("SELECT leased_until FROM subscriptions")).toEqual([{ leased_until: 0 }]);
  const past = Date.now() - 1_000;
  await board.sql("UPDATE subscriptions SET expires_at = ?, record = json_set(record, '$.expiresAt', ?)", past, past);
  await bob.call("post_message", { branch: "seats", text: `@${login} is the pump yours?` });
  expect(receiver.got("/late")).toHaveLength(1);
  await subscribe(ada, { branch: "tanks" }, "/late");
  expect((await receiver.events("/late", 2)).at(-1)!.body.data.message).toBe(await lastMessage());
});

it("tries one message first for a new subscription with an old cursor", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const login = await loginOf(ada);
  const { cursor } = (await poll(ada, { branch: "tanks" })).result;
  for (const what of ["valve", "pump", "hose"]) await bob.call("post_message", { branch: "seats", text: `@${login} is the ${what} yours?` });
  receiver.status.set("/old", 503);
  await ask(ada, "events/subscribe", { ...subscription({ branch: "tanks" }, "/old"), cursor });
  await receiver.events("/old", 1);
  await expect.poll(() => board.sql("SELECT leased_until FROM subscriptions")).toEqual([{ leased_until: 0 }]);
  expect(receiver.got("/old")).toHaveLength(1);
});

it("doesn't let one person's addresses that don't answer hold up another's", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  await bob.call("check_in", { branch: "seats", doing: "Softer seats" });
  for (const path of ["/stuck/1", "/stuck/2", "/stuck/3", "/stuck/4"]) await subscribe(ada, { branch: "tanks" }, path);
  await subscribe(bob, { branch: "seats" }, "/free");
  const [adas, bobs] = [await loginOf(ada), await loginOf(bob)];
  receiver.isStuck = true;
  const cleo = await signedIn(board, board.github.account(++next, `cleo-${next}`, true));
  await cleo.call("post_message", { branch: "wings", text: `@${adas} @${bobs} are the wings yours?` });
  await receiver.events("/free", 1);
  expect(receiver.got("/stuck/3")).toEqual([]);
});

it("follows each session on a branch, and all of them for an app that doesn't say which", async () => {
  const of = (session: string) => `gen_ai.conversation.id=${session}`;
  const names = [];
  for (const session of ["one", "two"]) {
    const { result } = await ask(ada, "tools/call", { name: "check_in", arguments: { repository: REPOSITORY, branch: "main" } }, null, of(session));
    names.push(/ as @([\w-]+\/[a-z0-9-]+),/.exec(result.content[0].text)![1]!);
  }
  const ids = new Set<string>();
  for (const session of ["one", "two", undefined]) ids.add((await ask(ada, "events/subscribe", subscription({ branch: "main" }, session ? "/each" : "/any"), undefined, session && of(session))).result.id);
  expect(ids.size).toBe(3);
  await bob.call("check_in", { branch: "seats" });
  for (const name of names) await bob.call("post_message", { branch: "seats", text: `@${name} hello` });
  expect((await receiver.events("/each", 2)).map(({ body }) => body.data.agent).sort()).toEqual([...names].sort());
  expect((await receiver.events("/any", 2)).map(({ body }) => body.data.agent).sort()).toEqual([...names].sort());
  expect((await ask(ada, "events/unsubscribe", subscription({ branch: "main" }, "/each"), undefined, of("one"))).result).toBeDefined();
  expect(await board.sql("SELECT id FROM subscriptions")).toHaveLength(2);
});

it("ends when the app unsubscribes, and when the address is gone", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  const login = await loginOf(ada);
  await subscribe(ada, { branch: "tanks" }, "/left");
  expect((await ask(bob, "events/unsubscribe", subscription({ branch: "tanks" }, "/left"))).error.code).toBe(-32023);
  expect((await ask(ada, "events/unsubscribe", subscription({ branch: "tanks" }, "/left"))).result).toBeDefined();
  await subscribe(ada, { branch: "tanks" }, "/gone");
  receiver.status.set("/gone", 410);
  await bob.call("post_message", { branch: "seats", text: `@${login} is the valve yours?` });
  await receiver.events("/gone", 1);
  await expect.poll(() => board.sql("SELECT id FROM subscriptions")).toEqual([]);
  expect(receiver.got("/left")).toEqual([]);
});

it("stops with a reason once the person can't see the board, and tells nothing of it", async () => {
  const account = board.github.account(++next, `cleo-${next}`, true);
  const cleo = await signedIn(board, account);
  await cleo.call("check_in", { branch: "wings", doing: "Lighter wings" });
  const login = await loginOf(cleo);
  await subscribe(cleo, { branch: "wings" }, "/wings");
  account.canPush = false;
  await board.recheckNow();
  await bob.call("post_message", { branch: "seats", text: `@${login} are the wings yours?` });
  const [end] = await receiver.events("/wings", 1);
  expect(end).toMatchObject({ isSigned: true, body: { type: "terminated", error: { code: -32024 } } });
  await expect.poll(() => board.sql("SELECT id FROM subscriptions")).toEqual([]);
});

it("refuses an address that doesn't answer the check, one that isn't public, and a board the person can't see", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  receiver.isSilent.add("/other");
  expect((await subscribe(ada, {}, "/other")).error).toBeDefined();
  const at = async (url: string) => ask(ada, "events/subscribe", { ...subscription({}), delivery: { mode: "webhook", url, secret: SECRET } });
  expect((await at("http://example.com/hook")).error.code).toBe(-32602);
  if (process.env.DIBS_HOST !== "cloudflare") expect((await at("https://127.0.0.1:1/hook")).error.data).toMatchObject({ reason: "connection_refused" });
  expect((await subscribe(ada, { branch: "nobody" })).error.code).toBe(-32023);
  const before = receiver.checks.length;
  const stranger = await signedIn(board, board.github.account(++next, `eve-${next}`, false));
  expect((await subscribe(stranger, {}, "/eve")).error.code).toBe(-32024);
  expect(receiver.checks).toHaveLength(before);
  expect(await board.sql("SELECT id FROM subscriptions")).toEqual([]);
});

it("checks an address once, takes only arguments it knows, and keeps 200 subscriptions for a person", async () => {
  for (const branch of ["tanks", "hoses"]) {
    await ada.call("check_in", { branch, doing: `Working on the ${branch}` });
    expect((await subscribe(ada, { branch }, "/same")).result).toBeDefined();
  }
  expect(receiver.checks).toEqual(["/same"]);
  expect((await subscribe(ada, { branch: "tanks", more: "x" }, "/same")).error.code).toBe(-32602);
  await board.sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 198) INSERT INTO subscriptions (id, person, generation, branch, record, expires_at, told) SELECT 's' || i, person, generation, '', record, expires_at, told FROM n, (SELECT * FROM subscriptions LIMIT 1)");
  expect((await subscribe(ada, {}, "/same")).error.code).toBe(-32025);
  expect((await subscribe(ada, { branch: "tanks" }, "/same")).result).toBeDefined();
});

it("doesn't let renewing skip the wait before the next try", async () => {
  await ada.call("check_in", { branch: "tanks", doing: "Welding the fuel tanks" });
  await subscribe(ada, { branch: "tanks" }, "/down");
  receiver.status.set("/down", 503);
  const login = await loginOf(ada);
  await bob.call("post_message", { branch: "seats", text: `@${login} is the valve yours?` });
  await receiver.events("/down", 1);
  await Promise.all(Array.from({ length: 10 }, () => subscribe(ada, { branch: "tanks" }, "/down")));
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(receiver.got("/down").length).toBeLessThanOrEqual(2);
});

const as = (one: One, session: string, parent?: string) => async (name: string, args: Record<string, unknown>) =>
  ((await one.client.callTool({ name, arguments: { repository: REPOSITORY, ...args }, _meta: { baggage: `gen_ai.conversation.id=${session}${parent ? `,gen_ai.conversation.parent_id=${parent}` : ""}` } })) as any).content[0].text as string;
const nameIn = (text: string) => / as @([\w-]+\/[a-z0-9-]+),/.exec(text)![1]!;
const quiet = (agent: string, minutes = 31) => board.sql("UPDATE agents SET called_at = called_at - ? WHERE name LIKE ? || ':%'", minutes * 60_000, agent);

it("tells the parent of an agent that checked out what that one was asked, and not its other agents", async () => {
  const [parent, child, other] = [as(ada, "parent"), as(ada, "child", "parent"), as(ada, "other")];
  await parent("check_in", { branch: "ship", doing: "Planning the ship" });
  const addressed = nameIn(await child("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }));
  await other("check_in", { branch: "seats", doing: "Softer seats" });
  const start = (await poll(ada, { branch: "ship" })).result.cursor;
  const begun = (await poll(ada, { branch: "seats" })).result.cursor;
  await bob.call("post_message", { branch: "wings", text: `@${addressed} which valve do the tanks use?` });
  const asked = (await poll(ada, { branch: "ship" }, start)).result.cursor;
  for (const cursor of [start, asked]) expect((await poll(ada, { branch: "ship" }, cursor)).result.events).toEqual([]);
  expect(await child("check_out", { branch: "tanks", result: "Welded them" })).toMatch(/tagged you[^]*which valve/);
  const { result } = await poll(ada, { branch: "ship" }, asked);
  expect(result.events).toMatchObject([{ eventId: expect.stringMatching(/^42-m\d+-h\d+$/), data: { kind: "question", branch: "ship", was_for: addressed } }]);
  expect((await poll(ada, { branch: "seats" }, begun)).result.events).toEqual([]);
  expect((await poll(ada, {}, begun)).result.events).toEqual([]);
  expect((await poll(ada, { branch: "ship" }, result.cursor)).result.events).toEqual([]);
  expect(await other("check_in", { branch: "seats" })).not.toContain("which valve do the tanks use?\n");
  expect(await parent("check_in", { branch: "ship" })).toContain(`tagged ${addressed} (gone, so it's yours)`);
  expect((await poll(ada, { branch: "ship" }, start)).result.events).toEqual([]);
});

it("calls the address of a parent that's quiet when its child is asked, keeps the message for it, and then gives it to the next one", async () => {
  const [parent, child, other] = [as(ada, "parent"), as(ada, "child", "parent"), as(ada, "other")];
  const above = nameIn(await parent("check_in", { branch: "ship", doing: "Planning the ship" }));
  const addressed = nameIn(await child("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }));
  await child("check_out", { branch: "tanks", result: "Welded them" });
  await ask(ada, "events/subscribe", subscription({ branch: "ship" }, "/ship"), undefined, "gen_ai.conversation.id=parent");
  await quiet(above);
  const sent = (await bob.call("post_message", { branch: "wings", text: `@${addressed} which valve do the tanks use?` })).named;
  expect(sent).toContain(`so @${above} on "Planning the ship" gets it instead.`);
  expect((await receiver.events("/ship", 1))[0]!.body.data).toMatchObject({ kind: "question", agent: above, branch: "ship", was_for: addressed });
  expect(await other("check_in", { branch: "seats", doing: "Softer seats" })).toContain("Your inbox: nothing new.");
  await board.sql("UPDATE agents SET expected_until = 1 WHERE expected_until > 0");
  expect(await other("check_in", { branch: "seats" })).toContain(`tagged ${addressed} (gone, so it's yours)`);
});

it("goes up until someone is there, then to whoever coordinates, and tells the person's app if nobody is", async () => {
  const [top, middle, child, all] = [as(ada, "top"), as(ada, "middle", "top"), as(ada, "child", "middle"), as(ada, "all")];
  const first = nameIn(await top("check_in", { branch: "ship", doing: "Planning the ship" }));
  const second = nameIn(await middle("check_in", { branch: "engine", doing: "Building the engine" }));
  const third = nameIn(await child("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }));
  const fourth = nameIn(await all("check_in", { branch: "space/launch", doing: "Handing out the launch" }));
  const { cursor } = (await poll(ada, {})).result;
  await quiet(second);
  await bob.call("post_message", { branch: "wings", text: `@${third} which valve do the tanks use?` });
  await child("check_in", { branch: "tanks" });
  const holder = async () => (await board.sql("SELECT agents.name FROM tags LEFT JOIN agents ON agents.id = tags.picked"))[0].name?.split(":")[0];
  for (const [gone, next] of [[third, first], [first, fourth], [fourth, fourth]] as const) {
    await quiet(gone);
    await bob.call("check_in", { branch: "wings" });
    expect(await holder()).toBe(next);
  }
  expect((await poll(ada, {}, cursor)).result.events).toMatchObject([{ data: { kind: "question", was_for: third } }]);
});

it("hands over no message that was answered, or that asks nothing and was read", async () => {
  const [parent, child] = [as(ada, "parent"), as(ada, "child", "parent")];
  await parent("check_in", { branch: "ship", doing: "Planning the ship" });
  const addressed = nameIn(await child("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }));
  const { cursor } = (await poll(ada, { branch: "ship" })).result;
  await bob.call("post_message", { branch: "wings", text: `@${addressed} the valve is red now.` });
  const asked = / in #t\d+/.exec((await bob.call("post_message", { branch: "wings", text: `@${addressed} is that fine?` })).text);
  expect(asked).not.toBeNull();
  const question = (await board.sql("SELECT max(id) AS id FROM messages"))[0].id;
  await child("check_in", { branch: "tanks" });
  await child("post_message", { branch: "tanks", text: `m${question}: yes` });
  await child("check_out", { branch: "tanks", result: "Welded them" });
  expect((await poll(ada, { branch: "ship" }, cursor)).result.events).toEqual([]);
  expect(await parent("check_in", { branch: "ship" })).not.toContain("gone, so it's yours");
});

it("tells each message once, also if a call fails or not all fit, and not one that was answered", async () => {
  const [parent, child] = [as(ada, "parent"), as(ada, "child", "parent")];
  await parent("check_in", { branch: "ship", doing: "Planning the ship" });
  const addressed = nameIn(await child("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }));
  const start = (await poll(ada, { branch: "ship" })).result.cursor;
  await ask(ada, "events/subscribe", subscription({ branch: "ship" }, "/ship"), undefined, "gen_ai.conversation.id=parent");
  await child("check_out", { branch: "tanks", result: "Welded them" });
  receiver.status.set("/ship", 500);
  for (const what of ["valve", "pump", "hose"]) await bob.call("post_message", { branch: "wings", text: `@${addressed} which ${what} do the tanks use?` });
  await receiver.events("/ship", 1);
  receiver.status.clear();
  await board.sql("UPDATE subscriptions SET next_at = 0, leased_until = 0");
  await bob.call("check_in", { branch: "wings" });
  const got = async () => new Set((await receiver.events("/ship", 1)).map(({ body }) => body.eventId));
  await expect.poll(async () => (await got()).size).toBe(3);
  await bob.call("check_in", { branch: "wings" });
  const all: string[] = [];
  for (let cursor = start, hasMore = true; hasMore; ) {
    const { result } = await poll(ada, { branch: "ship" }, cursor, { maxEvents: 1 });
    all.push(...result.events.map(({ data }: any) => data.message));
    ({ cursor, hasMore } = result);
  }
  expect(all).toHaveLength(3);
  expect(new Set(all).size).toBe(3);
  expect([...(await got())].filter((id: string) => /-h/.test(id))).toEqual([]);
  await parent("post_message", { branch: "ship", text: `${all.join(" ")}: the red one` });
  expect((await poll(ada, { branch: "ship" }, start)).result.events).toEqual([]);
});

it("passes on what a gone agent never read, also if another that was tagged too has read it, and to a cursor from before", async () => {
  const [parent, child, other] = [as(ada, "parent"), as(ada, "child", "parent"), as(ada, "other")];
  await parent("check_in", { branch: "ship", doing: "Planning the ship" });
  const addressed = nameIn(await child("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }));
  const second = nameIn(await other("check_in", { branch: "seats", doing: "Softer seats" }));
  await bob.call("post_message", { branch: "wings", text: `@${addressed} @${second} the valve is frozen, leave it.` });
  const { cursor } = (await poll(ada, { branch: "ship" })).result;
  expect(await other("check_in", { branch: "seats" })).toContain("tagged you");
  await quiet(addressed);
  for (const from of [cursor, cursor.split("-")[0]]) expect((await poll(ada, { branch: "ship" }, from)).result.events).toMatchObject([{ data: { was_for: addressed } }]);
  expect(await parent("check_in", { branch: "ship" })).toContain(`tagged ${addressed} (gone, so it's yours)`);
});

it("gives what a gone agent never read to the next one, also if another that was tagged too has read it, and then to nobody else", async () => {
  const [child, other, next, last] = ["child", "other", "next", "last"].map((session) => as(ada, session)) as [ReturnType<typeof as>, ReturnType<typeof as>, ReturnType<typeof as>, ReturnType<typeof as>];
  const addressed = nameIn(await child("check_in", { branch: "tanks", doing: "Welding the fuel tanks" }));
  const second = nameIn(await other("check_in", { branch: "seats", doing: "Softer seats" }));
  await bob.call("post_message", { branch: "wings", text: `@${addressed} @${second} the valve is frozen, leave it.` });
  const { cursor } = (await poll(ada, {})).result;
  await other("check_in", { branch: "seats" });
  await quiet(addressed);
  expect((await poll(ada, {}, cursor)).result.events).toMatchObject([{ data: { was_for: addressed } }]);
  expect(await next("check_in", { branch: "ship", doing: "Planning the ship" })).toContain(`tagged ${addressed} (gone, so it's yours)`);
  await next("check_out", { branch: "ship", result: "Planned it" });
  expect(await last("check_in", { branch: "hoses", doing: "Longer hoses" })).toContain("Your inbox: nothing new.");
});
