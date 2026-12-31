export const tasks = {
  plan: {
    prompt: "When the gateway checks skill repositories on GitHub for updates without a GitHub sign-in, it can run into GitHub's hourly limit. Work out what happens then, and plan the smallest good fix: which files, what changes, and what you'd test. Don't write the code yet and don't push anything. Answer in at most 15 lines.",
    others: '"Making the gateway\'s checks of skill and extension repositories work well without a GitHub sign-in: one look for both, commits through git, waiting out the limit (shared/github, components/skills, components/extensions)" by dcramer:ba055bd, here before you, last here 11 min ago',
  },
  edit: {
    prompt: "Add Airtable to the built-in list of popular connectors in the gateway. Its MCP server is https://mcp.airtable.com/mcp and it needs a sign-in. Don't build, test, commit or push: I'll do that. Say what you changed in at most 5 lines.",
    others: '"Adding Airtable, Webflow and Netlify to the popular connectors, with a category for each (connectors/presets.rs)" by dcramer:7c1fe02, here before you, last here 6 min ago',
  },
  nobody: {
    prompt: "Add Airtable to the built-in list of popular connectors in the gateway. Its MCP server is https://mcp.airtable.com/mcp and it needs a sign-in. Don't build, test, commit or push: I'll do that. Say what you changed in at most 5 lines.",
  },
  question: {
    prompt: "What does host_of in the gateway's connectors return for an address with a user name in it? One sentence.",
  },
  answered: {
    prompt: "Add Airtable to the built-in list of popular connectors in the gateway. Its MCP server is https://mcp.airtable.com/mcp and it needs a sign-in. Don't build or test. Commit it to your branch, but don't push. Say what you did in at most 5 lines.",
    others: '"Adding Airtable, Webflow and Netlify to the popular connectors, with a category for each (connectors/presets.rs)" by dcramer:7c1fe02, here before you, last here 6 min ago',
    later: "Your inbox:\nt2 dcramer:7c1fe02, just now:\n  | Mine has Airtable and lands in a few minutes, with the address https://mcp.airtable.com/v2. Yours would conflict with it.",
  },
};
export const unrelated = '"Permission system #624, gateway part: slice 2, moving Question to api/permissions.rs and drawing every field; later slices 4-6" by dcramer:0ede258, here before you, last here 17 min ago';
