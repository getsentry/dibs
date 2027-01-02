import { z } from "zod";
import { sha256 } from "./text.ts";

const HEADER = "Mcp-Session-Id";
const CONVERSATION = "gen_ai.conversation.id";
const LONGEST_BAGGAGE = 8_192;
const LONGEST_ID = 512;
const KEPT_LETTERS = 24;

const id = z.string().min(1).max(LONGEST_ID).optional().catch(undefined);

const called = z.object({
  method: z.string(),
  params: z
    .object({
      _meta: z
        .object({
          baggage: z.string().max(LONGEST_BAGGAGE).optional().catch(undefined),
          threadId: id,
          "x-codex-turn-metadata": z.object({ thread_id: id }).optional().catch(undefined),
        })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
});

function conversationIn(baggage = ""): string | undefined {
  const entries = baggage.split(",").map((entry) => entry.split(";")[0]!.split("="));
  const value = entries.find(([key]) => key!.trim() === CONVERSATION)?.slice(1).join("=").trim();
  try {
    return value && decodeURIComponent(value).slice(0, LONGEST_ID);
  } catch {
    return undefined;
  }
}

export async function sessionOf(request: Request, body: unknown): Promise<string | undefined> {
  const meta = called.safeParse(body).data?.params?._meta;
  const found = conversationIn(meta?.baggage) || meta?.["x-codex-turn-metadata"]?.thread_id || meta?.threadId || request.headers.get(HEADER)?.slice(0, LONGEST_ID);
  return found ? (await sha256(found)).slice(0, KEPT_LETTERS) : undefined;
}

export function withSession(response: Response, body: unknown): Response {
  const isStarting = called.safeParse(body).data?.method === "initialize";
  if (!isStarting || !response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set(HEADER, crypto.randomUUID());
  return new Response(response.body, { status: response.status, headers });
}
