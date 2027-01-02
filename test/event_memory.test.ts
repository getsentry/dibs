import { expect, it, onTestFinished } from "vitest";
import type { Env, Person } from "../src/env.ts";
import { sendEvents } from "../src/events.ts";
import { serveTools } from "../src/tools.ts";

const MINUTE = 60_000;
const VERSION = "2026-07-28";
const EVENTS = "io.modelcontextprotocol/events";

function countTimers() {
  const { setTimeout: start, clearTimeout: stop } = globalThis;
  const waits = new Map<unknown, number>();
  globalThis.setTimeout = ((act: () => void, delay = 0, ...more: []) => {
    const timer = start(() => (waits.delete(timer), act()), delay, ...more);
    waits.set(timer, delay);
    return timer;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((timer: NodeJS.Timeout) => (waits.delete(timer), stop(timer))) as typeof clearTimeout;
  onTestFinished(() => void Object.assign(globalThis, { setTimeout: start, clearTimeout: stop }));
  return () => [...waits.values()].filter((delay) => delay > MINUTE).length;
}

it("keeps nothing in memory for a subscription once it was answered, or its event sent", async () => {
  const longTimers = countTimers();
  const person: Person = { id: 7, generation: 1 };
  const background: Promise<unknown>[] = [];
  const sent: string[] = [];
  const settled: unknown[][] = [];
  let record: any;
  let left = 1;
  const board = {
    subscription: async () => ({ record: undefined, hasAddress: false }),
    keepSubscription: async (_: Person, __: string, kept: unknown) => ((record = kept), false),
    removeSubscription: async () => true,
    leaseEvents: async () => ({ leased: left-- > 0 ? [{ id: record.id, person }] : [], nextAt: null }),
    takeEvents: async () => ({ record, repository: "acme/rocket", messages: [{ id: 3, thread: 1, kind: "question", from: "bob/knuckles", isGuest: false, title: "Softer seats", text: "Is the valve yours?", at: 0 }], until: { message: 4, handover: 0 } }),
    settleEvents: async (...values: unknown[]) => void settled.push(values),
  };
  const env = {
    accountOf: () => ({ findRepository: async () => ({ id: 42, name: "acme/rocket" }), isSignedIn: async () => true }),
    boardOf: () => board,
    isWithinLimit: async () => true,
    sendWebhook: async ({ body }: { body: string }) => (sent.push(body), { status: 200, body }),
  } as unknown as Env;
  const secret = `whsec_${Buffer.alloc(32, 5).toString("base64")}`;
  const _meta = { "io.modelcontextprotocol/protocolVersion": VERSION, "io.modelcontextprotocol/clientInfo": { name: "test", version: "1" }, "io.modelcontextprotocol/clientCapabilities": { extensions: { [EVENTS]: {} } } };
  const request = new Request("https://dibs.example/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", "MCP-Protocol-Version": VERSION, "Mcp-Method": "events/subscribe", "Mcp-Name": "message.received" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "events/subscribe", params: { name: "message.received", arguments: { repository: "acme/rocket" }, delivery: { mode: "webhook", url: "https://hooks.example/", secret }, _meta } }),
  });
  expect(await (await serveTools(request, env, person, (work) => void background.push(work))).text()).toContain("refreshBefore");
  await Promise.all(background);
  expect(longTimers()).toBe(0);
  await sendEvents(env, 42);
  expect(settled).toEqual([[record.id, { message: 4, handover: 0 }, false]]);
  expect(sent.map((body) => JSON.parse(body).type ?? JSON.parse(body).eventId)).toEqual(["verification", "42-m3"]);
  expect(longTimers()).toBe(0);
});
