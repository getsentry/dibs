import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Board, type Reply } from "../src/board.ts";
import type { Env } from "../src/env.ts";
import { MemoryDatabase } from "../src/hosts/postgres/memory_database.ts";
import { CLIENT_ID, CLIENT_SECRET, FakeGitHub, PRIVATE_KEY } from "./fake_github.ts";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const HERE_MS = 30 * MINUTE;
const LEFT_MS = 3 * HOUR;
const EXPECTED_MS = 5 * MINUTE;
const LISTENS_MS = 20 * MINUTE;
const GAMES = Number(process.env.ROUTING_GAMES ?? 20);
const FIRST = Number(process.env.ROUTING_SEED ?? 1);
const MOVES = 120;
const LOGINS = ["ada", "bob", "cy"];
const JOBS = ["Make the login faster", "Fix the crash on start", "Write the docs of the sandbox", "Move the cache to disk", "Draw the icons again", "Test the payments", "Plan the release", "Look at the slow search"];

type Agent = { id: number; person: number; login: string; branch: string; session?: string; address: string; calledAt: number; isFinished: boolean; cursor: string; seen: Set<number>; parent?: string; told: Set<number>; toldAt: Map<string, number>; listensUntil: number; expectedUntil: number };
type Tag = { message: number; by: Agent; person: number; named?: Agent; goesTo?: Agent; at: number; isQuestion: boolean; isClosed: boolean; mayBeClosed: boolean; reached: Set<Agent>; holder?: Agent; had: Set<Agent>; left: Set<Agent> };
type Said = { id: number; by: Agent; thread: number; waitsFor: Set<Agent> };

function randomFrom(seed: number) {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  return { chance: (share: number) => next() < share, one: <T>(all: T[]): T => all[Math.floor(next() * all.length)]!, below: (most: number) => Math.floor(next() * most) };
}

const github = new FakeGitHub();
LOGINS.forEach((login, at) => github.account(at + 1, login, true));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: new Date("2027-01-01T08:00:00Z") });
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const { body, status } = await github.answer(new Request(url, init));
    return new Response(body, { status });
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

class Game {
  private readonly random;
  private readonly database = new MemoryDatabase();
  private readonly board;
  private readonly agents: Agent[] = [];
  private readonly tags: Tag[] = [];
  private readonly said: Said[] = [];
  private readonly log: string[] = [];
  private joined = 0;
  readonly seen = { tags: 0, toOne: 0, handedOver: 0, passedUp: 0, answers: 0, events: 0 };

  constructor(readonly seed: number) {
    this.random = randomFrom(seed);
    let alarmAt: number | null = null;
    const { database } = this;
    const storage = { id: 42, sql: database, transaction: <T>(act: () => T) => database.transaction(act), alarm: async () => alarmAt, setAlarm: async (at: number) => void (alarmAt = at), clear: async () => database.clear() };
    this.board = new Board(storage, { GITHUB_CLIENT_ID: CLIENT_ID, GITHUB_CLIENT_SECRET: CLIENT_SECRET, GITHUB_PRIVATE_KEY: PRIVATE_KEY } as Env);
  }

  private fail(what: string): never {
    const message = /\bm(\d+)/.exec(what)?.[1];
    const tags = message ? ["tags", "handovers"].flatMap((table) => this.database.exec(`SELECT * FROM ${table} WHERE message = ?`, Number(message)).toArray()) : [];
    throw new Error(`Game ${this.seed}: ${what}\n${tags.map((tag) => JSON.stringify(tag)).join("\n")}\n${this.log.slice(-400).join("\n")}`);
  }

  private check(isSo: boolean, what: () => string) {
    if (!isSo) this.fail(what());
  }

  private isHere(agent: Agent | undefined): boolean {
    return agent !== undefined && ((!agent.isFinished && Date.now() - agent.calledAt < HERE_MS) || agent.expectedUntil > Date.now());
  }

  private caller({ person, session, parent }: Agent) {
    return { id: person, generation: 1, ...(session ? { session } : {}), ...(parent ? { parent } : {}) };
  }

  private ownerOf({ named, holder }: Tag): Agent | undefined {
    return [named, holder].find((agent) => this.isHere(agent));
  }

  private isListening(agent: Agent): boolean {
    return agent.listensUntil > Date.now();
  }

  private heirOf(tag: Tag, owner: Agent): Agent | undefined {
    const canTake = (agent: Agent) => ![tag.by, tag.named, owner, ...tag.had].includes(agent) && (this.isHere(agent) || this.isListening(agent));
    for (let child: Agent | undefined = owner, met = new Set<Agent>(); child !== undefined && child.parent !== undefined && !met.has(child); ) {
      met.add(child);
      const { parent }: Agent = child;
      const above: Agent | undefined = this.agents.find((agent) => agent.person === owner.person && agent.session === parent);
      if (above && canTake(above)) return above;
      child = above;
    }
    const byLastCall = this.agents.filter((agent) => agent.person === owner.person && agent.branch.startsWith("coordinator/")).sort((a, b) => b.calledAt - a.calledAt);
    return byLastCall.find(canTake);
  }

  private isRead({ message, person, named, holder, had }: Tag): boolean {
    const readers = this.database.exec<{ agent: number }>("SELECT agent FROM delivered WHERE message = ? AND is_partial = 0", message).toArray().map(({ agent }) => agent);
    const mayRead = [named, holder, ...had, ...(named ? [] : this.agents.filter((agent) => agent.person === person))];
    return mayRead.some((agent) => agent && readers.includes(agent.id));
  }

  private isOpen({ message, person, named, isClosed, mayBeClosed }: Tag): boolean {
    const name = named ? `${named.address}:%` : LOGINS[person - 1]!;
    return !isClosed && (!mayBeClosed || this.database.exec("SELECT 1 FROM tags WHERE message = ? AND name LIKE ? AND answered = 0", message, name).toArray().length > 0);
  }

  private handOver(): { tag: Tag; heir: Agent }[] {
    const isLeft = (tag: Tag) => !this.ownerOf(tag) && Date.now() - tag.at < DAY;
    return this.tags.filter(isLeft).flatMap((tag) => {
      const last = tag.holder ?? tag.named;
      const owner = [last, tag.named].find((agent) => agent && this.agents.includes(agent));
      if (!last || !owner || tag.left.has(last)) return [];
      const isRead = this.isRead(tag);
      if (tag.isQuestion ? !this.isOpen(tag) : isRead || tag.isClosed) return [];
      const isItsTurn = !isRead && !tag.had.has(owner) && this.isListening(owner);
      const heir = isItsTurn ? owner : this.heirOf(tag, owner);
      if (!isItsTurn) tag.left.add(last);
      if (!heir) return [];
      tag.had.add(heir);
      if (!this.isHere(heir)) heir.expectedUntil = Date.now() + EXPECTED_MS;
      if (isItsTurn) return [];
      tag.holder = heir;
      this.seen.passedUp++;
      return [{ tag, heir }];
    });
  }

  private arrive(agent: Agent) {
    agent.calledAt = Date.now();
    agent.expectedUntil = agent.expectedUntil > Date.now() ? Date.now() + HERE_MS : 0;
  }

  private async tellHeirs(handed: { tag: Tag; heir: Agent }[], caller: Agent) {
    for (const { tag, heir } of handed.filter((one) => one.heir !== caller && one.tag.holder === one.heir)) {
      const hasRead = this.database.exec("SELECT 1 FROM delivered JOIN agents ON agents.id = delivered.agent WHERE message = ? AND name LIKE ? || ':%' AND is_partial = 0", tag.message, heir.address).toArray().length > 0;
      await this.eventsFor(heir);
      if (tag.isQuestion ? !this.isOpen(tag) : hasRead || tag.isClosed) continue;
      this.check(heir.told.has(tag.message), () => `no event tells ${heir.address} that m${tag.message} is its now`);
    }
  }

  private async act(agent: Agent, what: string, call: () => Promise<Reply>, isLast = false, settle: (reply: Reply) => void = () => {}, startsWork = false): Promise<Reply> {
    this.arrive(agent);
    const handed = this.handOver();
    const owners = new Map(this.tags.map((tag) => [tag, this.ownerOf(tag)]));
    const mayClaim = ({ by }: Tag) => !agent.isFinished || !this.agents.some((other) => other !== agent && other !== by && other.person === agent.person && this.isHere(other));
    const reply = await call();
    this.log.push(`${new Date().toISOString().slice(5, 19)} ${agent.address || agent.branch} ${what}\n      ${reply.text.replaceAll("\n", "\n      ")}`);
    if (!reply.isError) settle(reply);
    const shown = new Set([...reply.text.matchAll(/^ *m(\d+) [^\n]*:\n  \| /gm)].map(([, id]) => Number(id)));
    const inInbox = [...reply.text.matchAll(/^  m(\d+) \S+(?: tagged (?:you|\S+(?:, \S+)* \(gone, so it's yours\)))?, [^\n]*:\n  \| /gm)].map(([, id]) => Number(id));
    const tagged = new Set([...reply.text.matchAll(/^  m(\d+) \S+ tagged (?:you|\S+(?:, \S+)* \(gone, so it's yours\)), [^\n]*:\n  \| /gm)].map(([, id]) => Number(id)));
    const remindedIn = (text: string) => new Set([...text.matchAll(/^  m(\d+) in #[\w-]+, /gm)].map(([, id]) => Number(id)));
    const reminded = remindedIn(reply.text);
    const claimed = new Set([...tagged, ...remindedIn(reply.text.replace(/^Before you stop, .*(?:\n.+)*/, ""))]);
    const hasMore = /There's more: call `check_in` again/.test(reply.text);
    const hasMoreReminders = /^  and \d+ more$/m.test(reply.text);
    for (const id of inInbox) {
      this.check(!agent.seen.has(id), () => `${agent.address} got m${id} twice`);
      agent.seen.add(id);
    }
    for (const id of tagged) {
      const mine = this.tags.filter((tag) => tag.message === id && tag.person === agent.person);
      this.check(mine.length > 0, () => `${agent.address} is told that m${id} tags it, and it doesn't`);
      this.check(
        mine.some((tag) => tag.named === agent || !owners.get(tag) || owners.get(tag) === agent),
        () => `${agent.address} got m${id}, which is ${mine.map((tag) => owners.get(tag)?.address)}'s`,
      );
    }
    for (const id of reminded) {
      const mine = this.tags.filter((tag) => tag.message === id && tag.person === agent.person);
      this.check(mine.some((tag) => owners.get(tag) === agent || tag.named === agent || (!owners.get(tag) && mayClaim(tag))), () => `${agent.address} is reminded of m${id}, which is ${mine.map((tag) => owners.get(tag)?.address)}'s`);
    }
    for (const tag of this.tags.filter(({ person }) => person === agent.person)) {
      const owner = owners.get(tag);
      if (shown.has(tag.message)) tag.reached.add(agent);
      const holdsStill = tag.holder !== agent && this.isHere(tag.holder);
      const takes = tag.named !== agent || agent.isFinished || isLast;
      const isIts = owner === agent || (!owner && mayClaim(tag));
      if ((!owner || (isLast && owner === agent && !holdsStill)) && takes && claimed.has(tag.message)) {
        if (tag.holder && tag.holder !== agent) this.seen.handedOver++;
        tag.holder = agent;
      }
      if (reply.isError || tag.isClosed || tag.by === agent) continue;
      const mustSee = tag.named === agent ? !tag.reached.has(agent) : isIts && !isLast && !tag.reached.size;
      this.check(!mustSee || hasMore, () => `m${tag.message} should have reached ${agent.address}`);
      const isOpen = !isLast && tag.isQuestion && !tag.mayBeClosed && Date.now() - tag.at < DAY;
      this.check(!isOpen || !isIts || shown.has(tag.message) || reminded.has(tag.message) || hasMoreReminders || hasMore, () => `${agent.address} isn't reminded of m${tag.message}`);
    }
    for (const { id, waitsFor } of this.said.filter((one) => one.waitsFor.has(agent))) {
      this.check(reply.isError || hasMore || shown.has(id), () => `${agent.address} should see m${id} in its thread`);
      if (shown.has(id)) waitsFor.delete(agent);
    }
    if (startsWork && !reply.isError) agent.isFinished = false;
    if (!isLast) await this.tellHeirs([...handed, ...this.handOver()], agent);
    return reply;
  }

  private async checkIn(agent: Agent, doing?: string) {
    for (let text = "There's more", times = 0; text.includes("There's more") && times < 9; times++) {
      const reply = await this.act(agent, `checks in${doing ? ` to ${doing}` : ""}`, () => this.board.checkIn(this.caller(agent), agent.branch, doing && !times ? { doing } : {}), false, undefined, doing !== undefined);
      text = reply.text;
      if (reply.isError) return;
      const address = / as @(\S+?),/.exec(text)![1]!;
      this.check(!agent.address || agent.address === address, () => `${agent.address} is now ${address}`);
      this.check(!this.agents.some((other) => other !== agent && other.address === address), () => `two agents are ${address}`);
      agent.address = address;
      agent.id = this.database.exec<{ id: number }>("SELECT id FROM agents WHERE name LIKE ?", `${address}:%`).one().id;
    }
  }

  private async join() {
    const person = 1 + this.random.below(LOGINS.length);
    const mine = this.agents.filter((agent) => agent.person === person);
    const at = this.joined++;
    const sharesBranch = mine.length > 0 && this.random.chance(0.3);
    const shared = sharesBranch ? this.random.one(mine) : undefined;
    const branch = shared?.session ? shared.branch : this.random.chance(0.15) ? `coordinator/all-${at}` : `work/job-${at}`;
    const session = shared?.session || this.random.chance(0.6) ? `session${at}` : undefined;
    const parents = mine.flatMap((one) => one.session ?? []);
    const parent = session && parents.length && this.random.chance(0.5) ? this.random.one(parents) : undefined;
    const agent: Agent = { id: 0, person, login: LOGINS[person - 1]!, branch, session, address: "", calledAt: 0, isFinished: false, cursor: `${this.newest()}-${this.database.exec<{ newest: number }>("SELECT coalesce(max(id), 0) AS newest FROM handovers").one().newest}`, seen: new Set(), told: new Set(), toldAt: new Map(), listensUntil: 0, expectedUntil: 0, ...(parent ? { parent } : {}) };
    this.agents.push(agent);
    await this.checkIn(agent, this.random.chance(0.8) ? this.random.one(JOBS) : undefined);
  }

  private newest(): number {
    return this.database.exec<{ newest: number }>("SELECT coalesce(max(id), 0) AS newest FROM messages").one().newest;
  }

  private async eventsFor(agent: Agent) {
    const handed = this.handOver();
    const most = this.random.chance(0.5) ? 1 : 50;
    const ask = async () => {
      const got = await this.board.received(this.caller(agent), agent.branch, agent.cursor, most);
      if ("refused" in got) this.fail(`${agent.address} gets no events: ${got.refused}`);
      agent.cursor = got.cursor;
      return got;
    };
    const messages = [];
    for (let hasMore = true; hasMore; ) {
      const got = await ask();
      messages.push(...got.messages);
      hasMore = got.hasMore;
    }
    if ((agent.isFinished || Date.now() - agent.calledAt > HERE_MS - 5 * MINUTE) && agent.listensUntil < Date.now() + LISTENS_MS / 2) agent.listensUntil = Date.now() + LISTENS_MS;
    for (const { id, handover } of messages) {
      const event = `m${id}-${handover ?? ""}`;
      const madeAt = handover ? this.database.exec<{ at: number }>("SELECT at FROM handovers WHERE id = ?", handover).one().at : Infinity;
      this.check(!agent.toldAt.has(event) && !(madeAt < (agent.toldAt.get(`m${id}-`) ?? 0)), () => `${agent.address} is told twice about m${id}`);
      agent.toldAt.set(event, Date.now());
      agent.told.add(id);
      this.check(!handover || this.tags.some((tag) => tag.message === id && tag.holder === agent), () => `${agent.address} is told that m${id} is its now, and it isn't`);
    }
    await this.tellHeirs(handed.filter(({ heir }) => heir !== agent), agent);
  }

  private async say(agent: Agent, isLast = false) {
    const others = this.agents.filter((other) => other !== agent);
    const named = this.random.chance(0.35) ? [this.random.one(others)] : [];
    const plain = this.random.chance(0.35) ? [this.random.one(LOGINS)] : [];
    const waiting = this.tags.filter((tag) => tag.person === agent.person && !tag.isClosed && tag.by !== agent && tag.reached.has(agent));
    const cited = this.said.length && this.random.chance(0.4) ? [waiting.length && this.random.chance(0.8) ? this.random.one(waiting).message : this.random.one(this.said).id] : [];
    if (cited.length && this.random.chance(0.3)) cited.push(this.random.one(this.said).id);
    const isQuestion = this.random.chance(0.5);
    const words = [this.random.one(JOBS), ...cited.map((id) => `as in m${id}`), ...named.map(({ address }) => `@${address}`), ...plain.map((login) => `@${login}`), `part ${this.said.length}${isQuestion ? "?" : "."}`].join(" ");
    const threads = [...new Set(this.said.map(({ thread }) => thread))];
    const channel = isLast || !threads.length || this.random.chance(0.6) ? undefined : this.random.chance(0.3) ? "main" : `t${this.random.one(threads)}`;
    const about = !isLast && !channel && this.random.chance(0.1) ? "Something else" : undefined;
    const before = this.newest();
    const closing = this.tags.filter((tag) => tag.person === agent.person && !tag.isClosed && !tag.mayBeClosed && tag.by !== agent && cited.includes(tag.message));
    const isToWriter = ({ by }: Tag) => (!named.length && !plain.length) || named.some((one) => one === by || (one.person === by.person && !this.agents.includes(by))) || plain.includes(by.login);
    const answers = closing.filter((tag) => isToWriter(tag) && (!this.isHere(tag.named) || tag.named === agent));
    const citedWriters = new Set(this.said.filter((one) => cited.includes(one.id)).map(({ by }) => by));
    const settle = ({ text }: Reply) => {
      for (const tag of this.tags.filter((one) => one.person === agent.person && one.by !== agent)) {
        if (answers.includes(tag) || (cited.includes(tag.message) && tag.mayBeClosed && isToWriter(tag) && (!this.isHere(tag.named) || tag.named === agent))) tag.isClosed = true;
        else if (tag.reached.has(agent) && !citedWriters.has(tag.by) && (named.includes(tag.by) || plain.includes(tag.by.login) || /Counts as your answer/.test(text))) tag.mayBeClosed = true;
      }
    };
    const reply = await this.act(agent, `${isLast ? "checks out" : "posts"}${channel ? ` in ${channel}` : ""}: ${words}`, () =>
      isLast ? this.board.checkOut(this.caller(agent), agent.branch, words) : this.board.postMessage(this.caller(agent), agent.branch, words, { channel, about }),
      isLast,
      settle,
    );
    const id = this.newest();
    if (reply.isError) return this.check(id === before, () => `a refused message was sent as m${id}`);
    this.check(id === before + 1, () => `${agent.address} sent ${id - before} messages at once`);
    const { thread } = this.database.exec<{ thread: number }>("SELECT thread FROM messages WHERE id = ?", id).one();
    const writers = (person: number) => [...new Set(this.said.filter((one) => cited.includes(one.id) && one.by.person === person && one.by !== agent && this.agents.includes(one.by)).map(({ by }) => by))];
    const reached = new Map<string, Omit<Tag, "message" | "by" | "at" | "isQuestion" | "isClosed" | "mayBeClosed" | "reached" | "had" | "left">>();
    for (const one of named) reached.set(one.address, { person: one.person, named: one });
    const goesToOne = (login: string) => {
      const person = LOGINS.indexOf(login) + 1;
      const line = reply.text.split("\n").find((text) => text.startsWith(`@${login}: `)) ?? this.fail(`${agent.address} isn't told who gets what's for @${login}`);
      const to = /goes to @(\S+\/[\w-]+)/.exec(line)?.[1];
      const goesTo = to ? (this.agents.find(({ address }) => address === to) ?? this.fail(`nobody is ${to}`)) : undefined;
      const here = this.agents.filter((one) => one.person === person && one !== agent && (this.isHere(one) || (!one.isFinished && this.isListening(one))));
      const isAnswer = / who wrote to you there/.test(line);
      this.check(!goesTo || isAnswer || here.includes(goesTo), () => `@${login} goes to ${to}, who isn't here`);
      this.check(!here.length || !/not here now/.test(line), () => `@${login} is here`);
      if (!reached.has(goesTo && isAnswer ? goesTo.address : login)) reached.set(goesTo && isAnswer ? goesTo.address : login, { person, ...(isAnswer ? { named: goesTo } : { holder: goesTo, goesTo }) });
    };
    for (const login of plain) {
      const person = LOGINS.indexOf(login) + 1;
      const wrote = writers(person);
      for (const one of wrote) reached.set(one.address, { person, named: one });
      if (wrote.length) continue;
      goesToOne(login);
    }
    if (!named.length && !plain.length)
      for (const { by } of this.said.filter((one) => cited.includes(one.id) && one.by !== agent)) {
        if (this.agents.includes(by)) reached.set(by.address, { person: by.person, named: by });
        else goesToOne(by.login);
      }
    if (/Counts as your answer/.test(reply.text) && !answers.length)
      for (const { name } of this.database.exec<{ name: string }>("SELECT name FROM tags WHERE message = ?", id).toArray()) {
        const to = this.agents.find(({ address }) => address === name.split(":")[0]);
        if (to) reached.set(to.address, { person: to.person, named: to });
        else goesToOne(name);
      }
    if (answers.length) this.seen.answers++;
    const followers = this.agents.filter((one) => one !== agent && thread !== 1 && this.said.some(({ by, thread: where }) => by === one && where === thread));
    this.said.push({ id, by: agent, thread, waitsFor: new Set(isLast ? [] : followers) });
    const made = [...reached.values()].map((one): Tag => ({ ...one, message: id, by: agent, at: Date.now(), isQuestion, isClosed: false, mayBeClosed: false, reached: new Set(), had: new Set(), left: new Set() }));
    this.tags.push(...made);
    this.seen.tags += made.length;
    if (isLast) Object.assign(agent, { isFinished: true, listensUntil: 0, expectedUntil: 0 });
    const handed = this.handOver();
    if (isLast) for (const tag of this.tags) if (tag.holder === agent && tag.isQuestion) tag.holder = undefined;
    await this.tellHeirs(handed, agent);
    for (const person of new Set(made.map((tag) => tag.person))) {
      const mine = made.filter((tag) => tag.person === person);
      const theirs = followers.filter((one) => one.person === person);
      const isLeftBehind = theirs.length > 0 && theirs.every((one) => Date.now() - one.calledAt >= LEFT_MS);
      for (const other of this.agents.filter((one) => one.person === person && one !== agent && this.isHere(one)).slice(0, 6)) {
        const isFor = mine.some((tag) => tag.named === other || this.ownerOf(tag) === other);
        await this.eventsFor(other);
        this.check(!isFor || other.told.has(id), () => `no event tells ${other.address} about m${id}`);
        const mayHear = isFor || isLeftBehind || this.said.at(-1)!.waitsFor.has(other) || mine.some((tag) => !this.ownerOf(tag));
        this.check(mayHear || !other.told.has(id), () => `an event tells ${other.address} about m${id}, which isn't for it`);
        if (isFor) this.seen.events++;
      }
    }
  }

  private async clear(agent: Agent) {
    const open = this.tags.filter((tag) => tag.person === agent.person && tag.reached.has(agent) && !tag.isClosed);
    if (!open.length) return;
    const { message } = this.random.one(open);
    for (const tag of this.tags) if (tag.message === message && tag.person === agent.person) tag.isClosed = true;
    await this.act(agent, `clears m${message}`, () => this.board.checkIn(this.caller(agent), agent.branch, { clear: [`m${message}`] }));
  }

  private async forgetOne() {
    const old = this.agents.filter((agent) => Date.now() - agent.calledAt > 3 * HOUR);
    if (!old.length || this.agents.length < 5) return;
    const agent = this.random.one(old);
    this.agents.splice(this.agents.indexOf(agent), 1);
    this.database.exec("DELETE FROM agents WHERE name LIKE ? || ':%'", agent.address);
    await this.board.alarm();
    this.log.push(`${new Date().toISOString().slice(5, 19)} ${agent.address} is deleted`);
  }

  private passTime() {
    const passed = this.random.chance(0.85) ? 10 * SECOND + this.random.below(2 * MINUTE) : this.random.one([10 * MINUTE, 31 * MINUTE, 4 * HOUR, 25 * HOUR]);
    vi.setSystemTime(Date.now() + passed);
  }

  async play() {
    for (let i = 0; i < 4; i++) await this.join();
    for (let i = 0; i < MOVES; i++) {
      this.passTime();
      const agent = this.random.one(this.agents);
      const move = this.random.below(100);
      if (move < 8 && this.agents.length < 16) await this.join();
      else if (move < 45) await this.say(agent);
      else if (move < 52) await this.say(agent, true);
      else if (move < 56) await this.clear(agent);
      else if (move < 62) await this.act(agent, "reads", () => this.board.read(this.caller(agent), this.said.length ? `t${this.random.one(this.said).thread}` : "main", agent.branch));
      else if (move < 64) await this.forgetOne();
      else if (move < 68) await this.act(agent, "searches", () => this.board.search(this.caller(agent), this.random.one(JOBS), agent.branch));
      else await this.checkIn(agent, this.random.chance(0.3) ? this.random.one(JOBS) : undefined);
    }
    for (const agent of [...this.agents, ...this.agents]) {
      vi.setSystemTime(Date.now() + 20 * SECOND);
      await this.checkIn(agent);
    }
    for (const tag of this.tags.filter(({ isClosed }) => !isClosed)) {
      const isLost = tag.named && this.agents.includes(tag.named) ? !tag.reached.has(tag.named) : !tag.reached.size;
      const isAlone = !this.agents.some((agent) => agent.person === tag.person && agent !== tag.by);
      this.check(!isLost || isAlone, () => `m${tag.message} reached nobody`);
      if (!tag.named && tag.reached.size === 1) this.seen.toOne++;
    }
  }
}

it("gets every message to the right agent, once, whatever agents do", async () => {
  const total = { tags: 0, toOne: 0, handedOver: 0, passedUp: 0, answers: 0, events: 0 };
  const failures: string[] = [];
  for (let seed = FIRST; seed < FIRST + GAMES; seed++) {
    const game = new Game(seed);
    await game.play().catch((error: Error) => failures.push(error.message));
    for (const key of Object.keys(total) as (keyof typeof total)[]) total[key] += game.seen[key];
  }
  if (process.env.ROUTING_GAMES) console.log(total, `${failures.length} failed\n`, failures.map((one) => one.split("\n")[0]).join("\n"), `\n\nFirst: ${failures[0] ?? ""}`);
  expect(failures[0] ?? "").toBe("");
  for (const often of Object.values(total)) expect(often).toBeGreaterThan(GAMES);
}, GAMES * 5 * SECOND);
