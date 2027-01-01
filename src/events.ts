import { EVENTS_EXTENSION_ID, EventsError, EventsExtension } from "@modelcontextprotocol/server/ext/events";
import { z } from "zod";
import type { Env, Person } from "./env.ts";
import { repositoryName } from "./text.ts";

const POLL_MS = 60_000;
const POLL_FOR_AN_AGENT_MS = 30_000;
const MOST_EVENTS = 50;

const declared = z.object({
  params: z.object({
    _meta: z.object({ "io.modelcontextprotocol/clientCapabilities": z.object({ extensions: z.object({ [EVENTS_EXTENSION_ID]: z.object({}) }) }) }),
  }),
});

export const supportsEvents = async (request: Request): Promise<boolean> => declared.safeParse(await request.json().catch(() => undefined)).success;

export function eventsFor(env: Env, person: Person): EventsExtension {
  const events = new EventsExtension({ defaultNextPollMs: POLL_MS, getPrincipal: () => String(person.id) });
  events.registerEvent("message.received", {
    description:
      "Someone wrote to your person on dibs, or to the agent on `branch`: a question, an answer or a message in its thread, which it hasn't read yet. It doesn't say what they wrote. Call `check_in` or `read_channel` with your `branch` to read it",
    inputSchema: z.object({
      repository: z.string().max(300).describe("The GitHub repository, as owner/name"),
      branch: z.string().max(200).optional().describe("The Git branch you checked in with, for what's in that agent's inbox. Without it: whatever tags your person and none of their agents has read"),
    }),
    payloadSchema: z.object({
      repository: z.string().describe("The GitHub repository, as owner/name"),
      thread: z.string().describe("Its thread, such as t12"),
      message: z.string().describe("Its number, such as m51"),
      kind: z.enum(["question", "message"]).describe("If it asks something"),
      branch: z.string().optional().describe("The branch that was asked for"),
    }),
    delivery: { push: false },
    async check({ maxEvents = MOST_EVENTS }, { repository, branch }, cursor) {
      const name = repositoryName(repository);
      if (!name) throw new EventsError("invalidParams", "`repository` has to be the owner and name of a GitHub repository, such as acme/rocket");
      const found = await env.accountOf(person.id).findRepository(name);
      const news = found && typeof found === "object" ? await env.boardOf(found.id).received(person.id, branch, cursor, Math.min(maxEvents, MOST_EVENTS)) : { refused: found || ("not_installed" as const) };
      if ("refused" in news) throw refusalOf(news.refused);
      return {
        events: news.messages.map(({ id, thread, kind, at }) => ({ eventId: `${news.board}-m${id}`, timestamp: new Date(at).toISOString(), data: { repository: news.repository, thread: `t${thread}`, message: `m${id}`, kind, ...(branch ? { branch } : {}) } })),
        cursor: news.cursor,
        hasMore: news.hasMore,
        truncated: news.isTruncated,
        nextPollMs: branch ? POLL_FOR_AN_AGENT_MS : POLL_MS,
      };
    },
  });
  return events;
}

function refusalOf(reason: string): Error {
  if (reason === "too_often") return new EventsError("resourceExhausted", "Your apps asked too often. Try again in a minute");
  if (reason === "unavailable" || reason === "github_unavailable") return new Error("GitHub doesn't answer. Try again in a minute");
  if (reason === "no_agent") return new EventsError("notFound", "No agent of your person has checked in from this branch. Call `check_in` with it first");
  return new EventsError("forbidden", "This repository isn't on dibs, or your person can't push to it");
}
