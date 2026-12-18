// Counts the test cases a commit range adds, changes and deletes, for the "Tests" line of the review summary.
// An estimate from the diff: a test is a line that declares one (it(...), def test_..., func Test..., @Test)
// in a test file, and it reaches to the next such line.
// Usage as a script: node test-changes.mjs <from> <to>
import { fileURLToPath } from 'node:url';
import { git } from './receipt.mjs';

const TEST_FILE = /(^|\/)(tests?|__tests__|specs?|e2e|cypress)\/|[._-](test|spec|cy|e2e)\.[a-z]+$|(^|\/)test_[^/]+\.py$|Tests?\.(php|java|kt|cs)$/i;
// File name pattern -> the line that declares one test.
const DECLARATIONS = [
  // test.describe, test.beforeEach, test.use and the like declare no test.
  [/\.(m?[jt]sx?|cjs)$/, /^\s*(it|test)\b(?!\.(describe|before\w*|after\w*|use|step|extend|setTimeout|slow|info)\b)(\.\w+)*\s*[(`]/],
  [/\.py$/, /^\s*(async\s+)?def\s+test\w*\s*\(/],
  [/\.go$/, /^func\s+(Test|Benchmark|Fuzz|Example)\w*\s*\(/],
  [/\.php$/, /^\s*((public\s+)?function\s+test\w*\s*\(|(it|test)\s*\(|#\[Test\]|\*\s*@test\b)/],
  [/\.(java|kt|cs)$/, /^\s*(@Test\b|@ParameterizedTest\b|\[(Fact|Theory|Test)\])/],
  [/\.rb$/, /^\s*(it|test|specify)\s/],
];
const declaration = (path) => DECLARATIONS.find(([file]) => file.test(path))?.[1];

// Test files of a `git diff --unified=0`: path, added lines by new-side number, removed lines, and the
// new-side line of every hunk.
function parse(diff) {
  const files = [];
  let file = null;
  let old = '';
  let removed = 0;
  let added = 0;
  let at = 0;
  for (const line of diff.split('\n')) {
    if (removed > 0 && line.startsWith('-')) {
      removed--;
      file?.removed.push(line.slice(1));
    } else if (added > 0 && line.startsWith('+')) {
      added--;
      file?.added.set(at++, line.slice(1));
    } else if (line.startsWith('diff --git ')) {
      file = null;
    } else if (line.startsWith('+++ ')) {
      const path = line.slice(4).replace(/\t$/, '').replace(/^b\//, '');
      // A deleted file keeps its old name for the declaration pattern.
      const name = path === '/dev/null' ? old : path;
      file = TEST_FILE.test(name) ? { path: name, deleted: path === '/dev/null', added: new Map(), removed: [], touched: [] } : null;
      if (file) files.push(file);
    } else if (line.startsWith('--- ')) {
      old = line.slice(4).replace(/\t$/, '').replace(/^a\//, '');
    } else if (line.startsWith('@@ ')) {
      const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      removed = m[1] === undefined ? 1 : Number(m[1]);
      at = Number(m[2]);
      added = m[3] === undefined ? 1 : Number(m[3]);
      file?.touched.push(at);
    }
  }
  return files;
}

// { added, changed, removed, files }: test cases, and the number of test files in the range.
export function testChanges(from, to) {
  const diff = git(['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-textconv', '--no-color', '--unified=0', '-M',
    '--src-prefix=a/', '--dst-prefix=b/', from, to]);
  const total = { added: 0, changed: 0, removed: 0, files: 0 };
  for (const file of parse(diff)) {
    total.files++;
    const pattern = declaration(file.path);
    if (!pattern) continue;
    const newTests = [...file.added.values()].filter((l) => pattern.test(l)).length;
    const goneTests = file.removed.filter((l) => pattern.test(l)).length;
    // A declaration that is removed and added again is a renamed or re-declared test.
    const redeclared = Math.min(newTests, goneTests);
    total.added += newTests - redeclared;
    total.removed += goneTests - redeclared;
    total.changed += redeclared;
    if (file.deleted || !file.touched.length) continue;
    let lines;
    try {
      lines = git(['show', `${to}:${file.path}`]).split('\n');
    } catch {
      continue;
    }
    const starts = lines.flatMap((l, i) => (pattern.test(l) ? [i + 1] : []));
    const touched = [...file.touched, ...file.added.keys()];
    starts.forEach((start, i) => {
      const end = starts[i + 1] ?? Infinity;
      if (!file.added.has(start) && touched.some((n) => n > start && n < end)) total.changed++;
    });
  }
  return total;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 4) {
    console.error('Usage: node test-changes.mjs <from> <to>');
    process.exit(2);
  }
  console.log(JSON.stringify(testChanges(process.argv[2], process.argv[3])));
}
