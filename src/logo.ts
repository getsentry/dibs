import type { File } from "./github.ts";

export type Logo = { type: string; body: string };

const FOLDERS = [
  "", "public", "static", "assets", "app", "src/app", "src/assets", "src/public", "src/static", "app/assets", "static/app", "static/app/images",
  "web/public", "web/static", "web/assets", "web/src/assets", "web/site/public", "site/public", "site/static", "site/assets",
  "frontend/public", "frontend/static", "frontend/assets", "frontend/src/assets", "client/public", "client/static", "client/assets", "client/src/assets",
  "docs/public", "docs/static", "docs/assets", "resources/public", "brand", "icons", "images", "img",
];
const IN_A_WORKSPACE = /^(?:apps|packages|services)\/[^/]+\/(?:public|static|assets|app|src\/app|src\/assets)$/;
const NAMES = [
  "favicon.svg", "icon.svg", "app-icon.svg", "apple-touch-icon.png", "icon-512.png", "icon-512x512.png", "icon-192.png", "icon-192x192.png",
  "android-chrome-512x512.png", "android-chrome-192x192.png", "favicon-96x96.png", "favicon-64x64.png", "icon.png", "favicon.png", "favicon-32x32.png", "favicon.ico",
];
const LARGEST_LOGO = 100_000;
const WIDEST = 1024;
const TINTS = ["#3b6ea8", "#8a5a9e", "#2f7d5b", "#a8562f", "#a03f63", "#5c6b2f"];

export function findLogo(files: File[]): File | undefined {
  let best: { file: File; rank: number } | undefined;
  for (const file of files) {
    const cut = file.path.lastIndexOf("/");
    const folder = file.path.slice(0, Math.max(cut, 0));
    const name = NAMES.indexOf(file.path.slice(cut + 1).toLowerCase());
    const usual = FOLDERS.indexOf(folder);
    const place = usual >= 0 ? usual : IN_A_WORKSPACE.test(folder) ? FOLDERS.length : -1;
    if (name < 0 || place < 0 || file.size > LARGEST_LOGO) continue;
    const rank = place * NAMES.length + name;
    if (!best || rank < best.rank || (rank === best.rank && file.path < best.file.path)) best = { file, rank };
  }
  return best?.file;
}

export function readLogo(bytes: Uint8Array): Logo | undefined {
  const type = bytes.length <= LARGEST_LOGO ? typeOf(bytes) : undefined;
  return type === undefined ? undefined : { type, body: btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")) };
}

function typeOf(bytes: Uint8Array): string | undefined {
  const starts = (...first: number[]) => first.every((byte, at) => bytes[at] === byte);
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a) && bytes.length > 24) {
    const sides = new DataView(bytes.buffer, bytes.byteOffset);
    return Math.max(sides.getUint32(16), sides.getUint32(20)) <= WIDEST ? "image/png" : undefined;
  }
  if (starts(0, 0, 1, 0)) return "image/x-icon";
  const text = new TextDecoder().decode(bytes);
  return /^\s*(?:<\?xml|<!--|<!doctype svg|<svg)/i.test(text) && /<svg[\s>]/i.test(text) && !/<!entity/i.test(text) ? "image/svg+xml" : undefined;
}

export function letterOf(repository: string): string {
  const name = repository.slice(repository.indexOf("/") + 1);
  const letter = (/[a-z0-9]/i.exec(name)?.[0] ?? "?").toUpperCase();
  let sum = 0;
  for (const one of name.toLowerCase()) sum = (sum * 31 + one.charCodeAt(0)) >>> 0;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32" class="logo" aria-hidden="true"><rect width="32" height="32" rx="8" fill="${TINTS[sum % TINTS.length]}"/><text x="16" y="22" text-anchor="middle" font-family="Helvetica,Arial,sans-serif" font-size="17" font-weight="700" fill="#fff">${letter}</text></svg>`;
}
