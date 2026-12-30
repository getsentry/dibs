import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Account } from "../src/account.ts";
import { Board } from "../src/board.ts";
import type { Env } from "../src/env.ts";
import { MemoryDatabase } from "../src/hosts/postgres/memory_database.ts";
import { CLIENT_ID, CLIENT_SECRET, FakeGitHub, PRIVATE_KEY } from "./fake_github.ts";

const MINUTE = 60_000;

beforeEach(() => void vi.useFakeTimers({ now: Date.now(), toFake: ["Date"] }));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const SETTINGS = { GITHUB_CLIENT_ID: CLIENT_ID, GITHUB_CLIENT_SECRET: CLIENT_SECRET, GITHUB_PRIVATE_KEY: PRIVATE_KEY } as Env;

function pretend() {
  const github = new FakeGitHub();
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { body, status } = await github.answer({ url, method: init.method ?? "GET", headers: new Headers(init.headers), text: async () => String(init.body) });
    return new Response(body, { status });
  });
  const database = new MemoryDatabase();
  const storageOf = (id: number) => ({ id, sql: database, transaction: <T>(act: () => T) => database.transaction(act), alarm: async () => 1, setAlarm: async () => {}, clear: async () => {} });
  return { github, storageOf };
}

const lookups = (github: FakeGitHub) => github.requests.filter((request) => request.endsWith("/installation")).length;

it("doesn't use up its lookups while a page is open for an hour", async () => {
  const { github, storageOf } = pretend();
  const account = new Account(storageOf(1), SETTINGS);
  await account.signIn({ id: 1, login: "ada" }, { repositories: [], isComplete: true }, Date.now());
  await account.findRepository("acme/rocket");
  await account.useRepository(42, "acme/rocket");
  for (let i = 0; i < 240; i++) {
    vi.setSystemTime(Date.now() + MINUTE / 4);
    expect(await account.findRepository("acme/rocket")).toEqual({ id: 42, name: "acme/rocket" });
  }
  expect(lookups(github)).toBeLessThan(10);
});

it("asks seldom about projects that aren't on dibs, and at once after the next sign-in", async () => {
  const { github, storageOf } = pretend();
  const account = new Account(storageOf(1), SETTINGS);
  const signIn = () => account.signIn({ id: 1, login: "ada" }, { repositories: [], isComplete: true }, Date.now());
  await signIn();
  for (let i = 0; i < 60; i++) {
    vi.setSystemTime(Date.now() + MINUTE);
    for (const name of ["acme/a", "acme/b", "acme/c"]) expect(await account.findRepository(name)).toBeNull();
  }
  expect(lookups(github)).toBeLessThan(45);
  github.add(50, "acme/a");
  vi.setSystemTime(Date.now() + 1);
  await signIn();
  expect(await account.findRepository("acme/a")).toEqual({ id: 50, name: "acme/a" });
});

it("drops the logo of a project that became private", async () => {
  const { github, storageOf } = pretend();
  const ada = github.account(1, "ada", true);
  github.files = { "favicon.svg": "<svg></svg>" };
  const board = new Board(storageOf(42), SETTINGS);
  expect((await board.logo(ada.id))?.type).toBe("image/svg+xml");
  github.repositories[0]!.isPrivate = true;
  vi.setSystemTime(Date.now() + 2 * MINUTE);
  expect(await board.logo(ada.id)).toBeUndefined();
});
