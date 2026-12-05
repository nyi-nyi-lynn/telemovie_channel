export function getRequiredEnv(env, name) {
  const value = env?.[name];

  if (value === undefined || value === null || String(value).trim() === "") {
    throw new Error(`Missing required environment variable: ${name}`);
  }

  return String(value).trim();
}

export function safeLog(event, fields = {}) {
  console.error(JSON.stringify({ event, ...fields }));
}

export async function constantTimeEqual(left, right) {
  const encoder = new TextEncoder();
  const [leftHash, rightHash] = await Promise.all([
    crypto.subtle.digest("SHA-256", encoder.encode(String(left))),
    crypto.subtle.digest("SHA-256", encoder.encode(String(right)))
  ]);

  const leftBytes = new Uint8Array(leftHash);
  const rightBytes = new Uint8Array(rightHash);
  let difference = 0;

  for (let index = 0; index < leftBytes.length; index += 1) {
    difference |= leftBytes[index] ^ rightBytes[index];
  }

  return difference === 0;
}

export function parseAuthorizedIds(rawIds) {
  return String(rawIds)
    .split(",")
    .map(value => Number(value.trim()))
    .filter(value => Number.isSafeInteger(value) && value > 0);
}

export function isAuthorizedUser(authorizedIds, userId) {
  return authorizedIds.includes(Number(userId));
}
