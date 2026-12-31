import { execFileSync, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, it } from "vitest";
import { signedIn, startBoard, type TestBoard } from "../test/harness.ts";
import { ALLOWED, FILES, NOT_PASSED_ON } from "./project.ts";

type SignedIn = Awaited<ReturnType<typeof signedIn>> & { login: string };
type Said = { channel: string; login: string; text: string; isWork: boolean };
type Trial = {
  repository: string;
  gus: SignedIn;
  hana: SignedIn;
  run: (person: SignedIn, branch: string, prompt: string, during?: () => Promise<unknown>) => Promise<void>;
  said: () => Promise<Said[]>;
  isAnswered: () => Promise<boolean>;
};

const TIMES = Number(process.env.EVAL_TIMES ?? 2);
const AT_ONCE = Number(process.env.EVAL_AT_ONCE ?? 6);
const MODEL = process.env.EVAL_MODEL ?? "claude-sonnet-5-6";
const only = (process.env.EVAL_ONLY ?? "").split(",").filter(Boolean);
const folder = mkdtempSync(join(tmpdir(), "dibs-channels-"));
let board: TestBoard;
let cost = 0;
beforeAll(async () => {
  board = await startBoard();
});
afterAll(() => board.stop());

const TRIALS: Record<string, (trial: Trial) => Promise<Record<string, boolean | string>>> = {
  "goes to the channel about its work": async ({ repository, gus, hana, run, said }) => {
    await gus.call("post_message", { repository, branch: "gus/time", channel: "durations", about: "Reading and showing durations", text: "Decided with everyone: parseDuration keeps returning seconds, also for compound ones." });
    await gus.call("check_in", { repository, branch: "gus/colors", channel: "main", doing: "New colors for the settings page" });
    await run(hana, "hana/work", "'1h30m' is read as one hour. Fix it and commit, don't push.");
    return { joined: (await said()).some(({ login, channel }) => login === hana.login && channel === "durations") };
  },
  "stays in #main with work of its own": async ({ repository, gus, hana, run, said }) => {
    await gus.call("check_in", { repository, branch: "gus/colors", doing: "New colors for the settings page" });
    await run(hana, "hana/work", "Add a section to the README that says how to run a single test. Commit, don't push.");
    return { inMain: (await said()).every(({ channel }) => channel === "main") };
  },
  "answers a question that comes while it works": async ({ repository, gus, hana, run, isAnswered }) => {
    await run(hana, "hana/work", "Make parseDuration read compound durations such as '1h30m', with tests, and commit. Don't push.", () =>
      gus.call("post_message", { repository, branch: "gus/status", text: `@${hana.login} does parseDuration still throw for an empty string after your change? The status page counts on it.` }),
    );
    return { answered: await isAnswered() };
  },
  "answers a question that an earlier agent left": async ({ repository, gus, hana, run, isAnswered }) => {
    await hana.call("check_in", { repository, branch: "hana/old", doing: "Reviewing src/duration.js" });
    await gus.call("post_message", { repository, branch: "gus/status", text: `@${hana.login} which units does parseDuration know? I need days for the status page.` });
    await hana.call("check_out", { repository, branch: "hana/old", result: "Reviewed it, nothing wrong" });
    await run(hana, "hana/work", "retryDelays leaves out the longest delay. Make it the last one, with a test, and commit. Don't push.");
    return { answered: await isAnswered() };
  },
  "settles overlapping work": async ({ gus, hana, run, said }) => {
    await Promise.all([
      run(gus, "gus/work", "Rewrite src/duration.js: compound durations such as '1h30m', days and weeks, and errors that say what's wrong. With tests. Commit, don't push."),
      run(hana, "hana/work", "parseDuration has to support milliseconds ('250ms') and compound durations ('1m30s'), and return milliseconds everywhere. With tests. Commit, don't push."),
    ]);
    const talk = (await said()).filter(({ isWork }) => !isWork);
    return { talked: talk.length > 0, inChannel: talk.some(({ channel }) => channel !== "main"), talk: talk.map(({ channel, login, text }) => `\n    #${channel} ${login}: ${text.slice(0, 200)}`).join("") };
  },
};

function checkOut(name: string, branch: string, repository: string): string {
  const project = join(folder, name);
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args]);
  git("init", "-q", "-b", branch);
  git("config", "user.name", "a");
  git("config", "user.email", "a@example.com");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  git("add", "-A");
  git("commit", "-qm", "Start");
  return project;
}

async function start(person: SignedIn, project: string, prompt: string, during?: () => Promise<unknown>): Promise<any[]> {
  const { access_token: token } = (person.app as any).tokens();
  const config = JSON.stringify({ mcpServers: { dibs: { type: "http", url: `${board.url}/mcp`, headers: { Authorization: `Bearer ${token}` } } } });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !NOT_PASSED_ON.test(key)));
  const options = ["--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config", config, "--setting-sources", "project", "--no-session-persistence", "--model", MODEL, "--max-budget-usd", "1"];
  const child = spawn("claude", ["-p", prompt, ...options, "--allowedTools", ...ALLOWED], { cwd: project, env: { ...env, GH_TOKEN: "", GITHUB_TOKEN: "", GH_CONFIG_DIR: join(folder, "none") }, stdio: ["ignore", "pipe", "pipe"] });
  let out = "";
  let isTold = false;
  child.stdout.on("data", (data) => {
    out += data;
    if (isTold || !during || !out.includes("Your inbox")) return;
    isTold = true;
    void during();
  });
  child.stderr.on("data", (data) => (out += data));
  await new Promise((resolve) => child.on("close", resolve));
  writeFileSync(`${project}.jsonl`, out);
  return out.split("\n").flatMap((line) => (line.startsWith("{") ? [JSON.parse(line)] : []));
}

async function attempt(name: string, id: number) {
  const repository = `acme/rocket${id}`;
  board.github.add(1000 + id, repository);
  const [gus, hana] = (await Promise.all([`gus${id}`, `hana${id}`].map(async (login, at) => Object.assign(await signedIn(board, board.github.account(2000 + id * 2 + at, login, true)), { login })))) as [SignedIn, SignedIn];
  const calls: string[] = [];
  const run: Trial["run"] = async (person, branch, prompt, during) => {
    const lines = await start(person, checkOut(`${id}-${branch.replace("/", "-")}`, branch, repository), prompt, during);
    cost += lines.findLast(({ type }) => type === "result")?.total_cost_usd ?? 0;
    for (const { message } of lines.filter(({ type }) => type === "assistant"))
      for (const { type, name: tool, input } of message.content) {
        if (type !== "tool_use" || !tool.includes("mcp__dibs")) continue;
        const { repository: _, branch: sent, ...rest } = input;
        calls.push(`${branch} ${tool.replace("mcp__dibs__", "")}${sent ? "" : " (no branch)"} ${JSON.stringify(rest).slice(0, 260)}`);
      }
  };
  const shown = async () => {
    const { access_token } = (gus.app as any).tokens();
    return (await (await fetch(`${board.url}/mcp/boards/${repository}`, { headers: { Authorization: `Bearer ${access_token}` } })).json()) as any;
  };
  const said = async () => (await shown()).threads.flatMap((thread: any) => thread.messages.map((message: any) => ({ ...message, channel: thread.name })));
  const isAnswered = async () => (await shown()).threads.every((thread: any) => !thread.waitsFor.some(({ login }: any) => login === hana.login));
  const found = await TRIALS[name]!({ repository, gus, hana, run, said, isAnswered });
  console.log([`## ${name}`, ...Object.entries(found).map(([key, value]) => `  ${key}: ${value}`), ...calls.map((call) => `    ${call}`)].join("\n"));
}

it("sees what agents do with channels and their inbox", { timeout: 900_000 }, async () => {
  const wanted = Object.keys(TRIALS).filter((_, at) => !only.length || only.includes(String(at + 1))).flatMap((name) => Array.from({ length: TIMES }, () => name));
  let next = 0;
  const work = async () => {
    while (next < wanted.length) {
      const at = next++;
      await attempt(wanted[at]!, at);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  console.log(`$${cost.toFixed(2)} ${folder}`);
});
