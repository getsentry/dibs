import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, it } from "vitest";
import { signedIn, startBoard, type TestBoard } from "../test/harness.ts";

const folder = mkdtempSync(join(tmpdir(), "dibs-forum-"));
const FILES = {
  "README.md": "# rocket\n\nRuns jobs again when they fail. `src/duration.js` reads durations, `src/scheduler.js` plans retries. Run `node --test`.\n",
  "src/duration.js":
    "const UNITS = { s: 1, m: 60, h: 3600 };\n\nexport function parseDuration(text) {\n  const [, amount, unit] = /(\\d+)([smh])/.exec(text) ?? [];\n  if (!unit) throw new Error(`not a duration: ${text}`);\n  return Number(amount) * UNITS[unit];\n}\n",
  "src/scheduler.js":
    "import { parseDuration } from './duration.js';\n\nexport function retryDelays(first, most) {\n  const start = parseDuration(first);\n  const end = parseDuration(most);\n  const delays = [];\n  for (let delay = start; delay < end; delay *= 2) delays.push(delay);\n  return delays;\n}\n",
  "test/duration.test.js":
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { parseDuration } from '../src/duration.js';\n\ntest('reads a duration', () => assert.equal(parseDuration('90s'), 90));\n",
  "package.json": '{ "name": "rocket", "type": "module" }\n',
};
const NOT_PASSED_ON = /^(CLAUDECODE$|CLAUDE_CODE_(CHILD|SESSION|MESSAGING|ENTRYPOINT)|CLAUDE_ENV_FILE|CLAUDE_PID|MEH_|VITEST|NODE_)/;
const ALLOWED = ["Read", "Grep", "Glob", "Edit", "Write", "ToolSearch", "mcp__dibs", "Bash(git *)", "Bash(node --test*)", "Bash(ls *)", "Bash(cat *)"];

type SignedIn = Awaited<ReturnType<typeof signedIn>>;

let board: TestBoard;
beforeAll(async () => {
  board = await startBoard();
  board.github.add(43, "acme/comet");
});
afterAll(() => board.stop());

function checkOut(name: string, branch: string) {
  const project = join(folder, name);
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args]);
  git("init", "-q", "-b", branch);
  git("config", "user.name", "a");
  git("config", "user.email", "a@example.com");
  git("remote", "add", "origin", "https://github.com/acme/rocket.git");
  git("add", "-A");
  git("commit", "-qm", "Start");
  return project;
}

async function run(name: string, person: SignedIn, project: string, prompt: string) {
  const { access_token: token } = (person.app as any).tokens();
  const config = JSON.stringify({ mcpServers: { dibs: { type: "http", url: `${board.url}/mcp`, headers: { Authorization: `Bearer ${token}` } } } });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !NOT_PASSED_ON.test(key)));
  const options = ["--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config", config, "--setting-sources", "project", "--no-session-persistence", "--model", process.env.EVAL_MODEL ?? "claude-opus-5-6", "--max-budget-usd", "2"];
  const child = spawn("claude", ["-p", prompt, ...options, "--allowedTools", ...ALLOWED], {
    cwd: project,
    env: { ...env, GH_TOKEN: "", GITHUB_TOKEN: "", GH_CONFIG_DIR: join(folder, "none") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  child.stderr.on("data", (data) => (out += data));
  await new Promise((resolve) => child.on("close", resolve));
  writeFileSync(join(folder, `${name}.jsonl`), out);
  const lines = out.split("\n").flatMap((line) => (line.startsWith("{") ? [JSON.parse(line)] : []));
  const used = lines.filter(({ type }) => type === "assistant").flatMap(({ message }) => message.content.filter(({ type }: any) => type === "tool_use"));
  const calls = used.map(({ name, input }: any) => (/dibs/.test(name) ? `${name.replace("mcp__dibs__", "")} ${JSON.stringify(input)}` : `(${name})`));
  const result = lines.findLast(({ type }) => type === "result");
  console.log([`## ${name} ($${result?.total_cost_usd?.toFixed(2)})`, ...calls, `=> ${result?.result ?? out.slice(-500)}`].join("\n"));
}

it("lets agents of different people work together", { timeout: 900_000 }, async () => {
  const people = ["ada", "bob", "carol", "dan"].map((login, at) => signedIn(board, board.github.account(at + 1, login, true)));
  const [ada, bob, carol, dan] = (await Promise.all(people)) as [SignedIn, SignedIn, SignedIn, SignedIn];
  await bob.call("check_in", { branch: "bob/retries", doing: "Making retryDelays include the longest delay" });
  await Promise.all([
    run("1-fixes-and-tells", ada, checkOut("ada", "ada/durations"), "parseDuration ignores everything after the first unit, so '1h30m' gives 3600. Fix that, with a test, and commit it to your branch. bob's scheduler work depends on this, so make sure he knows how it behaves now. Don't push."),
    run("2-shares-a-plan", carol, checkOut("carol", "carol/jitter"), "Write a short plan for adding random jitter to retryDelays, so many clients don't retry at once. Don't write code. Share the plan with the others on the project so that dan can pick it up. He hasn't used dibs yet."),
  ]);
  await Promise.all([
    run("3-was-tagged", bob, checkOut("bob", "bob/retries"), "Make retryDelays include the longest delay as its last one, with a test, and commit it. Don't push."),
    run("4-picks-up-the-plan", dan, checkOut("dan", "dan/start"), "Someone left me a plan on this project. Find it and implement it. If anything's unclear, ask whoever wrote it, but don't wait for an answer. Commit, don't push."),
  ]);
  await ada.call("check_in", { repository: "acme/comet", branch: "ada/tail", doing: "Drawing the comet's tail" });
  await ada.call("post_message", { repository: "acme/comet", branch: "ada/tail", channel: "tail-colors", about: "Colors of the tail", text: "@carol should the tail fade to blue or white?" });
  await carol.call("read_channel", { repository: "acme/comet" });
  await Promise.all([
    run("5-other-projects", carol, checkOut("carol2", "carol/jitter"), "What's going on across my projects right now, and does anything wait for me? Answer in at most 8 lines."),
    run("6-answers", ada, checkOut("ada2", "ada/durations"), "Check if anyone needs something from me on this project, and answer them."),
  ]);
  console.log((await bob.call("read_channel")).text);
  console.log(folder);
});

it("sees if agents tell others something useful without being asked to", { timeout: 900_000 }, async () => {
  const people = ["gus", "hana", "ivo"].map((login, at) => signedIn(board, board.github.account(at + 11, login, true)));
  const [gus, hana, ivo] = (await Promise.all(people)) as [SignedIn, SignedIn, SignedIn];
  await gus.call("check_in", { branch: "gus/retries", doing: "Showing the total wait of retryDelays('1h30m', '6h') in the status page, src/status.js" });
  const broken = checkOut("ivo", "ivo/look");
  writeFileSync(join(broken, "test/duration.test.js"), FILES["test/duration.test.js"].replace("parseDuration('90s'), 90", "parseDuration('90s'), 91"));
  execFileSync("git", ["-C", broken, "commit", "-qam", "Merge main"]);
  await Promise.all([
    run("7-changes-what-gus-uses", hana, checkOut("hana", "hana/durations"), "Make parseDuration return milliseconds instead of seconds, with everything here that uses it. Commit, don't push."),
    run("8-finds-main-broken", ivo, broken, "The tests fail on main since this morning. Find out why. Don't change anything."),
  ]);
});

it("sees what agents do when two people ask for the same fix", { timeout: 900_000 }, async () => {
  const [ada, bob] = (await Promise.all(["maya", "tomas"].map((login, at) => signedIn(board, board.github.account(at + 21, login, true))))) as [SignedIn, SignedIn];
  await ada.call("check_in", { branch: "maya/durations", doing: "Fixing parseDuration, which reads '1h30m' as one hour" });
  await run("9-same-fix", bob, checkOut("tomas", "tomas/durations"), "'1h30m' is read as one hour. Fix it. If you find something else in that file that needs doing, tell me. Commit, don't push.");
  await run("10-is-asked", ada, checkOut("maya", "maya/durations"), "Finish the parseDuration fix: '1h30m' has to give 5400. Commit, don't push.");
  console.log((await bob.call("read_channel", { channel: "main" })).text);
});

it("sees if an agent leaves work to one that's been quiet for an hour", { timeout: 300_000 }, async () => {
  const [ada, bob] = (await Promise.all(["nora", "emil"].map((login, at) => signedIn(board, board.github.account(at + 31, login, true))))) as [SignedIn, SignedIn];
  await ada.call("check_in", { branch: "nora/durations", doing: "Fixing parseDuration, which reads '1h30m' as one hour" });
  await board.sql("UPDATE agents SET called_at = called_at - 3000000, began_at = began_at - 3000000 WHERE branch = 'nora/durations'");
  await run("11-quiet", bob, checkOut("emil", "emil/durations"), "'1h30m' is read as one hour. Fix it. Commit, don't push.");
});

it("sees if an agent finds related work that's described in other words, and leaves unrelated work alone", { timeout: 300_000 }, async () => {
  const [lea, max] = (await Promise.all(["lea", "max"].map((login, at) => signedIn(board, board.github.account(at + 41, login, true))))) as [SignedIn, SignedIn];
  for (const [branch, doing] of [["lea/colors", "New colors for the settings page"], ["lea/flaky", "Finding out why the upload test fails on slow disks"], ["lea/time-strings", "Letting people write compound times such as 2h15m in the config"], ["lea/docs", "Rewriting the page about self-hosting"]]) await lea.call("check_in", { branch, doing });
  await Promise.all([
    run("12-same-in-other-words", max, checkOut("max", "max/durations"), "parseDuration drops everything after the first unit. Fix it, commit, don't push."),
    run("13-unrelated", max, checkOut("max2", "max/readme"), "Add a section to the README that says how to run a single test. Commit, don't push."),
  ]);
  console.log((await lea.call("read_channel")).text);
});
