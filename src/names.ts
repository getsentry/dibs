import { NINETIES } from "./nineties.ts";

const LONGEST_CHANNEL = 40;
const RESERVED_CHANNEL = /^(?:inbox|all|search|[tm]\d+)$/;

export const MAIN = "main";

export const isOwnThread = (name: string): boolean => /^t\d+$/.test(name);

export type Author = { name: string; login: string; handle: string; topic: string };

export function authorOf(name: string): Author {
  const [who = "", topic = ""] = name.split(":");
  const [login = "", handle = ""] = who.split("/");
  return { name, login, handle, topic: topic.replace(/~\d+$/, "") };
}

export const nameForApps = (name: string): string => {
  const { login, handle, topic } = authorOf(name);
  return handle ? `${login}:${topic}~${handle}` : name;
};

export const addressOf = (name: string): string => name.split(":")[0]!;

function hash(text: string): number {
  let mixed = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) mixed = Math.imul(mixed ^ byte, 0x01000193);
  mixed = Math.imul(mixed ^ (mixed >>> 16), 0x45d9f3b);
  return (mixed ^ (mixed >>> 16)) >>> 0;
}

export function handleFor(key: string, taken: ReadonlySet<string>): string {
  const start = hash(key) % NINETIES.length;
  const free = NINETIES.findIndex((_, at) => !taken.has(NINETIES[(start + at) % NINETIES.length]!));
  return NINETIES[(start + Math.max(free, 0)) % NINETIES.length]!;
}

const idIn = (branch: string) => /(?:^|\/)(?=[0-9a-f]*\d)([0-9a-f]{7,40})(?:-|$)/.exec(branch)?.[1];

export function branchId(branch: string): string | undefined {
  const id = idIn(branch);
  return id && /[a-f]/.test(id) ? id : undefined;
}

function slug(text: string, longest: number): string {
  const words = text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim().split(" ");
  let made = words[0]!.slice(0, longest);
  for (const word of words.slice(1)) {
    if (made.length + 1 + word.length > longest) break;
    made += `-${word}`;
  }
  return made;
}

export const roomForNumber = (channel: string) => channel.slice(0, LONGEST_CHANNEL - 4).replace(/-$/, "");

export function channelName(text: string): string | undefined {
  const name = slug(text.replace(/^\s*#/, ""), LONGEST_CHANNEL);
  return name && !RESERVED_CHANNEL.test(name) ? name : undefined;
}
