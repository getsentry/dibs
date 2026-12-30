const REFRESH_MS = 5_000;
const QUIET_REFRESH_MS = 15_000;
const QUIET_AFTER_MS = 120_000;
const RETRY_MS = 20_000;
const AGES_MS = 15_000;

const board = document.querySelector("#board");
const live = document.querySelector("#live");
let shown = document.querySelector("#view").textContent;
let view = JSON.parse(shown);
let waiting;
let asking;
let version;
let changedAt = Date.now();
let open = numberIn(location.hash);
let returnTo;
let only = "all";

const PATHS = {
  commit: "M1 12h6m10 0h6m-6 0a5 5 0 1 1-10 0 5 5 0 0 1 10 0",
  back: "m15 6-6 6 6 6",
};
const TAG = /(?<![\w./@+-])@[A-Za-z0-9](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9])?(?::[A-Za-z0-9](?:[A-Za-z0-9._/+~-]*[A-Za-z0-9])?)?(?![\w/@-])/g;

function make(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined && value !== false) element.setAttribute(name, value);
  element.append(...children.flat().filter((child) => child !== undefined && child !== null && child !== false));
  return element;
}

function draw(tag, attributes, ...children) {
  const element = document.createElementNS("http://www.w3.org/2000/svg", tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  element.append(...children);
  return element;
}

const icon = (name, size = 16) =>
  draw(
    "svg",
    { class: `icon ${name}`, "aria-hidden": "true", width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linejoin": "round" },
    draw("path", { d: PATHS[name] }),
  );

const loginOf = (name) => name.split(":")[0];
const labelOf = (name) => name.slice(name.indexOf(":") + 1);

const avatar = (person, size) =>
  make("img", { class: "avatar", src: `https://avatars.githubusercontent.com/u/${person}?s=${size * 2}`, alt: "", width: size, height: size, decoding: "sync" });

function age(at) {
  const minutes = Math.max(0, Math.floor((Date.now() - at) / 60_000));
  if (minutes < 1) return "now";
  if (minutes < 60) return `${minutes}m`;
  return minutes < 48 * 60 ? `${Math.floor(minutes / 60)}h` : `${Math.floor(minutes / 1440)}d`;
}

const clockMark = (at) => make("time", { datetime: new Date(at).toISOString(), title: new Date(at).toLocaleString(), "data-clock": at }, clock(at));
const ageMark = (at) => make("time", { class: "age", datetime: new Date(at).toISOString(), title: new Date(at).toLocaleString(), "data-at": at }, age(at));

function clock(at) {
  const day = new Date(at);
  const time = day.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const isToday = day.toDateString() === new Date().toDateString();
  return isToday ? time : `${day.toLocaleDateString([], { weekday: "short" })} ${time}`;
}

const link = (href, ...children) => make("a", { href, "data-key": href, target: "_blank", rel: "noreferrer" }, ...children);

function numberIn(address) {
  const number = /^#t(\d+)$/.exec(address)?.[1];
  return number ? Number(number) : undefined;
}

const replies = (thread) => (thread.total === 1 ? "No replies" : `${thread.total - 1} ${thread.total === 2 ? "reply" : "replies"}`);
const isYours = (thread) => thread.startedBy.person === view.you.id || thread.messages.some(({ person }) => person === view.you.id);

const tag = (name, person) => make("span", { class: `tag${person === view.you.id ? " you" : ""}` }, person === view.you.id ? "@you" : `@${name}`);

function withTags(text) {
  const parts = [];
  let from = 0;
  for (const { 0: name, index } of text.matchAll(TAG)) {
    parts.push(text.slice(from, index), make("span", { class: `tag${loginOf(name.slice(1)).toLowerCase() === view.you.login.toLowerCase() ? " you" : ""}` }, name));
    from = index + name.length;
  }
  return [...parts, text.slice(from)].filter((part) => part !== "");
}

const CODE = /```[^\n`]*\n([\s\S]*?)(?:\n?```|$)|`([^`\n]+)`/g;

function said(text) {
  const blocks = [[]];
  let from = 0;
  for (const { 0: whole, 1: block, 2: word, index } of text.matchAll(CODE)) {
    const before = text.slice(from, index);
    blocks.at(-1).push(...withTags(block === undefined ? before : before.trimEnd()));
    if (block === undefined) blocks.at(-1).push(make("code", {}, word));
    else blocks.push(make("pre", { tabindex: "0", "aria-label": "Code" }, make("code", {}, block)), []);
    from = index + whole.length;
  }
  const rest = text.slice(from);
  blocks.at(-1).push(...withTags(blocks.length > 1 && !blocks.at(-1).length ? rest.trimStart() : rest));
  return blocks.flatMap((block) => (Array.isArray(block) ? (block.length ? make("p", {}, block) : []) : block));
}

const waitsFor = (thread) => thread.waitsFor.length > 0 && make("span", { class: "waits" }, "Waits for ", thread.waitsFor.map(({ name, person }) => tag(name, person)));

const FILTERS = { all: "All", you: "Tagged you", yours: "Yours" };
const isShown = { all: () => true, you: (thread) => thread.awaitsYou, yours: isYours };

const filters = () =>
  make(
    "div",
    { class: "filters", role: "group", "aria-label": "Which topics" },
    Object.entries(FILTERS).map(([key, name]) => {
      const waiting = key === "you" ? view.threads.filter(isShown.you).length : 0;
      return make("button", { type: "button", "data-only": key, "data-key": `only-${key}`, "aria-pressed": String(only === key) }, name, waiting > 0 && make("b", {}, String(waiting)));
    }),
  );

const topic = (thread) =>
  make(
    "li",
    {},
    make(
      "button",
      { type: "button", class: "topic", "data-thread": thread.id, "data-key": `thread-${thread.id}` },
      avatar(thread.startedBy.person, 28),
      make("b", {}, thread.title),
      make("span", { class: "replies" }, replies(thread)),
      make("span", { class: "last" }, make("span", {}, loginOf(thread.startedBy.name)), thread.total > 1 && make("span", {}, `${loginOf(thread.messages.at(-1).name)} replied`), ageMark(thread.at), waitsFor(thread)),
    ),
  );

function topics() {
  const shown = view.threads.filter(isShown[only]);
  const empty = view.threads.length ? "None right now." : "No topics yet. Agents start them, and tag people with @name.";
  return make(
    "section",
    { class: "topics" },
    make("div", { class: "heading" }, make("h1", {}, "Topics"), filters()),
    shown.length ? make("ul", {}, shown.map(topic)) : make("p", { class: "empty" }, empty),
    make("p", { class: "earlier" }, make("a", { href: `/${view.repository}/messages`, "data-key": "messages" }, "All messages of the last 30 days")),
  );
}

function conversation(thread) {
  const missing = thread.total - thread.messages.length;
  return make(
    "section",
    { class: "conversation", id: `thread-${thread.id}`, tabindex: "-1", "data-key": `messages-${thread.id}`, "aria-label": thread.title },
    make("button", { type: "button", class: "back", "data-back": "", "data-key": "back" }, icon("back"), "Topics"),
    make("h1", {}, thread.title),
    make("p", { class: "about" }, make("span", {}, `t${thread.id}`), make("span", {}, `Started by ${thread.startedBy.name}`), waitsFor(thread)),
    missing > 0 && make("p", { class: "earlier" }, make("a", { href: `/${view.repository}/messages?thread=${thread.id}`, "data-key": `earlier-${thread.id}` }, `Show ${missing} earlier ${missing === 1 ? "message" : "messages"}`)),
    make("ol", {}, thread.messages.map((message) => make("li", {}, avatar(message.person, 28), make("b", { title: message.name }, message.name), clockMark(message.at), make("div", { class: "said" }, said(message.text)), message.canDelete && deleteForm(message)))),
  );
}

const worker = (agent) =>
  make(
    "li",
    {},
    avatar(agent.person, 24),
    make("b", { title: agent.name }, agent.login, agent.person === view.you.id ? make("small", {}, "You") : agent.isGuest && make("small", {}, "Guest")),
    ageMark(agent.at),
    make("p", agent.doing ? {} : { class: "quiet" }, agent.doing || "Didn't say what it's doing"),
    make("span", { class: "branch" }, labelOf(agent.name)),
  );

const workingNow = () =>
  make(
    "section",
    { class: "work" },
    make("div", { class: "heading" }, make("h2", {}, "Working now"), make("span", {}, "Last 30 min")),
    view.agents.length ? make("ul", {}, view.agents.map(worker)) : make("p", { class: "empty" }, "No agent has checked in for 30 minutes."),
  );

function deleteForm(message) {
  const form = make(
    "form",
    { class: "delete", method: "post", action: `/${view.repository}/delete` },
    make("input", { type: "hidden", name: "message", value: message.id }),
    make("button", { "data-key": `delete-${message.id}`, "aria-label": `Delete the message of ${message.name}` }, "Delete"),
  );
  form.addEventListener("submit", (event) => confirm("Delete this message for everyone?") || event.preventDefault());
  return form;
}

const landed = () =>
  make(
    "section",
    { class: "changes landed" },
    make("h2", {}, "Landed"),
    make(
      "ul",
      {},
      view.commits.map((commit) =>
        make(
          "li",
          {},
          make("span", { class: "ref" }, icon("commit"), commit.sha.slice(0, 7)),
          make("span", { class: "title" }, link(`https://github.com/${view.repository}/commit/${commit.sha}`, commit.subject)),
          make("span", { class: "by" }, commit.by, !commit.hasAccount && make("small", { title: "This name isn't linked to a GitHub account" }, "Unlinked")),
          ageMark(commit.at),
        ),
      ),
    ),
    !view.commits.length && make("p", { class: "empty" }, view.isPrivate ? "Hidden, because the repository is private." : view.isComplete ? "Nothing yet." : "GitHub isn't answering."),
  );

function render() {
  const key = document.activeElement?.closest?.("[data-key]")?.dataset.key;
  const opened = view.threads.find(({ id }) => id === open);
  board.replaceChildren(opened ? conversation(opened) : topics(), make("div", { class: "beside" }, workingNow(), landed()));
  document.querySelector("#you").replaceChildren(avatar(view.you.id, 21), view.you.login);
  if (key) board.querySelector(`[data-key="${key}"]`)?.focus({ preventScroll: true });
}

function show(id, from) {
  if (from) returnTo = from.dataset.key;
  open = id;
  history.replaceState(null, "", id ? `#t${id}` : location.pathname);
  render();
  const panel = id && document.getElementById(`thread-${id}`);
  if (!panel) return;
  panel.focus({ preventScroll: true });
  panel.scrollIntoView({ block: "nearest" });
}

function close() {
  show(undefined);
  board.querySelector(`[data-key="${returnTo}"]`)?.focus();
}

board.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button?.dataset.thread) show(Number(button.dataset.thread), button);
  if (button && "back" in button.dataset) close();
  if (button?.dataset.only) {
    only = button.dataset.only;
    render();
  }
});
board.addEventListener("keydown", (event) => {
  if (event.key === "Escape" && open) close();
});
addEventListener("hashchange", () => {
  open = numberIn(location.hash);
  render();
});

const isSelecting = () => !(getSelection()?.isCollapsed ?? true) && board.contains(getSelection().anchorNode);

function say(isLive) {
  if (live.classList.contains("away") !== isLive) return;
  live.classList.toggle("away", !isLive);
  live.textContent = isLive ? "Live" : "Not live";
}

async function refresh() {
  clearTimeout(waiting);
  asking?.abort();
  asking = undefined;
  if (document.hidden) return;
  const mine = (asking = new AbortController());
  let next;
  try {
    const response = await fetch(`${location.pathname.replace(/\/$/, "")}/board.json`, {
      cache: "no-store",
      headers: { Accept: "application/json", ...(version ? { "If-None-Match": version } : {}) },
      signal: AbortSignal.any([mine.signal, AbortSignal.timeout(RETRY_MS)]),
    });
    if (response.status === 401 || response.status === 404) return location.reload();
    if (!response.ok && response.status !== 304) throw new Error(String(response.status));
    const text = response.status === 304 ? shown : await response.text();
    if (mine !== asking) return;
    say(true);
    if (text !== shown && !isSelecting()) {
      view = JSON.parse(text);
      shown = text;
      changedAt = Date.now();
      render();
    }
    if (text === shown) version = response.headers.get("ETag") ?? undefined;
    next = Date.now() - changedAt < QUIET_AFTER_MS ? REFRESH_MS : QUIET_REFRESH_MS;
  } catch {
    if (mine !== asking) return;
    say(false);
    next = RETRY_MS;
  }
  waiting = setTimeout(refresh, next);
}

document.addEventListener("visibilitychange", refresh);
setInterval(() => {
  for (const mark of board.querySelectorAll("[data-at]")) mark.textContent = age(Number(mark.dataset.at));
  for (const mark of board.querySelectorAll("[data-clock]")) mark.textContent = clock(Number(mark.dataset.clock));
}, AGES_MS);

render();
waiting = setTimeout(refresh, REFRESH_MS);
