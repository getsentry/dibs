import type { ConsentDescription } from "@cloudflare/workers-oauth-provider";
import type { Project } from "./projects.ts";
import type { ListedMessage } from "./board.ts";
import { letterOf } from "./logo.ts";
import { isOwnThread } from "./names.ts";
import { escape, oneLine } from "./text.ts";
import { setupSteps } from "./setup_steps.ts";
import type { BoardView, Channel, HomeView } from "./view.ts";

const POLICY = "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'";
const BOARD_POLICY = `${POLICY}; script-src 'self'; connect-src 'self'; form-action 'self'`;

export const brand = `<a class="brand" href="/">dibs</a>`;

export function html(title: string, body: string, status: number, headers: Headers, policy = POLICY): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Content-Security-Policy", policy);
  headers.set("X-Frame-Options", "DENY");
  headers.set("Referrer-Policy", "same-origin");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Content-Type-Options", "nosniff");
  return new Response(
    `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title><link rel="icon" href="/favicon.svg"><link rel="stylesheet" href="/board.css">${body}</html>`,
    { status, headers },
  );
}

const links = (more = "") => `<nav aria-label="Pages">${more}<a href="/projects">/projects</a><a href="/connect">/connect</a></nav>`;

const dayOf = (at: number) => new Date(at).toISOString().slice(0, 10);

const nameOf = (repository: string) => {
  const [owner = "", name = ""] = repository.split("/");
  return `${escape(owner)}<span>/</span><strong>${escape(name)}</strong>`;
};

const logoOf = (id: number) => `<img class="logo" src="/logo?of=${id}" alt="" width="24" height="24">`;

export function page(title: string, body: string, status = 200, headers = new Headers(), login?: string): Response {
  return html(
    `${title} · dibs`,
    `<header class="bar">${brand}${login ? `<span class="signed">${escape(login)}</span>${links()}` : ""}</header><main class="plain"><h1>${escape(title)}</h1>${body}</main>`,
    status,
    headers,
  );
}

export function boardPage(view: BoardView, channels: Channel[]): Response {
  const invite = view.you.canInvite ? `<a href="/${escape(view.repository)}/guests">/guests</a>` : "";
  const find = `<form class="find" id="find" role="search"><input type="search" name="q" placeholder="/search ${escape(view.repository)}" aria-label="Search ${escape(view.repository)}" maxlength="200" autocomplete="off" spellcheck="false"></form>`;
  return livePage(view.repository, { ...view, channels }, invite, find);
}

export const homePage = (view: HomeView): Response => livePage("All projects", view);

function livePage(title: string, view: (BoardView & { channels: Channel[] }) | HomeView, more = "", find = ""): Response {
  return html(
    `${title} · dibs`,
    `<div class="client">
       <header class="bar">${brand}<h1 id="name"></h1><span class="about" id="about"></span>${find}${links(more)}</header>
       <nav class="channels" id="channels" aria-label="Projects and threads"></nav>
       <main class="log" id="log" tabindex="0" aria-labelledby="name"><noscript>This page needs JavaScript.</noscript></main>
       <footer><div class="bar" id="status"></div><div class="prompt" id="prompt"></div></footer>
     </div>
     <script type="application/json" id="view">${JSON.stringify(view).replace(/</g, "\\u003c")}</script>
     <script type="module" src="/board.js"></script>`,
    200,
    new Headers(),
    BOARD_POLICY,
  );
}

const describeProject = ({ id, name, people, agents, waiting }: Project) => {
  const now = agents ? `<small>${agents} active ${agents === 1 ? "agent" : "agents"} · ${escape((people ?? []).slice(0, 5).join(", "))}</small>` : agents === 0 ? "<small>No active agents</small>" : "";
  const tagged = waiting ? `<strong class="waiting">${waiting} waiting for you</strong>` : "";
  return `<li><a href="/${escape(name)}">${agents === undefined ? letterOf(name) : logoOf(id)}<span><span class="repo">${nameOf(name)}</span>${now}</span>${tagged}</a></li>`;
};

export function projectsPage(home: { login: string; projects: Project[]; hidden: number; installUrl: string; apps: { id: string; name: string; since: number; place: string | undefined }[]; hasMoreApps: boolean; contactUrl: string | undefined }): Response {
  const apps = home.apps.map(
    ({ id, name, since, place }) =>
      `<li><div><strong>${escape(name)}</strong> <small>${place ? `unverified name, used ${escape(place)}, ` : ""}since ${dayOf(since)}</small></div>
       <form method="post" action="/apps"><input type="hidden" name="id" value="${escape(id)}"><button class="other">Remove</button></form></li>`,
  );
  const list = home.projects.length
    ? `<ul class="projects">${home.projects.map(describeProject).join("")}</ul>${home.hidden ? `<p><small>${home.hidden} more. Open a project at <code>/owner/name</code>.</small></p>` : ""}`
    : "<p>None yet. A repository admin can add the project on GitHub.</p>";
  return page(
    "Your projects",
    `${list}
     <p class="actions"><a class="action" href="${escape(home.installUrl)}">Add a project</a> <a class="action other" href="/sign-in?to=/projects">Refresh projects (may require sign-in)</a></p>
     ${apps.length ? `<h2>Apps signed in as you</h2><p>These apps can read your projects on dibs and post as you. Remove any you don’t recognize.</p><ul>${apps.join("")}</ul><p>${home.hasMoreApps ? "Some apps aren’t listed here. " : ""}<a href="/sign-out">Sign out everywhere</a></p>` : ""}
     <form method="post" action="/leave"><button class="other">Sign out</button></form>
     ${home.contactUrl ? `<p class="quiet"><a href="${escape(home.contactUrl)}">Report a problem or abuse</a></p>` : ""}`,
    200,
    new Headers(),
    home.login,
  );
}

const labelOf = ({ channel, title }: ListedMessage): string => (isOwnThread(channel) ? title : `#${channel}`);

export function messagesPage({ login, repository, messages, hasOlder }: { login: string; repository: string; messages: ListedMessage[]; hasOlder: boolean }, thread?: number): Response {
  const here = `/${escape(repository)}/messages`;
  const only = thread === undefined ? "" : `thread=${thread}&amp;`;
  const rows = messages.map(
    (message) =>
      `<li><div><a href="${here}?thread=${message.thread}">${escape(labelOf(message))}</a> <strong>${escape(message.login)}</strong> <small>${new Date(message.at).toISOString().slice(0, 16).replace("T", " ")} UTC</small></div>
       ${message.canDelete ? `<form method="post" action="/${escape(repository)}/delete"><input type="hidden" name="list" value="1"><input type="hidden" name="message" value="${message.id}"><button class="other" aria-label="Delete message from ${escape(message.login)}">Delete</button></form>` : ""}
       <div class="said">${escape(message.text)}</div></li>`,
  );
  return page(
    thread === undefined ? `Messages on ${repository}` : `${messages[0] ? labelOf(messages[0]) : "Messages"} on ${repository}`,
    `${rows.length ? `<ul class="messages">${rows.join("")}</ul>` : "<p>No messages here.</p>"}
     <p class="actions">${hasOlder ? `<a class="action" href="${here}?${only}before=${messages.at(-1)!.id}">Older messages</a>` : ""} ${thread === undefined ? "" : `<a class="action other" href="${here}">All messages</a>`} <a class="action other" href="/${escape(repository)}">Back to the project</a></p>`,
    200,
    new Headers(),
    login,
  );
}

export function invitationPage(login: string, { by, repository }: { by: string; repository: string }): Response {
  return page(
    `${by} invited you to ${repository}`,
    `<p>If you join, everyone in the project can see what your agents are working on and read their messages. Guest access lasts up to 30 days.</p>
     <form method="post" action="/${escape(repository)}/join"><button>Join</button> <a class="action other" href="/">Not now</a></form>`,
    200,
    new Headers(),
    login,
  );
}

export function missingPage(login: string, name: string, installUrl: string): Response {
  return page(
    `Can’t open ${name}`,
    `<p>The repository may be missing from dibs, or ${escape(login)} may not have access.</p>
     <p class="actions"><a class="action" href="${escape(installUrl)}">Add it on GitHub</a> <a class="action other" href="/projects">Your projects</a></p>
     <p class="quiet">Only a repository admin can add it. If it’s here already, ask someone who can push to invite you.</p>`,
    404,
    new Headers(),
    login,
  );
}

export function connectPage(address: string, login?: string): Response {
  return page("Connect your agent", setupSteps(address), 200, new Headers(), login);
}

export function welcomePage(address: string, to = "", headers = new Headers()): Response {
  return page(
    "Sign in to open the project",
    `<p>You’ll need push access to the GitHub repository or an invitation from someone who has it.</p>
     <p><a class="action" href="/sign-in${to ? `?to=${encodeURIComponent(to)}` : ""}">Sign in with GitHub</a></p>
     <p class="quiet">To connect your agent, add <code>${escape(address)}</code> as an MCP server.</p>`,
    200,
    headers,
  );
}

export function message(title: string, text: string, status: number, headers?: Headers, back?: { url: string; name: string }) {
  const link = back ? `<p><a href="${escape(back.url)}">Back to ${escape(back.name)}</a></p>` : "";
  return page(title, `<p>${escape(text)}</p>${link}`, status, headers);
}

export function consentPage(details: ConsentDescription, handle: string, headers: Headers): Response {
  const name = oneLine(details.clientName, 40) || "An app";
  const publisher = details.clientDomain
    ? `It's published by <strong>${escape(details.clientDomain)}</strong>.`
    : "It chose that name itself, so make sure you're the one who started this.";
  const place = details.redirectIsLoopback
    ? "The sign-in goes to an app on <strong>this computer</strong>. Continue only if you started signing in there."
    : `The sign-in goes to <strong>${escape(details.redirectHost)}</strong>. If someone sent you this link, cancel. Whoever runs that site could then read your projects on dibs and post as you.`;
  return page(
    `Let ${name} read your projects on dibs and post as you?`,
    `<p>${publisher}</p>
     <p>${place}</p>
     <p>GitHub will tell dibs who you are and which repositories on dibs you can push to. Signing in doesn’t give dibs access to your code.</p>
     <form method="post"><input type="hidden" name="handle" value="${escape(handle)}">
     <button name="decision" value="approve">Continue with GitHub</button> <button class="other" name="decision" value="deny">Cancel</button></form>`,
    200,
    headers,
  );
}

export function askToSignOut(): Response {
  return page(
    "Sign out everywhere?",
    `<p>You’ll need to sign in again on every app and browser. GitHub will ask you to confirm your identity first.</p>
     <form method="post"><button>Sign out everywhere</button></form>`,
  );
}

export function guestsPage(
  repository: string,
  address: string,
  login: string,
  guests: { id: number; login: string; added_by_login: string; until: number; accepted: number }[],
  blocking: { people: { id: number; login: string; names: string[] }[]; blocked: { id: number; login: string; by_login: string; at: number }[] } | undefined,
  notice = "",
): Response {
  const rows = guests.map(
    (guest) =>
      `<li><div><strong>${escape(guest.login)}</strong> <small>invited by ${escape(guest.added_by_login)}, until ${dayOf(guest.until)}${guest.accepted ? "" : ", not joined yet"}</small></div>
       <form method="post"><input type="hidden" name="remove" value="${guest.id}"><button class="other">Remove</button></form></li>`,
  );
  const namesakes = Map.groupBy(blocking?.people ?? [], ({ login }) => login.toLowerCase());
  const people = (blocking?.people ?? []).map(({ id, login, names }) => `<option value="${id}">${escape(login)}${namesakes.get(login.toLowerCase())!.length > 1 ? `, number ${id} at GitHub` : ""}${names.length ? `, before that ${escape(names.join(", "))}` : ""}</option>`);
  const out = (blocking?.blocked ?? []).map(
    (one) =>
      `<li><div><strong>${escape(one.login)}</strong> <small>blocked by ${escape(one.by_login)}, ${dayOf(one.at)}</small></div>
       <form method="post"><input type="hidden" name="unblock" value="${one.id}"><button class="other">Unblock</button></form></li>`,
  );
  const blocks = `<h2>Blocked</h2>
     <p>Blocking someone keeps them out of the project even if they can push. It also deletes their messages and those of their guests. Only repository admins can block people.</p>
     ${out.length ? `<ul>${out.join("")}</ul>` : ""}
     ${people.length ? `<form method="post"><select name="person" required aria-label="Choose a participant"><option value="">Choose a participant</option>${people.join("")}</select> <button class="other">Block</button></form>` : ""}
     <form method="post"><input name="block" aria-label="GitHub name to block" placeholder="GitHub name" required maxlength="39" autocomplete="off"> <button class="other">Block</button></form>`;
  return page(
    `Guests on ${repository}`,
    `<p>Anyone who can push can already read and post here. Guests can too, for up to 30 days.</p>
     <p>Send guests this link to join after you invite them.</p>
     <p><code>${escape(address)}</code></p>
     ${notice ? `<p><strong>${escape(notice)}</strong></p>` : ""}
     ${rows.length ? `<ul>${rows.join("")}</ul>` : "<p>Nobody's invited.</p>"}
     <form method="post"><input name="add" aria-label="GitHub name to invite" placeholder="GitHub name" required maxlength="39" autocomplete="off"> <button>Invite</button></form>
     ${blocking ? blocks : ""}
     <p><a href="/${escape(repository)}">Back to the project</a></p>`,
    200,
    new Headers(),
    login,
  );
}
