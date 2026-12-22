import assert from 'node:assert/strict';
import { test } from 'node:test';
import { traceBlockers } from '../src/analysis.js';
import { explainIssue, findPathToRoot, pickLevel } from '../src/explain.js';

const JARGON = /\b(blocked|blocker|assignee|assigned|unassigned|status|stale|issue|ticket|dependency|standup|root|circular)\b/i;
const status = (category) => ({ name: category === 'done' ? 'Done' : 'In Progress', statusCategory: { key: category } });
const link = (direction, key, category = 'indeterminate') => ({
  type: { inward: 'is blocked by', outward: 'blocks' },
  [direction]: { key, fields: { summary: `Job ${key}`, status: status(category) } },
});
const issue = (key, links = [], assignee = null) => ({
  key,
  fields: { summary: `Job ${key}`, status: status('indeterminate'), assignee: assignee && { displayName: assignee }, updated: '2026-12-21T09:00:00.000+0000', issuelinks: links },
});

async function explain(issues, { done = false, waitingOnThis = [] } = {}) {
  const trace = await traceBlockers(issues[0].key, async (keys) => issues.filter((item) => keys.includes(item.key)));
  return explainIssue({ done, trace, waitingOnThis });
}
const allText = (level) => [level.headline, ...level.story, level.nextStep].join(' ');

const scenarios = {
  stuck: () => explain([issue('A-3', [link('inwardIssue', 'A-2')]), issue('A-2', [link('inwardIssue', 'A-1')], 'Sam'), issue('A-1')]),
  loop: () => explain([issue('A-1', [link('inwardIssue', 'A-2')]), issue('A-2', [link('inwardIssue', 'A-1')])]),
  hidden: () => explain([issue('A-1', [link('inwardIssue', 'X-9')])]),
  clear: () => explain([issue('A-1', [], 'Sam')]),
  done: () => explain([issue('A-1')], { done: true }),
  'holding-up': () => explain([issue('A-1')], { waitingOnThis: [{ key: 'A-2' }, { key: 'A-3' }] }),
};

for (const [situation, build] of Object.entries(scenarios)) {
  test(`${situation}: five complete levels, and no jargon at level 1`, async () => {
    const result = await build();
    assert.equal(result.situation, situation);
    assert.equal(result.levels.length, 5);
    for (const level of result.levels) {
      assert.ok(level.headline && level.nextStep && level.story.length > 0);
      assert.doesNotMatch(allText(level), /undefined|null|NaN|\[object/);
    }
    assert.doesNotMatch(allText(result.levels[0]), JARGON);
    assert.ok(allText(result.levels[0]).split(/\s+/).length <= 60);
  });
}

test('the line runs from the viewed job to the real root', async () => {
  const result = await scenarios.stuck();
  assert.deepEqual(result.path.map((job) => job.key), ['A-3', 'A-2', 'A-1']);
  assert.match(allText(result.levels[0]), /Nobody has been picked/);
  assert.equal(result.receipts.length, 3);
  assert.equal(result.levels[4].showReceipts, true);
});

test('several roots are counted, and hidden parts are admitted', async () => {
  const result = await explain([issue('A-1', [link('inwardIssue', 'A-2'), link('inwardIssue', 'A-3'), link('inwardIssue', 'X-9')]), issue('A-2'), issue('A-3')]);
  assert.match(allText(result.levels[0]), /1 more thing to clear/);
  assert.match(allText(result.levels[0]), /could not be checked/);
});

test('one level can be picked, and only level 5 carries the receipts', () => {
  const levels = [1, 2, 3, 4, 5].map((level) => ({ level, name: `n${level}`, headline: `h${level}`, story: [], nextStep: 'go' }));
  const everything = { situation: 'stuck', path: [{ key: 'A-1', summary: 'a' }], levels, receipts: [{ key: 'A-1' }] };
  assert.equal(pickLevel(everything, 1).headline, 'h1');
  assert.equal('receipts' in pickLevel(everything, 4), false);
  assert.deepEqual(pickLevel(everything, 5).receipts, [{ key: 'A-1' }]);
});

test('a loop inside the chain never hangs the path search', () => {
  const chain = [{ key: 'A', blockedBy: ['B'] }, { key: 'B', blockedBy: ['A'] }];
  assert.deepEqual(findPathToRoot('A', chain), []);
});
