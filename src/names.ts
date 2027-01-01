const LONGEST_CHANNEL = 40;
const RESERVED_CHANNEL = /^(?:inbox|all|search|[tm]\d+)$/;

export const MAIN = "main";

export const isOwnThread = (name: string): boolean => /^t\d+$/.test(name);

export type Author = { name: string; login: string; topic: string };

export function authorOf(name: string): Author {
  const [login = "", topic = ""] = name.split(":");
  return { name, login, topic: topic.replace(/~\d+$/, "") };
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
