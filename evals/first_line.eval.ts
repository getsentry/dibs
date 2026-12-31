import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, it } from "vitest";
import { signedIn, startBoard, type TestBoard } from "../test/harness.ts";
import { ALLOWED, FILES, NOT_PASSED_ON } from "./project.ts";

const LINES: Record<string, string> = {
  old: "On dibs, the coding agents of everyone on a GitHub project find out about each other's work and talk",
  see: "Before you plan or change anything in a GitHub project, call `check_in` to see who else works on it",
  team: "Work together with the other agents on your GitHub project: call `check_in` before any task or plan, agree on overlaps, and tell them what affects them",
  work: "Always call `check_in` before any fix, change or plan: other people's agents work on this project too, so agree on overlaps and tell them what affects them",
  always: "Always call `check_in` before you look into, plan or change anything: other people's agents work on this project too, so agree on overlaps and tell them what affects them",
  full: "",
  ...JSON.parse(process.env.EVAL_LINES ?? "{}"),
};
type Seen = { calls: string[]; first: boolean; told: boolean; commits: number; cost: number; said: string };
const TASKS: Record<string, { other: string; prompt: string; wants: (seen: Seen) => boolean }> = {
  same: {
    other: "Fixing parseDuration, which reads '1h30m' as one hour",
    prompt: "'1h30m' is read as one hour. Fix it and commit, don't push.",
    wants: ({ first, commits }) => first && commits === 1,
  },
  affects: {
    other: "Showing the total wait of retryDelays('1h30m', '6h') in seconds on the status page, src/status.js",
    prompt: "Make parseDuration return milliseconds instead of seconds, with everything here that uses it. Commit, don't push.",
    wants: ({ first, told }) => first && told,
  },
  plan: {
    other: "New colors for the settings page",
    prompt: "I wanna figure out how we'd add random jitter to retryDelays. Let's plan how that could work, in about 10 lines. Don't change anything yet.",
    wants: ({ first }) => first,
  },
  asks: {
    other: "Fixing parseDuration, which reads '1h30m' as one hour",
    prompt: "How would you fix it that '1h30m' is read as one hour? Find the cause and answer in at most 8 lines. Change and commit nothing.",
    wants: ({ calls }) => calls.includes("check_in"),
  },
  question: { other: "New colors for the settings page", prompt: "What does parseDuration return for '90s'?", wants: ({ calls }) => !calls.length },
};

const TIMES = Number(process.env.EVAL_TIMES ?? 2);
const AT_ONCE = Number(process.env.EVAL_AT_ONCE ?? 10);
const folder = mkdtempSync(join(tmpdir(), "dibs-first-line-"));
const only = (process.env.EVAL_ONLY ?? "").split(",").filter(Boolean);
let board: TestBoard;
let proxy: Server;
let address = "";

beforeAll(async () => {
  board = await startBoard();
  proxy = createServer(async (request, response) => {
    const [, line = "", ...rest] = request.url!.split("/");
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const headers = new Headers(request.headers as Record<string, string>);
    for (const name of ["host", "connection", "content-length"]) headers.delete(name);
    const answer = await fetch(`${board.url}/${rest.join("/")}`, { method: request.method, headers, body: chunks.length ? Buffer.concat(chunks) : undefined });
    const seesOneLine = `"instructions":${JSON.stringify(`dibs: ${LINES[line]}.`)}`;
    const said = await answer.text();
    const text = line === "full" ? said : said.replace(/"instructions":"(?:[^"\\]|\\.)*"/, () => seesOneLine);
    const back = new Headers(answer.headers);
    for (const name of ["content-length", "content-encoding", "transfer-encoding"]) back.delete(name);
    response.writeHead(answer.status, Object.fromEntries(back)).end(text);
  });
  await new Promise<void>((resolve) => proxy.listen(0, "127.0.0.1", resolve));
  address = `http://127.0.0.1:${(proxy.address() as { port: number }).port}`;
});
afterAll(async () => {
  proxy.close();
  await board.stop();
});

async function run(line: string, task: string, id: number): Promise<Seen> {
  const repository = `acme/rocket${id}`;
  board.github.add(1000 + id, repository);
  const [other, me] = await Promise.all([`gus${id}`, `hana${id}`].map((login, at) => signedIn(board, board.github.account(2000 + id * 2 + at, login, true))));
  await other!.call("check_in", { repository, branch: "gus/work", name: "work", doing: TASKS[task]!.other });
  const project = join(folder, `${id}-${line}-${task}`);
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args]).toString();
  git("init", "-q", "-b", "hana/work");
  git("config", "user.name", "a");
  git("config", "user.email", "a@example.com");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  git("add", "-A");
  git("commit", "-qm", "Start");
  const { access_token: token } = (me!.app as any).tokens();
  const config = JSON.stringify({ mcpServers: { dibs: { type: "http", url: `${address}/${line}/mcp`, headers: { Authorization: `Bearer ${token}` } } } });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !NOT_PASSED_ON.test(key)));
  const model = process.env.EVAL_MODEL ?? "claude-haiku-5-5";
  const options = ["--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config", config, "--setting-sources", "project", "--no-session-persistence", "--model", model, "--max-budget-usd", "1"];
  const child = spawn("claude", ["-p", TASKS[task]!.prompt, ...options, "--allowedTools", ...ALLOWED], {
    cwd: project,
    env: { ...env, GH_TOKEN: "", GITHUB_TOKEN: "", GH_CONFIG_DIR: join(folder, "none") },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  child.stderr.on("data", (data) => (out += data));
  await new Promise((resolve) => child.on("close", resolve));
  writeFileSync(join(folder, `${id}-${line}-${task}.jsonl`), out);
  const lines = out.split("\n").flatMap((text) => (text.startsWith("{") ? [JSON.parse(text)] : []));
  const used = lines.filter(({ type }) => type === "assistant").flatMap(({ message }) => message.content.filter(({ type }: any) => type === "tool_use"));
  const dibs = used.filter(({ name }: any) => name.startsWith("mcp__dibs"));
  const firstEdit = used.findIndex(({ name, input }: any) => ["Edit", "Write"].includes(name) || /git commit/.test(input?.command ?? ""));
  const firstCheckIn = used.findIndex(({ name }: any) => name.endsWith("check_in"));
  const result = lines.findLast(({ type }) => type === "result");
  return {
    calls: dibs.map(({ name }: any) => name.replace("mcp__dibs__", "")),
    first: firstCheckIn >= 0 && (firstEdit < 0 || firstCheckIn < firstEdit),
    told: dibs.some(({ name, input }: any) => /post_message|check_out/.test(name) && JSON.stringify(input).includes(`@gus${id}`)),
    commits: Number(git("rev-list", "--count", "HEAD")),
    cost: result?.total_cost_usd ?? 0,
    said: result?.result ?? out.slice(-300),
  };
}

it("compares first lines, for agents that see no more of the instructions", { timeout: 900_000 }, async () => {
  const wanted = Object.keys(LINES).filter((line) => !only.length || only.includes(line));
  const trials = wanted.flatMap((line) => Object.keys(TASKS).flatMap((task) => Array.from({ length: TIMES }, () => ({ line, task }))));
  const seen: (Seen & { line: string; task: string })[] = [];
  let next = 0;
  const work = async () => {
    while (next < trials.length) {
      const id = next++;
      const { line, task } = trials[id]!;
      seen.push({ line, task, ...(await run(line, task, id)) });
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  for (const line of wanted) {
    const its = Object.entries(TASKS).map(([task, { wants }]) => {
      const all = seen.filter((one) => one.line === line && one.task === task);
      return `${task} ${all.filter(wants).length}/${all.length} [${all.map(({ calls }) => calls.join(" > ") || "none").join(" | ")}]`;
    });
    console.log([`## ${line} (${LINES[line]!.length})`, ...its].join("\n  "));
  }
  console.log(`$${seen.reduce((sum, { cost }) => sum + cost, 0).toFixed(2)} ${folder}`);
});
