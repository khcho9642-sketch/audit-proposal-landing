#!/usr/bin/env node
'use strict';

const { dedupeId } = require('../lib/proposal-token');

try {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args[0] !== '--email' || args[2] !== '--campaign') {
    throw new Error('Usage: node scripts/proposal-dedupe-key.js --email ADDRESS --campaign ID');
  }
  const id = dedupeId({ recipient: args[1], campaign: args[3] });
  process.stdout.write(`Redis key: proposal-request:${id}\nResend idempotency key: proposal-${id}\n`);
} catch (error) {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
}
