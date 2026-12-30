import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, expect, it } from "vitest";
import { findLogo, readLogo } from "../src/logo.ts";
import { type Account, Browser, startBoard, type TestBoard } from "./harness.ts";

const SVG = '<svg xmlns="http://www.w3.org/2000/svg"><path d="M0 0h9v9z"/></svg>';
const file = (path: string, size = 500) => ({ path, sha: path, size });

let board: TestBoard;
let ada: Account;
let next = 70_000;

beforeAll(async () => {
  board = await startBoard();
});
afterAll(() => board.stop());
beforeEach(() => {
  ada = board.github.account(++next, `ada-${next}`, false);
  board.github.files = {};
});

async function opened(account: Account) {
  const browser = new Browser(board, account);
  await browser.request(browser.approveAtGitHub(await browser.request(`${board.url}/sign-in`)));
  return (path: string) => browser.request(board.url + path);
}

function added(isPrivate = false) {
  const repository = board.github.add(++next, `acme/logo-${next}`, isPrivate);
  ada.pushesOnlyTo = [repository.name];
  return repository;
}

it("shows a public project's own logo, and asks GitHub for it once", async () => {
  board.github.files = { "README.md": "hi", "web/public/favicon.ico": "x", "public/favicon.svg": SVG };
  const { id, name } = added();
  const open = await opened(ada);
  expect(await (await open("/")).text()).toContain(`src="/logo?of=${id}"`);
  const logo = await open(`/logo?of=${id}`);
  expect(logo.headers.get("Content-Type")).toBe("image/svg+xml");
  expect(logo.headers.get("Content-Security-Policy")).toContain("sandbox");
  expect(await logo.text()).toBe(SVG);
  await open(`/logo?of=${id}`);
  expect(board.github.requests.filter((asked) => asked.includes(`/repositories/${id}/git/trees`))).toHaveLength(1);
  expect(await (await open(`/${name}`)).text()).toContain(`src="/logo?of=${id}"`);
});

it("never reads a private project, and shows a letter", async () => {
  board.github.files = { "favicon.svg": SVG };
  const { id } = added(true);
  const logo = await (await opened(ada))(`/logo?of=${id}`);
  expect(await logo.text()).toContain(">L</text>");
  expect(board.github.requests.some((asked) => asked.includes(`/repositories/${id}/git`))).toBe(false);
});

it("shows a letter when there's no logo, and to nobody else what's there", async () => {
  const { id } = added();
  expect(await (await (await opened(ada))(`/logo?of=${id}`)).text()).toContain(">L</text>");
  const eve = board.github.account(++next, `eve-${next}`, false);
  eve.pushesOnlyTo = [];
  expect((await (await opened(eve))(`/logo?of=${id}`)).status).toBe(404);
  expect((await fetch(`${board.url}/logo?of=${id}`)).status).toBe(404);
});

it("takes the first of the usual places, and nothing odd or large", () => {
  const best = (...files: ReturnType<typeof file>[]) => findLogo(files)?.path;
  expect(best(file("web/public/favicon.svg"), file("public/favicon.ico"), file("docs/logo.svg"))).toBe("public/favicon.ico");
  expect(best(file("public/icon.png"), file("public/apple-touch-icon.png"))).toBe("public/apple-touch-icon.png");
  expect(best(file("apps/web/public/favicon.ico"))).toBe("apps/web/public/favicon.ico");
  expect(best(file("node_modules/x/favicon.ico"), file("favicon.svg", 200_000))).toBeUndefined();
});

it("only passes on what is a picture", () => {
  const read = (body: string | number[]) => readLogo(typeof body === "string" ? new TextEncoder().encode(body) : Uint8Array.from(body))?.type;
  const png = (side: number) => [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 73, 72, 68, 82, 0, 0, side >> 8, side & 255, 0, 0, 0, 64, 8];
  expect(read(png(64))).toBe("image/png");
  expect(read(png(9_000))).toBeUndefined();
  expect(read([0, 0, 1, 0, 1])).toBe("image/x-icon");
  expect(read(SVG)).toBe("image/svg+xml");
  expect(read("<html><script>1</script><svg></svg></html>")).toBeUndefined();
  expect(read('<!DOCTYPE svg [<!ENTITY a "aa">]><svg>&a;</svg>')).toBeUndefined();
});

it("looks where meh does", () => {
  const listed = (path: string, name: string) =>
    [...(new RegExp(`const ${name}[^=]*= &?\\[([\\s\\S]*?)\\];`).exec(readFileSync(join(import.meta.dirname, path), "utf8"))?.[1] ?? "").matchAll(/"([^"]*)"/g)].map(([, one]) => one);
  const meh = "../../crates/mehd/src/repository/project_icon.rs";
  expect(listed("../src/logo.ts", "FOLDERS")).toEqual(listed(meh, "BASE_WEB_DIRS"));
  expect(listed("../src/logo.ts", "NAMES")).toEqual(listed(meh, "EXACT_ICON_FILES"));
});
