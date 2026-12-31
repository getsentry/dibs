const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const TAG = /(?<![\w./@+-])@([A-Za-z0-9](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9])?)(?::([A-Za-z0-9][A-Za-z0-9._/+~-]*))?(?![\w/@-])(?: \(([A-Za-z0-9][A-Za-z0-9 ._/+~-]{0,99})\))?/g;

export type NamedTag = { login: string; topic?: string; maybeTopic?: string };

export const tagsIn = (text: string): NamedTag[] => [...text.replace(CODE, " ").matchAll(TAG)].map(([, login, topic, maybeTopic]) => ({ login: login!, topic, maybeTopic: topic ? undefined : maybeTopic?.trim().replace(/ +/g, "-") }));
