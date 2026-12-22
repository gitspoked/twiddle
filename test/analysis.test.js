import assert from 'node:assert/strict';
import { test } from 'node:test';
import { analyseProject, findAllWaiting, readBlockingLinks, traceBlockers } from '../src/analysis.js';
import { boundedInteger, requireExplicitIssueKey, resolveIssueKey, resolveProjectKey } from '../src/input.js';

const NOW = Date.parse('2026-12-21T12:00:00Z');
const BLOCKS = { name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };
const status = (category, name = category) => ({ name, statusCategory: { key: category } });

/** Build a healthy issue; each test overrides only what it cares about. */
function issue(key, fields = {}) {
  return {
    key,
    fields: {
      summary: `Summary ${key}`,
      status: status('indeterminate', 'In Progress'),
      priority: { name: 'Medium' },
      assignee: { displayName: 'Sam' },
      updated: '2026-12-21T09:00:00.000+0000',
      duedate: null,
      issuelinks: [],
      ...fields,
    },
  };
}
const linked = (key, category) => ({ key, fields: { summary: key, status: status(category) } });
const blockedBy = (key, category = 'indeterminate') => ({ type: BLOCKS, inwardIssue: linked(key, category) });
const blocks = (key, category = 'new') => ({ type: BLOCKS, outwardIssue: linked(key, category) });
const analyse = (issues) => analyseProject(issues, { staleDays: 5, now: NOW });

test('healthy work is not reported', () => {
  assert.equal(analyse([issue('A-1')]).needingAttention, 0);
});

test('link direction is read correctly and unrelated links are ignored', () => {
  const relates = { type: { inward: 'relates to', outward: 'relates to' }, outwardIssue: linked('A-9', 'new') };
  const result = readBlockingLinks(issue('A-1', { issuelinks: [blockedBy('A-2'), blocks('A-3'), relates] }));
  assert.deepEqual(result.blockedBy.map((item) => item.key), ['A-2']);
  assert.deepEqual(result.blocks.map((item) => item.key), ['A-3']);
});

test('a finished blocker no longer blocks', () => {
  assert.equal(analyse([issue('A-1', { issuelinks: [blockedBy('A-2', 'done')] })]).needingAttention, 0);
});

test('stale applies to started work only, from the threshold onwards', () => {
  const old = '2026-12-16T12:00:00.000+0000'; // exactly 5 days
  assert.deepEqual(analyse([issue('A-1', { updated: old })]).issues[0].signals, ['stale']);
  assert.equal(analyse([issue('A-1', { updated: old, status: status('new') })]).needingAttention, 0);
  assert.equal(analyse([issue('A-1', { updated: '2026-12-16T12:00:01.000+0000' })]).needingAttention, 0);
});

test('an issue due today is not overdue, but one due yesterday is', () => {
  assert.equal(analyse([issue('A-1', { duedate: '2026-12-21' })]).needingAttention, 0);
  assert.deepEqual(analyse([issue('A-1', { duedate: '2026-12-20' })]).issues[0].reasons, ['Overdue by 1 day(s)']);
});

test('the root blocker counts everything waiting and ranks first', () => {
  const result = analyse([
    issue('A-1', { issuelinks: [blocks('A-2'), blocks('A-4'), blocks('A-5'), blocks('A-6')], assignee: null }),
    issue('A-2', { issuelinks: [blockedBy('A-1'), blocks('A-3')] }),
    issue('A-3', { issuelinks: [blockedBy('A-2')] }),
  ]);
  assert.equal(result.issues[0].key, 'A-1');
  assert.equal(result.issues[0].holdingUp, 5);
  assert.equal(result.counts.blocked, 2);
});

test('circular links do not loop forever', () => {
  const map = new Map([['A-1', new Set(['A-2'])], ['A-2', new Set(['A-1'])]]);
  assert.deepEqual(findAllWaiting('A-1', map), ['A-2']);
});

test('tracing finds the root blocker, loops, gaps and depth limits', async () => {
  const loader = (issues) => async (keys) => issues.filter((item) => keys.includes(item.key));
  const chain = [
    issue('A-1', { issuelinks: [blockedBy('A-2')] }),
    issue('A-2', { issuelinks: [blockedBy('B-3')] }),
    issue('B-3'),
  ];
  const traced = await traceBlockers('A-1', loader(chain));
  assert.deepEqual(traced.rootBlockers.map((item) => item.key), ['B-3']);
  assert.equal(traced.incomplete, false);

  const hidden = await traceBlockers('A-1', loader(chain.slice(0, 2)));
  assert.equal(hidden.incomplete, true);
  assert.equal(hidden.circular, false);

  const loop = [issue('A-1', { issuelinks: [blockedBy('A-2')] }), issue('A-2', { issuelinks: [blockedBy('A-1')] })];
  assert.equal((await traceBlockers('A-1', loader(loop))).circular, true);

  assert.equal((await traceBlockers('A-1', loader(chain), { maxDepth: 1 })).incomplete, true);
  assert.equal((await traceBlockers('Z-1', loader(chain))).found, false);
  assert.equal((await traceBlockers('B-3', loader(chain))).isBlocked, false);
});

test('inputs are validated before they can reach JQL', () => {
  assert.equal(resolveProjectKey({ projectKey: ' abc ' }), 'ABC');
  assert.equal(resolveProjectKey({ projectKey: 'ABC" OR project = "X' }), null);
  assert.equal(resolveProjectKey({ projectKey: 'my project', context: { jira: { projectKey: 'CTX' } } }), 'CTX');
  assert.equal(resolveIssueKey({ context: { jira: { issueKey: 'CTX-7' } } }), 'CTX-7');
  assert.equal(requireExplicitIssueKey({ context: { jira: { issueKey: 'CTX-7' } } }), null);
});

test('numbers are bounded and default when missing', () => {
  const range = { fallback: 5, min: 1, max: 90 };
  assert.equal(boundedInteger(undefined, range), 5);
  assert.equal(boundedInteger('abc', range), 5);
  assert.equal(boundedInteger(0, range), 1);
  assert.equal(boundedInteger(1000, range), 90);
});
