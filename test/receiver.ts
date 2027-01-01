import { createHmac } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { expect } from "vitest";

type Got = { path: string; text: string; body: any; subscription: string; isSigned: boolean };

export class Receiver {
  checks: string[] = [];
  readonly status = new Map<string, number>();
  isStuck = false;
  readonly isSilent = new Set<string>();
  private all: Got[] = [];

  private constructor(
    private readonly server: Server,
    readonly origin: string,
    private readonly secret: string,
  ) {}

  static async start(secret = `whsec_${Buffer.alloc(32, 5).toString("base64")}`): Promise<Receiver> {
    const server = createServer().listen(0, "127.0.0.1");
    await once(server, "listening");
    const receiver = new Receiver(server, `http://127.0.0.1:${(server.address() as AddressInfo).port}`, secret);
    server.on("request", async (request, response) => {
      const parts: Buffer[] = [];
      for await (const part of request) parts.push(part);
      const { status, body } = receiver.take(request.url!, Buffer.concat(parts).toString(), request.headers as Record<string, string>);
      if (!receiver.isStuck || !request.url!.startsWith("/stuck")) response.writeHead(status).end(body);
    });
    return receiver;
  }

  private take(path: string, text: string, headers: Record<string, string>) {
    const key = Buffer.from(this.secret.slice("whsec_".length), "base64");
    const signature = `v1,${createHmac("sha256", key).update(`${headers["webhook-id"]}.${headers["webhook-timestamp"]}.${text}`).digest("base64")}`;
    const body = JSON.parse(text);
    if (body.type === "verification") {
      this.checks.push(path);
      return { status: 200, body: this.isSilent.has(path) ? "{}" : JSON.stringify({ challenge: body.challenge }) };
    }
    this.all.push({ path, text, body, subscription: headers["x-mcp-subscription-id"]!, isSigned: headers["webhook-signature"]!.split(" ").includes(signature) });
    return { status: this.status.get(path) ?? 200, body: "" };
  }

  got = (path: string) => this.all.filter((one) => one.path === path);

  async events(path: string, count: number): Promise<Got[]> {
    await expect.poll(() => this.got(path).length, { timeout: 4_000 }).toBeGreaterThanOrEqual(count);
    return this.got(path);
  }

  reset() {
    this.checks = [];
    this.all = [];
    this.isStuck = false;
    this.status.clear();
    this.isSilent.clear();
  }

  stop() {
    this.server.closeAllConnections();
    this.server.close();
  }
}
