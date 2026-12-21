import crypto from "node:crypto";

// HRMS credentials are stored encrypted (AES-256-GCM) with a key derived from
// CONNECTOR_SECRET_KEY. Without that key, credentials can't be saved or read.

function key(secret = process.env.CONNECTOR_SECRET_KEY) {
  if (!secret || secret.length < 32) throw new Error("CONNECTOR_SECRET_KEY (32+ characters) must be set to store HRMS credentials");
  return crypto.createHash("sha256").update(secret).digest();
}

export function encryptJson(value: unknown, secret?: string) {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key(secret), iv);
  const ct = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
  return `v1:${Buffer.concat([iv, cipher.getAuthTag(), ct]).toString("base64url")}`;
}

export function decryptJson<T>(blob: string, secret?: string): T {
  if (!blob.startsWith("v1:")) throw new Error("Unknown credentials format");
  const raw = Buffer.from(blob.slice(3), "base64url");
  const decipher = crypto.createDecipheriv("aes-256-gcm", key(secret), raw.subarray(0, 12));
  decipher.setAuthTag(raw.subarray(12, 28));
  return JSON.parse(Buffer.concat([decipher.update(raw.subarray(28)), decipher.final()]).toString("utf8")) as T;
}
