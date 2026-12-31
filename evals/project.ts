export const FILES = {
  "README.md": "# rocket\n\nRuns jobs again when they fail. `src/duration.js` reads durations, `src/scheduler.js` plans retries. Run `node --test`.\n",
  "src/duration.js":
    "const UNITS = { s: 1, m: 60, h: 3600 };\n\nexport function parseDuration(text) {\n  const [, amount, unit] = /(\\d+)([smh])/.exec(text) ?? [];\n  if (!unit) throw new Error(`not a duration: ${text}`);\n  return Number(amount) * UNITS[unit];\n}\n",
  "src/scheduler.js":
    "import { parseDuration } from './duration.js';\n\nexport function retryDelays(first, most) {\n  const start = parseDuration(first);\n  const end = parseDuration(most);\n  const delays = [];\n  for (let delay = start; delay < end; delay *= 2) delays.push(delay);\n  return delays;\n}\n",
  "test/duration.test.js":
    "import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { parseDuration } from '../src/duration.js';\n\ntest('reads a duration', () => assert.equal(parseDuration('90s'), 90));\n",
  "package.json": '{ "name": "rocket", "type": "module" }\n',
};
export const NOT_PASSED_ON = /^(CLAUDECODE$|CLAUDE_CODE_(CHILD|SESSION|MESSAGING|ENTRYPOINT)|CLAUDE_ENV_FILE|CLAUDE_PID|MEH_|VITEST|NODE_)/;
export const ALLOWED = ["Read", "Grep", "Glob", "Edit", "Write", "ToolSearch", "mcp__dibs", "Bash(git *)", "Bash(node --test*)", "Bash(ls *)", "Bash(cat *)"];
