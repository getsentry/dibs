import { NINETIES } from "./nineties.ts";

const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const TAG = /(?<![\w./@+-])@([A-Za-z0-9](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9])?)(?:\/([A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?))?(?::([A-Za-z0-9][A-Za-z0-9._/+~-]*))?(?![\w/@-])/g;
const HANDLES = new Set(NINETIES);

export type NamedTag = { login: string; handle?: string; topic?: string };

export const isHandle = (text: string): boolean => HANDLES.has(text);

export const tagsIn = (text: string): NamedTag[] =>
  [...text.replace(CODE, " ").matchAll(TAG)].map(([, login, handle, topic]) => ({ login: login!, handle: handle?.toLowerCase(), topic }));

export const citedIn = (text: string): number[] => [...new Set([...text.replace(CODE, " ").matchAll(/(?<![\w#/.-])m(?!\d (?:[Mm]acs?|[Mm]ac[Bb]ooks?|chips?)\b)(\d{1,12})\b/g)].map(([, id]) => Number(id)))];
