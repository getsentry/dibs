const CODE = /```[\s\S]*?(?:```|$)|`[^`\n]*`/g;
const TAG = /(?<![\w./@+-])@([A-Za-z0-9](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9])?)(?::([A-Za-z0-9][A-Za-z0-9._/+~-]*))?(?![\w/@-])/g;

export type NamedTag = { login: string; branch?: string };

export const tagsIn = (text: string): NamedTag[] => [...text.replace(CODE, " ").matchAll(TAG)].map(([, login, branch]) => ({ login: login!, branch }));
