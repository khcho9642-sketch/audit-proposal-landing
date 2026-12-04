const VERSION = 'v1';
const MAX_AGE_SECONDS = 23 * 60 * 60;
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const AAD = encoder.encode('audit-proposal-email-link-v1');
const SALT = encoder.encode('audit-proposal-email-link');

function encode(bytes) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decode(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - value.length % 4) % 4);
    const bytes = Uint8Array.from(atob(padded), (character) => character.charCodeAt(0));
    return encode(bytes) === value ? bytes : null;
  } catch {
    return null;
  }
}

export function secretBytes(secret) {
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret)) {
    throw new Error('PROPOSAL_TOKEN_SECRET must be 32 random bytes encoded as base64url');
  }
  const bytes = decode(secret);
  if (!bytes || bytes.length !== 32) {
    throw new Error('PROPOSAL_TOKEN_SECRET must be 32 random bytes encoded as base64url');
  }
  return bytes;
}

async function keys(secret) {
  const material = await crypto.subtle.importKey('raw', secretBytes(secret), 'HKDF', false, ['deriveKey']);
  const encryption = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: encoder.encode('encryption-v1') },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  );
  const signing = await crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: SALT, info: encoder.encode('signing-v1') },
    material,
    { name: 'HMAC', hash: 'SHA-256', length: 256 },
    false,
    ['sign', 'verify'],
  );
  return { encryption, signing };
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return null;
  return email;
}

export async function issueToken(email, { campaign, secret, now = Date.now(), hours = 23 } = {}) {
  const recipient = normalizeEmail(email);
  if (!recipient) throw new Error('A valid recipient email is required');
  if (typeof campaign !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(campaign)) throw new Error('A campaign ID of 3–64 letters, digits, _ or - is required');
  if (!Number.isInteger(hours) || hours < 1 || hours > 23) throw new Error('Token lifetime must be 1–23 hours');
  const { encryption, signing } = await keys(secret);
  const iat = Math.floor(now / 1000);
  const payload = { recipient, campaign, iat, exp: iat + hours * 3600, jti: encode(crypto.getRandomValues(new Uint8Array(16))) };
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = new Uint8Array(await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv, additionalData: AAD, tagLength: 128 },
    encryption,
    encoder.encode(JSON.stringify(payload)),
  ));
  const ciphertext = encrypted.slice(0, -16);
  const tag = encrypted.slice(-16);
  const unsigned = [VERSION, encode(iv), encode(ciphertext), encode(tag)].join('.');
  const signature = new Uint8Array(await crypto.subtle.sign('HMAC', signing, encoder.encode(unsigned)));
  return `${unsigned}.${encode(signature)}`;
}

export async function verifyToken(token, { secret, now = Date.now() } = {}) {
  const { encryption, signing } = await keys(secret);
  if (typeof token !== 'string' || token.length > 2048 || !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  const parts = token.split('.');
  const unsigned = parts.slice(0, 4).join('.');
  const signature = decode(parts[4]);
  if (!signature || signature.length !== 32 || !(await crypto.subtle.verify('HMAC', signing, signature, encoder.encode(unsigned)))) return null;
  try {
    const iv = decode(parts[1]);
    const ciphertext = decode(parts[2]);
    const tag = decode(parts[3]);
    if (!iv || iv.length !== 12 || !tag || tag.length !== 16 || !ciphertext || ciphertext.length > 1024) return null;
    const encrypted = new Uint8Array(ciphertext.length + tag.length);
    encrypted.set(ciphertext);
    encrypted.set(tag, ciphertext.length);
    const plaintext = await crypto.subtle.decrypt(
      { name: 'AES-GCM', iv, additionalData: AAD, tagLength: 128 },
      encryption,
      encrypted,
    );
    const payload = JSON.parse(decoder.decode(plaintext));
    const current = Math.floor(now / 1000);
    if (normalizeEmail(payload.recipient) !== payload.recipient) return null;
    if (typeof payload.campaign !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(payload.campaign)) return null;
    if (!Number.isInteger(payload.iat) || !Number.isInteger(payload.exp)) return null;
    if (payload.exp <= payload.iat || payload.exp - payload.iat > MAX_AGE_SECONDS) return null;
    if (payload.iat > current + 60 || current >= payload.exp) return null;
    if (typeof payload.jti !== 'string' || !/^[A-Za-z0-9_-]{22}$/.test(payload.jti)) return null;
    return payload;
  } catch {
    return null;
  }
}

export async function dedupeId(payload, secret) {
  const recipient = normalizeEmail(payload?.recipient);
  if (!recipient || typeof payload.campaign !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(payload.campaign)) {
    throw new Error('A valid recipient and campaign are required');
  }
  const { signing } = await keys(secret);
  const digest = new Uint8Array(await crypto.subtle.sign('HMAC', signing, encoder.encode(`dedupe-v1\0${payload.campaign}\0${recipient}`)));
  return [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}
