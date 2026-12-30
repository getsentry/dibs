import { defineConfig } from "vitest/config";

export default defineConfig({ test: { env: { DIBS_HOST: "node" }, include: ["evals/*.eval.ts"], disableConsoleIntercept: true } });
