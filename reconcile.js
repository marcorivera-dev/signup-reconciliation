/**
 * SIGNUP RECONCILIATION: FORM EXPORT <-> POS CUSTOMER LIST
 *
 * Signups arrived through two channels — an external form and a website —
 * and both were supposed to land in the same POS customer database.
 * Nobody had ever actually checked that they did, and everyone who filled
 * the form had been promised a signup bonus.
 *
 * This reconciles a form export (a CSV someone downloaded from the form
 * provider) against the *complete* customer list pulled from the POS API
 * — not a page of results, not a sample. A reconciliation run against a
 * sample is worse than not running one at all, because it produces a
 * number people will trust anyway.
 *
 * ⚠️  READ-ONLY AGAINST THE POS. The only function here that talks to the
 * POS is getAllPosCustomers(), and it makes exactly ONE kind of network
 * call: GET /customers (paginated). Nothing is ever written back.
 *
 * Usage:
 *   node reconcile.js --sample                       run against the bundled sample data, no credentials needed
 *   node reconcile.js path/to/form-export.csv          run for real (needs LOYVERSE_TOKEN in the environment)
 */

import 'dotenv/config';
import fs from 'fs';
import path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ════════════════════════════════════════════════════════════
// STEP 1: LOAD AND NORMALIZE THE FORM EXPORT
// ════════════════════════════════════════════════════════════

export function normalizeEmail(raw) {
  return (raw || '').trim().toLowerCase();
}

// Minimal CSV parsing on purpose: this reads a specific, simple export
// shape (name,email,submitted_at — no embedded commas or quoted fields).
// It is not meant as a general-purpose CSV parser.
export function parseFormCsv(csvText) {
  const lines = csvText.split(/\r?\n/).filter((l) => l.trim().length > 0);
  const [header, ...rows] = lines;
  const cols = header.split(',').map((c) => c.trim().toLowerCase());
  const emailCol = cols.indexOf('email');
  const nameCol = cols.indexOf('name');
  if (emailCol === -1) throw new Error(`No "email" column found in CSV header: ${header}`);

  return rows.map((line) => {
    const cells = line.split(',');
    return {
      name: nameCol === -1 ? null : (cells[nameCol] || '').trim(),
      email: cells[emailCol] || '',
    };
  });
}

// Collapses raw submissions down to one entry per normalized email —
// same person filling the form twice, or a stray space/casing difference
// from copy-paste, shouldn't count as two people.
export function dedupeByEmail(submissions) {
  const byEmail = new Map();
  for (const s of submissions) {
    const email = normalizeEmail(s.email);
    if (!email) continue;
    if (!byEmail.has(email)) byEmail.set(email, s);
  }
  return byEmail;
}

// ════════════════════════════════════════════════════════════
// STEP 2: THE COMPLETE POS CUSTOMER LIST — READ-ONLY, FULLY PAGINATED
// ════════════════════════════════════════════════════════════

async function getAllPosCustomers(token) {
  const all = [];
  let cursor = null;
  let page = 0;
  do {
    page++;
    const params = new URLSearchParams({ limit: '250' });
    if (cursor) params.set('cursor', cursor);

    const res = await fetch(`https://api.loyverse.com/v1.0/customers?${params}`, {
      method: 'GET', // <- the only verb this file is allowed to use against the POS
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) throw new Error(`POS GET /customers -> HTTP ${res.status}: ${await res.text()}`);

    const data = await res.json();
    all.push(...(data.customers ?? []).filter((c) => !c.deleted_at));
    console.log(`  page ${page}: ${all.length} so far`);
    cursor = data.cursor ?? null;
    if (cursor) await new Promise((r) => setTimeout(r, 200));
  } while (cursor);

  return all;
}

// ════════════════════════════════════════════════════════════
// STEP 3: THE RECONCILIATION ITSELF — A SET DIFFERENCE, BOTH DIRECTIONS
// ════════════════════════════════════════════════════════════

export function reconcile(formSubmissions, posCustomers) {
  const uniqueForm = dedupeByEmail(formSubmissions);

  const posByEmail = new Map();
  for (const c of posCustomers) {
    const email = normalizeEmail(c.email);
    if (email) posByEmail.set(email, c);
  }

  const matched = [];
  const formOnly = []; // filled the form, promised a bonus, never shows up as an identified customer
  for (const email of uniqueForm.keys()) {
    if (posByEmail.has(email)) matched.push(email);
    else formOnly.push(email);
  }

  const posOnly = [...posByEmail.keys()].filter((email) => !uniqueForm.has(email)); // customers who didn't come through this form

  const matchRate = uniqueForm.size > 0 ? matched.length / uniqueForm.size : 0;
  const shareOfCustomerBase = posCustomers.length > 0 ? matched.length / posCustomers.length : 0;

  return {
    rawSubmissions: formSubmissions.length,
    uniqueSubmissions: uniqueForm.size,
    totalPosCustomers: posCustomers.length,
    matched: matched.length,
    formOnly,       // -> people owed a bonus who were never found in the POS
    posOnly,        // -> customers who came from some other channel
    matchRate,
    shareOfCustomerBase, // -> how much of the whole customer base this channel accounts for
  };
}

// ════════════════════════════════════════════════════════════
// CLI
// ════════════════════════════════════════════════════════════

function printReport(stats) {
  const pct = (n) => (n * 100).toFixed(1) + '%';

  console.log('\n' + '═'.repeat(60));
  console.log('SIGNUP RECONCILIATION');
  console.log('═'.repeat(60));
  console.log(`Form submissions (raw):        ${stats.rawSubmissions}`);
  console.log(`Form submissions (unique):     ${stats.uniqueSubmissions}`);
  console.log(`POS customers (complete list): ${stats.totalPosCustomers}`);
  console.log(`Matched:                       ${stats.matched}  (${pct(stats.matchRate)} of unique submissions)`);
  console.log(`Form-only (bonus owed, unpaid):${' '.repeat(1)}${stats.formOnly.length}`);
  console.log(`This channel's share of the full customer base: ${pct(stats.shareOfCustomerBase)}`);

  if (stats.formOnly.length > 0) {
    console.log(`\n⚠️  Promised a bonus, never found as a POS customer:`);
    stats.formOnly.forEach((email) => console.log(`   - ${email}`));
  }
  console.log('');
}

async function main() {
  const args = process.argv.slice(2);
  const useSample = args.includes('--sample');
  const csvArg = args.find((a) => !a.startsWith('--'));

  let formSubmissions;
  let posCustomers;

  if (useSample) {
    console.log('🔍 Running against bundled sample data (sample-data/) — no credentials needed.\n');
    const csvPath = path.join(__dirname, 'sample-data', 'signups.sample.csv');
    const jsonPath = path.join(__dirname, 'sample-data', 'loyverse-customers.sample.json');
    formSubmissions = parseFormCsv(fs.readFileSync(csvPath, 'utf8'));
    posCustomers = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  } else {
    if (!csvArg) {
      console.error('Usage: node reconcile.js --sample | node reconcile.js path/to/form-export.csv');
      process.exit(1);
    }
    const token = process.env.LOYVERSE_TOKEN;
    if (!token) {
      console.error('Missing LOYVERSE_TOKEN in the environment. See .env.example.');
      process.exit(1);
    }
    formSubmissions = parseFormCsv(fs.readFileSync(csvArg, 'utf8'));
    console.log('Fetching the complete POS customer list (read-only, paginated)...');
    posCustomers = await getAllPosCustomers(token);
  }

  const stats = reconcile(formSubmissions, posCustomers);
  printReport(stats);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('Fatal error:', err);
    process.exit(1);
  });
}
