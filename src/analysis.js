/**
 * Pure analysis logic: no network calls and no Forge imports.
 *
 * Keeping this separate from the Jira code means it can be unit tested with
 * plain Node (`npm test`), without deploying the app.
 */

const DAY_IN_MS = 24 * 60 * 60 * 1000;

// Points added for each signal. Higher totals are listed first, so these
// numbers decide what the team hears about first at standup.
const WEIGHTS = {
  blocked: 40,
  flaggedByStatus: 30,
  overdue: 30,
  stale: 20,
  unassigned: 15,
  highPriority: 15,
  perWaitingIssue: 10,
};

// Stops one enormous blocker chain from drowning out every other signal.
const MAX_WAITING_POINTS = 50;

/** Whole days between an ISO date string and `now`, or null if unusable. */
export function daysSince(isoDate, now) {
  const time = Date.parse(isoDate ?? '');
  if (Number.isNaN(time)) return null;
  return Math.max(0, Math.floor((now - time) / DAY_IN_MS));
}

/** Jira groups every status into the categories "new", "indeterminate" or "done". */
export function isDone(fields) {
  return fields?.status?.statusCategory?.key === 'done';
}

/**
 * Read an issue's links and split them into "what blocks me" and "what I block".
 *
 * Each Jira link carries EITHER `inwardIssue` or `outwardIssue`, and the link
 * type has a phrase for each direction. For the standard "Blocks" type:
 *   - inwardIssue  -> this issue "is blocked by" the linked issue
 *   - outwardIssue -> this issue "blocks" the linked issue
 * Admins can rename or add link types, so we test the phrase, not the type name.
 */
export function readBlockingLinks(issue) {
  const blockedBy = [];
  const blocks = [];

  for (const link of issue.fields?.issuelinks ?? []) {
    const linked = link.inwardIssue ?? link.outwardIssue;
    if (!linked) continue;

    const phrase = (link.inwardIssue ? link.type?.inward : link.type?.outward) ?? '';
    const summary = {
      key: linked.key,
      summary: linked.fields?.summary ?? '',
      status: linked.fields?.status?.name ?? 'Unknown',
      done: isDone(linked.fields),
    };

    if (/\b(blocked by|depends on)\b/i.test(phrase)) blockedBy.push(summary);
    else if (/\b(blocks|depended (on )?by)\b/i.test(phrase)) blocks.push(summary);
  }

  return { blockedBy, blocks };
}

/**
 * Build a map of blocker key -> set of open issue keys directly waiting on it.
 * Both link directions are read because either end may be outside the scan.
 */
export function buildWaitingMap(issues) {
  const waitingOn = new Map();
  const add = (blockerKey, waitingKey) => {
    if (!waitingOn.has(blockerKey)) waitingOn.set(blockerKey, new Set());
    waitingOn.get(blockerKey).add(waitingKey);
  };

  for (const issue of issues) {
    if (isDone(issue.fields)) continue;
    const { blockedBy, blocks } = readBlockingLinks(issue);
    blockedBy.filter((other) => !other.done).forEach((other) => add(other.key, issue.key));
    blocks.filter((other) => !other.done).forEach((other) => add(issue.key, other.key));
  }

  return waitingOn;
}

/**
 * Every issue held up by `startKey`, directly or further down the chain.
 * The `seen` set also protects us from circular links (A blocks B blocks A).
 */
export function findAllWaiting(startKey, waitingOn) {
  const seen = new Set([startKey]);
  const queue = [startKey];

  while (queue.length > 0) {
    for (const key of waitingOn.get(queue.shift()) ?? []) {
      if (!seen.has(key)) {
        seen.add(key);
        queue.push(key);
      }
    }
  }

  seen.delete(startKey);
  return [...seen];
}

/** Work out what is wrong with one open issue, and how urgent it is. */
export function assessIssue(issue, { waitingOn, staleDays, now }) {
  const { fields } = issue;
  const reasons = [];
  const signals = [];
  let score = 0;

  const flag = (signal, points, reason) => {
    signals.push(signal);
    reasons.push(reason);
    score += points;
  };

  const inProgress = fields.status?.statusCategory?.key === 'indeterminate';
  const highPriority = /^(highest|high|critical|blocker)$/i.test(fields.priority?.name ?? '');

  const openBlockers = readBlockingLinks(issue).blockedBy.filter((other) => !other.done);
  if (openBlockers.length > 0) {
    const list = openBlockers.map((other) => `${other.key} (${other.status})`).join(', ');
    flag('blocked', WEIGHTS.blocked, `Blocked by ${list}`);
  } else if (/\b(blocked|on hold|impeded)\b/i.test(fields.status?.name ?? '')) {
    // Some teams use a status rather than a link, which hides the actual cause.
    flag('blocked', WEIGHTS.flaggedByStatus, `Status is "${fields.status.name}" but no open blocker is linked`);
  }

  // Due dates have no time, so an issue is only overdue once that day has ended.
  const dueTime = Date.parse(fields.duedate ?? '');
  if (!Number.isNaN(dueTime) && now >= dueTime + DAY_IN_MS) {
    const daysLate = Math.floor((now - dueTime) / DAY_IN_MS);
    flag('overdue', WEIGHTS.overdue, `Overdue by ${daysLate} day(s)`);
  }

  // Only started work can be stale: an untouched backlog item is normal.
  const quietDays = daysSince(fields.updated, now);
  if (inProgress && quietDays !== null && quietDays >= staleDays) {
    flag('stale', WEIGHTS.stale, `In progress, but no update for ${quietDays} day(s)`);
  }

  if (!fields.assignee && (inProgress || highPriority)) {
    const why = inProgress ? 'In progress' : `${fields.priority.name} priority`;
    flag('unassigned', WEIGHTS.unassigned, `${why} with nobody assigned`);
  }

  const waiting = findAllWaiting(issue.key, waitingOn);
  if (waiting.length > 0) {
    const points = Math.min(waiting.length * WEIGHTS.perWaitingIssue, MAX_WAITING_POINTS);
    flag('blocking-others', points, `Holding up ${waiting.length} open issue(s): ${waiting.slice(0, 5).join(', ')}`);
  }

  // Priority only raises issues that already have a problem.
  if (score > 0 && highPriority) score += WEIGHTS.highPriority;

  return {
    key: issue.key,
    summary: fields.summary ?? '',
    status: fields.status?.name ?? 'Unknown',
    priority: fields.priority?.name ?? 'None',
    assignee: fields.assignee?.displayName ?? 'Unassigned',
    score,
    signals,
    reasons,
    holdingUp: waiting.length,
  };
}

/** Assess every open issue and return the ones needing attention, worst first. */
export function analyseProject(issues, { staleDays, now, limit = 15 }) {
  const open = issues.filter((issue) => !isDone(issue.fields));
  const waitingOn = buildWaitingMap(open);
  const atRisk = open
    .map((issue) => assessIssue(issue, { waitingOn, staleDays, now }))
    .filter((result) => result.score > 0)
    .sort((a, b) => b.score - a.score || a.key.localeCompare(b.key, 'en', { numeric: true }));

  const countSignal = (signal) => atRisk.filter((result) => result.signals.includes(signal)).length;

  return {
    openIssuesChecked: open.length,
    needingAttention: atRisk.length,
    counts: {
      blocked: countSignal('blocked'),
      blockingOthers: countSignal('blocking-others'),
      stale: countSignal('stale'),
      overdue: countSignal('overdue'),
      unassigned: countSignal('unassigned'),
    },
    issues: atRisk.slice(0, limit),
  };
}

/**
 * Follow "is blocked by" links upwards until we reach issues nothing else blocks.
 *
 * `loadIssues(keys)` is passed in by the caller, so tests can supply fake data.
 * Issues are loaded one level at a time to keep the number of requests small.
 */
export async function traceBlockers(startKey, loadIssues, { maxDepth = 5, maxIssues = 50 } = {}) {
  const visited = new Map();
  const links = [];
  let currentLevel = [startKey];
  let incomplete = false;

  for (let depth = 0; currentLevel.length > 0; depth += 1) {
    if (depth > maxDepth || visited.size + currentLevel.length > maxIssues) {
      incomplete = true;
      break;
    }

    const loaded = await loadIssues(currentLevel);
    // Jira leaves out issues this user may not see, so the chain may have gaps.
    if (loaded.length < currentLevel.length) incomplete = true;

    const nextLevel = new Set();
    for (const issue of loaded) {
      const blockers = readBlockingLinks(issue).blockedBy.filter((other) => !other.done);
      visited.set(issue.key, {
        key: issue.key,
        summary: issue.fields.summary ?? '',
        status: issue.fields.status?.name ?? 'Unknown',
        assignee: issue.fields.assignee?.displayName ?? 'Unassigned',
        updated: issue.fields.updated ?? null,
        blockedBy: blockers.map((other) => other.key),
      });
      for (const blocker of blockers) {
        links.push(`${issue.key} is blocked by ${blocker.key}`);
        nextLevel.add(blocker.key);
      }
    }
    currentLevel = [...nextLevel].filter((key) => !visited.has(key));
  }

  const chain = [...visited.values()];
  const start = visited.get(startKey);
  const isBlocked = Boolean(start && start.blockedBy.length > 0);
  const rootBlockers = chain.filter((item) => item.key !== startKey && item.blockedBy.length === 0);

  return {
    found: Boolean(start),
    isBlocked,
    rootBlockers,
    // Blocked, fully explored, yet no root: the links must form a loop.
    circular: isBlocked && !incomplete && rootBlockers.length === 0,
    incomplete,
    links,
    chain,
  };
}
