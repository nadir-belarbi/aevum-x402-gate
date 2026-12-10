#!/usr/bin/env node
import { execSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

const ROOT = process.cwd();
const IGNORE_DIRS = new Set(['node_modules', 'dist', 'out', 'cache', 'broadcast', '.git', 'coverage', 'lib', 'data']);

const SECRET_PATTERNS = [
  { name: 'Hex Private Key (64 hex chars)', regex: /\b0x[a-fA-F0-9]{64}\b/g },
  { name: 'OpenAI/Stripe Secret Key', regex: /\bsk-[a-zA-Z0-9_-]{20,}\b/g },
  { name: 'GitHub PAT', regex: /\bghp_[a-zA-Z0-9]{36}\b/g },
  { name: 'AWS Access Key', regex: /\bAKIA[0-9A-Z]{16}\b/g },
  { name: 'Hardcoded CMC API Key', regex: /CMC_(?:PRO_)?API_KEY\s*[:=]\s*["']?[a-f0-9-]{20,}["']?/gi },
  { name: 'Hardcoded Mnemonic/Seed', regex: /(?:MNEMONIC|SEED_PHRASE)\s*[:=]\s*["']?(?:[a-z]+\s+){11,23}[a-z]+["']?/gi }
];

function getFilesToScan() {
  try {
    const out = execSync('git ls-files --cached --others --exclude-standard', {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'ignore'],
      encoding: 'utf8'
    });
    return out.split(/\r?\n/).filter(Boolean);
  } catch {
    const files = [];
    function walk(dir) {
      for (const entry of readdirSync(dir)) {
        if (IGNORE_DIRS.has(entry)) continue;
        const full = join(dir, entry);
        const st = statSync(full);
        if (st.isDirectory()) walk(full);
        else files.push(relative(ROOT, full));
      }
    }
    walk(ROOT);
    return files;
  }
}

const files = getFilesToScan();
let violations = 0;

for (const file of files) {
  const normalized = file.replace(/\\/g, '/');
  const base = normalized.split('/').pop() || '';

  if ((base === '.env' || base.startsWith('.env.')) && base !== '.env.example') {
    console.error(`[LEAK] Forbidden env file tracked/present: ${normalized}`);
    violations++;
    continue;
  }
  if (base.endsWith('.key')) {
    console.error(`[LEAK] Forbidden key file tracked/present: ${normalized}`);
    violations++;
    continue;
  }
  if (normalized.endsWith('check-leaks.mjs')) continue;

  const fullPath = join(ROOT, file);
  if (!existsSync(fullPath)) continue;
  let content;
  try {
    content = readFileSync(fullPath, 'utf8');
  } catch {
    continue;
  }

  const lines = content.split(/\r?\n/);
  for (const { name, regex } of SECRET_PATTERNS) {
    let matched = false;
    if (name === 'Hex Private Key (64 hex chars)') {
      for (const line of lines) {
        regex.lastIndex = 0;
        if (!regex.test(line)) continue;
        // Allow explicit public on-chain 32-byte identifiers (tx hashes, bytes32 policy/request IDs, explorer tx links)
        const isPublicOnChainId =
          /"(?:txHash|deployTxHash|policyId|requestId|authNonce)"\s*:\s*"0x[a-fA-F0-9]{64}"/.test(line) ||
          /https?:\/\/[^\s"]+\/tx\/0x[a-fA-F0-9]{64}/.test(line);
        if (!isPublicOnChainId) {
          matched = true;
          break;
        }
      }
    } else {
      regex.lastIndex = 0;
      matched = regex.test(content);
    }
    if (matched) {
      console.error(`[LEAK] ${name} detected in ${normalized}`);
      violations++;
    }
  }
}

if (violations > 0) {
  console.error(`\ncheck-leaks: FAILED with ${violations} violation(s).`);
  process.exit(1);
}

console.log(`check-leaks: OK (${files.length} files scanned, 0 leaks).`);
