// Usage: node review-range.mjs <base> [--open]
// Prints what the next local review of HEAD must cover, from the receipts in refs/notes/local-review:
//   full <base>      no receipt on <base>..HEAD, or a merge since the last one changed the PR's own diff
//   since <sha>      only commits after the receipt on <sha>, no merge in between: review from <sha>
//   unchanged <sha>  merges since the receipt on <sha>, but the PR's own diff is the same: nothing new to review
//   done <sha>       HEAD has a receipt
// --open prints instead, as JSON, the findings that the receipts up to the newest one on <base>..HEAD leave
// open: the next receipt closes the ones the new commits fix in its "earlier" list.
import { chain, chainFindings, git, newestReceipt, readReceipt } from './receipt.mjs';

const args = process.argv.slice(2);
const open = args.includes('--open');
const [base, ...rest] = args.filter((a) => a !== '--open');
if (!base || rest.length) {
  console.error('Usage: node review-range.mjs <base> [--open]');
  process.exit(2);
}
const head = git(['rev-parse', 'HEAD']);
const say = (what, ref) => {
  console.log(`${what} ${ref}`);
  process.exit(0);
};

const prev = newestReceipt([`${base}..${head}`]);
if (open) {
  const findings = prev ? chainFindings(chain(prev)) : [];
  // An id that several receipts use (receipts before 2026-12-11) cannot be named in "earlier".
  const unique = (f) => findings.filter((x) => x.id === f.id).length === 1;
  console.log(JSON.stringify(
    findings.filter((f) => f.status === 'skipped' && unique(f))
      .map(({ id, severity, path, line, endLine, title, problem, scenario, receipt }) => ({ id, severity, path, line, endLine, title, problem, scenario, receipt })),
    null, 2));
  process.exit(0);
}
if (!prev) say('full', base);
if (prev === head) say('done', prev);
if (!git(['rev-list', '--merges', `${prev}..${head}`])) say('since', prev);

// Same added and removed lines in the same files (line numbers ignored) means the PR's own diff is unchanged.
const patchId = (from, to) =>
  git(['patch-id', '--stable'], `${git(['diff', '-U0', '--binary', '--no-ext-diff', '--no-textconv', '--no-color', from, to])}\n`).split(' ')[0];
const same = patchId(readReceipt(prev).mergeBase, prev) === patchId(git(['merge-base', base, head]), head);
say(same ? 'unchanged' : 'full', same ? prev : base);
