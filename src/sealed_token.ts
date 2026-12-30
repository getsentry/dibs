import { base64url } from "./github.ts";

const IV_BYTES = 12;
const bytes = (text: string) => new TextEncoder().encode(text);

export async function sealToken(token: string, secret: string, session: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: bytes(session) }, await keyOf(secret), bytes(token));
  return base64url(new Uint8Array([...iv, ...new Uint8Array(sealed)]));
}

export async function openToken(sealed: string, secret: string, session: string): Promise<string | undefined> {
  try {
    const all = Uint8Array.from(atob(sealed.replace(/-/g, "+").replace(/_/g, "/")), (letter) => letter.charCodeAt(0));
    const algorithm = { name: "AES-GCM", iv: all.slice(0, IV_BYTES), additionalData: bytes(session) };
    return new TextDecoder().decode(await crypto.subtle.decrypt(algorithm, await keyOf(secret), all.slice(IV_BYTES)));
  } catch {
    return undefined;
  }
}

async function keyOf(secret: string): Promise<CryptoKey> {
  const from = await crypto.subtle.importKey("raw", bytes(secret), "HKDF", false, ["deriveKey"]);
  const derivation = { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: bytes("dibs github token cookie") };
  return crypto.subtle.deriveKey(derivation, from, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}
