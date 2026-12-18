// Markdown of a posted local review: the finding comment, the replies and the overview. No git or gh calls.
const SEVERITY = {
  critical: ['🔴', 'Critical'],
  high: ['🟠', 'High'],
  medium: ['🟡', 'Medium'],
  low: ['🔵', 'Low'],
};
const RANK = Object.keys(SEVERITY);
// The thread comments show only the dot, so the overview ends with what each one means.
const LEGEND = `Legend: ${RANK.map((s) => `${SEVERITY[s][0]} ${s}`).join(' · ')} · ✅ fixed · ⚠️ open · 🆕 new in the latest review`;

export const short = (sha) => sha.slice(0, 7);
export const marker = (sha) => `<!-- local-review:${sha} -->`;
export const isFixed = (f) => f.status === 'fixed';
export const isDismissed = (f) => f.status === 'dismissed';
export const isDuplicate = (f) => f.status === 'duplicate';
// 'skipped' is a real finding that this PR leaves unfixed.
export const isOpen = (f) => f.status === 'skipped';
const lines = (f) => `${f.line}${f.endLine > f.line ? `-${f.endLine}` : ''}`;
export const where = (f) => `${f.path}:${lines(f)}`;

// A `<` outside a code span would be read as HTML.
const text = (s) =>
  s.trim().split(/(`[^`\n]*`)/).map((part, i) => (i % 2 ? part : part.replace(/</g, '&lt;'))).join('');
const line = (s) => text(s).replace(/\s*\n\s*/g, ' ');
const cell = (s) => line(s).replace(/\|/g, '\\|');
const dot = (f) => SEVERITY[f.severity][0];
// &nbsp; keeps the emoji and its word on one line in a narrow table column.
const badge = (f) => `${dot(f)}&nbsp;${SEVERITY[f.severity][1]}`;
// The file name is enough next to a link to the comment.
const place = (f) => `${f.path.split('/').pop()}:${lines(f)}`;
const plural = (n, word) => `${n} ${word} finding${n === 1 ? '' : 's'}`;

// The first comment of a thread: the severity colour, the title, the problem and one concrete case.
// It has no status; a fix is the reply below it. `note`: text after the title.
export const finding = (f, note = '') =>
  [`${dot(f)} **${line(f.title)}**${note && ` · ${note}`}`, text(f.problem), text(f.scenario)].join('\n\n');

// The first comment of a thread on a file: for a finding on a line that the PR does not change.
export const fileFinding = (f) => finding(f, `line ${lines(f)}`);

// A reply in the thread of another reviewer's finding that this finding adds to.
export const addition = (f) => finding(f, '➕ adds to the finding above');

// The reply on the thread of a finding that is fixed, or dismissed after it was posted.
// `addition`: the reply is in the thread of another reviewer and closes only the addition.
export const closeReply = (f, addition = false) =>
  isFixed(f)
    ? `✅ **${addition ? 'Addition fixed' : 'Fixed'}** in ${short(f.fixCommit)}: ${line(f.fix)}`
    : `🚫 **${addition ? 'Addition dismissed' : 'Dismissed'}:** ${line(f.reason)}`;

// A finding as a comment on the PR, for a file the PR does not change: with its place, and with how it
// was closed, because nothing can reply to it. `adds`: URL of the comment it adds to.
export const looseFinding = (f, adds = f.extends) =>
  finding(f, `\`${where(f)}\`${adds ? ` · ➕ adds to [this finding](${adds})` : ''}`) +
  (isFixed(f) || isDismissed(f) ? `\n\n${closeReply(f)}` : '');

// 5: nothing open. 4: only low findings open. 3: a medium one. 2: a high one. 1: a critical one.
const score = (open) => (open.length ? RANK.indexOf(open[0].severity) + 1 : 5);
const bySeverity = (a, b) => RANK.indexOf(a.severity) - RANK.indexOf(b.severity);

// The headline: score, fixed count, and the open findings per severity in their colour.
function headline(open, fixed, other) {
  const parts = fixed ? [`✅ ${fixed} fixed`] : [];
  for (const severity of RANK) {
    const n = open.filter((f) => f.severity === severity).length;
    if (n) parts.push(`${SEVERITY[severity][0]} ${n} ${severity}`);
  }
  const state = open.length ? `${parts.join(' · ')} open` : fixed ? `✅ all ${fixed} fixed` : other ? '✅ nothing open' : '✅ no findings';
  return `## Local review ${score(open)}/5: ${state}`;
}

// One sentence on what is still open, by the highest open severity.
function verdict(open) {
  const top = open[0].severity;
  const n = open.filter((f) => f.severity === top).length;
  if (top === 'low') return '🔵 **Only low findings are open.**';
  if (top === 'medium') return `🟡 **${plural(n, 'medium')} open:** check before the merge.`;
  return `${SEVERITY[top][0]} **${plural(n, top)} open:** fix before the merge.`;
}

// "3 new · 2 changed · 5 deleted", without the zero counts.
function testLine({ added, changed, removed, files }) {
  const counts = [added && `${added} new`, changed && `${changed} changed`, removed && `${removed} deleted`].filter(Boolean);
  if (counts.length) return counts.join(' · ');
  return files ? `${files} test file${files === 1 ? '' : 's'} changed, no test case added or removed` : 'no test changes';
}

const details = (title, body) => `<details>\n<summary>${title}</summary>\n\n${body}\n\n</details>`;

// The overview of a review history. It is rewritten after every review, so it shows the current state:
// the open findings first, then the fixed ones of all reviews.
// `rounds`: the receipts, oldest first. `findings`: chainFindings(rounds).
// `threads`: finding id -> URL of its comment; a finding without one is printed in full.
// `pending`: ids of findings whose comment is being posted with this review.
// `tests`: the result of testChanges(), or null to leave the line out.
// `others`: [login, URL] of the local reviews of other people on the PR.
// `holder`: the reviewed commit of the review that holds the overview.
export function summary(rounds, findings, { holder = rounds[0].reviewed, threads = new Map(), pending = new Set(), tests = null, others = [] } = {}) {
  const r = rounds.at(-1);
  const several = rounds.length > 1;
  // "Where" links to the comment of the finding only, never to the file.
  const link = (f) => (threads.has(f.id) ? `[${cell(place(f))}](${threads.get(f.id)})` : `\`${place(f)}\``);
  const title = (f) => `${several && f.round === rounds.length ? '🆕 ' : ''}${cell(f.title)}`;
  const open = findings.filter(isOpen).sort(bySeverity);
  // The newest fixes first.
  const fixed = findings.filter(isFixed).sort((a, b) => b.closedRound - a.closedRound || bySeverity(a, b));
  const dismissed = findings.filter(isDismissed).sort(bySeverity);
  const duplicates = findings.filter(isDuplicate).sort(bySeverity);
  const loose = [...open, ...fixed].filter((f) => !threads.has(f.id) && !pending.has(f.id));
  // "No fix commits, no re-review." says nothing to the reader.
  const rereview = /^no fix commits\b/i.test(r.rereview.trim()) ? [] : [`🔁 ${line(r.rereview)}`];
  return [
    `${marker(holder)}\n${headline(open, fixed.length, dismissed.length + duplicates.length)}`,
    ...(open.length ? [verdict(open)] : []),
    ...(open.length
      ? [[`**⚠️ Open (${open.length})**\n`, '| Severity | Finding | Where |', '|---|---|---|',
          ...open.map((f) => `| ${badge(f)} | ${title(f)} | ${link(f)} |`)].join('\n')]
      : []),
    ...(fixed.length
      ? [[`**✅ Fixed (${fixed.length})**\n`, '| Severity | Finding | Where | Fixed in |', '|---|---|---|---|',
          ...fixed.map((f) => `| ${badge(f)} | ${title(f)} | ${link(f)} | ${short(f.fixCommit)} |`)].join('\n')]
      : []),
    ...(tests ? [`**🧪 Tests:** ${testLine(tests)}`] : []),
    ...(loose.length ? [`**📄 Findings without a comment of their own**\n\n${loose.map((f) => looseFinding(f)).join('\n\n---\n\n')}`] : []),
    ...(dismissed.length
      ? [details(`🚫 Dismissed after a check (${dismissed.length})`,
          dismissed.map((f) => `- ${dot(f)} **${line(f.title)}** · ${link(f)}: ${line(f.reason)}`).join('\n'))]
      : []),
    ...(duplicates.length
      ? [details(`👥 Already reported by another review (${duplicates.length})`,
          duplicates.map((f) => `- ${dot(f)} **${line(f.title)}** · \`${place(f)}\`: [the existing finding](${f.of})`).join('\n'))]
      : []),
    ...(others.length ? [`👥 Other local reviews of this PR: ${others.map(([login, url]) => `[${login}](${url})`).join(', ')}`] : []),
    ...rereview,
    `<sub>${several ? `Review ${rounds.length} · ` : ''}${short(r.reviewed)} against <code>${r.base}</code> · ${r.coverage.reviewed}/${r.coverage.total} files` +
      (r.previousReceipt && !several ? ` · only the changes since the review of ${short(r.previousReceipt)}` : '') +
      ` · ${r.reviewers.map(line).join(', ') || 'no reviewers'} · ${line(r.agent)}, ${line(r.model)} · merge base ${short(r.mergeBase)}` +
      (several ? ` · earlier reviews: ${rounds.slice(0, -1).map((x) => short(x.reviewed)).join(', ')}` : '') +
      '</sub>' +
      // GitHub renders the line break inside a comment paragraph.
      `\n<sub>${LEGEND}</sub>`,
  ].join('\n\n');
}

// The body of the review that carries the threads of a later round; the overview is in the first review.
export function roundNote(rounds, findings, index, overviewUrl) {
  const r = rounds[index];
  const found = findings.filter((f) => f.round === index + 1 && !isDismissed(f) && !isDuplicate(f)).length;
  const closed = findings.filter((f) => f.closedRound === index + 1 && f.round !== index + 1).length;
  const parts = [`🆕 ${found} new finding${found === 1 ? '' : 's'}`, closed && `✅ ${closed} earlier finding${closed === 1 ? '' : 's'} closed`].filter(Boolean);
  return `${marker(r.reviewed)}\n**Local review of ${short(r.reviewed)}** (review ${index + 1}): ${parts.join(' · ')}.` +
    (overviewUrl ? ` Current state: [overview](${overviewUrl}).` : '');
}
