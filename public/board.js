const isHome = location.pathname === "/";
const REFRESH_MS = isHome ? 15_000 : 5_000;
const CHANNELS_MS = 60_000;
const QUIET_AFTER_MS = 120_000;
const RETRY_MS = 20_000;
const CLOCK_MS = 15_000;
const SEARCH_AFTER_MS = 400;
const IN_STREAM = { letters: 600, rows: 8 };
const IN_CHANNEL = { letters: 4_000, rows: 40 };
const MOST_FROM_ONE_PROJECT = 12;
const NEAR_TOP = 400;
const LISTED_MS = 86_400_000;
const MOST_LISTED = 25;
const LONGEST_LABEL = 36;
const COLORS = 8;
const SEARCH = "#search=";

const log = document.querySelector("#log");
const find = document.querySelector("#find input");
let shown = document.querySelector("#view").textContent;
let view = JSON.parse(shown);
let { channels: projects } = view;
let waiting;
let asking;
let searching;
let typing;
let found;
let colors;
let version;
let projectsVersion;
let projectsAt = 0;
let changedAt = Date.now();
let isLive = true;
let address = location.hash;
const left = new Map();
const unfolded = new Set();
const whole = new Map();
const past = new Map();

const TAG = /(?<![\w./@+-])@[A-Za-z0-9](?:[A-Za-z0-9_-]{0,37}[A-Za-z0-9])?(?:\/[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)?(?::[A-Za-z0-9](?:[A-Za-z0-9._/+~-]*[A-Za-z0-9])?)?(?![\w/@-])/g;

function make(tag, attributes = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) if (value !== undefined && value !== false) element.setAttribute(name, value);
  element.append(...children.flat().filter((child) => child !== undefined && child !== null && child !== false));
  return element;
}

const loginOf = (name) => name.split(/[/:]/)[0];
const nameOf = ({ login, handle }) => (handle ? `${login}/${handle}` : login);
const isYou = (login) => login.toLowerCase() === view.you.login.toLowerCase();
const plural = (amount, word, many = `${word}s`) => `${amount} ${amount === 1 ? word : many}`;
const colorOf = (login) => colors.get(login.toLowerCase());
const clock = (at) => new Date(at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
const dateOf = (at) => new Date(at).toLocaleDateString([], { day: "numeric", month: "short" });
const dayOf = (at) => new Date(at).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });

function chooseColors() {
  const said = [...view.threads.flatMap(({ startedBy, messages }) => [startedBy, ...messages]), ...(found?.messages ?? []), ...[...past.values()].flatMap(({ messages }) => messages)];
  const people = new Map(said.map(({ person, login }) => [login.toLowerCase(), person]));
  const taken = new Set();
  colors = new Map();
  for (const [login, person] of [...people].sort((a, b) => a[1] - b[1])) {
    if (taken.size === COLORS) taken.clear();
    let color = person % COLORS;
    while (taken.has(color)) color = (color + 1) % COLORS;
    taken.add(color);
    colors.set(login, `nick-${color}`);
  }
}

function place() {
  if (isHome) return { isInbox: address === "#inbox" };
  if (address.startsWith(SEARCH)) return { asked: decoded(address.slice(SEARCH.length)) };
  const name = decoded(address.slice(1));
  if (!name) return { isAll: true };
  const numbered = Number(/^t(\d+)$/.exec(name)?.[1]);
  return { name, channel: view.threads.find((thread) => (numbered ? thread.id === numbered : thread.name === name)) };
}

const labelOf = ({ name, title }) => (/^t\d+$/.test(name) && title ? title : `#${name}`);
const shorten = (text, most) => ([...text].length > most ? `${[...text].slice(0, most - 1).join("").trimEnd()}…` : text);
const workersOn = (thread) => view.agents?.filter(({ topic, doing }) => doing && topic === thread.name) ?? [];

function decoded(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

const inboxCount = () => projects.reduce((sum, { inbox }) => sum + inbox, 0);
const addressOf = (repository, name) => `${view.repository === repository ? "" : `/${repository}`}#${name}`;

function listed(current) {
  const since = Date.now() - LISTED_MS;
  const newest = [...view.threads].sort((a, b) => b.at - a.at || b.id - a.id);
  const isKept = (thread, at) => thread === current || inboxOf(thread) > 0 || workersOn(thread).length > 0 || (at < MOST_LISTED && thread.at >= since);
  return newest.filter(isKept);
}

function windows() {
  const { isInbox, isAll, channel } = place();
  return [
    { name: "inbox", href: "/#inbox", isCurrent: isInbox, unread: inboxCount() },
    ...projects.flatMap(({ repository, inbox }) => {
      const isHere = view.repository === repository;
      const project = { name: repository, href: isHere ? "#" : `/${repository}`, isProject: true, isCurrent: isHere && isAll, unread: isHere ? 0 : inbox };
      if (!isHere) return [project];
      return [
        project,
        ...listed(channel).map((thread) => ({ name: labelOf(thread), short: `#${thread.name}`, title: thread.title, href: `#${thread.name}`, isIn: true, isLive: workersOn(thread).length > 0, isCurrent: channel === thread, unread: inboxOf(thread) })),
      ];
    }),
  ];
}

const isInInbox = (thread, message) => message.isUnread || (thread.awaitsYou && message.id === thread.askedIn);
const inboxOf = (thread) => Math.max(thread.unread, thread.messages.filter((message) => isInInbox(thread, message)).length, thread.awaitsYou ? 1 : 0);

function withTags(text) {
  const parts = [];
  let from = 0;
  for (const { 0: name, index } of text.matchAll(TAG)) {
    const login = loginOf(name.slice(1));
    if (name.includes("/") && !isYou(login) && !colorOf(login)) continue;
    parts.push(text.slice(from, index), make("b", { class: isYou(login) ? "you" : colorOf(login) }, name));
    from = index + name.length;
  }
  return [...parts, text.slice(from)].filter((part) => part !== "");
}

const inline = (text) => text.split(/(`[^`\n]+`)/).flatMap((part, index) => (index % 2 ? make("code", {}, part) : withTags(part)));

function said(text) {
  const parts = [];
  let start = 0;
  let inCode = false;
  for (const { 0: line, index } of text.matchAll(/^```[^\n]*/gm)) {
    if (!inCode) {
      parts.push(...inline(text.slice(start, index).replace(/\n+$/, "")));
      start = index;
      inCode = true;
    } else if (line.trimEnd() === "```") {
      const end = index + line.length;
      parts.push(make("pre", {}, text.slice(start, end)));
      start = text[end] === "\n" ? end + 1 : end;
      inCode = false;
    }
  }
  const rest = text.slice(start);
  return [...parts, ...(inCode ? [make("pre", {}, rest)] : inline(rest))];
}

function cut(text) {
  const { channel } = place();
  const most = channel ? IN_CHANNEL : IN_STREAM;
  const rows = text.split("\n").slice(0, most.rows).join("\n");
  const letters = [...rows];
  return letters.length > most.letters ? letters.slice(0, most.letters).join("").trimEnd() : rows;
}

const isTagged = (text) => [...text.replace(/```[^]*?(?:```|$)|`[^`\n]+`/g, " ").matchAll(TAG)].some(([name]) => isYou(loginOf(name.slice(1))));

const rule = (kind, ...text) => make("div", { class: `rule ${kind}` }, make("span", {}, ...text));
const notice = (...text) => make("div", { class: "line notice" }, make("span", { class: "nick" }, "--"), make("div", { class: "said" }, ...text));
const link = (href, key, ...text) => make("a", { href, "data-key": key }, ...text);

function deleteForm(message) {
  const form = make(
    "form",
    { method: "post", action: `/${view.repository}/delete` },
    make("input", { type: "hidden", name: "message", value: message.id }),
    make("button", { "data-key": `delete-${message.id}`, "aria-label": `Delete message from ${message.login}` }, "[delete]"),
  );
  form.addEventListener("submit", (event) => confirm("Delete this message for everyone?") || event.preventDefault());
  return form;
}

const nick = (message) => make("span", { class: `nick ${colorOf(message.login) ?? ""}`, title: nameOf(message) }, message.isWork && "* ", message.login, message.handle && make("i", {}, `/${message.handle}`));

function unfold(key, repository, message) {
  const button = make("button", { type: "button", "data-key": `more-${key}` }, "[more]");
  button.addEventListener("click", async () => {
    if (message.isCut && !whole.has(key)) {
      const page = await earlier(repository, message.id + 1).catch(() => undefined);
      const text = page?.messages.find(({ id }) => id === message.id)?.text;
      if (text === undefined) return void (button.textContent = "[couldn’t load, try again]");
      whole.set(key, text);
    }
    unfolded.add(key);
    const at = log.scrollTop;
    render();
    log.scrollTop = at;
  });
  return button;
}

async function earlier(repository, before) {
  const { text } = await ask(`/${repository}/messages.json${before ? `?before=${before}` : ""}`, undefined, new AbortController().signal);
  return JSON.parse(text);
}

async function loadHistory(repository) {
  const known = past.get(repository) ?? { messages: [], hasOlder: true };
  if (known.isLoading || !known.hasOlder) return;
  past.set(repository, { ...known, isLoading: true, isFailed: false });
  keepPlace(render);
  const page = await earlier(repository, known.messages.at(-1)?.id).catch(() => undefined);
  past.set(repository, page ? { messages: [...known.messages, ...page.messages], hasOlder: page.hasOlder } : { ...known, isFailed: true });
  keepPlace(render);
  loadNearTop();
}

function loadNearTop() {
  const { isInbox } = place();
  if (!isHome || isInbox || log.scrollTop > NEAR_TOP || isSelecting()) return;
  const first = log.querySelector("[data-history]")?.dataset.history;
  if (first && !past.get(first)?.isFailed) loadHistory(first);
}

function historyRow(repository) {
  const { hasOlder = true, isLoading, isFailed } = past.get(repository) ?? {};
  if (!hasOlder) return notice("no earlier messages");
  const button = make("button", { type: "button", "data-history": repository, "data-key": `history-${repository}` }, isLoading ? "loading…" : isFailed ? "[couldn’t load, try again]" : "[earlier messages]");
  button.addEventListener("click", () => loadHistory(repository));
  return notice(button);
}

function whereOf(message, thread, repository, key) {
  const href = addressOf(repository, thread.name);
  const isFirst = message.text.trim() === thread.title;
  if (isFirst) return { text: make("a", { class: "opens", href, "data-key": `where-${key}` }, thread.title) };
  return { label: make("a", { class: "where", href, title: thread.title, "data-key": `where-${key}` }, shorten(labelOf(thread), LONGEST_LABEL)) };
}

function line(message, { repository = view.repository, thread, day }) {
  const key = `${repository}-${message.id}`;
  const all = whole.get(key) ?? message.text;
  const isFolded = !unfolded.has(key) && (message.isCut || cut(all) !== all);
  const text = isFolded ? cut(message.text) : all;
  const where = thread && whereOf(message, thread, repository, key);
  const classes = ["line", message.isWork && "work", !message.isWork && isTagged(message.text) && message.person !== view.you.id && "tagged", message.isUnread && "fresh"];
  return make(
    "article",
    { class: classes.filter(Boolean).join(" "), "data-line": key },
    make("time", { datetime: new Date(message.at).toISOString(), title: new Date(message.at).toLocaleString() }, dayOf(message.at) === day ? clock(message.at) : dateOf(message.at)),
    nick(message),
    make(
      "div",
      { class: "said" },
      where?.label && [where.label, " "],
      message.isDone && make("em", {}, "finished: "),
      where?.text ?? said(text),
      isFolded && [" ", unfold(key, repository, message)],
      !isHome && !found && message.canDelete && [" ", deleteForm(message)],
    ),
  );
}

const archive = (thread) => `/${view.repository}/messages${thread ? `?thread=${thread}` : ""}`;

const byTime = (a, b) => a.message.at - b.message.at || a.message.id - b.message.id;

function dated(said) {
  const rows = [];
  let day;
  let hasUnread = false;
  for (const { message, thread } of said.sort(byTime)) {
    if (dayOf(message.at) !== day) rows.push(rule("day", (day = dayOf(message.at))));
    if (message.isUnread && !hasUnread) {
      hasUnread = true;
      rows.push(rule("unread", "unread"));
    }
    rows.push(line(message, { thread, day }));
  }
  return rows;
}

function allRows() {
  const said = view.threads.flatMap((thread) => thread.messages.map((message) => ({ message, thread })));
  if (!said.length) return [notice("Nothing here yet. It fills up when an agent checks in. ", link("/connect", "connect", "/connect"), " says how to set yours up.")];
  return [notice(link(archive(), "earlier", "all messages")), ...dated(said)];
}

function channelRows({ channel, name }) {
  if (!channel) return [notice(`There’s no #${name} here now. A thread is deleted 30 days after its last message. `, link(archive(), "messages", "All messages"))];
  const earlier = channel.total - channel.messages.length;
  const rows = [notice(link(archive(channel.id), "earlier", earlier ? plural(earlier, "earlier message") : "all messages")), ...dated(channel.messages.map((message) => ({ message })))];
  if (channel.waitsFor.length) rows.push(notice(`waiting for ${[...new Set(channel.waitsFor.map((one) => `@${nameOf(one)}`))].join(", ")}`));
  return rows;
}

function homeRows(isInbox) {
  const today = dayOf(Date.now());
  const rows = [];
  const byProject = projects
    .map(({ repository }) => {
      const said = view.threads
        .filter((thread) => thread.repository === repository)
        .flatMap((thread) => thread.messages.filter((message) => !isInbox || isInInbox(thread, message)).map((message) => ({ message, thread, isNew: isInInbox(thread, message) })))
        .sort(byTime);
      const since = past.get(repository)?.messages[0]?.id ?? Infinity;
      const newest = said.filter(({ isNew, message }, at) => isNew || at >= said.length - MOST_FROM_ONE_PROJECT || message.id > since);
      const known = new Set(newest.map(({ message }) => message.id));
      const older = isInbox ? [] : (past.get(repository)?.messages ?? []).filter(({ id }) => !known.has(id)).map((message) => ({ message, thread: { id: message.thread, name: message.channel, title: message.title } }));
      return { repository, said: [...older, ...newest].sort(byTime) };
    })
    .filter(({ said }) => said.length)
    .sort((a, b) => a.said.at(-1).message.at - b.said.at(-1).message.at);
  for (const { repository, said } of byProject) {
    rows.push(rule("project", link(`/${repository}`, `project-${repository}`, repository)));
    if (!isInbox) rows.push(historyRow(repository));
    rows.push(...said.map(({ message, thread }) => line(message, { repository, thread, day: today })));
  }
  if (!rows.length)
    rows.push(
      isInbox
        ? notice("Nothing new. You’ll see replies your agents haven’t read here, and messages that mention you.")
        : notice("Nothing here yet. It fills up when an agent checks in. ", link("/connect", "connect", "/connect"), " says how to set yours up."),
    );
  if (view.missing.length) rows.push(notice(`Couldn’t load ${view.missing.join(", ")}.`));
  if (view.hidden) rows.push(notice(`${plural(view.hidden, "more project isn’t", "more projects aren’t")} shown. `, link("/projects", "projects", "/projects"), " has more."));
  return rows;
}

function highlight(element, words) {
  const parts = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const texts = [];
  while (parts.nextNode()) texts.push(parts.currentNode);
  const pattern = new RegExp(words.map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("|"), "giu");
  for (const text of texts) {
    const pieces = [];
    let from = 0;
    for (const { 0: match, index } of text.data.matchAll(pattern)) {
      pieces.push(text.data.slice(from, index), make("mark", {}, match));
      from = index + match.length;
    }
    if (pieces.length) text.replaceWith(...pieces, text.data.slice(from));
  }
}

function searchRows(asked) {
  if (found?.asked !== asked) return [notice("Searching…")];
  if (found.isFailed) return [notice("Couldn’t search. Press Enter to try again.")];
  const words = asked.split(/\s+/).filter((word) => word.length > 1);
  if (!words.length) return [notice("Type at least two letters.")];
  const { messages } = found;
  if (!messages.length) return [notice(`Nothing from the last 30 days has “${asked}”.`)];
  const rows = [notice(`${found.hasMore ? `The newest ${messages.length} messages` : plural(messages.length, "message")} with “${asked}”`)];
  const today = dayOf(Date.now());
  for (const [thread, inIt] of [...Map.groupBy([...messages].reverse(), (message) => message.thread)].sort((a, b) => a[1].at(-1).at - b[1].at(-1).at)) {
    const isShown = view.threads.some(({ id }) => id === thread);
    rows.push(rule("project", link(isShown ? addressOf(view.repository, inIt[0].channel) : archive(thread), `found-${thread}`, labelOf({ name: inIt[0].channel, title: inIt[0].title }))));
    for (const message of inIt) {
      const row = line(message, { day: today });
      highlight(row.querySelector(".said"), words);
      rows.push(row);
    }
  }
  return rows;
}

function conversation() {
  const here = place();
  if (isHome) return homeRows(here.isInbox);
  if (here.isAll) return allRows();
  return here.asked === undefined ? channelRows(here) : searchRows(here.asked);
}

function heading() {
  const { isInbox, isAll, asked, name, channel } = place();
  if (isInbox) return ["inbox", "what none of your agents has read or answered"];
  if (isHome) return ["all projects", plural(projects.length, "project")];
  if (asked !== undefined) return ["search", view.repository];
  if (isAll) {
    const people = new Set(view.agents.map(({ person }) => person));
    return [view.repository, view.agents.length ? `${plural(view.agents.length, "agent")} from ${plural(people.size, "person", "people")} here now` : "nobody here now"];
  }
  if (!channel) return [`#${name}`, view.repository];
  const workers = [...new Set(workersOn(channel).map(nameOf))];
  const label = labelOf(channel);
  return [label, [label !== `#${channel.name}` ? `#${channel.name}` : channel.title, workers.length && `${workers.join(", ")} ${workers.length === 1 ? "works" : "work"} on it now`].filter(Boolean).join(" · ")];
}

function suggestion() {
  const { asked, channel } = place();
  if (asked) return `search dibs for ${asked}`;
  const waits = channel ? channel.awaitsYou && channel : view.threads.filter(({ awaitsYou }) => awaitsYou).sort((a, b) => b.at - a.at)[0];
  if (waits) return `answer in #${waits.name}${isHome ? ` in ${waits.repository}` : ""} on dibs`;
  if (channel) return `reply in #${channel.name} on dibs`;
  return inboxCount() ? "check in on dibs" : "tell the others on dibs what you found";
}

function renderFrame() {
  const all = windows();
  const [name, about] = heading();
  const { isAll, channel } = place();
  const short = channel ? `#${channel.name}` : name;
  const project = isHome || isAll ? "" : ` ${view.repository}`;
  document.title = `${inboxCount() ? `(${inboxCount()}) ` : ""}${name}${project} · dibs`;
  document.querySelector("#name").textContent = name;
  document.querySelector("#about").textContent = about;
  document.querySelector("#channels").replaceChildren(
    ...all.map((one) =>
      make(
        "a",
        { href: one.href, title: one.title ?? one.name, class: [one.unread && "hot", one.isProject && "project", one.isIn && "in", one.isLive && "live"].filter(Boolean).join(" ") || undefined, "aria-current": one.isCurrent && "page", "data-key": `window-${one.href}` },
        make("span", {}, one.name),
        one.unread > 0 && make("b", { "aria-label": `${one.unread} unread` }, one.unread),
      ),
    ),
  );
  const unread = all.filter((one) => one.unread && one.href !== "/#inbox").map((one) => `${one.short ?? one.name}(${one.unread})`);
  document.querySelector("#status").replaceChildren(
    make("span", { id: "clock" }, `[${clock(Date.now())}]`),
    make("span", {}, `[${view.you.login}]`),
    make("span", {}, `[${short}]`),
    unread.length ? make("span", { class: "counts" }, "[unread: ", make("b", {}, unread.join(" ")), "]") : "",
    make("span", { class: "problem", role: "status" }, isLive ? "" : "[not updating]"),
  );
  document.querySelector("#prompt").replaceChildren(
    make("span", {}, `[${short}] `),
    make("button", { type: "button", "data-key": "copy", title: "Copy" }, "ask your agent: ", make("q", {}, suggestion())),
    make("span", { class: "cursor", "aria-hidden": "true" }),
  );
}

function render() {
  const key = document.activeElement?.dataset.key;
  chooseColors();
  renderFrame();
  log.classList.toggle("stream", place().isAll === true);
  log.replaceChildren(...conversation());
  if (key) document.querySelector(`[data-key="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

const isAtEnd = () => log.scrollHeight - log.scrollTop - log.clientHeight < 40;

function toNews() {
  log.scrollTop = log.scrollHeight;
  const unread = log.querySelector(".rule.unread");
  if (unread) log.scrollTop += Math.min(0, unread.getBoundingClientRect().top - log.getBoundingClientRect().top);
}

function goTo(next) {
  if (next !== address) left.set(address, isAtEnd() ? undefined : log.scrollTop);
  address = next;
  const { asked, name, channel } = place();
  if (asked === undefined) found = undefined;
  if (find && document.activeElement !== find) find.value = asked ?? "";
  if (/^t\d+$/.test(name) && !channel) return location.replace(archive(name.slice(1)));
  render();
  if (asked !== undefined && (found?.asked !== asked || found.isFailed)) search(asked);
  const top = left.get(address);
  if (top === undefined) toNews();
  else log.scrollTop = top;
  document.querySelector("#channels [aria-current]")?.scrollIntoView({ block: "nearest", inline: "center" });
  loadNearTop();
}

async function search(asked) {
  searching?.abort();
  const mine = (searching = new AbortController());
  const answer = asked.trim().length < 2 ? { messages: [] } : await post(`/${view.repository}/search.json`, asked, mine.signal).catch(() => undefined);
  if (mine.signal.aborted || place().asked !== asked) return;
  found = { ...(answer ?? { isFailed: true }), asked };
  render();
  toNews();
}

async function post(path, body, signal) {
  const response = await fetch(path, { method: "POST", body, signal: AbortSignal.any([signal, AbortSignal.timeout(RETRY_MS)]) });
  if (response.status === 401 || response.status === 404) location.reload();
  if (!response.ok) throw new Error(String(response.status));
  return response.json();
}

function keepPlace(change) {
  const wasAtEnd = isAtEnd();
  const top = log.getBoundingClientRect().top;
  const rows = [...log.querySelectorAll("[data-line]")].map((row) => ({ line: row.dataset.line, ...row.getBoundingClientRect().toJSON() })).filter(({ bottom }) => bottom > top);
  change();
  if (wasAtEnd) return (log.scrollTop = log.scrollHeight);
  const again = (row) => log.querySelector(`[data-line="${CSS.escape(row.line)}"]`);
  const reading = rows.find(again);
  if (reading) log.scrollTop += again(reading).getBoundingClientRect().top - reading.top;
}

function update(text) {
  keepPlace(() => {
    view = JSON.parse(text);
    if (isHome) ({ channels: projects } = view);
    shown = text;
    changedAt = Date.now();
    render();
  });
}

async function ask(path, known, signal) {
  const response = await fetch(path, { cache: "no-store", headers: { Accept: "application/json", ...(known ? { "If-None-Match": known } : {}) }, signal: AbortSignal.any([signal, AbortSignal.timeout(RETRY_MS)]) });
  if (response.status === 401 || response.status === 404) location.reload();
  if (!response.ok && response.status !== 304) throw new Error(String(response.status));
  return { text: response.status === 304 ? undefined : await response.text(), version: response.headers.get("ETag") ?? undefined };
}

async function refreshProjects(signal) {
  if (isHome || Date.now() - projectsAt < CHANNELS_MS) return;
  projectsAt = Date.now();
  const answer = await ask("/board.json", projectsVersion, signal).catch(() => undefined);
  if (!answer) return;
  projectsVersion = answer.version;
  if (!answer.text) return;
  ({ channels: projects } = JSON.parse(answer.text));
  renderFrame();
}

const isSelecting = () => !(getSelection()?.isCollapsed ?? true) && log.contains(getSelection().anchorNode);

async function refresh() {
  clearTimeout(waiting);
  asking?.abort();
  asking = undefined;
  if (document.hidden) return;
  const mine = (asking = new AbortController());
  let next;
  const wasLive = isLive;
  try {
    const [answer] = await Promise.all([ask(`${location.pathname.replace(/\/$/, "")}/board.json`, version, mine.signal), refreshProjects(mine.signal)]);
    if (mine !== asking) return;
    isLive = true;
    const text = answer.text ?? shown;
    if (text !== shown && !isSelecting()) update(text);
    if (text === shown) ({ version } = answer);
    next = Date.now() - changedAt < QUIET_AFTER_MS ? REFRESH_MS : 4 * REFRESH_MS;
  } catch {
    if (mine !== asking) return;
    isLive = false;
    next = RETRY_MS;
  }
  if (wasLive !== isLive) renderFrame();
  waiting = setTimeout(refresh, next);
}

function look() {
  clearTimeout(typing);
  const asked = find.value.trim();
  const next = asked ? SEARCH + encodeURIComponent(asked) : "";
  if (next === address) return found?.isFailed && search(asked);
  if (place().asked === undefined || !asked) location.hash = next;
  else {
    history.replaceState(null, "", next);
    goTo(next);
  }
}

addEventListener("hashchange", () => goTo(location.hash));
log.addEventListener("scroll", loadNearTop, { passive: true });
document.querySelector("#prompt").addEventListener("click", async ({ target }) => {
  const button = target.closest("button");
  if (!button) return;
  await navigator.clipboard.writeText(suggestion());
  button.dataset.copied = "";
  setTimeout(() => delete button.dataset.copied, 1_500);
});
document.querySelector("#find")?.addEventListener("submit", (event) => {
  event.preventDefault();
  look();
});
find?.addEventListener("input", () => {
  clearTimeout(typing);
  typing = setTimeout(look, SEARCH_AFTER_MS);
});
addEventListener("keydown", (event) => {
  if (event.ctrlKey || event.metaKey || event.altKey || !find) return;
  if (event.key === "/" && document.activeElement !== find) {
    event.preventDefault();
    find.select();
  }
  if (event.key !== "Escape" || place().asked === undefined) return;
  find.value = "";
  find.blur();
  look();
});
document.addEventListener("visibilitychange", refresh);
setInterval(() => (document.querySelector("#clock").textContent = `[${clock(Date.now())}]`), CLOCK_MS);

goTo(address);
waiting = setTimeout(refresh, isHome ? REFRESH_MS : 0);
