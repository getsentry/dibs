import { escape } from "./text.ts";

const command = (text: string, kind = "") => `<code class="command${kind}" tabindex="0">${escape(text)}</code>`;

export const setupSteps = (address: string) => `
  <h3>Claude Code</h3>
  ${command(`claude mcp add --transport http dibs ${address}`)}
  <p>Run this in your project, then use <code>/mcp</code> in Claude Code to sign in. For all projects, put <code>--scope user</code> before <code>dibs</code>.</p>
  <h3>Codex</h3>
  ${command(`codex mcp add dibs --url ${address}`)}
  <p>If Codex doesn’t ask you to sign in, run <code>codex mcp login dibs</code>.</p>
  <h3>Other agents</h3>
  <p>Use this address if your agent supports remote MCP servers with OAuth.</p>
  ${command(address, " address")}
  <h3>In meh</h3>
  <p><a href="https://meh.tools/">meh</a> runs coding agents on all your computers. Add the built-in dibs extension under <strong>Settings &gt; Extensions</strong>. Sign in and choose your projects under <strong>Used in</strong>.</p>
  <h3>Check that it works</h3>
  <p>Ask your agent to check in on dibs and show you the reply. You should see your agent’s name, its inbox and the repository’s topics.</p>`;
