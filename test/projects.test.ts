import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { type Account, Browser, signedIn, startBoard, type TestBoard } from "./harness.ts";

let board: TestBoard;
let ada: Account;
let bob: Account;
let next = 9000;

beforeAll(async () => {
  board = await startBoard();
  board.github.add(43, "acme/comet");
  board.github.add(44, "bob/diary", true);
});
afterAll(() => board.stop());
beforeEach(() => {
  ada = board.github.account(++next, `ada-${next}`, false);
  bob = board.github.account(++next, `bob-${next}`, false);
  ada.pushesOnlyTo = ["acme/rocket", "acme/comet"];
  bob.pushesOnlyTo = ["acme/comet", "bob/diary"];
  board.github.isDown = false;
});

async function opened(account: Account, to = "") {
  const browser = new Browser(board, account);
  const back = await browser.request(browser.approveAtGitHub(await browser.request(`${board.url}/sign-in${to}`)));
  return { browser, back, read: async (path: string) => (await browser.request(board.url + path)).text() };
}

it("keeps projects apart, with one sign-in for all of them", async () => {
  const agent = await signedIn(board, ada);
  const other = await signedIn(board, bob);
  await agent.call("check_in", { repository: "acme/rocket", branch: "main", doing: "Rocket work" });
  await agent.call("post_message", { repository: "acme/rocket", branch: "main", text: "Rocket talk" });
  await agent.call("check_in", { repository: "acme/comet", branch: "main", doing: "Comet work" });
  const comet = (await other.call("read_channel", { repository: "acme/comet" })).text;
  expect(comet).toContain("Comet work");
  expect(comet).not.toContain("Rocket");
  expect((await other.call("read_channel", { repository: "acme/rocket" })).isError).toBe(true);
  expect((await other.call("search", { repository: "acme/rocket", query: "t1" })).text).not.toContain("Rocket talk");
});

it("shows each person their own projects", async () => {
  const agent = await signedIn(board, ada);
  await agent.call("check_in", { repository: "acme/comet", branch: "main" });
  const mine = await (await opened(ada)).read("/projects");
  expect(mine).toContain('href="/acme/rocket"');
  expect(mine).toContain('href="/acme/comet"');
  expect(mine).toContain(ada.login);
  expect(mine).not.toContain("diary");
  const theirs = await (await opened(bob)).read("/projects");
  expect(theirs).toContain('href="/bob/diary"');
  expect(theirs).not.toContain("rocket");
});

it("lists a project added later once it's opened", async () => {
  const { browser, read } = await opened(ada);
  board.github.add(++next, "acme/moon");
  ada.pushesOnlyTo!.push("acme/moon");
  expect(await read("/projects")).not.toContain("moon");
  expect(await read("/acme/moon")).toContain('"repository":"acme/moon"');
  expect(await read("/projects")).toContain("moon");
});

it("refreshes the list without going back to GitHub, while GitHub's token lasts", async () => {
  const mars = board.github.add(++next, `acme/mars-${next}`).name;
  const sun = board.github.add(++next, `acme/sun-${next}`).name;
  ada.pushesOnlyTo = [mars];
  const { browser, read } = await opened(ada);
  const refresh = (cookies = browser.cookies) => {
    const other = new Browser(board, ada);
    other.cookies = new Map(cookies);
    return other.request(`${board.url}/sign-in?to=/${mars}`);
  };
  const isAtGitHub = async (response: Promise<Response>) => (await response).headers.get("Location")!.startsWith("https://github.com/login/oauth/authorize");
  ada.pushesOnlyTo.push(sun);
  expect(await read("/projects")).not.toContain(sun);
  expect((await refresh()).headers.get("Location")).toBe(`/${mars}`);
  expect(await read("/projects")).toContain(sun);

  const again = await opened(ada);
  const token = browser.cookies.get("__Host-dibs-github")!;
  expect(token).not.toMatch(/gh[a-z]_/);
  expect(await isAtGitHub(refresh(new Map([...again.browser.cookies, ["__Host-dibs-github", token]])))).toBe(true);
  expect(await isAtGitHub(refresh(new Map([["__Host-dibs-github", token]])))).toBe(true);
  expect(await isAtGitHub(refresh(new Map([...browser.cookies, ["__Host-dibs-github", "nonsense"]])))).toBe(true);
  expect(await isAtGitHub(refresh())).toBe(false);
  board.github.tokens.clear();
  expect(await isAtGitHub(refresh())).toBe(true);
  expect(await read("/projects")).toContain(ada.login);
  await browser.post("/leave", {});
  expect([...browser.cookies.keys()].filter((name) => name.startsWith("__Host-dibs"))).toEqual([]);
});

it("drops a project from the list once the person can't push to it", async () => {
  const { read } = await opened(ada);
  expect(await read("/projects")).toContain("comet");
  ada.pushesOnlyTo = ["acme/rocket"];
  await board.sqlOf("Board", 43, "UPDATE people SET checked_at = 0");
  expect(await read("/projects")).not.toContain("comet");
});

it("tells nobody else that a private repository exists", async () => {
  const { read } = await opened(ada);
  expect(await read("/bob/diary")).toBe((await read("/bob/nothing")).replaceAll("nothing", "diary"));
  const { call } = await signedIn(board, ada);
  expect(await call("read_channel", { repository: "bob/diary" })).toEqual(await call("read_channel", { repository: "bob/nothing" }));
});

it("works for a private repository, and says what it can't see", async () => {
  const { call } = await signedIn(board, bob);
  const { text, isError } = await call("check_in", { repository: "bob/diary", branch: "main", doing: "Writing" });
  expect(isError).toBe(false);
  expect(await (await opened(bob)).read("/bob/diary")).toContain('"isPrivate":true');
});

it("understands how Git writes a repository, and refuses anything else", async () => {
  const { call } = await signedIn(board, ada);
  for (const repository of ["acme/rocket", "ACME/Rocket", "https://github.com/acme/rocket", "https://github.com/acme/rocket.git", "git@github.com:acme/rocket.git", "ssh://git@github.com/acme/rocket"])
    expect((await call("read_channel", { repository })).isError).toBe(false);
  const before = board.github.requests.length;
  for (const repository of ["rocket", "../user", "acme/..", "acme/rocket/pulls", "acme/rocket?x", "https://gitlab.com/acme/rocket", "acme/%2e%2e"])
    expect((await call("read_channel", { repository })).text).toContain("has to be the owner and name");
  expect(board.github.requests.length).toBe(before);
});

it("goes back to the project that was asked for, and nowhere else", async () => {
  expect((await opened(ada, "?to=/acme/rocket")).back.headers.get("Location")).toBe("/acme/rocket");
  for (const to of ["https://evil.example", "//evil.example", "/acme/rocket/../../x", "/a/b~c", "/a/b;c", "/\\evil.example/x"])
    expect((await opened(ada, `?to=${encodeURIComponent(to)}`)).back.headers.get("Location")).toBe("/");
});

it("lets a guest into one project once they join, and not the inviter's others", async () => {
  const guest = board.github.account(++next, `guest-${next}`, false);
  const { call } = await signedIn(board, guest);
  await (await opened(ada)).browser.post("/acme/comet/guests", { add: guest.login });
  const early = await call("post_message", { repository: "acme/comet", branch: "main", text: "Meant for someone else" });
  expect(early.isError).toBe(true);
  expect(early.text).toContain("didn't accept yet");
  expect(await board.sqlOf("Board", 43, "SELECT * FROM messages WHERE person = ?", guest.id)).toEqual([]);
  expect(await new Browser(board, guest).join("acme/comet")).toContain(`${ada.login} invited you to acme/comet`);
  expect((await call("read_channel", { repository: "acme/comet" })).isError).toBe(false);
  expect((await call("read_channel", { repository: "acme/rocket" })).isError).toBe(true);
});

it("joins nobody who wasn't invited, or from another site", async () => {
  const guest = board.github.account(++next, `guest-${next}`, false);
  await new Browser(board, guest).join("acme/comet");
  expect(await board.sqlOf("Board", 43, "SELECT * FROM guests WHERE id = ?", guest.id)).toEqual([]);
  await (await opened(ada)).browser.post("/acme/comet/guests", { add: guest.login });
  const { browser, read } = await opened(guest);
  expect((await browser.post("/acme/comet/join", {}, "https://evil.example")).status).toBe(403);
  expect(await read("/acme/comet")).toContain("invited you");
});

it("looks up only so many new names for one person", async () => {
  board.useOneServer();
  const { call } = await signedIn(board, ada);
  await call("read_channel", { repository: "acme/rocket" });
  const before = board.github.requests.length;
  await Promise.all(Array.from({ length: 60 }, (_, at) => call("read_channel", { repository: `made/up-${at}` })));
  expect(board.github.requests.length - before).toBeLessThanOrEqual(20);
  expect((await call("read_channel", { repository: "acme/rocket" })).isError).toBe(false);
});

it("answers a stranger alike however often they ask, and checks them once", async () => {
  board.useOneServer();
  const { browser } = await opened(ada);
  const statuses = async (path: string) => new Set((await Promise.all(Array.from({ length: 58 }, () => browser.request(`${board.url}${path}/board.json`)))).map((response) => response.status));
  const before = board.github.requests.filter((request) => request.includes("/collaborators/")).length;
  expect(await statuses("/bob/diary")).toEqual(new Set([404]));
  expect(board.github.requests.filter((request) => request.includes("/collaborators/")).length - before).toBeLessThanOrEqual(1);
  expect(await statuses("/bob/nothing")).toEqual(new Set([404]));
  expect((await (await signedIn(board, bob)).call("read_channel", { repository: "bob/diary" })).isError).toBe(false);
});

it("keeps the list when GitHub refuses or half answers", async () => {
  const { browser, read } = await opened(ada);
  expect(await read("/projects")).toContain("comet");
  const answer = board.github.answer.bind(board.github);
  board.github.answer = async (request: any) =>
    /access_tokens|\/user\/installations\/77/.test(request.url) ? { body: "{}", status: 403 } : answer(request);
  board.github.appTokens.clear();
  try {
    for (const id of [42, 43]) await board.sqlOf("Board", id, "UPDATE people SET checked_at = 0");
    expect(await read("/projects")).toContain("comet");
    expect((await browser.request(`${board.url}/sign-in`)).headers.get("Location")).toBe("/");
    expect(await read("/projects")).toContain("comet");
  } finally {
    board.github.answer = answer;
  }
  expect(await read("/acme/comet")).toContain('"repository":"acme/comet"');
});

it("still signs in when GitHub can't list the projects", async () => {
  const answer = board.github.answer.bind(board.github);
  board.github.answer = async (request: any) => (request.url.includes("/user/installations") ? { body: "{}", status: 503 } : answer(request));
  try {
    const { back, read } = await opened(ada);
    expect(back.status).toBe(303);
    expect(await read("/projects")).toContain("None yet");
    expect(await read("/acme/rocket")).toContain('"repository":"acme/rocket"');
  } finally {
    board.github.answer = answer;
  }
});

it("keeps nothing for a stranger's made-up session", async () => {
  await fetch(`${board.url}/`, { headers: { Cookie: `__Host-dibs=777777.${"a".repeat(72)}` } });
  expect(await board.sqlOf("Account", 777777, "SELECT name FROM sqlite_master WHERE name IN ('account', 'sessions', 'repositories')")).toEqual([]);
});

it("keeps of a person only their name and the projects they can push to", async () => {
  await opened(ada);
  expect(await board.sqlOf("Account", ada.id, "SELECT login FROM account")).toEqual([{ login: ada.login }]);
  expect((await board.sqlOf("Account", ada.id, "SELECT name FROM repositories ORDER BY name")).map(({ name }) => name)).toEqual(["acme/comet", "acme/rocket"]);
});

it("answers a stranger's invitation as if the project weren't here", async () => {
  const { browser } = await opened(ada);
  for (const fields of [{ add: "someone" }, { remove: "1" }]) {
    const real = await browser.post("/bob/diary/guests", fields as any);
    const made = await browser.post("/bob/nothing/guests", fields as any);
    expect([real.status, made.status]).toEqual([404, 404]);
    expect(await real.text()).toBe((await made.text()).replaceAll("nothing", "diary"));
  }
});

it("counts a stranger's lookups alike, whether a project is here or not", async () => {
  const lookups = async (account: Account) => (await board.sqlOf("Account", account.id, "SELECT count FROM limits WHERE kind = 'lookups'"))[0].count;
  const { read } = await opened(ada);
  for (const path of ["/bob/diary", "/bob/nothing"]) await read(path);
  expect(await lookups(ada)).toBe(2);
});

it("looks at all of a person's projects at once, and says where they're asked for", async () => {
  const [bobs, adas] = [await signedIn(board, bob), await signedIn(board, ada)];
  await adas.call("check_in", { repository: "acme/comet", branch: "tanks", doing: "Bigger tanks" });
  await adas.call("post_message", { repository: "acme/comet", branch: "tanks", channel: "pump", about: "Pump", text: `@${bob.login} which pump?` });
  await bobs.call("check_in", { repository: "bob/diary", branch: "main", doing: "Writing" });
  await bobs.call("read_channel", { repository: "acme/comet" });
  const here = (await bobs.call("check_in", { repository: "bob/diary", branch: "main" })).text;
  expect(here).toMatch(/other projects[^]*acme\/comet: [^\n]+ working there, 1 thread waits for your person/);
  expect(here).not.toContain("Bigger tanks");
  const all = (await bobs.call("read_channel", { repository: undefined })).text;
  expect(all).toMatch(/acme\/comet\n[^]*Bigger tanks/);
  expect(all).toMatch(/#pump "Pump" 1 message, waits for you/);
  expect(all).toMatch(/bob\/diary\n[^]*Writing/);
  expect((await bobs.call("search", { repository: undefined, query: "pump" })).text).toContain("which pump?");
  expect((await adas.call("read_channel", { repository: undefined })).text).not.toContain("diary");
});

it("gives an agent without a branch its inbox from each project it checked in to, and adds it to no other", async () => {
  const cy = board.github.account(++next, `cy-${next}`, true);
  const [adas, cys] = [await signedIn(board, ada), await signedIn(board, cy)];
  for (const repository of ["acme/comet", "acme/rocket"]) {
    await adas.call("check_in", { repository, branch: "space/launch" });
    await cys.call("post_message", { repository, branch: "tanks", text: `@${ada.login} is the launch of ${repository} today?` });
  }
  const look = async (args: Record<string, unknown> = {}) => (await adas.call("read_channel", { repository: undefined, branch: "space/launch", ...args })).text;
  const first = await look();
  for (const repository of ["acme/comet", "acme/rocket"]) expect(first).toMatch(new RegExp(`${repository}\\nYour inbox:[^]*is the launch of ${repository} today`));
  expect(await look()).not.toContain("Your inbox:");
  expect((await adas.call("search", { repository: undefined, branch: "space/launch", query: "zeppelin" })).text).toMatch(/^Nothing about "zeppelin" in your projects/);
  await look({ branch: "space/other" });
  for (const id of [42, 43]) expect(await board.sqlOf("Board", id, "SELECT branch FROM agents WHERE branch = 'space/other'")).toEqual([]);
});

it("says which projects it couldn't check, instead of that there's nothing", async () => {
  const { call } = await signedIn(board, ada);
  await call("check_in", { repository: "acme/rocket", branch: "tanks", doing: "Bigger tanks" });
  await board.recheckNow();
  board.github.isDown = true;
  const all = await call("search", { repository: undefined, query: "tanks" });
  board.github.isDown = false;
  expect(all.text).toMatch(/Couldn't check [^.]*acme\/rocket/);
  expect((await call("search", { repository: undefined, query: "tanks" })).text).toContain("Bigger tanks");
});

const homeOf = async (browser: Browser) => (await (await browser.request(`${board.url}/board.json`)).json()) as any;

it("shows a person all their projects at once, with what waits for them, and nobody else's", async () => {
  const [adas, bobs] = [await signedIn(board, ada), await signedIn(board, bob)];
  await adas.call("check_in", { repository: "acme/comet", branch: "tanks", doing: "Home tanks" });
  await adas.call("post_message", { repository: "acme/comet", branch: "tanks", channel: "fuel", about: "Home fuel", text: "Which fuel?" });
  await bobs.call("post_message", { repository: "acme/comet", branch: "engine", channel: "fuel", text: `${"x".repeat(700)}` });
  await bobs.call("post_message", { repository: "acme/comet", branch: "engine", text: `@${ada.login} which pump?` });
  await adas.call("check_in", { repository: "acme/rocket", branch: "wings", doing: "Home wings" });
  await bobs.call("check_in", { repository: "bob/diary", branch: "main", doing: "Home diary" });
  const [mine, theirs] = [await opened(ada), await opened(bob)];
  const home = await homeOf(mine.browser);
  expect(home.channels).toEqual([{ repository: "acme/comet", inbox: 2 }, { repository: "acme/rocket", inbox: 0 }]);
  const own = home.threads.filter(({ title }: any) => /Home|which pump/.test(title));
  expect(own.map(({ repository, title, inbox }: any) => [repository, title, inbox]).sort()).toEqual([
    ["acme/comet", `@${ada.login} which pump?`, 1],
    ["acme/comet", "Home fuel", 1],
    ["acme/comet", "Home tanks", 0],
    ["acme/rocket", "Home wings", 0],
  ]);
  expect(own.find(({ name }: any) => name === "fuel").messages.map(({ text, isUnread }: any) => [text.length, isUnread])).toEqual([[11, false], [600, true]]);
  expect(JSON.stringify(home)).not.toContain("diary");
  expect(JSON.stringify(await homeOf(theirs.browser))).not.toMatch(/acme\/rocket|Home wings/);
  expect(await mine.read("/")).toContain("Home wings");
  expect(await mine.read("/acme/comet")).toContain('"channels":[{"repository":"acme/comet","inbox":0},{"repository":"acme/rocket","inbox":0}]');
  await adas.call("check_in", { repository: "acme/comet", branch: "tanks" });
  expect((await homeOf(mine.browser)).channels[0].inbox).toBe(1);
  ada.pushesOnlyTo = ["acme/rocket"];
  await board.sqlOf("Board", 43, "UPDATE people SET checked_at = 0");
  expect(JSON.stringify(await homeOf(mine.browser))).not.toContain("comet");
});

it("counts what waits in a project beyond what the page of all shows", async () => {
  const [adas, bobs] = [await signedIn(board, ada), await signedIn(board, bob)];
  await bobs.call("post_message", { repository: "acme/comet", branch: "engine", channel: "old", about: "Old", text: `@${ada.login} an old question?` });
  const [{ id }] = await board.sqlOf("Board", 43, "SELECT max(thread) AS id FROM messages");
  for (let at = 0; at < 25; at++) await board.sqlOf("Board", 43, "INSERT INTO messages (thread, agent, person, name, text, at) VALUES (?, 0, 1, 'x:y', 'More', ?)", id, Date.now());
  for (let at = 0; at < 25; at++) {
    await board.sqlOf("Board", 43, "INSERT INTO threads (id, name, last_at, is_for_all) VALUES (?1, 'talk-' || ?1, ?2, 1)", 5_000 + at, Date.now());
    await board.sqlOf("Board", 43, "INSERT INTO messages (thread, agent, person, name, text, at) VALUES (?, 0, 77, 'm:x', 'Hi', ?)", 5_000 + at, Date.now());
  }
  await adas.call("check_in", { repository: "acme/comet", branch: "tanks" });
  const home = await homeOf((await opened(ada)).browser);
  expect(home.left).toBeGreaterThanOrEqual(5);
  const asked = home.threads.find((thread: any) => thread.repository === "acme/comet" && thread.id === id);
  expect(asked.messages[0].text).toContain("an old question");
  expect((await adas.call("read_channel", { repository: undefined })).text).toMatch(/acme\/rocket\n/);
});

it("says which project it couldn't load, and shows the others", async () => {
  const { browser } = await opened(ada);
  await homeOf(browser);
  await board.sqlOf("Board", 43, "UPDATE people SET checked_at = 0");
  board.github.isDown = true;
  const home = await homeOf(browser);
  board.github.isDown = false;
  expect(home).toMatchObject({ missing: ["acme/comet"], channels: [{ repository: "acme/comet" }, { repository: "acme/rocket" }] });
});

it("keeps the page of all projects for who's signed in, and sends someone without any to where they add one", async () => {
  expect((await fetch(`${board.url}/board.json`)).status).toBe(401);
  expect(await (await fetch(`${board.url}/connect`)).text()).toContain(`${board.url}/mcp`);
  const nobody = board.github.account(++next, `nobody-${next}`, false);
  nobody.pushesOnlyTo = [];
  const { browser } = await opened(nobody);
  const answer = await browser.request(`${board.url}/`);
  expect([answer.status, answer.headers.get("Location")]).toEqual([303, "/projects"]);
});
