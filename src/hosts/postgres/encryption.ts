import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const FORMAT = 1;
const IV_BYTES = 12;
const TAG_BYTES = 16;
const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES;

export class Encryption {
  private readonly key: Buffer;

  constructor(dataKey: string | undefined) {
    if (!/^[A-Za-z0-9+/]{43}=$/.test(dataKey?.trim() ?? "")) throw new Error("Set DATA_KEY to 32 random bytes: openssl rand -base64 32. README.md says how.");
    this.key = Buffer.from(dataKey!, "base64");
  }

  encrypt(data: Uint8Array, ...row: (string | number)[]): Uint8Array {
    const iv = randomBytes(IV_BYTES);
    const cipher = createCipheriv(ALGORITHM, this.key, iv, { authTagLength: TAG_BYTES }).setAAD(Buffer.from(JSON.stringify(row)));
    const encrypted = [cipher.update(data), cipher.final()];
    return Buffer.concat([Buffer.of(FORMAT), iv, cipher.getAuthTag(), ...encrypted]);
  }

  decrypt(data: Uint8Array, ...row: (string | number)[]): Uint8Array {
    if (data[0] !== FORMAT || data.length < HEADER_BYTES) throw new Error("This row isn't encrypted");
    const decipher = createDecipheriv(ALGORITHM, this.key, data.subarray(1, 1 + IV_BYTES), { authTagLength: TAG_BYTES })
      .setAAD(Buffer.from(JSON.stringify(row)))
      .setAuthTag(data.subarray(1 + IV_BYTES, HEADER_BYTES));
    return Buffer.concat([decipher.update(data.subarray(HEADER_BYTES)), decipher.final()]);
  }
}
