#!/usr/bin/env node
'use strict';

async function main(argv) {
  const { issueToken } = await import('../lib/proposal-token.mjs');
  const options = {};
  for (let i = 0; i < argv.length; i += 2) {
    const name = argv[i];
    if (!['--email', '--campaign', '--hours', '--base-url'].includes(name) || !argv[i + 1] || options[name]) {
      throw new Error('Usage: node scripts/create-proposal-link.js --email ADDRESS --campaign ID [--hours 1-23] [--base-url HTTPS_URL]');
    }
    options[name] = argv[i + 1];
  }
  if (!options['--email'] || !options['--campaign']) throw new Error('Email and campaign ID are required');
  const hours = options['--hours'] === undefined ? 23 : Number(options['--hours']);
  const base = new URL(options['--base-url'] || 'https://audit-proposal.intellic.co.kr');
  if (base.protocol !== 'https:' || base.pathname !== '/' || base.search || base.hash || base.username || base.password) {
    throw new Error('Base URL must be an HTTPS origin');
  }
  const token = await issueToken(options['--email'], { campaign: options['--campaign'], hours, secret: process.env.PROPOSAL_TOKEN_SECRET });
  const link = new URL('/api/proposal-request', base);
  link.searchParams.set('token', token);
  process.stdout.write(`${link.toString()}\n`);
}

main(process.argv.slice(2)).catch((error) => {
  process.stderr.write(`${error.message}\n`);
  process.exitCode = 1;
});
