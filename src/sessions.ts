import { z } from "zod";
import { sha256 } from "./text.ts";

const HEADER = "Mcp-Session-Id";
const BAGGAGE = "baggage";
const CONVERSATION = "gen_ai.conversation.id";
const PARENT = "gen_ai.conversation.parent_id";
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
          "x-codex-turn-metadata": z.object({ thread_id: id, parent_thread_id: id }).optional().catch(undefined),
        })
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
});

function entryIn(baggage = "", wanted: string): string | undefined {
  const entries = baggage.split(",").map((entry) => entry.split(";")[0]!.split("="));
  const value = entries.find(([key]) => key!.trim() === wanted)?.slice(1).join("=").trim();
  try {
    return value && decodeURIComponent(value).slice(0, LONGEST_ID);
  } catch {
    return undefined;
  }
}

export type Session = { session?: string; parent?: string };

const hashed = async (id: string | undefined) => (id ? (await sha256(id)).slice(0, KEPT_LETTERS) : undefined);

export async function sessionOf(request: Request, body: unknown): Promise<Session> {
  const meta = called.safeParse(body).data?.params?._meta;
  const baggage = meta?.baggage ?? request.headers.get(BAGGAGE)?.slice(0, LONGEST_BAGGAGE);
  const codex = meta?.["x-codex-turn-metadata"];
  const own = entryIn(baggage, CONVERSATION);
  const session = await hashed(own || codex?.thread_id || meta?.threadId || request.headers.get(HEADER)?.slice(0, LONGEST_ID));
  const parent = await hashed(own ? entryIn(baggage, PARENT) : codex?.thread_id && codex.parent_thread_id);
  return { ...(session ? { session } : {}), ...(session && parent && parent !== session ? { parent } : {}) };
}

export function withSession(response: Response, body: unknown): Response {
  const isStarting = called.safeParse(body).data?.method === "initialize";
  if (!isStarting || !response.ok) return response;
  const headers = new Headers(response.headers);
  headers.set(HEADER, crypto.randomUUID());
  return new Response(response.body, { status: response.status, headers });
}
