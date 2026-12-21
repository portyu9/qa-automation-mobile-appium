import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const testPath = '.github/scripts/controller-queue.selfcheck.mjs';
const governance = readFileSync('.github/workflows/dependency-governance.yml', 'utf8');
const autofix = readFileSync('.github/workflows/codeql-autofix.yml', 'utf8');
const policy = JSON.parse(readFileSync('.github/dependency-governance.json', 'utf8'));
const governanceGroup =
  "dependency-governance-${{ github.event_name == 'pull_request' && github.event.pull_request.head.ref || 'reconcile' }}";
const autofixGroup = 'codeql-autofix-${{ github.repository }}';

function assertQueue(source, group) {
  const lines = source.split('\n');
  const roots = lines.flatMap((line, index) => (line === 'concurrency:' ? [index] : []));
  assert.equal(roots.length, 1, 'exactly one root concurrency policy is required');
  const body = [];
  for (const line of lines.slice(roots[0] + 1)) {
    if (line && !/^\s/u.test(line)) break;
    if (line.trim()) body.push(line);
  }
  assert.deepEqual(body, ['  group: ' + group, '  cancel-in-progress: false', '  queue: max']);
}

function assertFoldedTests(source) {
  const commands = [...source.matchAll(/^\s+run: >-\n((?: {10}.+\n)+)/gmu)]
    .map((match) => match[1])
    .filter((command) => /\bnode --test\b/u.test(command));
  assert.ok(commands.some((command) => command.includes(testPath)));
  for (const command of commands) {
    assert.doesNotMatch(command, /\\\s*$/mu, 'folded YAML already joins command lines');
  }
}

test('privileged reconciliation shares one queued mutex while PR tests remain isolated', () => {
  assertQueue(governance, governanceGroup);
  assertQueue(autofix, autofixGroup);
});

test('controller queues reject split authority, cancellation, missing retention and duplicates', () => {
  for (const [source, group] of [[governance, governanceGroup], [autofix, autofixGroup]]) {
    for (const changed of [
      source.replace(group, group + '-${{ github.run_id }}'),
      source.replace(group, group + '-${{ github.event.workflow_run.head_branch }}'),
      source.replace('  cancel-in-progress: false', '  cancel-in-progress: true'),
      source.replace('  queue: max', '  queue: single'),
      source.replace('  queue: max\n', ''),
      source.replace('concurrency:\n', ''),
      source + '\nconcurrency:\n  group: competing-authority\n',
    ]) {
      assert.notEqual(changed, source);
      assert.throws(() => assertQueue(changed, group));
    }
  }
});

test('queue regression is protected, watched and actually executed without folded-shell escapes', () => {
  assert.ok(policy.manualReviewPaths.includes(testPath));
  assert.ok(governance.includes("      - '" + testPath + "'\n"));
  for (const path of [
    '.github/workflows/dependency-governance.yml',
    '.github/workflows/codeql-autofix.yml',
  ]) {
    assert.ok(policy.manualReviewPaths.includes(path));
    assert.ok(governance.includes("      - '" + path + "'\n"));
  }
  assertFoldedTests(governance);
  const escaped = governance.replace('          ' + testPath + '\n', '          ' + testPath + ' \\\n');
  assert.notEqual(escaped, governance);
  assert.throws(() => assertFoldedTests(escaped));
  assert.throws(() => assertFoldedTests(governance.replaceAll(testPath, 'missing-check.mjs')));
});
