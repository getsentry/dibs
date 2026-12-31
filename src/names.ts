const LONGEST_NAME = 24;
const LONGEST_CHANNEL = 40;
const NOT_A_NAME = /^(?:main|master|trunk|head|dev|develop|t\d+|m\d+)$/;
const RESERVED_CHANNEL = /^(?:inbox|all|search|[tm]\d+)$/;
const SMALL = new Set("a an the and or of for in on at to by with from into onto as is are be it its this that only one all new so how what when more less no not make makes add adds fix fixes change update build get let use faster better bigger smaller".split(" "));

export const MAIN = "main";

export type Author = { name: string; login: string; topic: string };

export function authorOf(name: string): Author {
  const [login = "", topic = ""] = name.split(":");
  return { name, login, topic };
}

export function shownAs(name: string): string {
  const { login, topic } = authorOf(name);
  return topic ? `${login} (${topic})` : login;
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

const usable = (name: string) => (name && !NOT_A_NAME.test(name) && !idIn(name) ? name : "");

export const isReadable = (name: string) => !name.includes("/") && !idIn(name);

export function topicName(asked: string | undefined, branch: string, doing: string): string {
  const last = branch.split("/").at(-1)!;
  const id = idIn(last);
  const words = doing.split(/\s+/).filter((word) => /^[A-Za-z]/.test(word) && !SMALL.has(word.toLowerCase()) && !/ing$/i.test(word)).slice(0, 2);
  return usable(slug(asked ?? "", LONGEST_NAME)) || usable(slug(id ? last.slice(last.indexOf(id) + id.length) : last, LONGEST_NAME)) || usable(slug(words.join(" "), LONGEST_NAME)) || "agent";
}

export const roomForNumber = (channel: string) => channel.slice(0, LONGEST_CHANNEL - 4).replace(/-$/, "");

export function channelName(text: string): string | undefined {
  const name = slug(text.replace(/^\s*#/, ""), LONGEST_CHANNEL);
  return name && !RESERVED_CHANNEL.test(name) ? name : undefined;
}
