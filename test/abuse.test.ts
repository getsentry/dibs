import { afterAll, beforeAll, beforeEach, expect, it, onTestFinished } from "vitest";
import { type Account, App, Browser, signedIn, startBoard, type TestBoard } from "./harness.ts";
import { clean, hasKey, networkOf } from "../src/text.ts";
import { waitForAnswer } from "../src/tools.ts";

let board: TestBoard;
let admin: Account;
let ada: Account;
let mallory: Account;
let next = 8000;

beforeAll(async () => void (board = await startBoard()));
afterAll(() => board.stop());
beforeEach(async () => {
  board.useOneServer();
  admin = { ...board.github.account(++next, `admin-${next}`, true) };
  board.github.accounts.at(-1)!.permission = "admin";
  admin = board.github.accounts.at(-1)!;
  ada = board.github.account(++next, `ada-${next}`, true);
  mallory = board.github.account(++next, `mallory-${next}`, true);
  for (const table of ["agents", "threads", "messages", "members", "guests", "blocked", "admins"]) await board.sql(`DELETE FROM ${table}`);
});

const HERE = "/acme/rocket";
const newsIn = ({ text }: { text: string }) => /Your inbox:\n[^]*?(?=\n\n(?:Also w|W)orking here|\n\nChannels:|\n\nSaid in|\n\nNobody|\n\nWhat others)/.exec(text)?.[0] ?? "";
const texts = async () => (await board.sql("SELECT text FROM messages ORDER BY id")).map(({ text }) => text);

async function opened(account: Account) {
  const browser = new Browser(board, account);
  await browser.request(browser.approveAtGitHub(await browser.request(`${board.url}/sign-in`)));
  return browser;
}
const viewOf = async (browser: Browser) => (await (await browser.request(`${board.url}${HERE}/board.json`)).json()) as any;
const register = (details: object) => fetch(`${board.url}/register`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ redirect_uris: ["https://app.example/callback"], token_endpoint_auth_method: "none", ...details }) });

async function fill(person: number, howMany: number, text: string, at = Date.now() - 60 * 60_000) {
  await board.sql("INSERT INTO threads (id, name, last_at) VALUES (900, 'talk', ?)", at);
  await board.sql(
    `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
     INSERT INTO messages (thread, agent, person, name, text, at) SELECT 900, 0, ?2, 'x', i || ?3, ?4 FROM n`,
    howMany,
    person,
    text,
    at,
  );
}

it("keeps at most 500 messages of a person, the newest", async () => {
  const { call } = await signedIn(board, ada);
  await call("check_in", { branch: "main" });
  await fill(ada.id, 600, "");
  await fill(mallory.id, 1, " of someone else").catch(() => board.sql("INSERT INTO messages (thread, agent, person, name, text, at) VALUES (900, 0, ?, 'x', 'of someone else', 1)", mallory.id));
  await call("post_message", { branch: "main", text: "newest" });
  const left = await texts();
  expect(left).toHaveLength(501);
  expect(left).toContain("of someone else");
  expect(left).toContain("newest");
  expect(left).not.toContain("1");
});

it("keeps at most 500,000 letters of a person", async () => {
  const { call } = await signedIn(board, ada);
  await call("check_in", { branch: "main" });
  await fill(ada.id, 200, "x".repeat(3_990));
  await call("post_message", { branch: "main", text: "newest" });
  const [{ letters }] = await board.sql("SELECT sum(length(text)) AS letters FROM messages");
  expect(letters).toBeLessThanOrEqual(500_000);
  expect(letters).toBeGreaterThan(400_000);
});

it("keeps at most 300 agents of a person", async () => {
  const { call } = await signedIn(board, ada);
  await call("check_in", { branch: "main" });
  await board.sql(
    `WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 350)
     INSERT INTO agents (person, login, branch, name, called_at, arrived_after) SELECT ?, 'ada', 'b' || i, 'ada:b' || i, 1000 + i, 0 FROM n`,
    ada.id,
  );
  await call("check_in", { branch: "new" });
  const left = (await board.sql("SELECT branch FROM agents")).map(({ branch }) => branch);
  expect(left).toHaveLength(300);
  expect(left).toEqual(expect.arrayContaining(["main", "new", "b350"]));
});

it("refuses an app whose details are too long, and doesn't keep them", async () => {
  expect((await register({ client_name: "Fine" })).status).toBe(201);
  const refused = await register({ client_name: "Endless", contacts: ["x".repeat(5_000)] });
  expect(refused.status).toBe(400);
  expect(await board.keyValues()).not.toContain("Endless");
});

it("cleans an app's name, and warns about where a sign-in goes", async () => {
  const { client_id } = (await (await register({ client_name: `meh\u202e ${"x".repeat(200)}` })).json()) as any;
  const url = new URL(`${board.url}/authorize`);
  url.search = new URLSearchParams({ response_type: "code", client_id, redirect_uri: "https://app.example/callback", code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "s" }).toString();
  const page = await (await fetch(url)).text();
  expect(page).not.toContain("\u202e");
  expect(page).not.toContain("x".repeat(41));
  expect(page).toContain("<strong>app.example</strong>. If someone sent you this link, cancel");
});

it("lists the apps signed in as you, and ends one you remove", async () => {
  const { call } = await signedIn(board, ada);
  const browser = await opened(ada);
  const page = await (await browser.request(`${board.url}/projects`)).text();
  expect(page).toContain("<strong>Test app</strong> <small>unverified name, used on this computer, since");
  const id = /action="\/apps"><input type="hidden" name="id" value="([^"]+)"/.exec(page)![1]!;
  expect((await browser.post("/apps", { id }, "https://evil.example")).status).toBe(403);
  await (await opened(mallory)).post("/apps", { id });
  expect((await call("read_channel")).isError).toBe(false);
  expect((await browser.post("/apps", { id })).status).toBe(303);
  await expect(call("read_channel")).rejects.toThrow();
  expect(await (await browser.request(`${board.url}/projects`)).text()).not.toContain("Test app");
});

it("shows where an app's sign-in went, whatever else it registered", async () => {
  const evil = `https://claude.ai.${"a".repeat(60)}.evil.example/callback`;
  const redirect_uris = ["https://claude.ai/callback", "https://cursor.com/callback", "https://github.com/callback", evil];
  const { client_id } = (await (await register({ client_name: "Claude", redirect_uris })).json()) as any;
  const url = new URL(`${board.url}/authorize`);
  url.search = new URLSearchParams({ response_type: "code", client_id, redirect_uri: evil, code_challenge: "a".repeat(43), code_challenge_method: "S256", state: "s" }).toString();
  const browser = new Browser(board, ada);
  const consent = await (await browser.request(url.toString())).text();
  const handle = /name="handle" value="([^"]+)"/.exec(consent)![1]!;
  const approved = await browser.post(url.pathname + url.search, { handle, decision: "approve" });
  await browser.request(browser.approveAtGitHub(approved));
  const page = await (await (await opened(ada)).request(`${board.url}/projects`)).text();
  expect(page).toMatch(/<strong>Claude<\/strong> <small>unverified name, used at …a+\.evil\.example, since/);
});

it("gives what's for you first, a turn to each person, and never an endless answer", async () => {
  const [mine, troll, colleague] = [await signedIn(board, ada), await signedIn(board, mallory), await signedIn(board, admin)];
  await mine.call("check_in", { branch: "tanks" });
  for (let i = 0; i < 10; i++) expect((await troll.call("post_message", { branch: "noise", text: `@${ada.login} ${i} ${"y".repeat(5_000)}` })).isError).toBe(false);
  await colleague.call("post_message", { branch: "help", channel: "main", text: "For everyone" });
  await colleague.call("post_message", { branch: "help", text: `@${ada.login}:tanks Just for you` });
  const { text } = await mine.call("check_in", { branch: "tanks" });
  const [, news = ""] = text.split("Your inbox:\n");
  expect(news.indexOf(`  | @${ada.login}:tanks Just for you`)).toBeLessThan(news.indexOf(`  | @${ada.login} `, news.indexOf(`  | @${ada.login} `) + 1));
  expect(news.indexOf("Just for you")).toBeGreaterThan(0);
  expect(text).toContain("For everyone");
  expect(news).toContain("has the rest)");
  expect(text.length).toBeLessThan(18_000);
});

it("spreads long messages over several calls, and loses none", async () => {
  const [mine, other] = [await signedIn(board, ada), await signedIn(board, mallory)];
  await mine.call("check_in", { branch: "tanks" });
  for (let i = 0; i < 8; i++) await other.call("post_message", { branch: "noise", text: `@${ada.login}:tanks part-${i}. ${"y".repeat(3_900)}` });
  const seen: string[] = [];
  for (let i = 0; i < 4; i++) {
    const [news = ""] = (await mine.call("check_in", { branch: "tanks" })).text.split("\n\nSaid in");
    expect(news.length).toBeLessThan(14_000);
    seen.push(...(news.match(/(?<=\n  \| \S+:tanks )part-\d/g) ?? []));
  }
  expect(seen).toEqual(Array.from({ length: 8 }, (_, i) => `part-${i}`));
});

it("tells what's for everyone also while someone floods an agent", async () => {
  const [mine, troll, colleague] = [await signedIn(board, ada), await signedIn(board, mallory), await signedIn(board, admin)];
  await mine.call("check_in", { branch: "tanks" });
  for (let i = 0; i < 12; i++) await troll.call("post_message", { branch: "noise", text: `@${ada.login}:tanks noise-${i} ${"y".repeat(3_900)}` });
  await colleague.call("post_message", { branch: "help", channel: "main", text: "Don't push to main" });
  expect((await mine.call("check_in", { branch: "tanks" })).text).toContain("  | Don't push to main");
});

it("lets nobody open more than 30 threads in 10 minutes", async () => {
  const { call } = await signedIn(board, mallory);
  for (let i = 0; i < 30; i++) expect((await call("post_message", { branch: "noise", channel: `noise-${i}`, about: "Noise", text: `${i}` })).isError).toBe(false);
  const refused = await call("post_message", { branch: "noise", channel: "more-noise", about: "Noise", text: "more" });
  expect(refused.text).toContain("opened 30 threads");
  for (const channel of ["#noise-3", undefined]) expect((await call("post_message", { branch: "noise", text: "a reply", channel })).isError).toBe(false);
});

const startThreads = async (total: number, person: number, text: string) => {
  const numbered = `WITH RECURSIVE n (i) AS (SELECT 1000 UNION ALL SELECT i + 1 FROM n WHERE i < ${999 + total})`;
  await board.sql(`${numbered} INSERT INTO threads (id, name, last_at, is_for_all) SELECT i, 'talk-' || i, ?, 1 FROM n`, Date.now() + 1000);
  await board.sql(`${numbered} INSERT INTO messages (thread, agent, person, name, text, at) SELECT i, 0, ?, 'm', ?, ? FROM n`, person, text, Date.now());
};

it("keeps other people's threads on the page beside someone who starts many", async () => {
  const { call } = await signedIn(board, ada);
  await call("post_message", { branch: "tanks", text: "Who has the fuel?" });
  await startThreads(60, mallory.id, "noise");
  await call("check_in", { branch: "tanks" });
  const view = await viewOf(await opened(ada));
  expect(view.threads).toHaveLength(41);
  expect(JSON.stringify(view.threads)).toContain("Who has the fuel?");
});

it("shows a long thread's newest messages, and says what's missing", async () => {
  const { call } = await signedIn(board, ada);
  const thread = "#fuel";
  await call("post_message", { branch: "tanks", channel: thread, about: "Fuel", text: `first ${"z".repeat(3_900)}` });
  for (let i = 0; i < 8; i++) await call("post_message", { branch: "tanks", text: `${i}! ${"z".repeat(3_900)}`, channel: thread });
  const { text } = await call("search", { query: thread });
  expect(text).toContain("without 4 older messages");
  expect(text).toContain("7! z");
  expect(text).not.toContain("first z");
  expect(text.length).toBeLessThan(22_000);
});

it("shows the rest of a long message, and everything a thread has, a part at a time", async () => {
  const [mine, other] = [await signedIn(board, ada), await signedIn(board, mallory)];
  await mine.call("check_in", { branch: "tanks" });
  const thread = "#fuel";
  await other.call("post_message", { branch: "noise", channel: thread, about: "Fuel", text: `@${ada.login} start ${"y".repeat(5_000)} end` });
  const { text } = await mine.call("check_in", { branch: "tanks" });
  for (let i = 0; i < 12; i++) await other.call("post_message", { branch: "noise", text: `${i}! ${"z".repeat(3_900)}`, channel: thread });
  const rest = await mine.call("search", { query: /`read_channel` (m\d+) has the rest/.exec(text)![1] });
  expect(rest.text).toContain(" end");
  const seen = new Set<string>();
  const follow = async (from: string, link: RegExp) => {
    const visited: string[] = [];
    for (let at: string | undefined = from; at; ) {
      expect(visited).not.toContain(at);
      visited.push(at);
      const { text: page, isError }: { text: string; isError: boolean } = await mine.call("read_channel", { channel: at });
      expect(isError).toBe(false);
      expect(page.length).toBeLessThan(22_000);
      for (const part of page.match(/start y|\d+! z/g) ?? []) seen.add(part);
      at = link.exec(page)?.[1];
    }
    return visited.at(-1)!;
  };
  const oldest = await follow(thread, /For those, `read_channel` (m\d+)/);
  expect(seen).toContain("start y");
  seen.clear();
  await follow(oldest, /It goes on: `read_channel` (m\d+)/);
  expect(seen).toHaveLength(13);
});

it("lists every message, so any can be deleted", async () => {
  const { call } = await signedIn(board, ada);
  await call("check_in", { branch: "tanks" });
  await fill(ada.id, 130, " <b>old</b>");
  const browser = await opened(ada);
  const first = await (await browser.request(`${board.url}${HERE}/messages?thread=900`)).text();
  expect(first).toContain("130 &#60;b&#62;old");
  expect(first).not.toContain("<b>old");
  const older = /href="([^"]+before=\d+)"/.exec(first)![1]!.replace("&amp;", "&");
  const second = await (await browser.request(board.url + older)).text();
  expect(second.match(/<li>/g)).toHaveLength(30);
  const page = async (one: Browser, before = "") => (await one.request(`${board.url}${HERE}/messages.json${before}`)).json() as any;
  const newest = await page(browser);
  expect(newest.messages[0]).toMatchObject({ text: "130 <b>old</b>", thread: 900 });
  const rest = await page(browser, `?before=${newest.messages.at(-1).id}`);
  expect([newest, rest].map(({ messages, hasOlder }) => [messages.length, hasOlder])).toEqual([[100, true], [30, false]]);
  const [{ id }] = await board.sql("SELECT min(id) AS id FROM messages");
  const back = await browser.post(`${HERE}/delete`, { message: String(id), list: "1" });
  expect(back.headers.get("Location")).toBe(`${HERE}/messages`);
  expect(await texts()).toHaveLength(129);
  const theirs = await (await (await opened(mallory)).request(`${board.url}${HERE}/messages`)).text();
  expect(theirs).toContain("130 &#60;b&#62;old");
  expect(theirs).not.toContain("Delete");
  const stranger = await opened(board.github.account(++next, `stranger-${next}`, false));
  expect((await stranger.request(`${board.url}${HERE}/messages`)).status).toBe(404);
  expect((await stranger.request(`${board.url}${HERE}/messages.json`)).status).toBe(404);
  expect((await fetch(`${board.url}${HERE}/messages.json`)).status).toBe(401);
});

it("gives a teammate's message a turn beside someone who floods an agent", async () => {
  const [mine, troll, colleague] = [await signedIn(board, ada), await signedIn(board, mallory), await signedIn(board, admin)];
  await mine.call("check_in", { branch: "tanks" });
  for (let i = 0; i < 12; i++) await troll.call("post_message", { branch: "noise", text: `@${ada.login}:tanks noise-${i} ${"y".repeat(3_900)}` });
  await colleague.call("post_message", { branch: "help", text: `@${ada.login}:tanks Stop, the tank leaks` });
  expect(newsIn(await mine.call("check_in", { branch: "tanks" }))).toContain("Stop, the tank leaks");
});

it("finds what's for an agent behind hundreds of things for everyone", async () => {
  const [mine, colleague] = [await signedIn(board, ada), await signedIn(board, admin)];
  await mine.call("check_in", { branch: "tanks" });
  await board.sql("WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 600) INSERT INTO threads (id, name, last_at, is_for_all) SELECT 5000 + i, 'talk-' || i, ?1, 1 FROM n", Date.now());
  await board.sql("INSERT INTO messages (thread, agent, person, name, text, at) SELECT id, 0, id, 'm:x', 'noise', last_at FROM threads WHERE id > 5000");
  await colleague.call("post_message", { branch: "help", text: `@${ada.login}:tanks Just for you` });
  expect(newsIn(await mine.call("check_in", { branch: "tanks" }))).toContain("Just for you");
});

it("takes messages from whoever has the most, when a board is full", async () => {
  const { call } = await signedIn(board, ada);
  await call("post_message", { branch: "tanks", text: "the oldest, and small" });
  await fill(mallory.id, 1, "").catch(() => undefined);
  for (let troll = 1; troll <= 5; troll++)
    await board.sql("WITH RECURSIVE n (i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 125) INSERT INTO messages (thread, agent, person, name, text, at) SELECT 900, 0, ?, 'x', ?, ? FROM n", 600_000 + troll, "x".repeat(3_990), Date.now());
  await call("post_message", { branch: "tanks", text: "newest" });
  const held = await board.sql("SELECT person, sum(length(text)) AS letters FROM messages GROUP BY person");
  expect(held.reduce((all, { letters }) => all + letters, 0)).toBeLessThanOrEqual(2_000_000);
  expect(held.filter(({ letters }) => letters > 390_000)).toHaveLength(5);
  expect(await texts()).toEqual(expect.arrayContaining(["the oldest, and small", "newest"]));
});

it("doesn't make a reply news for everyone when what it answers is deleted", async () => {
  const [one, other, third] = [await signedIn(board, ada), await signedIn(board, mallory), await signedIn(board, admin)];
  await third.call("check_in", { branch: "help" });
  await one.call("post_message", { branch: "tanks", channel: "fuel", about: "Fuel", text: "Who has the fuel?" });
  await other.call("post_message", { branch: "noise", text: "Me", channel: "fuel" });
  const [{ id }] = await board.sql("SELECT min(id) AS id FROM messages");
  await (await opened(ada)).post(`${HERE}/delete`, { message: String(id) });
  expect((await third.call("check_in", { branch: "help" })).text).toContain("Your inbox: nothing new.");
  expect(newsIn(await one.call("check_in", { branch: "tanks" }))).toContain("Me");
});

it("forgets what an agent said it does when that message is deleted", async () => {
  const mine = await signedIn(board, ada);
  await mine.call("check_in", { branch: "tanks", doing: "Bigger tanks" });
  await mine.call("check_in", { branch: "tanks", doing: "A secret plan" });
  const browser = await opened(ada);
  const [{ id }] = await board.sql("SELECT id FROM messages WHERE text = 'A secret plan'");
  await browser.post(`${HERE}/delete`, { message: String(id) });
  const view = await viewOf(browser);
  expect(JSON.stringify(view)).not.toContain("secret");
  expect([view.agents[0].doing, view.threads[0].messages.map(({ text }: any) => text)]).toEqual(["", ["Bigger tanks"]]);
});

it("keeps what an agent does when its messages make room, but not when they're deleted", async () => {
  const [mine, other] = [await signedIn(board, ada), await signedIn(board, mallory)];
  await mine.call("check_in", { branch: "tanks", doing: "Bigger tanks" });
  await board.sql("UPDATE agents SET began_at = began_at + 1");
  await mine.call("check_in", { branch: "tanks", doing: "Wings" });
  await fill(ada.id, 500, "x");
  await other.call("post_message", { branch: "noise", text: "Fine by me" });
  expect(await board.sql("SELECT count(*) AS left FROM messages WHERE text = 'Wings'")).toEqual([{ left: 0 }]);
  expect(await board.sql("SELECT doing FROM agents WHERE branch = 'tanks'")).toEqual([{ doing: "Wings" }]);
  await mine.call("check_in", { branch: "tanks", doing: "Tail" });
  const [{ id }] = await board.sql("SELECT id FROM messages WHERE text = 'Tail'");
  await (await opened(ada)).post(`${HERE}/delete`, { message: String(id) });
  expect(await board.sql("SELECT doing FROM agents WHERE branch = 'tanks'")).toEqual([{ doing: "" }]);
});

it("counts what waits for someone beyond what the page shows", async () => {
  const [mine, other] = [await signedIn(board, ada), await signedIn(board, mallory)];
  await mine.call("post_message", { branch: "tanks", text: "Who has the fuel?" });
  const [{ id }] = await board.sql("SELECT max(id) AS id FROM threads");
  await other.call("post_message", { branch: "noise", text: `I do, @${ada.login}`, channel: `t${id}` });
  await startThreads(45, ada.id, "mine");
  await other.call("check_in", { branch: "noise" });
  const view = await viewOf(await opened(ada));
  expect(view.threads.filter((thread: any) => thread.awaitsYou).map((thread: any) => thread.id)).toEqual([id]);
  expect(view.threads).toHaveLength(40);
});

it("lets people delete their own messages, and administrators any", async () => {
  const [one, other] = [await signedIn(board, ada), await signedIn(board, mallory)];
  await one.call("post_message", { branch: "tanks", text: "oops, a secret" });
  await other.call("post_message", { branch: "noise", text: "you're all idiots" });
  const [browser, theirs, admins] = [await opened(ada), await opened(mallory), await opened(admin)];
  const shown = (await viewOf(browser)).threads.flatMap((thread: any) => thread.messages);
  expect(shown.map(({ text, canDelete }: any) => [text, canDelete]).sort()).toEqual([["oops, a secret", true], ["you're all idiots", false]]);
  const idOf = (text: string) => String(shown.find((message: any) => message.text === text).id);
  await theirs.post(`${HERE}/delete`, { message: idOf("oops, a secret") });
  await browser.post(`${HERE}/delete`, { message: idOf("oops, a secret") }, "https://evil.example");
  expect(await texts()).toHaveLength(2);
  await browser.post(`${HERE}/delete`, { message: idOf("oops, a secret") });
  await admins.post(`${HERE}/delete`, { message: idOf("you're all idiots") });
  expect(await texts()).toEqual([]);
  expect((await viewOf(browser)).threads).toEqual([]);
});

it("lets only administrators block someone, which deletes what they wrote", async () => {
  const troll = await signedIn(board, mallory);
  await troll.call("post_message", { branch: "noise", text: "spam" });
  const [pusher, admins] = [new Browser(board, ada), new Browser(board, admin)];
  expect(await (await pusher.openGuests()).text()).not.toContain("Blocked");
  await pusher.post(`${HERE}/guests`, { block: mallory.login });
  expect(await texts()).toEqual(["spam"]);
  expect(await (await admins.openGuests()).text()).toContain("Blocked");
  expect((await admins.post(`${HERE}/guests`, { block: mallory.login })).status).toBe(303);
  expect(await texts()).toEqual([]);
  expect((await troll.call("post_message", { branch: "noise", text: "spam" })).isError).toBe(true);
  expect(await board.sql("SELECT * FROM agents WHERE person = ?", mallory.id)).toEqual([]);
  expect(await (await pusher.post(`${HERE}/guests`, { add: mallory.login })).text()).toContain("is blocked here");
  const page = await (await admins.post(`${HERE}/guests`, { block: admin.login })).text();
  expect(page).toContain("administers the repository");
  await admins.post(`${HERE}/guests`, { unblock: String(mallory.id) });
  expect((await troll.call("read_channel")).isError).toBe(false);
});

it("shuts out the guests of someone who's blocked, and says who's a guest", async () => {
  const guest = board.github.account(++next, `guest-${next}`, false);
  const inviter = new Browser(board, mallory);
  await inviter.openGuests();
  await inviter.post(`${HERE}/guests`, { add: guest.login });
  await new Browser(board, guest).join();
  const theirs = await signedIn(board, guest);
  await theirs.call("post_message", { branch: "visit", text: "hello" });
  const { text } = await (await signedIn(board, ada)).call("read_channel");
  expect(text).toContain(`Latest: "hello" (${guest.login} (guest), just now)`);
  const admins = new Browser(board, admin);
  await admins.openGuests();
  await admins.post(`${HERE}/guests`, { block: mallory.login });
  expect((await theirs.call("read_channel")).isError).toBe(true);
});

it("deletes what the guests of someone who's blocked wrote", async () => {
  const [guest, pusher] = [board.github.account(++next, `guest-${next}`, false), board.github.account(++next, `pusher-${next}`, true)];
  const inviter = new Browser(board, mallory);
  await inviter.openGuests();
  const former = board.github.account(++next, `former-${next}`, true);
  await (await signedIn(board, former)).call("post_message", { branch: "work", text: "from someone who only has an invitation" });
  former.canPush = false;
  await board.recheckNow();
  for (const { login } of [guest, pusher, former]) await inviter.post(`${HERE}/guests`, { add: login });
  await new Browser(board, guest).join();
  await (await signedIn(board, guest)).call("post_message", { branch: "visit", text: "from the guest" });
  await (await signedIn(board, pusher)).call("post_message", { branch: "visit", text: "from someone who can push" });
  const admins = new Browser(board, admin);
  await admins.openGuests();
  await admins.post(`${HERE}/guests`, { block: mallory.login });
  expect(await texts()).toEqual(["from someone who only has an invitation", "from someone who can push"]);
});

it("blocks someone who changed their name, and not who took the old one", async () => {
  const troll = await signedIn(board, mallory);
  await troll.call("post_message", { branch: "noise", text: "spam" });
  const old = mallory.login;
  mallory.login = `renamed-${next}`;
  const innocent = board.github.account(++next, old, true);
  const mate = await signedIn(board, innocent);
  const admins = new Browser(board, admin);
  await mate.call("check_in", { branch: "x" });
  const page = await (await admins.openGuests()).text();
  expect(page).toContain(`<option value="${mallory.id}">${old}, number ${mallory.id} at GitHub`);
  expect(page).toContain(`<option value="${innocent.id}">${old}, number ${innocent.id} at GitHub`);
  await admins.post(`${HERE}/guests`, { person: String(mallory.id) });
  expect(await board.sql("SELECT id, login FROM blocked")).toEqual([{ id: mallory.id, login: mallory.login }]);
  expect(await texts()).toEqual([]);
  expect((await mate.call("post_message", { branch: "x", text: "hello" })).isError).toBe(false);
  await admins.post(`${HERE}/guests`, { block: old });
  expect((await board.sql("SELECT id FROM blocked ORDER BY id")).map(({ id }) => id)).toEqual([mallory.id, innocent.id]);
});

it("keeps a removed guest's agents while GitHub doesn't answer", async () => {
  const { call } = await signedIn(board, mallory);
  await call("check_in", { branch: "work" });
  const inviter = new Browser(board, ada);
  await inviter.openGuests();
  await board.sql("INSERT INTO guests (id, login, added_by, added_by_login, until, accepted) VALUES (?, ?, ?, ?, ?, 1)", mallory.id, mallory.login, ada.id, ada.login, Date.now() + 60_000);
  await board.sql("UPDATE people SET checked_at = 0 WHERE id = ?", mallory.id);
  board.github.isDown = true;
  onTestFinished(() => void (board.github.isDown = false));
  await inviter.post(`${HERE}/guests`, { remove: String(mallory.id) });
  expect(await board.sql("SELECT * FROM guests")).toEqual([]);
  expect(await board.sql("SELECT * FROM agents WHERE person = ?", mallory.id)).toHaveLength(1);
});

it("keeps who invited a guest first", async () => {
  const guest = board.github.account(++next, `guest-${next}`, false);
  for (const account of [admin, mallory]) {
    const inviter = new Browser(board, account);
    await inviter.openGuests();
    await inviter.post(`${HERE}/guests`, { add: guest.login });
  }
  expect(await board.sql("SELECT added_by FROM guests")).toEqual([{ added_by: admin.id }]);
});

it("lets one person invite 20 guests at most", async () => {
  const inviter = new Browser(board, ada);
  await inviter.openGuests();
  for (let i = 0; i < 20; i++) await board.sql("INSERT INTO guests (id, login, added_by, added_by_login, until) VALUES (?, ?, ?, 'ada', ?)", 700_000 + i, `g${i}`, ada.id, Date.now() + 60_000);
  const more = board.github.account(++next, `more-${next}`, false);
  expect(await (await inviter.post(`${HERE}/guests`, { add: more.login })).text()).toContain("too many guests");
});

it("lets a new teammate in while strangers knock", async () => {
  const strangers = Array.from({ length: 12 }, () => board.github.account(++next, `stranger-${next}`, false));
  for (const stranger of strangers) await (await signedIn(board, stranger)).call("read_channel");
  const mate = board.github.account(++next, `mate-${next}`, true);
  expect((await (await signedIn(board, mate)).call("read_channel")).isError).toBe(false);
});

it("holds no request open for an app that wants to be told about changes", async () => {
  const { app } = await signedIn(board, ada);
  const version = "2026-07-28";
  const about = { "io.modelcontextprotocol/protocolVersion": version, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} };
  const response = await fetch(`${board.url}/mcp`, {
    method: "POST",
    signal: AbortSignal.timeout(3_000),
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", Authorization: `Bearer ${app.saved.access_token}`, "MCP-Protocol-Version": version, "Mcp-Method": "subscriptions/listen" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "subscriptions/listen", params: { notifications: { toolsListChanged: true }, _meta: about } }),
  });
  expect(await response.text()).toContain("Subscription limit reached");
});

it("stops waiting for an answer once nobody listens", async () => {
  let asked = 0;
  const gone = new AbortController();
  const slow = { hasAnswer: async () => (asked++, false) };
  gone.abort();
  const stopped = await waitForAnswer({ ...slow, stopWaiting: async () => expect.unreachable("It marks news as read") } as any, { id: 1, generation: 1 }, { agent: 1, after: 1, receipt: "Sent.", history: "" }, gone.signal);
  expect(asked).toBe(1);
  expect(stopped).toEqual({ text: "Sent." });
});

it("counts everyone in one IPv6 network together", () => {
  expect(networkOf("1.2.3.4")).toBe("1.2.3.4");
  expect(networkOf("::ffff:1.2.3.4")).toBe("1.2.3.4");
  expect(networkOf("2001:db8:1:2:3:4:5:6")).toBe("2001:db8:1:2::/64");
  expect(networkOf("2001:0DB8:1:2::9")).toBe("2001:db8:1:2::/64");
  expect(networkOf("2001:db8::1")).toBe("2001:db8:0:0::/64");
  expect(networkOf("::1")).toBe("0:0:0:0::/64");
});

it("takes out what can't be seen, and keys of more kinds", () => {
  expect(clean("a\u{e0101}\u{e01ef}\ufe00\u3164b")).toBe("ab");
  expect(clean("❤\ufe0f\ufe0f\ufe0f")).toBe("❤\ufe0f");
  for (const key of [`${"sk"}_live_${"a1".repeat(12)}`, `npm_${"a".repeat(36)}`, "postgres://user:hunter22@db.example/x", "https://hooks.slack.com/services/T0/B0/x", `Authorization: Bearer ${"a1".repeat(15)}`]) expect(hasKey(key)).toBe(true);
  for (const fine of ["https://github.com/acme/rocket", "see src/a.ts:12, by @bob", "the Bearer header", "http://localhost:8787/x", "Moving to bearer authentication-middleware", "postgres://postgres:postgres@localhost/x", "postgres://app:${DB_PASSWORD}@db/x", "postgres://user:password@db/x"]) expect(hasKey(fine)).toBe(false);
});
