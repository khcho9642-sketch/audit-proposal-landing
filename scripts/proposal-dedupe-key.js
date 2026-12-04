#!/usr/bin/env node
'use strict';

async function main() {
  const { dedupeId } = await import('../lib/proposal-token.mjs');
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--email' || args[2] !== '--campaign') {
    throw new Error('Usage: node scripts/proposal-dedupe-key.js --email ADDRESS --campaign ID');
  }
  const id = await dedupeId({ recipient: args[1], campaign: args[3] }, process.env.PROPOSAL_TOKEN_SECRET);
  process.stdout.write(`Redis key: proposal-request:${id}\nResend idempotency key: proposal-${id}\n`);
}

main().catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
