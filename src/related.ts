const COMMON = new Set(
  `a about again all also an and another any are as at be because been before but by can could did do does each for from had has have how i if in into is it its main me more my new no not now of off on only or our out over own so some
   same still than that the their them then there these they this those to too until up us very was way we were what when where which while who why will with without would you your`.split(/\s+/),
);
const EXACT = /#\d+|\b(?=[0-9a-f]*\d)[0-9a-f]{7,40}\b|(?:[\w.-]+\/)+[\w.-]*\w|\b[\w-]+\.[a-z]{1,5}\b|\b[A-Za-z]*[a-z][A-Z]\w*|\b\w+_\w+|\b\d{2,6}\b/g;
const LONGEST_COMPARED = 10_000;
const PATH = /(?:[\w.-]+\/)+([\w.-]*\w)/g;
const EXTENSION = /\b([\w-]+)\.[a-z]{1,5}\b/g;
const SHORT_HASH = 7;
const LONGEST_TERM = 200;
const EXACT_WEIGHT = 2;
const ALSO_WEIGHT = 0.75;
const SATURATION = 1.2;
const LENGTH_PENALTY = 0.5;
const BACKGROUND = 100;
const LEAST = 8;
const PART_WEIGHT = 0.5;
const SHORTEST_PART = 4;
const SHARE = 0.3;
export const ENOUGH = 14;
export const SURE = 18;

export type Described = { text: string; also?: string };
export type Match<Of> = { item: Of; score: number; shared: string[] };

type Term = { word: string; weight: number };

function stem(word: string): string {
  const short = word
    .replace(/ies$/, "y")
    .replace(/(?<=[^s])s$/, "")
    .replace(/(?<=\w{3})(?:ing|ed|er)$/, "")
    .replace(/([^aeiouls])\1$/, "$1")
    .replace(/(?<=\w{3})e$/, "");
  return short.length < 3 ? word : short;
}

function exactly(found: string): string[] {
  const term = found.toLowerCase();
  if (/^\d{2,6}$/.test(term)) return [`#${term}`];
  if (/^[0-9a-f]{7,40}$/.test(term)) return [term.slice(0, SHORT_HASH)];
  return term.includes("/") ? [term, term.slice(term.lastIndexOf("/") + 1)] : [term];
}

function termsOf({ text, also = "" }: Described): Map<string, Term> {
  const terms = new Map<string, Term>();
  const add = (key: string, word: string, weight: number, isRepeated: boolean) => {
    const known = terms.get(key);
    if (!known) terms.set(key, { word, weight });
    else if (isRepeated) known.weight += weight;
  };
  const read = (part: string, weight: number) => {
    const words = part.slice(0, LONGEST_COMPARED).split(/\s+/).filter((word) => word.length <= LONGEST_TERM).join(" ");
    for (const [exact] of words.matchAll(EXACT)) if (!/^(?:and|or)\//i.test(exact)) for (const term of exactly(exact)) add(`=${term}`, exact, weight, false);
    for (const [word] of words.replace(PATH, "$1").replace(EXTENSION, "$1").replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().matchAll(/[a-z][a-z0-9]+/g)) if (!COMMON.has(word)) add(stem(word), word, weight, weight === 1);
  };
  read(text, 1);
  read(also, ALSO_WEIGHT);
  return terms;
}

const withoutParts = (words: string[]): string[] => words.filter((word) => !words.some((other) => other.length > word.length && /[^a-z]/i.test(other) && other.toLowerCase().split(/[^a-z0-9]+/).includes(word.toLowerCase())));

function partOf(key: string, terms: Map<string, Term>): Term | undefined {
  if (key.length < SHORTEST_PART || key.startsWith("=")) return undefined;
  for (const [longer, { word, weight }] of terms) if (longer.includes(key)) return { word, weight: Math.min(1, weight) * PART_WEIGHT };
  return undefined;
}

export function relatedTo<Of>(wanted: Described, items: Of[], describe: (item: Of) => Described, enough = ENOUGH, { hasParts = false } = {}): Match<Of>[] {
  const findIn = (terms: Map<string, Term>, key: string) => terms.get(key) ?? (hasParts ? partOf(key, terms) : undefined);
  const asked = [...termsOf(wanted)];
  const known = items.map((item) => {
    const terms = termsOf(describe(item));
    return { item, found: asked.map(([key]) => findIn(terms, key)), length: [...terms.values()].reduce((sum, { weight }) => sum + weight, 0) };
  });
  const usual = known.reduce((sum, { length }) => sum + length, 0) / (known.length || 1) || 1;
  const rarity = new Map(asked.map(([key], at) => {
    const uses = known.filter(({ found }) => found[at]).length;
    return [key, Math.log(1 + (known.length + BACKGROUND - uses + 0.5) / (uses + 0.5))];
  }));
  const possible = asked.reduce((sum, [key, { weight }]) => sum + Math.min(1, weight) * rarity.get(key)!, 0);
  const least = enough * Math.min(1, Math.max(LEAST, SHARE * possible) / ENOUGH);
  return known
    .map(({ item, found, length }) => {
      const shared = asked.flatMap(([key, { weight }], at) => {
        const one = found[at];
        if (!one) return [];
        const common = (one.weight * (SATURATION + 1)) / (one.weight + SATURATION * (1 - LENGTH_PENALTY + (LENGTH_PENALTY * length) / usual));
        return { word: one.word, score: Math.min(1, weight) * (key.startsWith("=") ? EXACT_WEIGHT : 1) * rarity.get(key)! * common };
      });
      return { item, score: shared.reduce((sum, { score }) => sum + score, 0), shared: withoutParts([...new Set(shared.sort((a, b) => b.score - a.score).map(({ word }) => word))]) };
    })
    .filter(({ score }) => score >= least)
    .sort((a, b) => b.score - a.score);
}
