import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { it } from "vitest";
import { signedIn, startBoard, type TestBoard } from "../test/harness.ts";
import { type SignedIn, startAgent } from "./agent.ts";

type Said = { login: string; branch: string; minutesAgo: number; channel?: string; about?: string; touches?: string[]; doing?: string; text?: string; result?: string };
type Replay = { repository: string; checkout: string; commit: string; latest?: string[]; login: string; branch: string; prompt: string; board: Said[] };

const FOLDER = process.env.REPLAYS ?? join(import.meta.dirname, "../.live-check/replays");
const ID = 5_000;
const TIMES = Number(process.env.EVAL_TIMES ?? 2);
const LOOKING = ["Read", "Grep", "Glob", "ToolSearch", "mcp__dibs", "Bash(git log *)", "Bash(git show *)", "Bash(git diff *)", "Bash(git status*)", "Bash(ls *)", "Bash(cat *)", "Bash(rg *)", "Bash(grep *)"];
const folder = mkdtempSync(join(tmpdir(), "dibs-replay-"));

const usesOf = (lines: any[]) => lines.filter(({ type }) => type === "assistant").flatMap(({ message }) => message.content.filter(({ type }: any) => type === "tool_use"));
const changesSomething = ({ name, input }: any) => ["Edit", "Write", "NotebookEdit"].includes(name) || (name === "Bash" && /\bgit (?:commit|push)\b/.test(input.command));

function linesOf(out: string): any[] {
  return out
    .slice(0, out.lastIndexOf("\n") + 1)
    .split("\n")
    .flatMap((line) => (line.startsWith('{"type":"assistant"') ? [JSON.parse(line)] : []));
}

async function fill(board: TestBoard, people: Map<string, SignedIn>, repository: string, said: Said[]) {
  for (const { login, branch, channel, about, touches, doing, text, result, minutesAgo } of [...said].sort((a, b) => b.minutesAgo - a.minutesAgo)) {
    const person = people.get(login)!;
    if (doing) await person.call("check_in", { repository, branch, doing, touches, channel });
    if (text) await person.call("post_message", { repository, branch, text, channel, about });
    if (result) await person.call("check_out", { repository, branch, result });
    const at = Date.now() - minutesAgo * 60_000;
    await board.sqlOf("Board", ID, "UPDATE messages SET at = ? WHERE id = (SELECT max(id) FROM messages)", at);
    await board.sqlOf("Board", ID, "UPDATE agents SET called_at = ?1, began_at = min(began_at, ?1) WHERE id = (SELECT id FROM agents ORDER BY called_at DESC, id DESC LIMIT 1)", at);
  }
}

async function replay(name: string, time: number) {
  const { repository, checkout, commit, latest = [], login, branch, prompt, board: said }: Replay = JSON.parse(readFileSync(join(FOLDER, name), "utf8"));
  const project = join(folder, `${name.replace(/\.json$/, "")}-${time}`);
  const git = (...args: string[]) => execFileSync("git", args, { stdio: "ignore" });
  git("clone", "-q", "--shared", "--no-checkout", checkout, project);
  git("-C", project, "checkout", "-q", "-B", branch, commit);
  if (latest.length) git("-C", project, "restore", "--source", execFileSync("git", ["-C", checkout, "rev-parse", "origin/main"], { encoding: "utf8" }).trim(), "--", ...latest);
  git("-C", project, "remote", "set-url", "origin", `https://github.com/${repository}.git`);
  const board = await startBoard();
  board.github.add(ID, repository);
  const people = new Map<string, SignedIn>();
  for (const one of new Set([...said.map((message) => message.login), login])) people.set(one, await signedIn(board, board.github.account(9_000 + people.size, one, true)));
  await fill(board, people, repository, said);
  const lines = await startAgent({ url: board.url, person: people.get(login)!, project, prompt, allowed: LOOKING, budget: 2 }, (out, stop) => usesOf(linesOf(out)).some(changesSomething) && stop());
  await board.stop();
  const uses = usesOf(lines);
  const calls = uses.flatMap(({ name: tool, input: { repository: _, branch: __, ...rest } }: any, at: number) => (tool.includes("mcp__dibs") ? [`  after ${at} other calls: ${tool.replace("mcp__dibs__", "")} ${JSON.stringify(rest).slice(0, 500)}`] : []));
  const result = lines.findLast(({ type }) => type === "result");
  const end = uses.some(changesSomething) ? "BEGAN TO CHANGE SOMETHING" : `stopped by itself, $${result?.total_cost_usd?.toFixed(2)}:\n    ${(result?.result ?? result?.subtype ?? "").replaceAll("\n", "\n    ").slice(0, 1_500)}`;
  console.log(`## ${name}\n${calls.join("\n") || "  never called dibs"}\n  ${end}\n  ${project}.jsonl`);
}

const names = existsSync(FOLDER) ? readdirSync(FOLDER).filter((name) => name.endsWith(".json")) : [];

it.skipIf(!names.length)("shows what an agent does at a moment that really happened", { timeout: 900_000 }, async () => {
  const wanted = names.flatMap((name) => Array.from({ length: TIMES }, () => name));
  await Promise.all(wanted.map((name, at) => replay(name, at)));
});
