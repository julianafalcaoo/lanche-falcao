import "server-only";
import { randomBytes, scrypt, timingSafeEqual } from "node:crypto";

export function validAdminLogin(login: string) {
  return /^[a-z0-9][a-z0-9._-]{2,79}$/.test(login);
}

function derive(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 * 1024 * 1024 },
      (error, hash) => error ? reject(error) : resolve(hash));
  });
}

export async function hashAdminPassword(password: string) {
  if (password.length < 14 || Buffer.byteLength(password) > 256) throw new Error("Use uma senha de 14 a 256 bytes.");
  const salt = randomBytes(16);
  return `scrypt-v1:${salt.toString("hex")}:${(await derive(password, salt)).toString("hex")}`;
}

export async function verifyAdminPassword(password: string, stored?: string) {
  const fields = /^scrypt-v1:([a-f0-9]{32}):([a-f0-9]{64})$/.exec(stored ?? "");
  const salt = fields ? Buffer.from(fields[1], "hex") : Buffer.alloc(16);
  const expected = fields ? Buffer.from(fields[2], "hex") : Buffer.alloc(32);
  const same = timingSafeEqual(await derive(password, salt), expected);
  return Boolean(fields) && same;
}
