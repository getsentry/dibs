import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Ran, Run } from "./engines.ts";

type Message = { id?: number; method?: string; params?: any; result?: any; error?: unknown };

const DIBS = /^Run mcp_dibs_/;

export async function runAntigravity(run: Run, model: string, longest: number): Promise<{ ran: Ran; out: string }> {
  const child = spawn(process.env.EVAL_ANTIGRAVITY ?? "antigravity", ["acp", "--dangerously-skip-permissions"], { cwd: run.project, stdio: ["pipe", "pipe", "ignore"] });
  const timer = setTimeout(() => child.kill(), longest);
  const waiting = new Map<number, (message: Message) => void>();
  const log: string[] = [];
  const calls = new Map<string, string>();
  let said = "";
  let next = 0;
  const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  const ask = (method: string, params: object) =>
    new Promise<any>((resolve, reject) => {
      const id = next++;
      waiting.set(id, ({ result, error }) => (error ? reject(new Error(`${method}: ${JSON.stringify(error)}`)) : resolve(result)));
      send({ id, method, params });
    });
  const isOver = new Promise<never>((_, reject) => child.on("close", () => reject(new Error("Antigravity ended early"))));
  isOver.catch(() => {});
  createInterface({ input: child.stdout }).on("line", (line) => {
    log.push(line);
    const message: Message = JSON.parse(line);
    if (message.method === "session/request_permission") return send({ id: message.id, result: { outcome: { outcome: "selected", optionId: message.params.options.find(({ kind }: any) => kind.startsWith("allow"))?.optionId } } });
    if (message.method && message.id !== undefined) return send({ id: message.id, error: { code: -32601, message: "Not supported" } });
    if (message.id !== undefined) return waiting.get(message.id)?.(message);
    const update = message.params?.update;
    if (update?.sessionUpdate === "agent_message_chunk") said += update.content?.text ?? "";
    if (update?.sessionUpdate === "tool_call") said = "";
    if (/^tool_call/.test(update?.sessionUpdate ?? "") && update.rawInput) calls.set(update.toolCallId, `${update.title ?? ""} ${JSON.stringify(update.rawInput)}`);
  });
  const talk = async () => {
    await ask("initialize", { protocolVersion: 1, clientCapabilities: {}, clientInfo: { name: "eval", version: "1" } });
    const { sessionId, configOptions } = await ask("session/new", { cwd: run.project, mcpServers: [{ type: "http", name: "dibs", url: run.url, headers: [{ name: "Authorization", value: `Bearer ${run.token}` }] }] });
    log.push(JSON.stringify({ configOptions }));
    for (const [configId, value] of [["model", model], ["thought_level", process.env.EVAL_EFFORT ?? "high"]]) await ask("session/set_config_option", { sessionId, configId, value });
    return ask("session/prompt", { sessionId, prompt: [{ type: "text", text: run.prompt }] });
  };
  try {
    const { stopReason } = await Promise.race([talk(), isOver]);
    return { ran: { end: said.trim(), calls: [...calls.values()].filter((call) => DIBS.test(call)).map((call) => call.replace(DIBS, "")), isOver: stopReason === "end_turn", used: 0 }, out: log.join("\n") };
  } catch (error) {
    return { ran: { end: said.trim(), calls: [...calls.values()], isOver: false, used: 0 }, out: [...log, String(error)].join("\n") };
  } finally {
    clearTimeout(timer);
    child.kill();
  }
}
