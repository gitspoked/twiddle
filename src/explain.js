/**
 * Turns blocker facts into five explanations, from beginner words to raw facts.
 *
 * Pure functions only: no Jira calls and no Forge imports, so `npm test` can
 * check every level. Nothing here is written by an AI model. Each sentence is
 * filled in from facts read from Jira, so changing level cannot change the facts.
 */

export const LEVELS = [
  { level: 1, name: 'Huh?' },
  { level: 2, name: 'Oh, okay' },
  { level: 3, name: 'Gotcha' },
  { level: 4, name: 'Nerd mode' },
  { level: 5, name: 'Receipts' },
];

const quoted = (item) => `"${item.summary || item.key}"`;
const hasOwner = (item) => item.assignee !== 'Unassigned';
const jobs = (count) => (count === 1 ? '1 other job' : `${count} other jobs`);

/** Shortest line of work from the start issue to its nearest root blocker. */
export function findPathToRoot(startKey, chain) {
  const byKey = new Map(chain.map((item) => [item.key, item]));
  const queue = [[startKey]];
  const seen = new Set([startKey]);

  while (queue.length > 0) {
    const path = queue.shift();
    const current = byKey.get(path[path.length - 1]);
    // A blocker this user may not see is missing from the chain: stop there.
    if (!current) continue;
    if (path.length > 1 && current.blockedBy.length === 0) return path.map((key) => byKey.get(key));
    for (const key of current.blockedBy) {
      if (!seen.has(key)) {
        seen.add(key);
        queue.push([...path, key]);
      }
    }
  }
  return [];
}

/** Which of the six situations is this issue in? */
export function readSituation({ done, trace, waitingOnThis }) {
  if (done) return 'done';
  if (trace.circular) return 'loop';
  if (trace.isBlocked) return trace.rootBlockers.length > 0 ? 'stuck' : 'hidden';
  return waitingOnThis.length > 0 ? 'holding-up' : 'clear';
}

/** Wording for an issue that is waiting on a known root blocker. */
function explainStuck({ start, root, path, extraRoots, incomplete }) {
  const owner = hasOwner(root) ? root.assignee : null;
  const between = path.length - 2;
  const more = extraRoots > 0 ? ` There ${extraRoots === 1 ? 'is 1 more thing' : `are ${extraRoots} more things`} to clear after that.` : '';
  const gap = incomplete ? ' Part of the line could not be checked, so there may be more.' : '';
  const ask = owner ? `Ask ${owner} how it is going, and if you can help.` : 'Find someone to take it. Asking your team is a great start.';

  return [
    {
      mood: 'warning',
      headline: 'This one is stuck. Here is why.',
      story: [
        `${quoted(start)} has to wait. ${quoted(root)} needs to be finished first.`,
        between > 0 ? `Think of a line at a shop: ${between === 1 ? '1 other job is' : `${between} other jobs are`} waiting in between.` : 'It is next in line after that.',
        `${owner ? `${owner} has that job.` : 'Nobody has been picked to do that job yet.'}${more}${gap}`,
      ],
      nextStep: ask,
    },
    {
      mood: 'warning',
      headline: `Waiting on ${root.key}`,
      story: [
        `This work cannot move until ${root.key} (${quoted(root)}) is finished.`,
        `${owner ? `${owner} is assigned to it` : 'Nobody is assigned to it'}, and it is marked "${root.status}".${more}${gap}`,
      ],
      nextStep: ask,
    },
    {
      mood: 'warning',
      headline: `Root blocker: ${root.key}`,
      story: [
        path.map((item) => item.key).join(' → '),
        `${root.key} is ${root.status}, ${owner ? `assigned to ${owner}` : 'unassigned'}.${more}${gap}`,
      ],
      nextStep: owner ? `Follow up with ${owner} on ${root.key}.` : `Get ${root.key} assigned.`,
    },
    {
      mood: 'warning',
      headline: `Root blocker: ${root.key} (${root.status})`,
      story: [
        ...path.slice(0, -1).map((item, index) => `${item.key} [${item.status}, ${item.assignee}] is blocked by ${path[index + 1].key}`),
        `${root.key} [${root.status}, ${root.assignee}] has no open blockers.${more}${gap}`,
      ],
      nextStep: owner ? `Follow up with ${owner} on ${root.key}.` : `Get ${root.key} assigned.`,
    },
  ];
}

/** Wording for every situation where there is no single root blocker to show. */
function explainOther(situation, { start, waitingOnThis, trace }) {
  const waitingKeys = waitingOnThis.map((item) => item.key).join(', ');
  const owner = hasOwner(start) ? start.assignee : null;
  const wording = {
    done: {
      mood: 'confirmation',
      plain: ['Done and dusted!', `${quoted(start)} is finished. Nothing left to do here.`, 'Take the win, then pick your next job.'],
      team: [`${start.key} is done`, `Status: ${start.status}.`, 'No action needed.'],
    },
    clear: {
      mood: 'confirmation',
      plain: ['All clear. Nothing is in the way!', `${quoted(start)} is not waiting on any other job that is linked to it.`, owner ? `${owner} can get going.` : 'It just needs someone to pick it up.'],
      team: [`${start.key} has no open blockers`, `Status: ${start.status}. Assignee: ${start.assignee}.`, owner ? 'Ready to progress.' : `Get ${start.key} assigned.`],
    },
    'holding-up': {
      mood: 'info',
      plain: ['This is the one to do first!', `Nothing is stopping ${quoted(start)}, but ${jobs(waitingOnThis.length)} cannot move until it is finished.`, owner ? `Ask ${owner} what would help get it done.` : 'Nobody has been picked to do it yet. Find someone to take it.'],
      team: [`${start.key} is blocking ${waitingOnThis.length}`, `Directly blocking: ${waitingKeys}. Status: ${start.status}. Assignee: ${start.assignee}.`, owner ? `Prioritise ${start.key} with ${owner}.` : `Get ${start.key} assigned.`],
    },
    loop: {
      mood: 'error',
      plain: ['These jobs are waiting for each other!', 'It is like two people at a door, each saying "after you". Nobody can go first.', 'Get the team to pick which job goes first, then remove one of the links.'],
      team: ['Circular blocker links', trace.links.join('; '), 'Remove one of the "is blocked by" links.'],
    },
    hidden: {
      mood: 'warning',
      plain: ['This one is stuck, but I cannot see the whole reason.', 'It is waiting on work that I could not fully check. You may not have access to it.', 'Ask your team lead what it is waiting on.'],
      team: ['Blocker chain could not be fully checked', trace.links.join('; '), 'Check permissions on the linked issues, or a very long chain.'],
    },
  }[situation];

  const build = ([headline, story, nextStep]) => ({ mood: wording.mood, headline, story: [story], nextStep });
  return [build(wording.plain), build(wording.plain), build(wording.team), build(wording.team)];
}

/** One level on its own, for AI apps that ask for an explanation in words. */
export function pickLevel({ situation, path, levels, receipts }, wantedLevel) {
  const { level, name, headline, story, nextStep } = levels[wantedLevel - 1];
  return {
    level,
    levelName: name,
    situation,
    headline,
    story,
    nextStep,
    // Viewed job first, the job holding everything up last. Empty if there is no line.
    line: path,
    ...(level === LEVELS.length ? { receipts } : {}),
  };
}

/** Build all five levels at once, so moving the knob is instant. */
export function explainIssue({ done, trace, waitingOnThis }) {
  const start = trace.chain[0];
  const situation = readSituation({ done, trace, waitingOnThis });
  const path = situation === 'stuck' ? findPathToRoot(start.key, trace.chain) : [];
  const root = path[path.length - 1];

  const firstFour = root
    ? explainStuck({ start, root, path, extraRoots: trace.rootBlockers.length - 1, incomplete: trace.incomplete })
    : explainOther(situation === 'stuck' ? 'hidden' : situation, { start, waitingOnThis, trace });

  // Level 5 keeps the level 4 summary and adds the full table of facts.
  const levels = [...firstFour, { ...firstFour[3], showReceipts: true }];
  return {
    situation,
    path: path.map(({ key, summary }) => ({ key, summary })),
    levels: levels.map((content, index) => ({ ...LEVELS[index], ...content })),
    receipts: trace.chain,
  };
}
