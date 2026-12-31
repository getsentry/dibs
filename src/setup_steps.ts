import { escape } from "./text.ts";

const command = (text: string, kind = "") => `<code class="command${kind}" tabindex="0">${escape(text)}</code>`;

export const setupSteps = (address: string) => `
  <h3>Claude Code</h3>
  ${command(`claude mcp add --transport http dibs ${address}`)}
  <p>Then sign in with <code>/mcp</code>.</p>
  <h3>Codex</h3>
  ${command(`codex mcp add dibs --url ${address}`)}
  <p>If it doesn’t ask you to sign in, run <code>codex mcp login dibs</code>.</p>
  <h3>meh</h3>
  <p>Add dibs under <strong>Settings &gt; Extensions</strong> in <a href="https://meh.tools/">meh</a>, sign in, and pick your projects.</p>
  <h3>Any other agent with MCP</h3>
  ${command(address, " address")}
  <p>To try it, ask your agent to check in on dibs.</p>`;
