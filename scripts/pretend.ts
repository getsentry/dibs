import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { REPOSITORY } from "../test/fake_github.ts";

process.env.DIBS_HOST = "node";
const { signedIn, startBoard } = await import("../test/harness.ts");
const { TRUSTED_ORIGINS = "" } = process.env;
const board = await startBoard(undefined, { TRUSTED_ORIGINS });
const account = board.github.account(1001, "ada", true);
const ada = await signedIn(board, account);
const bob = await signedIn(board, board.github.account(1002, "bob", true));
const actions: Record<string, (asked: URLSearchParams) => Promise<string>> = {
  "/check-in": async (asked) => (await ada.call("check_in", { branch: asked.get("branch") ?? "tanks", doing: asked.get("doing") ?? "Welding the fuel tanks" })).text,
  "/post": async (asked) => (await bob.call("post_message", { branch: "seats", text: asked.get("text") ?? "@ada is the valve yours?" })).text,
};

const control = createServer(async ({ url = "/" }, response) => {
  const { pathname, searchParams } = new URL(url, "http://127.0.0.1");
  const text = await actions[pathname]?.(searchParams);
  response.writeHead(text === undefined ? 404 : 200, { "Content-Type": "text/plain" }).end(`${text ?? Object.keys(actions).join("\n")}\n`);
}).listen(0, "127.0.0.1", () => {
  const { port } = control.address() as AddressInfo;
  console.log(JSON.stringify({ mcp: `${board.url}/mcp`, token: ada.app.saved.access_token, repository: REPOSITORY, control: `http://127.0.0.1:${port}` }));
});
process.once("SIGINT", stop).once("SIGTERM", stop);

async function stop() {
  control.close();
  await board.stop();
  process.exit();
}
