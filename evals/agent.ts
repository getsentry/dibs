import { spawn } from "node:child_process";
import { writeFileSync } from "node:fs";
import type { signedIn } from "../test/harness.ts";
import { NOT_PASSED_ON } from "./project.ts";

export type SignedIn = Awaited<ReturnType<typeof signedIn>>;
type Run = { url: string; person: SignedIn; project: string; prompt: string; allowed: string[]; budget?: number; baggage?: string };

export async function startAgent({ url, person, project, prompt, allowed, budget = 1, baggage }: Run, watch: (out: string, stop: () => void) => void = () => {}): Promise<any[]> {
  const { access_token: token } = (person.app as any).tokens();
  const config = JSON.stringify({ mcpServers: { dibs: { type: "http", url: `${url}/mcp`, headers: { Authorization: `Bearer ${token}`, ...(baggage ? { baggage } : {}) } } } });
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !NOT_PASSED_ON.test(key)));
  const model = process.env.EVAL_MODEL ?? "claude-sonnet-5-6";
  const options = ["--output-format", "stream-json", "--verbose", "--strict-mcp-config", "--mcp-config", config, "--setting-sources", "project", "--no-session-persistence", "--model", model, "--max-budget-usd", String(budget)];
  const child = spawn("claude", ["-p", prompt, ...options, "--allowedTools", ...allowed], {
    cwd: project,
    env: { ...env, GH_TOKEN: "", GITHUB_TOKEN: "", GH_CONFIG_DIR: `${project}.none` },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (data) => {
    out += data;
    watch(out, () => child.kill());
  });
  child.stderr.on("data", (data) => (out += data));
  await new Promise((resolve) => child.on("close", resolve));
  writeFileSync(`${project}.jsonl`, out);
  return out.split("\n").flatMap((line) => {
    try {
      return line.startsWith("{") ? [JSON.parse(line)] : [];
    } catch {
      return [];
    }
  });
}
