// Usage:
//   node post-review.mjs <pr-number> [--dry-run] [--update] [--resolve-skipped] [--repo owner/name]
//   node post-review.mjs <pr-number> --others [--repo owner/name]
//   node post-review.mjs --commit-comment [--sha <sha>] [--post] [--repo owner/name]
// Posts the local-review receipts (see write-receipt.mjs) of the PR's own commits and keeps them up to date.
// The receipts linked by previousReceipt are one review history. Only the reviews and comments of the gh
// account that runs the script are read as its own; every reviewer has their own overview.
// - The first review posted for the history holds the overview. Every run rewrites it to the state after
//   the newest receipt: open findings, then the fixed ones of all receipts.
// - One pull request review (event COMMENT) per receipt, on the receipted commit, with one inline comment
//   per fixed or open finding on a line of the PR diff (mergeBase..reviewed). A later receipt's review has
//   a short note instead of the overview; a later receipt without inline comments gets no review.
// - Best effort, a second review holds what the first cannot: a thread on the file for each finding on a
//   line the PR does not change (in a file it changes), a reply in the thread of another reviewer for a
//   finding that adds to it ("extends"), and the reply that closes a finding ("Fixed in <sha>", "Dismissed").
// - A finding in a file the PR does not change cannot have a thread; it gets a comment on the PR.
// - The thread of a finding is resolved in the run that posts its closing reply. Threads of other
//   reviewers are never resolved.
// Dismissed and duplicate findings get no comment. A review in an older format is left as it is, and a
// history starts after it.
// --update also rewrites the thread comments in the current format.
// --resolve-skipped also resolves the threads of open (skipped) findings: for a branch whose rules block
// a merge with open review threads. The overview keeps every finding.
// --dry-run prints what a run would post and writes nothing.
// --others prints the local reviews of other accounts on the PR and their findings as JSON, for the
// duplicate check before a receipt is written. It needs no receipt.
// The markdown is in render.mjs.
// --commit-comment (repositories without PRs): the summary of the newest receipt from HEAD (or --sha) as a
// commit comment. Printed only; posted with --post.
// Needs gh logged in and the PR head in the local clone.
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { chain, chainFindings, git, newestReceipt, parseHunks, readReceipt, validateReceipt } from './receipt.mjs';
import { addition, closeReply, fileFinding, finding, isDismissed, isFixed, isOpen, looseFinding, marker, roundNote, short, summary, where } from './render.mjs';
import { testChanges } from './test-changes.mjs';

const USAGE = `Usage:
  node post-review.mjs <pr-number> [--dry-run] [--update] [--resolve-skipped] [--repo owner/name]
  node post-review.mjs <pr-number> --others [--repo owner/name]
  node post-review.mjs --commit-comment [--sha <sha>] [--post] [--repo owner/name]`;
const fail = (message) => {
  console.error(`post-review: ${message}`);
  process.exit(1);
};
const gh = (args, input) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 2 ** 29, input });
// ASCII output; JSON escapes carry every other character.
const json = (v) =>
  JSON.stringify(v, null, 2).replace(/[^\n -~]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
const graphql = (query, variables) => JSON.parse(gh(['api', 'graphql', '--input', '-'], json({ query, variables }))).data;
const lines = (text) => text.split('\n').filter(Boolean).map((l) => JSON.parse(l));
// A finding comment starts with both markers: the finding id, then the commit of its receipt.
// Reviews of 2026-12-11 have <!-- lr2 --> without the commit.
const FORMAT = '<!-- lr2';
const FINDING = /^<!-- lr:([\w.-]+) -->/;
const markers = (f) => `<!-- lr:${f.id} --><!-- lr2:${f.receipt} -->`;
const closeMarker = (id) => `<!-- lr-fix:${id} -->`;
// The body of a review in the current format: the overview, or the note of a later receipt.
const OVERVIEW = /\n## Local review [0-9]\/5/;
const NOTE = /\n\*\*Local review of /;
const same = (a, b) => a.replace(/\r\n/g, '\n').trim() === b.replace(/\r\n/g, '\n').trim();
// fixed, or dismissed by a later receipt than the one that found it.
const closed = (f) => isFixed(f) || (isDismissed(f) && f.closedRound !== undefined);
// A fixed or open finding gets a comment.
const posts = (f) => isFixed(f) || isOpen(f);

let opt;
let positionals;
try {
  ({ values: opt, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      'dry-run': { type: 'boolean' },
      update: { type: 'boolean' },
      'resolve-skipped': { type: 'boolean' },
      others: { type: 'boolean' },
      repo: { type: 'string' },
      'commit-comment': { type: 'boolean' },
      sha: { type: 'string' },
      post: { type: 'boolean' },
    },
  }));
} catch (e) {
  fail(`${e.message}\n${USAGE}`);
}
const pr = positionals[0];
const prMode = !opt['commit-comment'];
if (prMode
  ? positionals.length !== 1 || !/^\d+$/.test(pr) || opt.post || opt.sha
  : positionals.length || opt['resolve-skipped'] || opt.update || opt.others) {
  console.error(USAGE);
  process.exit(2);
}

let repo;
try {
  repo = opt.repo ?? gh(['repo', 'view', '--json', 'nameWithOwner', '--jq', '.nameWithOwner']).trim();
  if (!/^[\w.-]+\/[\w.-]+$/.test(repo)) fail(`not a GitHub repository name: ${repo}`);
  if (!prMode) commitComment();
  else if (opt.others) printOthers();
  else prReview();
} catch (e) {
  fail(e.message);
}

function load(sha) {
  if (!sha) fail('no receipt found: run the local-review flow and write-receipt.mjs first');
  let r;
  try {
    r = readReceipt(sha);
  } catch (e) {
    fail(`the note on ${short(sha)} is not JSON: ${e.message}`);
  }
  if (!r) fail(`no receipt on ${short(sha)}`);
  const errors = validateReceipt(r);
  if (errors.length) fail(`the receipt on ${short(sha)} is invalid:\n  ${errors.join('\n  ')}`);
  if (r.reviewed !== sha) fail(`the note on ${short(sha)} is the receipt of ${short(r.reviewed)} (copied by notes.rewriteRef?)`);
  return r;
}

// The test cases the whole PR adds, changes and deletes; null when git cannot diff the range.
function tests(r) {
  try {
    return testChanges(r.mergeBase, r.reviewed);
  } catch {
    return null;
  }
}

// The gh account that runs the script.
function login() {
  return gh(['api', 'user', '--jq', '.login']).trim();
}

// The reviews of the PR, oldest first.
function readReviews() {
  return lines(gh(['api', `repos/${repo}/pulls/${pr}/reviews?per_page=100`, '--paginate', '--jq',
    '.[] | {id, login: (.user.login // ""), url: .html_url, body: (.body // "")} | tojson']));
}

// The comments on the PR itself (not on its diff).
function readPrComments() {
  return lines(gh(['api', `repos/${repo}/issues/${pr}/comments?per_page=100`, '--paginate', '--jq',
    '.[] | {id, login: (.user.login // ""), url: .html_url, body: (.body // "")} | tojson']));
}

// The review threads of the PR with their comments, or null when GitHub cannot be read.
function readThreadNodes() {
  const [owner, name] = repo.split('/');
  const query = `query($owner: String!, $name: String!, $number: Int!, $endCursor: String) {
    repository(owner: $owner, name: $name) { pullRequest(number: $number) {
      reviewThreads(first: 100, after: $endCursor) { pageInfo { hasNextPage endCursor }
        nodes { id isResolved subjectType path line
          comments(first: 50) { nodes { databaseId url body author { login } pullRequestReview { databaseId } } } } } } } }`;
  try {
    return lines(gh(['api', 'graphql', '--paginate', '-f', `query=${query}`, '-f', `owner=${owner}`, '-f', `name=${name}`,
      '-F', `number=${pr}`, '--jq', '.data.repository.pullRequest.reviewThreads.nodes[] | tojson']));
  } catch {
    return null;
  }
}

// `threads`: finding id -> the comment of this account that reports it, with its thread.
// `index`: id of every review comment -> its thread and the first comment of that thread.
// `reviewIds`: per receipt the id of its posted review, or null. Null when GitHub cannot be read.
function readThreads(findings, reviewIds, me) {
  const nodes = readThreadNodes();
  if (!nodes) return null;
  const byId = new Map(findings.map((f) => [f.id, f]));
  const threads = new Map();
  const index = new Map();
  for (const t of nodes) {
    const comments = t.comments.nodes;
    comments.forEach((c, at) => {
      index.set(c.databaseId, { thread: t.id, top: comments[0].databaseId });
      const f = byId.get(FINDING.exec(c.body)?.[1]);
      if (!f || threads.has(f.id) || c.author?.login !== me) return;
      // The comment names the receipt, or it is in the review of that receipt.
      const review = reviewIds[f.round - 1];
      if (!c.body.includes(`<!-- lr2:${f.receipt} -->`) && !(at === 0 && review !== null && c.pullRequestReview?.databaseId === review)) return;
      // Below the first comment only a finding that adds to another reviewer's thread.
      if (at > 0 && !f.extends) return;
      threads.set(f.id, {
        thread: t.id,
        comment: c.databaseId,
        top: comments[0].databaseId,
        url: c.url,
        body: c.body,
        onFile: t.subjectType === 'FILE',
        foreign: at > 0,
        resolved: t.isResolved,
        current: c.body.includes(FORMAT),
        replied: comments.slice(at + 1).some((x) => x.author?.login === me && x.body.includes(closeMarker(f.id))),
      });
    });
  }
  return { threads, index };
}

function prReview() {
  const me = login();
  const info = JSON.parse(gh(['pr', 'view', pr, '--repo', repo, '--json', 'id,headRefOid,commits']));
  try {
    git(['cat-file', '-e', `${info.headRefOid}^{commit}`]);
  } catch {
    fail(`the PR head ${short(info.headRefOid)} is not in this clone: git fetch origin`);
  }
  const own = new Set(info.commits.map((c) => c.oid));
  const sha = newestReceipt([info.headRefOid], own);
  load(sha);
  const endpoint = `repos/${repo}/pulls/${pr}/reviews`;
  const all = readReviews();
  const reviewOf = (list, r) => list.find((v) => v.login === me && v.body.includes(marker(r.reviewed))) ?? null;
  const isCurrent = (v) => OVERVIEW.test(v.body) || NOTE.test(v.body);
  let rounds = chain(sha);
  const newest = reviewOf(all, rounds.at(-1));
  if (newest && !isCurrent(newest)) return legacy(newest, me);

  // The history starts after a receipt of another PR (a stacked branch), after a review in an older format
  // and after a receipt that reuses a finding id (receipts before 2026-12-11 number from F1 each time).
  const seen = new Set();
  for (let i = rounds.length - 1; i >= 0; i--) {
    const review = reviewOf(all, rounds[i]);
    if (!own.has(rounds[i].reviewed) || (review && !isCurrent(review)) || rounds[i].findings.some((f) => seen.has(f.id))) {
      rounds = rounds.slice(i + 1);
      break;
    }
    for (const f of rounds[i].findings) seen.add(f.id);
  }
  const findings = chainFindings(rounds);
  const reviews = rounds.map((r) => reviewOf(all, r));
  // The overview is in the first posted review of the history.
  const holder = Math.max(0, reviews.findIndex(Boolean));
  // The newest overview per other account.
  const others = [...new Map(all.filter((v) => v.login !== me && OVERVIEW.test(v.body)).map((v) => [v.login, v.url]))];
  for (const [who, url] of others)
    console.error(`post-review: PR #${pr} also has a local review by ${who}: ${url} (its findings: --others)`);
  const hunks = rounds.map((r) => parseHunks(git(['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color',
    '--unified=3', '--inter-hunk-context=0', '--src-prefix=a/', '--dst-prefix=b/', r.mergeBase, r.reviewed])));
  const counted = tests(rounds.at(-1));
  const read = () => readThreads(findings, reviews.map((v) => v?.id ?? null), me);
  let state = read();
  if (!state) fail('could not read the review threads of the PR; run the script again.');
  let prComments;
  try {
    prComments = readPrComments().filter((c) => c.login === me);
  } catch {
    fail('could not read the comments of the PR; run the script again.');
  }

  // Receipts whose inline comments GitHub refused: their findings go on the files.
  const noLines = new Set();
  const hunkOf = (f) => hunks[f.round - 1].get(f.path)?.find(([first, last]) => first <= f.line && f.line <= last);
  const prComment = (f) => prComments.find((c) => c.body.startsWith(markers(f)));
  // Where the comment of a finding goes: 'reply' in the thread it adds to, 'line' of the PR diff, 'file' for
  // a line outside the hunks of a file the PR changes, 'pr' for a file the PR does not change.
  const placeOf = (f) => {
    if (prComment(f)) return 'pr';
    if (f.extends) return state.index.has(Number(/#discussion_r(\d+)$/.exec(f.extends)?.[1])) ? 'reply' : 'pr';
    if (!noLines.has(f.round - 1) && hunkOf(f)) return 'line';
    // A file that only a later commit of the PR changes has threads too.
    return hunks[f.round - 1].has(f.path) || hunks.at(-1).has(f.path) ? 'file' : 'pr';
  };
  const inline = (f) => {
    // A multi-line comment must stay inside one hunk.
    const range = f.endLine > f.line && f.endLine <= hunkOf(f)[1];
    return {
      path: f.path,
      ...(range && { start_line: f.line, start_side: 'RIGHT' }),
      line: range ? f.endLine : f.line,
      side: 'RIGHT',
      body: `${markers(f)}\n${finding(f)}`,
    };
  };
  // Fixed and open findings that have no comment yet.
  const missing = () => findings.filter((f) => posts(f) && !state.threads.has(f.id) && !prComment(f));
  // The reviews to post: for the receipt that holds the overview, and for each one with inline comments.
  const toPost = () =>
    rounds.flatMap((r, i) => {
      if (reviews[i]) return [];
      const comments = missing().filter((f) => f.round === i + 1 && placeOf(f) === 'line').map(inline);
      return i === holder || comments.length ? [{ i, comments }] : [];
    });
  // The findings whose PR comment is missing or has another text. A dismissed one gets no new comment.
  const prPlan = () =>
    findings.filter((f) => (posts(f) || closed(f)) && !state.threads.has(f.id) && placeOf(f) === 'pr')
      .map((f) => ({ f, body: `${markers(f)}\n${looseFinding(f)}`, found: prComment(f) }))
      .filter(({ f, body, found }) => (found ? !same(found.body, body) : posts(f)));
  // Closed findings whose thread has no closing reply.
  const due = (done = new Set()) =>
    findings.filter((f) => closed(f) && state.threads.get(f.id)?.current && !state.threads.get(f.id).replied && !done.has(f.id));
  const urls = () => new Map([
    ...findings.filter(prComment).map((f) => [f.id, prComment(f).url]),
    ...[...state.threads].map(([id, t]) => [id, t.url]),
  ]);
  const overview = (pending = new Set()) =>
    summary(rounds, findings, { holder: rounds[holder].reviewed, threads: urls(), pending, tests: counted, others });
  const body = (i, pending) => (i === holder ? overview(pending) : roundNote(rounds, findings, i, reviews[holder]?.url));
  const list = (fs) => fs.map((f) => `${f.id} (${where(f)})`).join(', ') || 'none';

  if (opt['dry-run']) {
    const open = missing();
    const pending = new Set(open.map((f) => f.id));
    const replies = [...due(), ...open.filter((f) => closed(f) && placeOf(f) !== 'pr')];
    const resolve = opt['resolve-skipped']
      ? findings.filter((f) => posts(f) && placeOf(f) !== 'pr' && !state.threads.get(f.id)?.foreign && !state.threads.get(f.id)?.resolved)
      : replies.filter((f) => placeOf(f) !== 'reply' && !state.threads.get(f.id)?.foreign);
    const rewritten = rounds.flatMap((r, i) => (reviews[i] && !same(reviews[i].body, body(i, pending)) ? [short(r.reviewed)] : []));
    console.log(json({
      reviews: toPost().map(({ i, comments }) => ({ commit_id: rounds[i].reviewed, event: 'COMMENT', body: body(i, pending), comments })),
      fileThreads: open.filter((f) => placeOf(f) === 'file').map((f) => ({ finding: f.id, path: f.path, body: fileFinding(f) })),
      additions: open.filter((f) => placeOf(f) === 'reply').map((f) => ({ finding: f.id, to: f.extends, body: addition(f) })),
      prComments: prPlan().map(({ f, body: text, found }) => ({ finding: f.id, ...(found && { rewrites: found.url }), body: text })),
      replies: replies.map((f) => ({ finding: f.id, body: closeReply(f, Boolean(f.extends) && placeOf(f) === 'reply') })),
      overview: overview(pending),
    }));
    return console.log(`Dry run, nothing changed. PR #${pr}, ${rounds.length} receipt${rounds.length === 1 ? '' : 's'} up to ${short(sha)}: ` +
      `reviews to post ${toPost().length}, file threads ${open.filter((f) => placeOf(f) === 'file').length}, ` +
      `additions ${open.filter((f) => placeOf(f) === 'reply').length}, PR comments ${prPlan().length}, closing replies ${replies.length}. ` +
      `Would rewrite the review of: ${rewritten.join(', ') || 'none'}. Would resolve the threads of: ${list(resolve)}.`);
  }

  for (const { i, comments } of toPost()) {
    const pending = new Set(missing().map((f) => f.id));
    const post = (inlineComments) =>
      JSON.parse(gh(['api', endpoint, '--method', 'POST', '--input', '-'],
        json({ commit_id: rounds[i].reviewed, event: 'COMMENT', body: body(i, pending), comments: inlineComments })));
    let review;
    try {
      review = post(comments);
    } catch {
      // One line GitHub's diff lacks (other diff algorithm or merge base) fails the whole review.
      const now = reviewOf(readReviews(), rounds[i]);
      if (now) {
        reviews[i] = now;
        continue;
      }
      console.error(`post-review: GitHub refused the review of ${short(rounds[i].reviewed)}; its findings go on their files as threads.`);
      noLines.add(i);
      if (i !== holder) continue;
      review = post([]);
    }
    reviews[i] = { id: review.id, login: me, url: review.html_url, body: review.body ?? '' };
    console.log(`Posted ${review.html_url}`);
    state = read() ?? state;
  }
  if (!reviews.some(Boolean)) return;

  // The second pass replies on the threads that the first pass created.
  const replied = new Set();
  for (let pass = 0; pass < 2; pass++) {
    const open = pass === 0 ? missing() : [];
    const files = open.filter((f) => placeOf(f) === 'file');
    const additions = open.filter((f) => placeOf(f) === 'reply');
    const replies = due(replied);
    if (!files.length && !additions.length && !replies.length) break;
    const posted = postSecondReview(files, additions, replies, state, info.id, sha);
    for (const id of posted.replied) replied.add(id);
    if (!posted.threads) break;
    state = read() ?? state;
  }

  for (const { f, body: text, found } of prPlan()) {
    try {
      if (found) {
        gh(['api', `repos/${repo}/issues/comments/${found.id}`, '--method', 'PATCH', '--input', '-'], json({ body: text }));
        found.body = text;
        console.log(`Rewrote the PR comment of ${f.id}.`);
      } else {
        const made = JSON.parse(gh(['api', `repos/${repo}/issues/${pr}/comments`, '--method', 'POST', '--input', '-'], json({ body: text })));
        prComments.push({ id: made.id, login: me, url: made.html_url, body: text });
        console.log(`Posted the PR comment of ${f.id}.`);
      }
    } catch {
      console.error(`post-review: could not post the PR comment of ${f.id}; it stays in the overview.`);
    }
  }

  if (opt.update)
    for (const f of findings) {
      const t = state.threads.get(f.id);
      const text = t && `${markers(f)}\n${t.foreign ? addition(f) : t.onFile ? fileFinding(f) : finding(f)}`;
      if (!t || same(t.body, text)) continue;
      try {
        gh(['api', `repos/${repo}/pulls/comments/${t.comment}`, '--method', 'PATCH', '--input', '-'], json({ body: text }));
        console.log(`Rewrote the thread comment of ${f.id}.`);
      } catch {
        console.error(`post-review: could not rewrite the thread comment of ${f.id}.`);
      }
    }

  // The overview and the notes of later receipts, in the state after the newest receipt.
  rounds.forEach((r, i) => {
    if (!reviews[i]) return;
    const text = body(i);
    if (same(reviews[i].body, text)) return;
    try {
      gh(['api', `${endpoint}/${reviews[i].id}`, '--method', 'PUT', '--input', '-'], json({ body: text }));
      console.log(i === holder ? `Updated the overview: ${reviews[i].url}` : `Updated the note of ${short(r.reviewed)}.`);
    } catch {
      console.error(`post-review: could not update the review of ${short(r.reviewed)}; run the script again.`);
    }
  });

  // Only threads closed in this run: a later run leaves a thread alone that a person reopened.
  for (const f of findings) {
    const t = state.threads.get(f.id);
    if (!t || t.foreign || t.resolved || !(opt['resolve-skipped'] || replied.has(f.id))) continue;
    resolveThread(t.thread, f.id);
  }
}

function resolveThread(thread, id) {
  try {
    graphql('mutation($id: ID!) { resolveReviewThread(input: {threadId: $id}) { thread { isResolved } } }', { id: thread });
    console.log(`Resolved the thread of ${id}.`);
  } catch {
    console.error(`post-review: could not resolve the thread of ${id}; resolve it by hand.`);
  }
}

// A review in an older format: nothing is added or rewritten. --resolve-skipped resolves its threads.
function legacy(review, me) {
  console.log(`PR #${pr} has the review ${review.url} in an older format; it stays as it is.`);
  if (!opt['resolve-skipped']) return;
  const nodes = readThreadNodes();
  if (!nodes) return console.error('post-review: could not read the review threads; run the script again.');
  for (const t of nodes) {
    const first = t.comments.nodes[0];
    const id = FINDING.exec(first?.body ?? '')?.[1];
    if (!id || t.isResolved || first.author?.login !== me || first.pullRequestReview?.databaseId !== review.id) continue;
    if (opt['dry-run']) console.log(`Dry run: would resolve the thread of ${id}.`);
    else resolveThread(t.id, id);
  }
}

// Posts the threads on files, the additions to threads of other reviewers and the closing replies. One
// pending review holds them, so GitHub sends one notification; when the account already has a pending
// review on the PR, each one is posted on its own.
// Returns the number of new comments that report a finding and the ids of the findings that got their reply.
function postSecondReview(files, additions, replies, state, prId, sha) {
  let pending = null;
  try {
    pending = graphql('mutation($pr: ID!, $sha: GitObjectID!) { addPullRequestReview(input: {pullRequestId: $pr, commitOID: $sha}) { pullRequestReview { id } } }',
      { pr: prId, sha }).addPullRequestReview.pullRequestReview.id;
  } catch {
    pending = null;
  }
  const comments = `repos/${repo}/pulls/${pr}/comments`;
  const reply = (thread, top, body) => {
    if (pending)
      graphql('mutation($review: ID!, $thread: ID!, $body: String!) { addPullRequestReviewThreadReply(input: {pullRequestReviewId: $review, pullRequestReviewThreadId: $thread, body: $body}) { comment { id } } }',
        { review: pending, thread, body });
    else gh(['api', `${comments}/${top}/replies`, '--method', 'POST', '--input', '-'], json({ body }));
  };
  let added = 0;
  const replied = new Set();
  for (const f of files) {
    const body = `${markers(f)}\n${fileFinding(f)}`;
    let thread = null;
    try {
      if (pending)
        thread = graphql('mutation($review: ID!, $path: String!, $body: String!) { addPullRequestReviewThread(input: {pullRequestReviewId: $review, path: $path, subjectType: FILE, body: $body}) { thread { id } } }',
          { review: pending, path: f.path, body }).addPullRequestReviewThread.thread?.id ?? null;
      else gh(['api', comments, '--method', 'POST', '--input', '-'], json({ body, commit_id: sha, path: f.path, subject_type: 'file' }));
      added++;
    } catch {
      console.error(`post-review: could not post the file thread of ${f.id}; it stays in the overview.`);
      continue;
    }
    if (!thread || !closed(f)) continue;
    try {
      reply(thread, null, `${closeMarker(f.id)}\n${closeReply(f)}`);
      replied.add(f.id);
    } catch {
      // The next pass posts the closing reply, after the thread is submitted.
    }
  }
  for (const f of additions) {
    const target = state.index.get(Number(/#discussion_r(\d+)$/.exec(f.extends)[1]));
    try {
      reply(target.thread, target.top, `${markers(f)}\n${addition(f)}`);
      added++;
    } catch {
      console.error(`post-review: could not post ${f.id} in the thread it adds to; it stays in the overview.`);
    }
  }
  for (const f of replies) {
    const t = state.threads.get(f.id);
    try {
      reply(t.thread, t.top, `${closeMarker(f.id)}\n${closeReply(f, t.foreign)}`);
      replied.add(f.id);
    } catch {
      console.error(`post-review: could not post the closing reply of ${f.id}; run the script again.`);
    }
  }
  if (pending) {
    try {
      if (added || replied.size) graphql('mutation($review: ID!) { submitPullRequestReview(input: {pullRequestReviewId: $review, event: COMMENT}) { pullRequestReview { id } } }', { review: pending });
      else graphql('mutation($review: ID!) { deletePullRequestReview(input: {pullRequestReviewId: $review}) { pullRequestReview { id } } }', { review: pending });
    } catch {
      console.error('post-review: the file threads and replies are in a pending review; submit it on the PR by hand.');
      return { threads: 0, replied: new Set() };
    }
  }
  if (added) console.log(`Posted ${added} thread comment${added === 1 ? '' : 's'}.`);
  if (replied.size) console.log(`Posted the closing replies of ${[...replied].join(', ')}.`);
  return { threads: added, replied };
}

// The local reviews of other accounts on the PR: their overviews and each finding comment, as JSON.
function printOthers() {
  const me = login();
  const strip = (body) => body.replace(/<!--[^>]*-->\n?/g, '').trim();
  const overviews = readReviews().filter((v) => v.login !== me && OVERVIEW.test(v.body)).map((v) => ({ reviewer: v.login, url: v.url }));
  const nodes = readThreadNodes();
  if (!nodes) fail('could not read the review threads of the PR; run the script again.');
  const found = [];
  for (const t of nodes)
    for (const c of t.comments.nodes)
      if (c.author?.login !== me && FINDING.test(c.body))
        found.push({ reviewer: c.author?.login ?? '', url: c.url, path: t.path, line: t.line, resolved: t.isResolved, text: strip(c.body) });
  for (const c of readPrComments())
    if (c.login !== me && FINDING.test(c.body)) found.push({ reviewer: c.login, url: c.url, text: strip(c.body) });
  console.log(json({ overviews, findings: found }));
}

function commitComment() {
  let sha = null;
  if (opt.sha) {
    try {
      sha = git(['rev-parse', '--verify', '--quiet', `${opt.sha}^{commit}`]);
    } catch {
      fail(`no such commit: ${opt.sha}`);
    }
  } else sha = newestReceipt(['HEAD']);
  const r = load(sha);
  const endpoint = `repos/${repo}/commits/${sha}/comments`;
  if (gh(['api', `${endpoint}?per_page=100`, '--paginate', '--jq', '.[].body']).includes(marker(sha)))
    return console.log(`${short(sha)} already has the review comment; nothing posted.`);
  const payload = { body: summary([r], chainFindings([r]), { tests: tests(r) }) };
  if (!opt.post || opt['dry-run']) {
    console.log(json(payload));
    return console.log(`Not posted. Add --post to post it on ${short(sha)}.`);
  }
  console.log(`Posted ${JSON.parse(gh(['api', endpoint, '--method', 'POST', '--input', '-'], json(payload))).html_url}`);
}
