'use strict';

const crypto = require('node:crypto');

const VERSION = 'v1';
const MAX_AGE_SECONDS = 23 * 60 * 60;
const AAD = Buffer.from('audit-proposal-email-link-v1');

function secretBytes(secret) {
  if (typeof secret !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(secret)) {
    throw new Error('PROPOSAL_TOKEN_SECRET must be 32 random bytes encoded as base64url');
  }
  const bytes = Buffer.from(secret, 'base64url');
  if (bytes.length !== 32 || bytes.toString('base64url') !== secret) {
    throw new Error('PROPOSAL_TOKEN_SECRET must be 32 random bytes encoded as base64url');
  }
  return bytes;
}

function keys(secret) {
  const material = secretBytes(secret);
  const salt = Buffer.from('audit-proposal-email-link');
  return {
    encryption: Buffer.from(crypto.hkdfSync('sha256', material, salt, 'encryption-v1', 32)),
    signing: Buffer.from(crypto.hkdfSync('sha256', material, salt, 'signing-v1', 32)),
  };
}

function normalizeEmail(value) {
  if (typeof value !== 'string') return null;
  const email = value.trim().toLowerCase();
  if (email.length < 3 || email.length > 254 || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) return null;
  return email;
}

function issueToken(email, { campaign, secret = process.env.PROPOSAL_TOKEN_SECRET, now = Date.now(), hours = 23 } = {}) {
  const recipient = normalizeEmail(email);
  if (!recipient) throw new Error('A valid recipient email is required');
  if (typeof campaign !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(campaign)) throw new Error('A campaign ID of 3–64 letters, digits, _ or - is required');
  if (!Number.isInteger(hours) || hours < 1 || hours > 23) throw new Error('Token lifetime must be 1–23 hours');
  const { encryption, signing } = keys(secret);
  const iat = Math.floor(now / 1000);
  const payload = { recipient, campaign, iat, exp: iat + hours * 3600, jti: crypto.randomBytes(16).toString('base64url') };
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', encryption, iv);
  cipher.setAAD(AAD);
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(payload), 'utf8'), cipher.final()]);
  const unsigned = [VERSION, iv.toString('base64url'), ciphertext.toString('base64url'), cipher.getAuthTag().toString('base64url')].join('.');
  const signature = crypto.createHmac('sha256', signing).update(unsigned).digest('base64url');
  return `${unsigned}.${signature}`;
}

function verifyToken(token, { secret = process.env.PROPOSAL_TOKEN_SECRET, now = Date.now() } = {}) {
  const { encryption, signing } = keys(secret);
  if (typeof token !== 'string' || token.length > 2048 || !/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(token)) return null;
  const parts = token.split('.');
  const unsigned = parts.slice(0, 4).join('.');
  const signature = Buffer.from(parts[4], 'base64url');
  const expected = crypto.createHmac('sha256', signing).update(unsigned).digest();
  if (signature.length !== expected.length || !crypto.timingSafeEqual(signature, expected)) return null;
  try {
    const iv = Buffer.from(parts[1], 'base64url');
    const ciphertext = Buffer.from(parts[2], 'base64url');
    const tag = Buffer.from(parts[3], 'base64url');
    if (iv.length !== 12 || tag.length !== 16 || ciphertext.length > 1024) return null;
    const decipher = crypto.createDecipheriv('aes-256-gcm', encryption, iv);
    decipher.setAAD(AAD);
    decipher.setAuthTag(tag);
    const payload = JSON.parse(Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString('utf8'));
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

function dedupeId(payload, secret = process.env.PROPOSAL_TOKEN_SECRET) {
  const recipient = normalizeEmail(payload?.recipient);
  if (!recipient || typeof payload.campaign !== 'string' || !/^[A-Za-z0-9_-]{3,64}$/.test(payload.campaign)) {
    throw new Error('A valid recipient and campaign are required');
  }
  const { signing } = keys(secret);
  return crypto.createHmac('sha256', signing).update(`dedupe-v1\0${payload.campaign}\0${recipient}`).digest('hex');
}

module.exports = { issueToken, verifyToken, dedupeId, secretBytes };
