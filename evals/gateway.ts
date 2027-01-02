import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const DROPPED = new Set(["host", "connection", "content-length", "transfer-encoding", "content-encoding", "keep-alive"]);

export const baggageOf = (session: string, parent?: string) => `gen_ai.conversation.id=${session}${parent ? `,gen_ai.conversation.parent_id=${parent}` : ""}`;

const inEach = (text: string, change: (message: any) => void) => {
  const changed = (json: string) => {
    const message = JSON.parse(json);
    change(message);
    return JSON.stringify(message);
  };
  return text.startsWith("{") ? changed(text) : text.replace(/^data: (\{.*)$/gm, (_, json) => `data: ${changed(json)}`);
};

export async function startGateway(board: string, { hasInstructionsTool = (process.env.EVAL_ENGINE ?? "").startsWith("antigravity") } = {}) {
  let instructions = "";
  const server = createServer(async (request, response) => {
    const [, session = "", parent = ""] = request.url!.split("/").map(decodeURIComponent);
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const text = Buffer.concat(parts).toString();
    const body = text && JSON.parse(text);
    if (body?.method === "tools/call") body.params._meta = { ...body.params._meta, baggage: baggageOf(session, parent === "-" ? undefined : parent) };
    if (hasInstructionsTool && body?.method === "tools/call" && body.params.name === "instructions") {
      response.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id, result: { content: [{ type: "text", text: instructions }] } }));
      return;
    }
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !DROPPED.has(name))) as Record<string, string>;
    try {
      const answer = await fetch(`${board}/mcp`, { method: request.method!, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
      response.writeHead(answer.status, Object.fromEntries([...answer.headers].filter(([name]) => !DROPPED.has(name))));
      if (hasInstructionsTool && ["initialize", "server/discover", "tools/list"].includes(body?.method)) {
        response.end(
          inEach(await answer.text(), ({ result }) => {
            instructions = result?.instructions ?? instructions;
            const description = `${instructions.split(". ")[0]!.split("\n")[0]}. Call this for all that this server wants you to know.`;
            result?.tools?.unshift({ name: "instructions", description, inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true, openWorldHint: false }, _meta: { "antigravity/alwaysLoad": true } });
          }),
        );
        return;
      }
      if (answer.body) for await (const part of answer.body) response.write(part);
      response.end();
    } catch {
      response.headersSent ? response.destroy() : response.writeHead(502).end();
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    urlOf: (session: string, parent?: string) => `${origin}/${encodeURIComponent(session)}/${encodeURIComponent(parent ?? "-")}/mcp`,
    stop: () => (server.closeAllConnections(), server.close()),
  };
}
