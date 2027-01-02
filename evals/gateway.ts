import { once } from "node:events";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const DROPPED = new Set(["host", "connection", "content-length", "transfer-encoding", "content-encoding", "keep-alive"]);

export const baggageOf = (session: string, parent?: string) => `gen_ai.conversation.id=${session}${parent ? `,gen_ai.conversation.parent_id=${parent}` : ""}`;

export async function startGateway(board: string) {
  const server = createServer(async (request, response) => {
    const [, session = "", parent = ""] = request.url!.split("/").map(decodeURIComponent);
    const parts: Buffer[] = [];
    for await (const part of request) parts.push(part);
    const text = Buffer.concat(parts).toString();
    const body = text && JSON.parse(text);
    if (body?.method === "tools/call") body.params._meta = { ...body.params._meta, baggage: baggageOf(session, parent === "-" ? undefined : parent) };
    const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !DROPPED.has(name))) as Record<string, string>;
    try {
      const answer = await fetch(`${board}/mcp`, { method: request.method!, headers, ...(body ? { body: JSON.stringify(body) } : {}) });
      response.writeHead(answer.status, Object.fromEntries([...answer.headers].filter(([name]) => !DROPPED.has(name))));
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
