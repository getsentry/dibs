import type { WebhookSender } from "@modelcontextprotocol/server/ext/events";

const TIMEOUT_MS = 5_000;
const LONGEST_ANSWER = 64_000;

export const fetchWebhook: WebhookSender = async ({ url, headers, body, signal }) => {
  const late = AbortSignal.timeout(TIMEOUT_MS);
  try {
    const response = await fetch(url, { method: "POST", headers, body, redirect: "manual", signal: AbortSignal.any([signal, late]) });
    return { status: response.status, body: await readStart(response) };
  } catch {
    return { error: late.aborted ? "timeout" : "connection_refused" };
  }
};

async function readStart(response: Response): Promise<string> {
  const decoder = new TextDecoder();
  let text = "";
  for await (const part of response.body ?? []) {
    text += decoder.decode(part, { stream: true });
    if (text.length > LONGEST_ANSWER) break;
  }
  return text.slice(0, LONGEST_ANSWER);
}
