const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const TAG = /(?<![\w./@+-])@([A-Za-z0-9](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9])?)(?::([A-Za-z0-9][A-Za-z0-9._/+~-]*))?(?![\w/@-])/g;

export type NamedTag = { login: string; topic?: string };

export const tagsIn = (text: string): NamedTag[] => [...text.replace(CODE, " ").matchAll(TAG)].map(([, login, topic]) => ({ login: login!, topic }));

export const citedIn = (text: string): number[] => [...new Set([...text.replace(CODE, " ").matchAll(/(?<![\w#/.-])m(\d{1,12})\b/g)].map(([, id]) => Number(id)))];
