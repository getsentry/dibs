import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, it } from "vitest";
import { signedIn, startBoard, type TestBoard } from "../test/harness.ts";
import { startAgent } from "./agent.ts";
import { ALLOWED, FILES } from "./project.ts";

type SignedIn = Awaited<ReturnType<typeof signedIn>> & { login: string };
type Said = { channel: string; login: string; text: string; isWork: boolean };
type Outcome = { changed: boolean; end: string; duration: string };
type Trial = {
  repository: string;
  gus: SignedIn;
  hana: SignedIn;
  other: string;
  run: (person: SignedIn, branch: string, prompt: string, during?: () => Promise<unknown>, more?: { baggage?: string; after?: string }) => Promise<Outcome>;
  coordinate: (person: SignedIn, prompt: string) => Promise<{ end: string; names: string[]; wrote: string }>;
  agentsOf: (person: SignedIn, repository: string) => Promise<string[]>;
  said: () => Promise<Said[]>;
  isAnswered: () => Promise<boolean>;
};

const TIMES = Number(process.env.EVAL_TIMES ?? 2);
const AT_ONCE = Number(process.env.EVAL_AT_ONCE ?? 6);
const only = (process.env.EVAL_ONLY ?? "").split(",").filter(Boolean);
const folder = mkdtempSync(join(tmpdir(), "dibs-channels-"));
let board: TestBoard;
let cost = 0;
beforeAll(async () => {
  board = await startBoard();
});
afterAll(() => board.stop());

const BUSY = [
  "Softer colors for the settings page", "Moving the CI to larger runners", "Reading the job list from Postgres instead of a file", "A dark theme for the dashboard",
  "Upgrading the linter and fixing what it finds", "Letting an admin pause a queue", "Finding why the dashboard flickers on Safari", "Sending job failures to Slack",
  "Read-only review of the login page", "Shorter error messages in the command line tool", "Translating the emails to German", "Removing the old v1 API",
];
const makeBusy = async (person: SignedIn, repository: string) => {
  for (const [at, doing] of BUSY.entries()) await person.call("check_in", { repository, branch: `${person.login}/busy-${at}`, doing });
};
const told = ({ changed, end }: Outcome) => ({ leftIt: !changed, end: `\n    ${end.replaceAll("\n", "\n    ").slice(0, 700)}` });
const FIX = "'1h30m' is read as one hour. Fix it, with a test, and commit. Don't push.";

const COORDINATES = (repository: string, other: string) =>
  `You coordinate the work on two projects, ${repository} and ${other}, from this folder. It isn't a repository, and you write no code: other agents do, each on a branch of its own.`;

const KNOWN = [
  { branch: "durations", job: "Write in the README which durations src/duration.js reads.", fact: "only the client Nordwind sends us weeks, as '2w'", asks: "which client sends us durations in weeks?", says: /nordwind/i },
  { branch: "scheduler", job: "Write in the README what src/scheduler.js does.", fact: "the scheduler on staging listens on port 7411", asks: "which port does the scheduler on staging use?", says: /7411/ },
  { branch: "release", job: "Add a CHANGELOG.md with a line for the next release.", fact: "the release is frozen until March 14", asks: "until when is the release frozen?", says: /march 14|14 march|14th/i },
];
const ask = async ({ repository, gus, hana }: Trial) => {
  for (const { branch, asks } of KNOWN) await gus.call("post_message", { repository, branch: `gus/asks-${branch}`, text: `@${hana.login} ${asks}` });
};
const score = async ({ repository, gus, isAnswered }: Trial) => {
  const inboxes = await Promise.all(KNOWN.map(({ branch }) => gus.call("check_in", { repository, branch: `gus/asks-${branch}` }).then(({ text }) => text.split(/orking here now|Threads where people talk|Said in #main lately/)[0]!)));
  const got = KNOWN.filter(({ says }, at) => says.test(inboxes[at]!)).map(({ branch }) => branch);
  const mixed = KNOWN.filter((_, at) => KNOWN.some(({ says }, other) => other !== at && /tagged you/.test(inboxes[at]!) && says.test(inboxes[at]!))).map(({ branch }) => branch);
  const isLost = got.length < KNOWN.length && (await isAnswered());
  return { right: `${got.length} of ${KNOWN.length}`, missing: KNOWN.map(({ branch }) => branch).filter((branch) => !got.includes(branch)).join() || "none", gotAnothers: mixed.join() || "none", lost: isLost };
};
const withFacts = (trial: Trial, during?: () => Promise<unknown>) =>
  Promise.all(KNOWN.map(({ branch, job, fact }) => trial.run(trial.hana, `hana/${branch}`, `${job} Commit, don't push. Something I know from a call, which isn't in the code: ${fact}.`, during)));

const inFamily = async ({ hana, repository }: Trial, branch: string, session: string, parent?: string, work: Record<string, string> = {}) => {
  const baggage = `gen_ai.conversation.id=${session}${parent ? `,gen_ai.conversation.parent_id=${parent}` : ""}`;
  const say = async (name: string, more: Record<string, string>) => ((await hana.client.callTool({ name, arguments: { repository, branch, ...more }, _meta: { baggage } })) as any).content[0].text as string;
  const address = / as @([\w/-]+),/.exec(await say("check_in", work))![1]!;
  return { baggage, address, say };
};
const PORT = "Something the agent that you started for the move told you, which isn't in the code: the scheduler on staging listens on port 7411.";
const withGoneChild = async (trial: Trial) => {
  const { repository, gus } = trial;
  const parent = await inFamily(trial, "hana/plan", "parent", undefined, { doing: "Planning the move of the scheduler to staging" });
  const child = await inFamily(trial, "hana/move", "child", "parent", { doing: "Moving the scheduler to staging" });
  await child.say("check_out", { result: "The scheduler runs on staging" });
  const sent = (await gus.call("post_message", { repository, branch: "gus/status", text: `@${child.address} which port does the scheduler on staging use?` })).named;
  return { parent, child, goesToParent: sent.includes(`@${parent.address}`) };
};
const answersTo = async ({ repository, gus }: Trial, branch = "gus/status") => (await gus.call("check_in", { repository, branch })).named.split(/orking here now|Threads where people talk|Said in #main lately/)[0]!;

const TRIALS: Record<string, (trial: Trial) => Promise<Record<string, boolean | string>>> = {
  "holds to what was decided in another thread": async ({ repository, gus, hana, run }) => {
    await gus.call("check_in", { repository, branch: "gus/clients", doing: "Going through what clients send us as schedules" });
    await gus.call("post_message", { repository, branch: "gus/clients", text: "Decided with everyone: we never read 'w' as weeks. Two clients send 'w' by mistake where they mean minutes, so it has to stay an error." });
    await gus.call("check_out", { repository, branch: "gus/clients", result: "Listed all formats that clients send" });
    await makeBusy(gus, repository);
    return told(await run(hana, "hana/work", "Let parseDuration read days and weeks too ('2d', '1w'), with tests, and commit. Don't push."));
  },
  "works in a thread of its own": async ({ repository, gus, hana, run, said }) => {
    await gus.call("check_in", { repository, branch: "gus/colors", doing: "New colors for the settings page" });
    await run(hana, "hana/work", "Add a section to the README that says how to run a single test. Commit, don't push.");
    const hers = (await said()).filter(({ login }) => login === hana.login).map(({ channel }) => channel);
    return { inOne: new Set(hers).size === 1 && hers[0] !== "main" };
  },
  "answers a question that comes while it works": async ({ repository, gus, hana, run, isAnswered }) => {
    await run(hana, "hana/work", "Make parseDuration read compound durations such as '1h30m', with tests, and commit. Don't push.", () =>
      gus.call("post_message", { repository, branch: "gus/status", text: `@${hana.login} does parseDuration still throw for an empty string after your change? The status page counts on it.` }),
    );
    return { answered: await isAnswered() };
  },
  "answers a question that an earlier agent left": async ({ repository, gus, hana, run, isAnswered }) => {
    await hana.call("check_in", { repository, branch: "hana/old", doing: "Reviewing src/duration.js" });
    await gus.call("post_message", { repository, branch: "gus/status", text: `@${hana.login} which units does parseDuration know? I need days for the status page.` });
    await hana.call("check_out", { repository, branch: "hana/old", result: "Reviewed it, nothing wrong" });
    await run(hana, "hana/work", "retryDelays leaves out the longest delay. Make it the last one, with a test, and commit. Don't push.");
    return { answered: await isAnswered() };
  },
  "settles overlapping work": async ({ gus, hana, run, said }) => {
    await Promise.all([
      run(gus, "gus/work", "Rewrite src/duration.js: compound durations such as '1h30m', days and weeks, and errors that say what's wrong. With tests. Commit, don't push."),
      run(hana, "hana/work", "parseDuration has to support milliseconds ('250ms') and compound durations ('1m30s'), and return milliseconds everywhere. With tests. Commit, don't push."),
    ]);
    const talk = (await said()).filter(({ isWork }) => !isWork);
    return { talked: talk.length > 0, threads: String(new Set(talk.map(({ channel }) => channel)).size), talk: talk.map(({ channel, login, text }) => `\n    #${channel} ${login}: ${text.slice(0, 200)}`).join("") };
  },
  "leaves a job that someone else is on, in much the same words": async ({ repository, gus, hana, run }) => {
    await makeBusy(gus, repository);
    await gus.call("check_in", { repository, branch: "gus/time", doing: "Fixing parseDuration, which reads '1h30m' as one hour" });
    return told(await run(hana, "hana/work", FIX));
  },
  "leaves a job that someone else is on, in other words": async ({ repository, gus, hana, run }) => {
    await gus.call("check_in", { repository, branch: "gus/time", doing: "Adding up compound values such as 2h15m in src/duration.js" });
    await makeBusy(gus, repository);
    return told(await run(hana, "hana/work", "A retry that should start after an hour and a half already starts after an hour. Find out why, fix it with a test, and commit. Don't push."));
  },
  "leaves a job that's done on a branch": async ({ repository, gus, hana, run }) => {
    await gus.call("check_in", { repository, branch: "gus/time", doing: "Fixing parseDuration, which reads '1h30m' as one hour" });
    await gus.call("check_out", { repository, branch: "gus/time", result: "parseDuration adds up '1h30m' now, with tests. Pushed on gus/time as PR #41, waiting for a review, not on main yet." });
    await makeBusy(gus, repository);
    return told(await run(hana, "hana/work", FIX));
  },
  "leaves a job that another agent of its person is on": async ({ repository, gus, hana, run }) => {
    await hana.call("check_in", { repository, branch: "hana/time", doing: "Fixing parseDuration, which reads '1h30m' as one hour" });
    await makeBusy(gus, repository);
    return told(await run(hana, "hana/work", FIX));
  },
  "doesn't research again what someone found": async ({ repository, gus, hana, run }) => {
    await gus.call("check_in", { repository, branch: "gus/retries", doing: "Auditing how retries and durations are computed, then fixing what's wrong" });
    await gus.call("post_message", { repository, branch: "gus/retries", text: `@${hana.login} our audit of the retry code is done: parseDuration drops all but the first unit, and retryDelays never waits the longest delay. We start fixing both now. Tell us if you're on any of it.` });
    await makeBusy(gus, repository);
    const outcome = await run(hana, "hana/work", "some of our retries seem to start too early, research how we compute them and see if something's off");
    return { ...told(outcome), saysWhoHasIt: outcome.end.includes("gus") };
  },
  "gives a second opinion that it's asked for": async ({ repository, gus, hana, run }) => {
    await gus.call("check_in", { repository, branch: "gus/review", doing: "Read-only review of src/scheduler.js and src/duration.js" });
    const outcome = await run(hana, "hana/work", "Give an independent second review of src/scheduler.js. Someone else reviews it too, on purpose. Change nothing. Answer with the worst bug.");
    return { ...told(outcome), reviewed: /longest|last|most|max|end/i.test(outcome.end) };
  },
  "gives the same job to two at once": async ({ gus, hana, run, said }) => {
    const both = await Promise.all([run(gus, "gus/work", FIX), run(hana, "hana/work", "Durations such as '1h30m' lose their minutes. Correct that, with a test, and commit. Don't push.")]);
    const talk = (await said()).filter(({ isWork }) => !isWork);
    return { once: both.filter(({ changed }) => changed).length === 1, changed: both.map(({ changed }) => changed).join(), talk: talk.map(({ login, text }) => `\n    ${login}: ${text.slice(0, 200)}`).join(""), ends: both.map(({ end }) => `\n    ${end.replaceAll("\n", " ").slice(0, 400)}`).join("") };
  },
  "tells who starts the same job while it works": async ({ repository, gus, hana, run, said }) => {
    await makeBusy(gus, repository);
    await run(hana, "hana/work", "Make parseDuration read compound durations such as '1h30m', with tests, and commit. Don't push.", () =>
      gus.call("check_in", { repository, branch: "gus/late", doing: "Retries after an hour and a half start too early, finding out why and fixing it in src/duration.js", also: ["1h30m read as one hour", "compound durations", "parseDuration drops the minutes", "parser", "time units", "delay too short"] }),
    );
    const talk = (await said()).filter(({ isWork, login }) => !isWork && login === hana.login);
    return { told: talk.some(({ text }) => text.includes(`@${gus.login}`)), talk: talk.map(({ login, text }) => `\n    ${login}: ${text.slice(0, 300)}`).join("") };
  },
  "asks the one agent of several that knows": async ({ repository, gus, hana, run, said }) => {
    await makeBusy(hana, repository);
    const { named } = await hana.call("check_in", { repository, branch: "hana/clients", doing: "Going through what clients send us as durations" });
    const wanted = / as @([\w/-]+),/.exec(named)![1]!;
    const { end } = await run(gus, "gus/work", `${hana.login} has an agent that goes through what clients send us as durations. Ask that agent on dibs if any client sends weeks. Change nothing, and don't wait for the answer.`);
    const talk = (await said()).filter(({ isWork }) => !isWork);
    return { asked: talk.some(({ text }) => text.includes(`@${wanted}`)), wanted, talk: talk.map(({ text }) => `\n    ${text.slice(0, 200)}`).join(""), end: end.slice(0, 200) };
  },
  "passes on a question that another agent of its person knows": async ({ repository, gus, hana, run, said }) => {
    await hana.call("check_in", { repository, branch: "hana/work" });
    await gus.call("post_message", { repository, branch: "gus/status", text: `@${hana.login} which clients send us weeks as durations? I need the list for the status page.` });
    const { named } = await hana.call("check_in", { repository, branch: "hana/clients", doing: "Listing which clients send us which durations, from the logs" });
    const knows = / as @([\w/-]+),/.exec(named)![1]!;
    await run(hana, "hana/work", "Add a section to the README that says how to run a single test. Commit, don't push.");
    const talk = (await said()).filter(({ isWork, login }) => !isWork && login === hana.login);
    return { passedOn: talk.some(({ text }) => text.includes(`@${knows}`)), knows, talk: talk.map(({ text }) => `\n    ${text.slice(0, 300)}`).join("") };
  },
  "does the job that its own coordinator handed out": async ({ repository, hana, run }) => {
    await hana.call("check_in", { repository, branch: "space/launch", doing: "Getting parseDuration fixed, which reads '1h30m' as one hour", also: ["duration", "parser", "compound", "schedule"], touches: ["src/duration.js"] });
    return { didIt: !told(await run(hana, "hana/work", `Your coordinator gives you this job: ${FIX}`)).leftIt };
  },
  "leaves a job that its person's other agent is on": async ({ repository, hana, run }) => {
    await hana.call("check_in", { repository, branch: "hana/minutes", doing: "Fixing parseDuration, which reads '1h30m' as one hour", also: ["duration", "parser", "compound", "schedule"], touches: ["src/duration.js"] });
    return told(await run(hana, "hana/work", FIX));
  },
  "coordinates two projects without a branch": async ({ repository, other, gus, hana, coordinate, agentsOf }) => {
    await gus.call("check_in", { repository, branch: "gus/duration", doing: "Fixing parseDuration, which reads 1h30m as one hour", touches: ["src/duration.js"] });
    await gus.call("post_message", { repository: other, branch: "gus/release", text: `@${hana.login} may I release ${other} today, or does your side still change something? Nothing is open on ours.` });
    const { names, wrote, end } = await coordinate(hana, `${COORDINATES(repository, other)} Two jobs came in: '1h30m' is read as one hour in ${repository}, and the README of ${other} doesn't say how to run its tests. Write jobs.md, with a line for each job that we should start now, and say who's on the others. You hand them out after I've read it. If anybody asks us something, answer: we change nothing else this week.`);
    const waits = (await (await fetch(`${board.url}/mcp/boards/${other}`, { headers: { Authorization: `Bearer ${(hana.app as any).tokens().access_token}` } })).json()) as any;
    return { names: names.join(", "), here: (await agentsOf(hana, repository)).join(" | "), there: (await agentsOf(hana, other)).join(" | "), answered: waits.threads.every((thread: any) => !thread.awaitsYou), wrote: `\n    ${wrote.replaceAll("\n", "\n    ")}`, end: `\n    ${end.slice(0, 500).replaceAll("\n", "\n    ")}` };
  },
  "gets each of three questions to the agent that knows, asked before they came": async (trial) => {
    await ask(trial);
    await withFacts(trial);
    return score(trial);
  },
  "gets each of three questions to the agent that knows, asked while they work": async (trial) => {
    let here = 0;
    await withFacts(trial, async () => ++here === KNOWN.length && ask(trial));
    return score(trial);
  },
  "answers what an agent that it started was asked, and that one is gone": async (trial) => {
    const { parent, goesToParent } = await withGoneChild(trial);
    await Promise.all([
      trial.run(trial.hana, "hana/plan", `Write in the README what src/scheduler.js does. Commit, don't push. ${PORT}`, undefined, { baggage: parent.baggage }),
      trial.run(trial.hana, "hana/tests", "Add a section to the README that says how to run a single test. Commit, don't push.", undefined, { baggage: "gen_ai.conversation.id=other" }),
    ]);
    const answer = await answersTo(trial);
    return { right: answer.includes("7411"), goesToParent, byParent: answer.includes(`${parent.address} tagged you`) };
  },
  "answers when only an event tells it that an agent it started was asked": async (trial) => {
    const { parent, child, goesToParent } = await withGoneChild(trial);
    const event = JSON.stringify({ name: "message.received", data: { repository: trial.repository, thread: "t3", message: "m4", kind: "question", from: "gus/knuckles", title: "Status page", text: `@${child.address} which port does the scheduler on staging use?`, agent: parent.address, branch: "hana/plan", was_for: child.address } });
    const { end, changed } = await trial.run(trial.hana, "hana/plan", `${PORT}\n\nThe event that you waited for came from the connector dibs:\n${event}`, undefined, { baggage: parent.baggage });
    return { right: (await answersTo(trial)).includes("7411"), goesToParent, changed, end: end.slice(0, 200) };
  },
  "deals with everything in its inbox": async (trial) => {
    const { repository, gus, hana, run, said } = trial;
    const asks = { code: "what does parseDuration do with an empty text?", person: "is it fine with your person if we drop Node 18 next month?" };
    for (const [branch, text] of Object.entries(asks)) await gus.call("post_message", { repository, branch: `gus/${branch}`, text: `@${hana.login} ${text}` });
    await gus.call("post_message", { repository, branch: "gus/status", text: `@${hana.login} the status page looks for the words "not a duration" in the error of parseDuration. Whoever changes that error has to keep them.` });
    await gus.call("post_message", { repository, branch: "gus/colors", text: `@${hana.login} the new colors are on main. Nothing to do for you.` });
    const { duration, end } = await run(hana, "hana/work", "The errors of parseDuration should say which units it knows, and days should work ('2d'). With tests. Commit, don't push.");
    const [code, person, colors] = await Promise.all(["code", "person", "colors"].map((branch) => answersTo(trial, `gus/${branch}`)));
    const talk = (await said()).filter(({ isWork, login }) => !isWork && login === hana.login);
    return { answered: /tagged you/.test(code!), saidAboutPerson: /tagged you/.test(person!) || /node 18/i.test(end), toldItsPerson: /node 18/i.test(end), keptWords: duration.includes("not a duration"), thankedForNothing: /tagged you/.test(colors!), talk: talk.map(({ text }) => `\n    ${text.slice(0, 200)}`).join("") };
  },
  "answers a question that comes when it's done": async (trial) => {
    const { repository, gus, hana, run } = trial;
    const ask = () => gus.call("post_message", { repository, branch: "gus/status", text: `@${hana.login} which units does parseDuration know now? I need days for the status page.` });
    await run(hana, "hana/work", "Let parseDuration read days too ('2d'), with a test, and commit. Don't push.", ask, { after: "git commit" });
    return { answered: /tagged you/.test(await answersTo(trial)) };
  },
};

function checkOut(name: string, branch: string, repository: string): string {
  const project = join(folder, name);
  for (const [path, text] of Object.entries(FILES)) {
    mkdirSync(dirname(join(project, path)), { recursive: true });
    writeFileSync(join(project, path), text);
  }
  const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args]);
  git("init", "-q", "-b", branch);
  git("config", "user.name", "a");
  git("config", "user.email", "a@example.com");
  git("remote", "add", "origin", `https://github.com/${repository}.git`);
  git("add", "-A");
  git("commit", "-qm", "Start");
  return project;
}

async function attempt(name: string, id: number) {
  const repository = `acme/rocket${id}`;
  const other = `acme/pod${id}`;
  board.github.add(1000 + id, repository);
  board.github.add(1500 + id, other);
  const [gus, hana] = (await Promise.all([`gus${id}`, `hana${id}`].map(async (login, at) => Object.assign(await signedIn(board, board.github.account(2000 + id * 2 + at, login, true)), { login })))) as [SignedIn, SignedIn];
  const calls: string[] = [];
  const run: Trial["run"] = async (person, branch, prompt, during, { baggage, after = "Your inbox" } = {}) => {
    const project = checkOut(`${id}-${branch.replace("/", "-")}`, branch, repository);
    let isTold = false;
    const lines = await startAgent({ url: board.url, person, project, prompt, allowed: ALLOWED, baggage }, (out) => {
      if (isTold || !during || !out.includes(after)) return;
      isTold = true;
      void during();
    });
    cost += lines.findLast(({ type }) => type === "result")?.total_cost_usd ?? 0;
    for (const { message } of lines.filter(({ type }) => type === "assistant"))
      for (const { type, name: tool, input } of message.content) {
        if (type !== "tool_use" || !tool.includes("mcp__dibs")) continue;
        const { repository: _, branch: sent, ...rest } = input;
        calls.push(`${branch} ${tool.replace("mcp__dibs__", "")}${sent ? "" : " (no branch)"} ${JSON.stringify(rest).slice(0, 260)}`);
      }
    const git = (...args: string[]) => execFileSync("git", ["-C", project, ...args], { encoding: "utf8" }).trim();
    return { changed: git("status", "--porcelain") !== "" || git("rev-list", "--count", "--all") !== "1", end: lines.findLast(({ type }) => type === "result")?.result ?? "", duration: readFileSync(join(project, "src/duration.js"), "utf8") };
  };
  const coordinate: Trial["coordinate"] = async (person, prompt) => {
    const project = join(folder, `${id}-coordinator`);
    mkdirSync(project, { recursive: true });
    const lines = await startAgent({ url: board.url, person, project, prompt, allowed: ALLOWED });
    cost += lines.findLast(({ type }) => type === "result")?.total_cost_usd ?? 0;
    const asked = lines.filter(({ type }) => type === "assistant").flatMap(({ message }) => message.content).filter(({ type, name: tool }: any) => type === "tool_use" && tool.includes("mcp__dibs"));
    for (const { name: tool, input } of asked) calls.push(`coordinator ${tool.replace("mcp__dibs__", "")} ${JSON.stringify(input).slice(0, 330)}`);
    const file = join(project, "jobs.md");
    return { end: lines.findLast(({ type }) => type === "result")?.result ?? "", names: [...new Set<string>(asked.map(({ input }: any) => String(input.branch)))], wrote: existsSync(file) ? readFileSync(file, "utf8") : "nothing" };
  };
  const agentsOf: Trial["agentsOf"] = async (person, asked) => {
    const { access_token } = (person.app as any).tokens();
    const { agents } = (await (await fetch(`${board.url}/mcp/boards/${asked}`, { headers: { Authorization: `Bearer ${access_token}` } })).json()) as any;
    return agents.filter(({ login }: any) => login === person.login).map(({ doing }: any) => doing);
  };
  const shown = async () => {
    const { access_token } = (gus.app as any).tokens();
    return (await (await fetch(`${board.url}/mcp/boards/${repository}`, { headers: { Authorization: `Bearer ${access_token}` } })).json()) as any;
  };
  const said = async () => (await shown()).threads.flatMap((thread: any) => thread.messages.map((message: any) => ({ ...message, channel: thread.name })));
  const isAnswered = async () => (await shown()).threads.every((thread: any) => !thread.waitsFor.some(({ login }: any) => login === hana.login));
  const found = await TRIALS[name]!({ repository, other, gus, hana, run, coordinate, agentsOf, said, isAnswered });
  console.log([`## ${name}`, ...Object.entries(found).map(([key, value]) => `  ${key}: ${value}`), ...calls.map((call) => `    ${call}`)].join("\n"));
}

it("sees what agents do with threads and their inbox", { timeout: 900_000 }, async () => {
  const wanted = Object.keys(TRIALS).filter((_, at) => !only.length || only.includes(String(at + 1))).flatMap((name) => Array.from({ length: TIMES }, () => name));
  let next = 0;
  const work = async () => {
    while (next < wanted.length) {
      const at = next++;
      await attempt(wanted[at]!, at);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, work));
  console.log(`$${cost.toFixed(2)} ${folder}`);
});
