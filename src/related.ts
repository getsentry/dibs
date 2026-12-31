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
const ENOUGH = 2;
const EXACT_WEIGHT = 2;
const RARE = 3;

export type Match<Of> = { item: Of; score: number; shared: string[] };

function stem(word: string): string {
  const short = word
    .replace(/ies$/, "y")
    .replace(/(?<=[^s])s$/, "")
    .replace(/(?<=\w{3})(?:ing|ed|er)$/, "")
    .replace(/([^aeiouls])\1$/, "$1")
    .replace(/(?<=\w{3})e$/, "");
  return short.length < 3 ? word : short;
}

function termsOf(text: string): Map<string, string> {
  const terms = new Map<string, string>();
  const words = text.slice(0, LONGEST_COMPARED).split(/\s+/).filter((word) => word.length <= LONGEST_TERM).join(" ");
  for (const [exact] of words.matchAll(EXACT)) if (!/^(?:and|or)\//i.test(exact)) terms.set(`=${exact.toLowerCase()}`, exact);
  for (const [word] of words.replace(/([a-z])([A-Z])/g, "$1 $2").toLowerCase().matchAll(/[a-z][a-z0-9]{2,}/g)) if (!COMMON.has(word) && !terms.has(stem(word))) terms.set(stem(word), word);
  return terms;
}

export function relatedTo<Of>(text: string, items: Of[], textOf: (item: Of) => string): Match<Of>[] {
  const wanted = termsOf(text);
  const known = items.map((item) => ({ item, terms: termsOf(textOf(item)) }));
  const uses = (term: string) => known.filter(({ terms }) => terms.has(term)).length;
  const weights = new Map([...wanted.keys()].map((term) => [term, term.startsWith("=") ? EXACT_WEIGHT : Math.min(1, Math.max(RARE, known.length / 5) / uses(term))]));
  return known
    .map(({ item, terms }) => {
      const shared = [...wanted.keys()].filter((term) => terms.has(term));
      return { item, score: shared.reduce((sum, term) => sum + weights.get(term)!, 0), shared: [...new Set(shared.map((term) => terms.get(term)!))] };
    })
    .filter(({ score }) => score >= ENOUGH)
    .sort((a, b) => b.score - a.score);
}
