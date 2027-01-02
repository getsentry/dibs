import { readFileSync } from "node:fs";

type Result = { version: string; engine: string; case: string; pass?: boolean; broken?: string };

const Z = 1.96;
function range(passed: number, total: number): string {
  const share = passed / total;
  const middle = (share + Z ** 2 / (2 * total)) / (1 + Z ** 2 / total);
  const reach = (Z * Math.sqrt((share * (1 - share)) / total + Z ** 2 / (4 * total ** 2))) / (1 + Z ** 2 / total);
  return `${Math.round((middle - reach) * 100)}-${Math.round((middle + reach) * 100)}%`;
}

const results = process.argv.slice(2).flatMap((file) => readFileSync(file, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Result));
const columns = [...new Set(results.map(({ engine, version }) => `${engine} ${version}`))].sort();
const cases = [...new Set(results.map((result) => result.case))];
const cell = (of: Result[]) => {
  const ran = of.filter(({ broken }) => !broken);
  const passed = ran.filter(({ pass }) => pass).length;
  return ran.length ? `${passed}/${ran.length} (${range(passed, ran.length)})${of.length > ran.length ? ` +${of.length - ran.length} broken` : ""}` : "-";
};
console.log(`| | ${columns.join(" | ")} |\n|${" --- |".repeat(columns.length + 1)}`);
for (const name of [...cases, ""]) console.log(`| ${name || "all"} | ${columns.map((column) => cell(results.filter((one) => `${one.engine} ${one.version}` === column && (!name || one.case === name)))).join(" | ")} |`);
