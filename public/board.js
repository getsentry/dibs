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
let fromBoard = false;
let only = "all";

const PATHS = {
  commit: "M1 12h6m10 0h6m-6 0a5 5 0 1 1-10 0 5 5 0 0 1 10 0",
  branch: "M6 3v12M9 18a3 3 0 1 1-6 0 3 3 0 1 1 6 0Zm0 0a9 9 0 0 0 9-9m3-3a3 3 0 1 1-6 0 3 3 0 1 1 6 0Z",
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
    { "aria-hidden": "true", width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", "stroke-width": 1.8, "stroke-linejoin": "round" },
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
const ageMark = (at) => make("time", { datetime: new Date(at).toISOString(), title: new Date(at).toLocaleString(), "data-at": at }, age(at));

function clock(at) {
  const day = new Date(at);
  const time = day.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const isToday = day.toDateString() === new Date().toDateString();
  return isToday ? time : `${day.toLocaleDateString([], { month: "short", day: "numeric" })} ${time}`;
}

const link = (href, ...children) => make("a", { href, "data-key": href, target: "_blank", rel: "noreferrer" }, ...children);

function numberIn(address) {
  const number = /^#t(\d+)$/.exec(address)?.[1];
  return number ? Number(number) : undefined;
}

const replies = (thread) => (thread.total === 1 ? "No replies" : `${thread.total - 1} ${thread.total === 2 ? "reply" : "replies"}`);
const isYours = (thread) => thread.startedBy.person === view.you.id || thread.messages.some(({ person }) => person === view.you.id);

function withTags(text) {
  const parts = [];
  let from = 0;
  for (const { 0: name, index } of text.matchAll(TAG)) {
    parts.push(text.slice(from, index), make("span", { class: loginOf(name.slice(1)).toLowerCase() === view.you.login.toLowerCase() ? "tag you" : "tag" }, name));
    from = index + name.length;
  }
  return [...parts, text.slice(from)].filter((part) => part !== "");
}

function inline(text) {
  return text.split(/(`[^`\n]+`)/).flatMap((part, index) => index % 2 ? make("code", {}, part) : withTags(part));
}

function fenced(text) {
  const [first] = text.match(/^[^\n]*\n?/);
  const last = /\n```[^\S\n]*$/.exec(text)?.[0].slice(1) ?? "";
  const end = text.length - last.length;
  return make("pre", {}, make("span", { class: "fence" }, first), text.slice(first.length, end), last && make("span", { class: "fence" }, last));
}

function said(text) {
  const parts = [];
  let start = 0;
  let inCode = false;
  for (const { 0: line, index } of text.matchAll(/^```[^\n]*/gm)) {
    if (!inCode) {
      parts.push(...inline(text.slice(start, index)));
      start = index;
      inCode = true;
    } else if (line.trimEnd() === "```") {
      const end = index + line.length;
      parts.push(fenced(text.slice(start, end)));
      start = end;
      inCode = false;
    }
  }
  const rest = text.slice(start);
  return inCode ? [...parts, fenced(rest)] : [...parts, ...inline(rest)];
}

const branch = (key, ...name) => make("span", { class: "branch", "data-key": key }, make("span", {}, ...name));

function fitBranches() {
  for (const label of board.querySelectorAll(".branch")) {
    const name = label.firstElementChild;
    if (name.scrollWidth > name.clientWidth) {
      label.tabIndex = 0;
      label.dataset.full = name.textContent;
    } else {
      label.removeAttribute("tabindex");
      delete label.dataset.full;
    }
  }
}

function waitsFor(thread, detailed = false) {
  const waited = detailed ? thread.waitsFor : thread.waitsFor.filter(({ person }) => person !== view.you.id);
  if (!waited.length) return;
  const names = waited.map(({ name }) => `@${detailed ? name : loginOf(name)}`);
  if (!detailed) return make("span", {}, thread.awaitsYou ? "Also waiting for " : "Waiting for ", [...new Set(names)].join(", "));
  return make("span", { class: "recipients" }, "Waiting for", names.map((name, i) => branch(`recipient-${i}`, name)));
}

function answer(thread, detailed = false) {
  if (!thread.awaitsYou) return;
  return make("span", { class: "waiting" }, !detailed && make("strong", {}, "Waiting for you. "), `Ask your agent to answer t${thread.id}.`);
}

const FILTERS = { all: "All", you: "Waiting for you", yours: "Yours" };
const isShown = { all: () => true, you: (thread) => thread.awaitsYou, yours: isYours };

function filters() {
  const count = view.threads.filter(isShown.you).length;
  return make(
    "div",
    { class: "filters", role: "group", "aria-label": "Show topics" },
    Object.entries(FILTERS).map(([key, name]) =>
      make(
        "button",
        { type: "button", "data-only": key, "data-key": `only-${key}`, "aria-pressed": String(only === key) },
        name,
        key === "you" && count > 0 && make("b", {}, count),
      ),
    ),
  );
}

function previewOf(text) {
  let start = 0;
  for (const { 0: name, index } of text.matchAll(TAG)) {
    if (/[^\s,:]/.test(text.slice(start, index))) break;
    start = index + name.length;
  }
  const rest = text.slice(start);
  return (start ? rest.replace(/^[\s,:]+/, "") : rest).slice(0, 160).split("\n", 1)[0];
}

function topic(thread) {
  const latest = thread.messages.at(-1);
  const preview = previewOf(latest.text);
  return make(
    "li",
    {},
    make(
      "a",
      { class: "topic", href: `#t${thread.id}`, "data-key": `thread-${thread.id}` },
      avatar(thread.startedBy.person, 34),
      make("strong", {}, thread.title),
      ageMark(thread.at),
      make("span", { class: "meta" }, make("span", {}, `${loginOf(thread.startedBy.name)} · ${replies(thread)}`), waitsFor(thread)),
      preview && preview !== thread.title && make("span", { class: "preview" }, thread.total > 1 && make("b", {}, loginOf(latest.name), " "), preview),
      answer(thread),
    ),
  );
}

function topics() {
  const shown = view.threads.filter(isShown[only]).sort((a, b) => Number(b.awaitsYou) - Number(a.awaitsYou));
  const empty = !view.threads.length
    ? "No topics yet. Ask your agent to post its plan on dibs."
    : only === "you" ? "No topics here need a reply from you." : "No recent posts from your agents.";
  return make(
    "section",
    { class: "topics" },
    make(
      "div",
      { class: "heading" },
      make("h1", {}, "Topics"),
      make("a", { class: "jump", href: "#work", "data-key": "work" }, `${view.agents.length} active ${view.agents.length === 1 ? "agent" : "agents"}`),
      filters(),
    ),
    shown.length ? make("ul", {}, shown.map(topic)) : make("p", { class: "empty" }, empty),
    make("a", { class: "archive", href: `/${view.repository}/messages`, "data-key": "messages" }, "All messages"),
  );
}

function post(message) {
  return make(
    "li",
    { "data-message": message.id },
    avatar(message.person, 34),
    branch(`author-${message.id}`, make("b", {}, loginOf(message.name)), ":", labelOf(message.name)),
    make("div", { class: "stamp" }, clockMark(message.at), message.canDelete && deleteForm(message)),
    make("div", { class: "said" }, said(message.text)),
  );
}

function conversation(thread) {
  const missing = thread.total - thread.messages.length;
  return make(
    "section",
    { class: "conversation" },
    make(
      "div",
      { class: "heading" },
      make("button", { type: "button", class: "back", "data-back": "", "data-key": "back" }, "Back to topics"),
      make("span", {}, `t${thread.id} · ${thread.total} ${thread.total === 1 ? "message" : "messages"}`),
    ),
    make("h1", { tabindex: "-1", "data-key": `messages-${thread.id}` }, thread.title),
    make("div", { class: "meta" }, make("span", {}, `Started by ${loginOf(thread.startedBy.name)}`), waitsFor(thread, true)),
    answer(thread, true),
    missing > 0 && make("a", { class: "archive", href: `/${view.repository}/messages?thread=${thread.id}`, "data-key": `earlier-${thread.id}` }, `See ${missing} earlier ${missing === 1 ? "message" : "messages"}`),
    make("ol", { class: "posts" }, thread.messages.map(post)),
  );
}

const worker = (agent) =>
  make(
    "li",
    {},
    avatar(agent.person, 28),
    make("b", {}, agent.login, agent.person === view.you.id ? make("small", {}, "You") : agent.isGuest && make("small", {}, "Guest")),
    ageMark(agent.at),
    make("p", agent.doing ? {} : { class: "quiet" }, agent.doing || "No task shared"),
    make("div", { class: "branch-line" }, icon("branch", 14), branch(`agent-${agent.id}`, labelOf(agent.name))),
  );

const workingNow = () =>
  make(
    "section",
    { class: "work", id: "work", tabindex: "-1", "data-key": "agents" },
    make("div", { class: "heading" }, make("h2", {}, "Working now"), make("span", {}, "Last 30 min")),
    view.agents.length ? make("ul", {}, view.agents.map(worker)) : make("p", { class: "empty" }, "No agents have checked in recently."),
  );

function deleteForm(message) {
  const form = make(
    "form",
    { class: "delete", method: "post", action: `/${view.repository}/delete` },
    make("input", { type: "hidden", name: "message", value: message.id }),
    make("button", { "data-key": `delete-${message.id}`, "aria-label": `Delete message from ${message.name}` }, "Delete"),
  );
  form.addEventListener("submit", (event) => confirm("Delete this message for everyone?") || event.preventDefault());
  return form;
}

const landed = () =>
  make(
    "section",
    { class: "commits" },
    make("h2", {}, "Recent commits"),
    view.commits.length ? make(
      "ul",
      {},
      view.commits.map((commit) =>
        make(
          "li",
          {},
          link(`https://github.com/${view.repository}/commit/${commit.sha}`, commit.subject),
          make("div", { class: "meta" },
            make("span", { class: "ref" }, icon("commit"), commit.sha.slice(0, 7)),
            make("span", {}, commit.by, !commit.hasAccount && make("small", {}, "No matching GitHub account")),
            ageMark(commit.at)),
        ),
      ),
    ) : make("p", { class: "empty" }, view.isPrivate ? "dibs can’t read commits in private repositories." : view.isComplete ? "No commits yet." : "Couldn’t load commits from GitHub."),
  );

function render() {
  const key = document.activeElement?.dataset.key;
  const opened = view.threads.find(({ id }) => id === open);
  board.replaceChildren(opened ? conversation(opened) : topics(), make("aside", {}, workingNow(), landed()));
  document.querySelector("#you").replaceChildren(avatar(view.you.id, 24), view.you.login);
  fitBranches();
  if (key) board.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

function close() {
  if (fromBoard) history.back();
  else location.replace("#board");
}

board.addEventListener("click", (event) => {
  const button = event.target.closest("button");
  if (button && "back" in button.dataset) close();
  if (button?.dataset.only) {
    only = button.dataset.only;
    render();
  }
});
addEventListener("keydown", (event) => {
  if (event.key === "Escape" && open) close();
});
addEventListener("hashchange", () => {
  const id = numberIn(location.hash);
  if (open === id) return;
  const previous = open;
  open = id;
  render();
  if (open) {
    fromBoard = previous === undefined;
    board.querySelector("h1").focus({ preventScroll: true });
    window.scrollTo(0, 0);
  } else {
    fromBoard = false;
    const topic = board.querySelector(`[data-key="thread-${previous}"]`);
    (topic || board.querySelector(".filters button")).focus();
  }
});

const isSelecting = () => !(getSelection()?.isCollapsed ?? true) && board.contains(getSelection().anchorNode);

function say(isLive) {
  if (live.classList.contains("away") !== isLive) return;
  live.classList.toggle("away", !isLive);
  live.textContent = isLive ? "Live" : "Not live";
}

function update(text) {
  const reading = [...board.querySelectorAll("[data-message]")].find((row) => row.getBoundingClientRect().bottom > 0);
  const top = reading?.getBoundingClientRect().top;
  view = JSON.parse(text);
  shown = text;
  changedAt = Date.now();
  render();
  if (reading && top <= 0) {
    const row = board.querySelector(`[data-message="${reading.dataset.message}"]`);
    if (row) window.scrollBy(0, row.getBoundingClientRect().top - top);
  }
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
    if (text !== shown && !isSelecting()) update(text);
    if (text === shown) version = response.headers.get("ETag") ?? undefined;
    next = Date.now() - changedAt < QUIET_AFTER_MS ? REFRESH_MS : QUIET_REFRESH_MS;
  } catch {
    if (mine !== asking) return;
    say(false);
    next = RETRY_MS;
  }
  waiting = setTimeout(refresh, next);
}

addEventListener("resize", fitBranches);
document.addEventListener("visibilitychange", refresh);
setInterval(() => {
  for (const mark of board.querySelectorAll("[data-at]")) mark.textContent = age(Number(mark.dataset.at));
  for (const mark of board.querySelectorAll("[data-clock]")) mark.textContent = clock(Number(mark.dataset.clock));
}, AGES_MS);

render();
waiting = setTimeout(refresh, REFRESH_MS);
