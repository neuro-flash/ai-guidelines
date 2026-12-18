// Usage: node write-receipt.mjs <receipt.json> [--sha <sha>]
// Checks a triaged local-review result and stores it as the git note of HEAD (or <sha>) under
// refs/notes/local-review, replacing an older note on that commit. The pre-push hook looks for it,
// post-review.mjs posts it. Notes stay local; nothing is pushed.
//
// Receipt schema 1 (JSON). Lines are line numbers in the file at `reviewed`.
// {
//   "schema": 1,
//   "reviewed": "<full sha>",              the commit the note goes on (HEAD after the fixes)
//   "base": "origin/main",                 the default branch ref the PR goes into
//   "mergeBase": "<full sha>",             git merge-base <base> <reviewed>
//   "previousReceipt": "<full sha>|null",  the receipt this review continues (review-range.mjs: since/unchanged)
//   "reviewers": ["ocr 1.14.5 delegation", "failure-mode"],   empty only when nothing new was reviewed
//   "agent": "Claude Code",
//   "model": "Opus 5.5",
//   "coverage": {"reviewed": 12, "total": 12},                files reviewed / reviewable files
//   "findings": [{
//     "id": "F1",                          unique; letters, digits, . _ -
//     "path": "src/a.ts",                  relative to the repository root, with /
//     "line": 10, "endLine": 12,           endLine optional, >= line
//     "severity": "critical|high|medium|low",
//     "title": "...", "problem": "...", "scenario": "...", "fix": "...",
//     "status": "fixed|skipped|dismissed|duplicate", skipped: real and left open; dismissed: checked, no defect;
//                                          duplicate: another reviewer's local review reports it ("of": comment URL)
//     "extends": "<comment URL>",          optional: the finding adds to that comment of another reviewer
//     "fixCommit": "<sha>",                required when fixed; in the history of reviewed
//     "reason": "..."                      required when skipped or dismissed
//   }],
// Text limits (characters, a markdown link counts with its text): title 50, problem 200, scenario 160, fix 80,
// reason 160, rereview 200. PRs and issues of other repositories and URLs must be markdown links.
// Code names (constants, functions, files, model ids) in these texts must be in backticks.
//   "rereview": "Re-review of <sha>: no new findings",
//   "earlier": [{"id": "F2", "status": "fixed", "fixCommit": "<sha>", "fix": "..."},     optional: findings of earlier
//               {"id": "F3", "status": "dismissed", "reason": "..."}]                    receipts that are closed now
// }
// Finding ids are unique over the receipts linked by previousReceipt.
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { NOTES_REF, chain, chainFindings, git, styleErrors, validateReceipt } from './receipt.mjs';

const fail = (message) => {
  console.error(`write-receipt: ${message}`);
  process.exit(1);
};

let args;
try {
  args = parseArgs({ allowPositionals: true, options: { sha: { type: 'string' } } });
} catch (e) {
  fail(e.message);
}
if (args.positionals.length !== 1) {
  console.error('Usage: node write-receipt.mjs <receipt.json> [--sha <sha>]');
  process.exit(2);
}

const file = args.positionals[0];
let receipt;
try {
  const text = readFileSync(file, 'utf8');
  // PowerShell 5.1 writes UTF-8 with a byte order mark.
  receipt = JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text);
} catch (e) {
  fail(`cannot read ${file}: ${e.message}`);
}

let sha;
try {
  sha = git(['rev-parse', '--verify', '--quiet', `${args.values.sha ?? 'HEAD'}^{commit}`]);
} catch {
  fail(`no such commit: ${args.values.sha ?? 'HEAD'}`);
}

const errors = validateReceipt(receipt);
if (!errors.length) {
  if (receipt.reviewed !== sha) errors.push(`reviewed is ${receipt.reviewed}, but the note goes on ${sha}`);
  const isAncestor = (c) => {
    try {
      git(['merge-base', '--is-ancestor', c, sha]);
      return true;
    } catch {
      return false;
    }
  };
  const history = [
    ['mergeBase', receipt.mergeBase],
    ['previousReceipt', receipt.previousReceipt],
    ...receipt.findings.filter((f) => f.status === 'fixed').map((f) => [`fixCommit of ${f.id}`, f.fixCommit]),
    ...(receipt.earlier ?? []).filter((u) => u.status === 'fixed').map((u) => [`fixCommit of ${u.id}`, u.fixCommit]),
  ];
  for (const [field, c] of history) if (c && !isAncestor(c)) errors.push(`${field} ${c} is not in the history of ${sha}`);
  // Finding ids are unique in the chain of receipts, so a later receipt and the posted comments can name them.
  const before = chainFindings(chain(receipt.previousReceipt));
  const taken = new Set(before.map((f) => f.id));
  for (const f of receipt.findings)
    if (taken.has(f.id)) errors.push(`finding id ${f.id} is used by an earlier receipt: number on from ${before.length + 1}, or change that finding in "earlier"`);
  for (const u of receipt.earlier ?? []) {
    const f = before.find((x) => x.id === u.id);
    if (!f) errors.push(`earlier: no earlier receipt has the finding ${u.id}`);
    else if (before.filter((x) => x.id === u.id).length > 1) errors.push(`earlier: several earlier receipts have a finding ${u.id}; it cannot be closed here`);
    else if (f.status !== 'skipped') errors.push(`earlier: the finding ${u.id} is already ${f.status}`);
  }
  errors.push(...styleErrors(receipt));
}
if (errors.length) fail(`${file} is not a valid receipt:\n  ${errors.join('\n  ')}`);

git(['notes', `--ref=${NOTES_REF}`, 'add', '-f', '-F', '-', sha], `${JSON.stringify(receipt, null, 2)}\n`);
const count = (status) => receipt.findings.filter((f) => f.status === status).length;
console.log(
  `Receipt written on ${sha.slice(0, 7)} (refs/notes/${NOTES_REF}): ${count('fixed')} fixed, ${count('skipped')} open, ${count('dismissed')} dismissed, ` +
    `${count('duplicate')} duplicate, ${(receipt.earlier ?? []).length} earlier findings closed.`,
);
