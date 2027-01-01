import type { IncomingMessage, ServerResponse } from "node:http";
import type { Env, Settings } from "../env.ts";
import { createServer } from "../server.ts";
import type { PublicFiles } from "./files.ts";
import { asRequest, send, visitorOf } from "./http.ts";

export type KeepAlive = (work: Promise<unknown>) => void;

export interface Listener {
  listen(incoming: IncomingMessage, outgoing: ServerResponse): Promise<void>;
  purgeExpired(until?: number): Promise<void>;
}

export function createListener(settings: Settings, envOf: () => Env, { isBehindProxy, files, keepAlive }: { isBehindProxy: boolean; files?: PublicFiles; keepAlive?: KeepAlive }): Listener {
  const server = createServer(settings.PUBLIC_URL, { readsClientDocuments: false });
  const { protocol } = new URL(settings.PUBLIC_URL);

  async function answer(incoming: IncomingMessage, outgoing: ServerResponse) {
    const file = files?.get(incoming.url?.split("?")[0] ?? "");
    if (file && (incoming.method === "GET" || incoming.method === "HEAD")) {
      outgoing.writeHead(200, { ...file.headers, "Content-Length": file.body.length }).end(incoming.method === "GET" ? file.body : undefined);
      return;
    }
    const gone = new AbortController();
    outgoing.once("close", () => gone.abort());
    const request = await asRequest(incoming, protocol, gone.signal);
    const background: Promise<unknown>[] = [];
    const waitUntil = (work: Promise<unknown>) => {
      const logged = work.catch((error) => console.error("background_failed", error));
      background.push(logged);
      keepAlive?.(logged);
    };
    const context = { props: {}, passThroughOnException() {}, waitUntil };
    const response = request instanceof Response ? request : await server.fetch(request, envOf(), context as unknown as ExecutionContext, visitorOf(incoming, isBehindProxy));
    await send(response, outgoing);
    await Promise.all(background);
  }

  return {
    async listen(incoming, outgoing) {
      try {
        await answer(incoming, outgoing);
      } catch (error) {
        if (outgoing.destroyed) return;
        console.error("request_failed", error);
        if (outgoing.headersSent) outgoing.destroy();
        else outgoing.writeHead(500).end("Something went wrong");
      }
    },
    purgeExpired: (until) => server.purgeExpired(envOf(), until),
  };
}
