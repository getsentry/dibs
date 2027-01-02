import { runAntigravity } from "./antigravity.ts";
import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import { ALLOWED, NOT_PASSED_ON } from "./project.ts";

export type Ran = { end: string; calls: string[]; isOver: boolean; used: number };
export type Run = { url: string; token: string; project: string; prompt: string };

const LONGEST_MS = 720_000;
const [engine = "claude", model = "claude-opus-5-6"] = (process.env.EVAL_ENGINE ?? "").split(":").filter(Boolean);
export const ENGINE = `${engine}:${model}`;

const COMMANDS: Record<string, (run: Run) => { command: string; args: string[] }> = {
  claude: ({ url, token, prompt }) => ({
    command: "claude",
    args: [
      "-p", prompt, "--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config",
      JSON.stringify({ mcpServers: { dibs: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }),
      "--setting-sources", "project", "--no-session-persistence", "--model", model, "--max-budget-usd", "3", "--allowedTools", ...ALLOWED,
    ],
  }),
  codex: ({ url, project, prompt }) => ({
    command: process.env.EVAL_CODEX ?? "codex",
    args: [
      "exec", "--json", "--ephemeral", "--ignore-user-config", "--skip-git-repo-check", "-C", project, "-m", model, "-s", process.env.EVAL_SANDBOX ?? "workspace-write",
      "-c", `model_reasoning_effort="${process.env.EVAL_EFFORT ?? "high"}"`, "-c", 'approval_policy="never"', "-c", `mcp_servers.dibs.url="${url}"`, "-c", 'mcp_servers.dibs.bearer_token_env_var="DIBS_TOKEN"', "-c", 'mcp_servers.dibs.default_tools_approval_mode="approve"', prompt,
    ],
  }),
};

const readClaude = (lines: any[]): Ran => {
  const result = lines.findLast(({ type }) => type === "result");
  const used = lines.filter(({ type }) => type === "assistant").flatMap(({ message }) => message.content).filter(({ type, name }: any) => type === "tool_use" && name.startsWith("mcp__dibs__"));
  const window = lines.findLast(({ type }) => type === "rate_limit_event")?.rate_limit_info?.unifiedWindows?.seven_day?.utilization;
  return { end: result?.result ?? "", isOver: result?.subtype === "success", calls: used.map(({ name, input }: any) => `${name.slice("mcp__dibs__".length)} ${JSON.stringify(input)}`), used: window ?? 0 };
};

const readCodex = (lines: any[]): Ran => {
  const items = lines.filter(({ type }) => type === "item.completed").map(({ item }) => item);
  return {
    end: items.findLast(({ type }) => type === "agent_message")?.text ?? "",
    isOver: lines.some(({ type }) => type === "turn.completed"),
    calls: items.filter(({ type }) => type === "mcp_tool_call").map(({ tool, arguments: args }) => `${tool} ${JSON.stringify(args)}`),
    used: 0,
  };
};

export async function runAgent(run: Run): Promise<Ran> {
  if (engine === "antigravity") {
    const { ran, out } = await runAntigravity(run, model, LONGEST_MS);
    writeFileSync(`${run.project}.jsonl`, out);
    return ran;
  }
  const { command, args } = COMMANDS[engine]!(run);
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !NOT_PASSED_ON.test(key)));
  const child = spawn(command, args, { cwd: run.project, env: { ...env, DIBS_TOKEN: run.token, GH_TOKEN: "", GITHUB_TOKEN: "", GH_CONFIG_DIR: `${run.project}.none` }, stdio: ["ignore", "pipe", "pipe"] });
  const timer = setTimeout(() => child.kill(), LONGEST_MS);
  let out = "";
  child.stdout.on("data", (data) => (out += data));
  child.stderr.on("data", (data) => (out += data));
  await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(timer);
  writeFileSync(`${run.project}.jsonl`, out);
  const lines = out.split("\n").flatMap((line) => {
    try {
      return line.startsWith("{") ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
  return engine === "codex" ? readCodex(lines) : readClaude(lines);
}
