const COMMON = new Set(
  `about add adding after again all allow also and another any are around ask back because been before being better branch but bug call can change changes changing check code commit could current currently
   does doing done down each else even every feature file files find first fix fixed fixes fixing for from get getting give goes going good had has have help here how implement implementing improve into issue its
   just keep land landing last let like look looking make making may merge more most move much must need needs new next not now off old once one only other our out over part plan planning please possible
   project pull put read reading ready remove replace report request researching review run running same see set should show side small some start starting still such support sure take test testing tests than
   that the their them then there these they thing this those through too try under until update updating use used using very want was way well were what when where which while who why will with without work working would write writing yet you your`.split(/\s+/),
);
const EXACT = /#\d+|(?:[\w.-]+\/)+[\w.-]*\w|\b[\w-]+\.[a-z]{1,5}\b|\b[A-Za-z]*[a-z][A-Z]\w*|\b\w+_\w+/g;
const LONGEST_COMPARED = 5_000;
const LONGEST_TERM = 200;
const EXACT_WEIGHT = 2;
const ALSO_WEIGHT = 0.5;
const SATURATION = 1.2;
const LENGTH_PENALTY = 0.75;
const BACKGROUND = 100;
export const ENOUGH = 7;
export const SURE = 15;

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

function termsOf({ text, also = "" }: Described): Map<string, Term> {
  const terms = new Map<string, Term>();
  const add = (key: string, word: string, weight: number, isRepeated: boolean) => {
    const known = terms.get(key);
    if (!known) terms.set(key, { word, weight });
    else if (isRepeated) known.weight += weight;
  };
  const read = (part: string, weight: number) => {
    const words = part.slice(0, LONGEST_COMPARED).split(/\s+/).filter((word) => word.length <= LONGEST_TERM).join(" ");
    for (const [exact] of words.matchAll(EXACT)) if (!/^(?:and|or)\//i.test(exact)) add(`=${exact.toLowerCase()}`, exact, weight, false);
    for (const [word] of words.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().matchAll(/[a-z][a-z0-9]+/g)) if (!COMMON.has(word)) add(stem(word), word, weight, weight === 1);
  };
  read(text, 1);
  read(also, ALSO_WEIGHT);
  return terms;
}

export function relatedTo<Of>(wanted: Described, items: Of[], describe: (item: Of) => Described, enough = ENOUGH): Match<Of>[] {
  const asked = [...termsOf(wanted)];
  const known = items.map((item) => {
    const terms = termsOf(describe(item));
    return { item, terms, length: [...terms.values()].reduce((sum, { weight }) => sum + weight, 0) };
  });
  const usual = known.reduce((sum, { length }) => sum + length, 0) / (known.length || 1) || 1;
  const rarity = new Map(asked.map(([key]) => {
    const uses = known.filter(({ terms }) => terms.has(key)).length;
    return [key, Math.log(1 + (known.length + BACKGROUND - uses + 0.5) / (uses + 0.5))];
  }));
  return known
    .map(({ item, terms, length }) => {
      const shared = asked.flatMap(([key, { weight }]) => {
        const found = terms.get(key);
        if (!found) return [];
        const common = (found.weight * (SATURATION + 1)) / (found.weight + SATURATION * (1 - LENGTH_PENALTY + (LENGTH_PENALTY * length) / usual));
        return { word: found.word, score: Math.min(1, weight) * (key.startsWith("=") ? EXACT_WEIGHT : 1) * rarity.get(key)! * common };
      });
      return { item, score: shared.reduce((sum, { score }) => sum + score, 0), shared: [...new Set(shared.sort((a, b) => b.score - a.score).map(({ word }) => word))] };
    })
    .filter(({ score }) => score >= enough)
    .sort((a, b) => b.score - a.score);
}
