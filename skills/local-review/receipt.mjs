// Shared by the local-review scripts: git helper, receipt lookup, receipt schema check, diff hunk parser.
// The receipt schema is documented in write-receipt.mjs.
import { execFileSync } from 'node:child_process';

export const NOTES_REF = 'local-review';

export const git = (args, input) =>
  execFileSync('git', args, { encoding: 'utf8', maxBuffer: 2 ** 29, input, stdio: 'pipe' }).trimEnd();

// null when the commit has no receipt; throws when the note is not JSON.
export function readReceipt(sha) {
  let text;
  try {
    text = git(['notes', `--ref=${NOTES_REF}`, 'show', sha]);
  } catch {
    return null;
  }
  return JSON.parse(text);
}

// True when the commit's note is its own receipt; notes.rewriteRef copies notes onto amended commits.
const namesItself = (sha) => {
  try {
    return readReceipt(sha)?.reviewed === sha;
  } catch {
    return false;
  }
};

// Newest commit with its own receipt in `git rev-list --topo-order <revs>`, optionally only commits in `allowed`.
export function newestReceipt(revs, allowed) {
  const noted = new Set(git(['notes', `--ref=${NOTES_REF}`, 'list']).split('\n').map((l) => l.split(' ')[1]));
  const commits = git(['rev-list', '--topo-order', ...revs]).split('\n');
  return commits.find((c) => noted.has(c) && (!allowed || allowed.has(c)) && namesItself(c)) ?? null;
}

// The receipts of one review history, oldest first: the receipt on `sha` and the ones its previousReceipt
// links lead to. It ends at a commit without its own valid receipt.
export function chain(sha) {
  const rounds = [];
  const seen = new Set();
  for (let at = sha; at && !seen.has(at); at = rounds[0].previousReceipt) {
    seen.add(at);
    let r = null;
    try {
      r = readReceipt(at);
    } catch {
      r = null;
    }
    if (!r || r.reviewed !== at || validateReceipt(r).length) break;
    rounds.unshift(r);
  }
  return rounds;
}

// Every finding of the chain in its state after the newest receipt. `round`: the receipt that found it,
// counted from 1. `closedRound`: the receipt that fixed or dismissed it, when a later one did or it was
// fixed at once.
export function chainFindings(rounds) {
  const findings = [];
  rounds.forEach((r, i) => {
    for (const u of r.earlier ?? []) {
      const f = findings.find((x) => x.id === u.id);
      if (!f) continue;
      f.status = u.status;
      f.closedRound = i + 1;
      if (u.status === 'fixed') Object.assign(f, { fixCommit: u.fixCommit, fix: u.fix });
      else f.reason = u.reason;
    }
    for (const f of r.findings) findings.push({ ...f, round: i + 1, receipt: r.reviewed, ...(f.status === 'fixed' && { closedRound: i + 1 }) });
  });
  return findings;
}

const SHA = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const SEVERITIES = ['critical', 'high', 'medium', 'low'];
// skipped: a real finding this PR leaves open. dismissed: checked and no defect.
// duplicate: another reviewer's local review on the PR already reports it; it is not posted again.
const STATUSES = ['fixed', 'skipped', 'dismissed', 'duplicate'];
// A comment of a pull request: a review thread comment or a PR comment.
const COMMENT_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+#(discussion_r|issuecomment-)\d+$/;
// checkFirst: receipts of 2026-12-11 have it; it is not posted.
const TOP = ['schema', 'reviewed', 'base', 'mergeBase', 'previousReceipt', 'reviewers', 'agent', 'model', 'coverage', 'findings', 'rereview', 'checkFirst', 'earlier'];
const EARLIER = ['id', 'status', 'fixCommit', 'fix', 'reason'];
const isPath = (v) => isText(v) && !/^\/|\\|^[A-Za-z]:|(^|\/)\.\.?(\/|$)/.test(v);
const FINDING = ['id', 'path', 'line', 'endLine', 'severity', 'category', 'title', 'problem', 'scenario', 'fix', 'status', 'fixCommit', 'reason', 'of', 'extends'];
const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const isText = (v) => typeof v === 'string' && v.trim() !== '';

// Returns the list of schema errors (empty when valid).
export function validateReceipt(r) {
  if (!isObject(r)) return ['receipt must be a JSON object'];
  const errors = [];
  const check = (ok, message) => ok || errors.push(message);
  for (const k of Object.keys(r)) check(TOP.includes(k), `unknown field ${k}`);
  check(r.schema === 1, 'schema must be 1');
  check(SHA.test(r.reviewed), 'reviewed must be a full commit sha');
  check(isText(r.base), 'base must be a ref such as origin/main');
  check(SHA.test(r.mergeBase), 'mergeBase must be a full commit sha');
  check(r.previousReceipt === null || SHA.test(r.previousReceipt), 'previousReceipt must be a full commit sha or null');
  check(Array.isArray(r.reviewers) && r.reviewers.every(isText), 'reviewers must be a list of names');
  check(isText(r.agent), 'agent must be a non-empty string');
  check(isText(r.model), 'model must be a non-empty string');
  const c = r.coverage;
  check(
    isObject(c) && Number.isInteger(c.reviewed) && Number.isInteger(c.total) && c.reviewed >= 0 && c.reviewed <= c.total,
    'coverage must be {reviewed, total} with 0 <= reviewed <= total',
  );
  check(isText(r.rereview), 'rereview must be a non-empty string');
  // Status changes of findings from earlier receipts of the chain (previousReceipt).
  if (r.earlier !== undefined) {
    check(Array.isArray(r.earlier), 'earlier must be a list');
    (Array.isArray(r.earlier) ? r.earlier : []).forEach((u, i) => {
      const at = `earlier[${i}]`;
      if (!isObject(u)) return void errors.push(`${at} must be an object`);
      for (const k of Object.keys(u)) check(EARLIER.includes(k), `${at}: unknown field ${k}`);
      check(isText(u.id), `${at}: id must be the id of a finding of an earlier receipt`);
      check(u.status === 'fixed' || u.status === 'dismissed', `${at}: status must be fixed or dismissed`);
      if (u.status === 'fixed') check(/^[0-9a-f]{7,64}$/.test(u.fixCommit) && isText(u.fix), `${at}: fixed needs fixCommit (a commit sha) and fix`);
      if (u.status === 'dismissed') check(isText(u.reason), `${at}: dismissed needs a reason`);
    });
  }
  if (!Array.isArray(r.findings)) return [...errors, 'findings must be a list'];
  const ids = new Set();
  r.findings.forEach((f, i) => {
    const at = `findings[${i}]`;
    if (!isObject(f)) return void errors.push(`${at} must be an object`);
    for (const k of Object.keys(f)) check(FINDING.includes(k), `${at}: unknown field ${k}`);
    check(typeof f.id === 'string' && /^[\w.-]{1,40}$/.test(f.id) && !ids.has(f.id), `${at}: id must be unique, letters, digits, . _ -`);
    ids.add(f.id);
    check(isPath(f.path), `${at}: path must be relative to the repository root, with /`);
    check(Number.isInteger(f.line) && f.line >= 1, `${at}: line must be an integer >= 1`);
    check(f.endLine === undefined || (Number.isInteger(f.endLine) && f.endLine >= f.line), `${at}: endLine must be an integer >= line`);
    check(SEVERITIES.includes(f.severity), `${at}: severity must be one of ${SEVERITIES.join(', ')}`);
    for (const k of ['title', 'problem', 'scenario', 'fix']) check(isText(f[k]), `${at}: ${k} must be a non-empty string`);
    // Not posted; older receipts have it.
    check(f.category === undefined || isText(f.category), `${at}: category must be a non-empty string`);
    check(STATUSES.includes(f.status), `${at}: status must be one of ${STATUSES.join(', ')}`);
    if (f.status === 'fixed') check(/^[0-9a-f]{7,64}$/.test(f.fixCommit), `${at}: a fixed finding needs fixCommit (a commit sha)`);
    else if (f.status === 'duplicate') check(COMMENT_URL.test(f.of), `${at}: a duplicate finding needs of (the URL of the comment that reports it)`);
    else if (STATUSES.includes(f.status)) check(isText(f.reason), `${at}: a ${f.status} finding needs a reason`);
    check(f.extends === undefined || (COMMENT_URL.test(f.extends) && f.status !== 'duplicate' && f.status !== 'dismissed'),
      `${at}: extends must be the URL of the comment this finding adds to, on a fixed or skipped finding`);
  });
  return errors;
}

// Longest text per field in a posted comment. Checked when a receipt is written, not when an older one is posted.
const LIMITS = { title: 50, problem: 200, scenario: 160, fix: 80, reason: 160 };
const REREVIEW_LIMIT = 200;
const LINK = /\[([^\]\n]*)\]\([^)\s]*\)/g;
// What the reader sees: a markdown link counts with its text only.
const visible = (value) => value.trim().replace(LINK, '$1');
const CODE_SPAN = /`[^`\n]*`/g;
// "PR 193", "pull request #12", "issue 7" and bare URLs: GitHub links none of them by itself.
const PLAIN_REFERENCE = /\b(?:PRs?|pull requests?|issues?)\s+#?\d+|https?:\/\/\S+/gi;

// Text that reads as code: constants, snake_case, camelCase, calls, file names and paths, model ids.
const CODE_NAMES = [
  /\b[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+\b/g,
  /\b[a-z][a-z0-9]*(?:_[a-z0-9]+)+\b/g,
  /\b[a-z][a-z0-9]*[A-Z][A-Za-z0-9]*\b/g,
  /\b[A-Za-z_][\w.]*\(\)/g,
  /\b[\w.-]+(?:\/[\w.-]+)*\.(?:py|tsx?|jsx?|mjs|go|php|tf|json|ya?ml|toml|md|sql|sh|env|html|css)\b/g,
  /\b[a-z][a-z0-9]*(?:\/[a-z0-9.]+)?(?:-[a-z0-9.]+)*-\d[a-z0-9.]*(?:-[a-z0-9.]+)*\b/g,
];
const NOT_CODE = new Set(['iOS', 'macOS', 'iPhone', 'iPad', 'eBay', 'gRPC', 'utf-8']);

// The code names in a text that are outside a code span.
function bareCodeNames(value) {
  const prose = visible(value.replace(CODE_SPAN, ' '));
  const found = CODE_NAMES.flatMap((re) => prose.match(re) ?? []).filter((name) => !NOT_CODE.has(name));
  return [...new Set(found)];
}

// Returns the list of texts that are too long, span lines or name code without backticks (empty when none).
// Needs a schema-valid receipt.
export function styleErrors(r) {
  const errors = [];
  const tooLong = (at, value, limit) =>
    visible(value).length > limit && errors.push(`${at} has ${visible(value).length} characters, the limit is ${limit}: shorten it`);
  // A PR, issue or URL as plain text; "#12" of the same repository is linked by GitHub.
  const unlinked = (at, value) => {
    const plain = value.replace(CODE_SPAN, ' ').replace(LINK, ' ').match(PLAIN_REFERENCE);
    if (plain) errors.push(`${at}: write a markdown link, e.g. [example PR 193](https://github.com/<owner>/<repo>/pull/193): ${[...new Set(plain)].join(', ')}`);
  };
  tooLong('rereview', r.rereview, REREVIEW_LIMIT);
  unlinked('rereview', r.rereview);
  if (r.checkFirst !== undefined) errors.push('checkFirst is not posted any more: remove it');
  (r.earlier ?? []).forEach((u, i) => {
    for (const k of ['fix', 'reason']) {
      if (u[k] === undefined) continue;
      tooLong(`earlier[${i}] (${u.id}): ${k}`, u[k], LIMITS[k]);
      unlinked(`earlier[${i}] (${u.id}): ${k}`, u[k]);
      const bare = bareCodeNames(u[k]);
      if (bare.length) errors.push(`earlier[${i}] (${u.id}): ${k}: put code names in backticks: ${bare.join(', ')}`);
    }
  });
  for (const f of r.findings) {
    for (const [k, limit] of Object.entries(LIMITS)) {
      if (f[k] === undefined) continue;
      tooLong(`${f.id}: ${k}`, f[k], limit);
      unlinked(`${f.id}: ${k}`, f[k]);
      const bare = bareCodeNames(f[k]);
      if (bare.length) errors.push(`${f.id}: ${k}: put code names in backticks: ${bare.join(', ')}`);
    }
    if (/\n/.test(f.title.trim())) errors.push(`${f.id}: title must be one line`);
  }
  return errors;
}

// Maps each new-side path of a `git -c core.quotePath=false diff --src-prefix=a/ --dst-prefix=b/` to its
// hunks as [first, last] new-side line numbers. Every line in a hunk is an added or context line, so GitHub
// accepts a RIGHT-side comment there.
export function parseHunks(diff) {
  const hunks = new Map();
  let ranges = null;
  let inHeader = false;
  for (const line of diff.split('\n')) {
    if (line.startsWith('diff --git ')) {
      inHeader = true;
      ranges = null;
    } else if (inHeader && line.startsWith('+++ ')) {
      // git appends a tab to names with spaces and C-quotes names with quotes or backslashes.
      // shortcut: octal, \a and \v escapes (control characters in names) make JSON.parse throw; handle them if such names appear.
      let name = line.slice(4).replace(/\t$/, '');
      if (name.startsWith('"')) name = JSON.parse(name);
      ranges = name === '/dev/null' ? null : [];
      if (ranges) hunks.set(name.replace(/^b\//, ''), ranges);
    } else if (line.startsWith('@@ ')) {
      inHeader = false;
      const m = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,(\d+))? @@/.exec(line);
      const start = Number(m[1]);
      const count = m[2] === undefined ? 1 : Number(m[2]);
      if (ranges && count > 0) ranges.push([start, start + count - 1]);
    }
  }
  return hunks;
}
