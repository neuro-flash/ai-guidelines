// Usage: node fetch-review-comments.mjs <owner/repo> <reviewerLoginRegex> <cutoffISO> <out.json>
// Example: node fetch-review-comments.mjs OWNER/REPO "^greptile-apps\[bot\]$" 2026-11-18T10:00:00Z answered.json
// Read-only: downloads every PR review comment with the gh CLI, keeps the reviewer's top-level
// comments created before the cutoff that someone else answered before the cutoff, writes them as JSON.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';

const [repo, reviewerPattern, cutoff, out] = process.argv.slice(2);
if (!out || !/^[\w.-]+\/[\w.-]+$/.test(repo) || Number.isNaN(Date.parse(cutoff))) {
  console.error('Usage: node fetch-review-comments.mjs <owner/repo> <reviewerLoginRegex> <cutoffISO> <out.json>');
  process.exit(2);
}
const reviewer = new RegExp(reviewerPattern);
const cutoffMs = Date.parse(cutoff);

const jq =
  // A deleted account has no user; GitHub shows it as "ghost".
  '.[] | {id, in_reply_to_id, user: (.user.login // "ghost"), created_at, path, line: (.line // .original_line), ' +
  'pr: (.pull_request_url | split("/") | last | tonumber), body} | tojson';
const raw = execFileSync(
  'gh',
  ['api', `repos/${repo}/pulls/comments?sort=created&direction=asc&per_page=100`, '--paginate', '--jq', jq],
  { encoding: 'utf8', maxBuffer: 2 ** 29 },
);
const comments = raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
const beforeCutoff = (c) => Date.parse(c.created_at) < cutoffMs;

// GitHub points every reply in a thread at the thread's first comment.
const replies = new Map();
for (const c of comments) {
  if (c.in_reply_to_id == null || c.user.endsWith('[bot]') || !beforeCutoff(c)) continue;
  replies.set(c.in_reply_to_id, [...(replies.get(c.in_reply_to_id) ?? []), { user: c.user, body: c.body.trim() }]);
}
// A reviewer's follow-up in their own thread is no answer; another reviewer's reply is.
const answersTo = (c) => (replies.get(c.id) ?? []).filter((r) => r.user !== c.user).map((r) => r.body);

const CONFIRMED = /\b(fixed|resolved|addressed|confirmed|correct|agreed|good catch|added in)\b/i;
const DECLINED = /^\W*(not\b|noted\b|kept\b|won'?t\b|deliberate)/i;
// Drops Greptile's severity badge and its "Note: If this suggestion..." footer; harmless for other reviewers.
const clean = (body) =>
  body.replace(/<a [^>]*><img [^>]*><\/a>/g, '').split(/\n+Note: If this suggestion/)[0].replace(/\s+/g, ' ').trim();

const top = comments.filter((c) => c.in_reply_to_id == null && reviewer.test(c.user) && beforeCutoff(c));
const answered = top
  .filter((c) => answersTo(c).length > 0)
  .map((c) => {
    const reply = answersTo(c).join('\n\n');
    return {
      pr: c.pr,
      created: c.created_at.slice(0, 10),
      path: c.path,
      line: c.line,
      verdict: CONFIRMED.test(reply) && !DECLINED.test(reply) ? 'confirmed' : 'disputed',
      finding: clean(c.body),
      reply,
    };
  });

writeFileSync(out, JSON.stringify(answered, null, 2) + '\n');
const confirmed = answered.filter((f) => f.verdict === 'confirmed').length;
console.log(
  `${comments.length} comments, ${top.length} reviewer findings before ${cutoff}, ` +
    `${answered.length} answered (${confirmed} confirmed, ${answered.length - confirmed} disputed) -> ${out}`,
);
