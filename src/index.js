/**
 * Entry points for the Rovo actions declared in manifest.yml.
 *
 * Each exported function receives the inputs chosen by the agent and returns
 * plain JSON, which the agent then explains to the user in natural language.
 */
import Resolver from '@forge/resolver';
import { analyseProject, isDone, readBlockingLinks, traceBlockers } from './analysis.js';
import { LEVELS, explainIssue, pickLevel } from './explain.js';
import { boundedInteger, requireExplicitIssueKey, resolveIssueKey, resolveProjectKey } from './input.js';
import { UserFacingError, addComment, searchIssues } from './jira.js';
import { createPracticeJobs } from './practice.js';

// Request only the fields we use: responses are faster and expose less data.
const ISSUE_FIELDS = ['summary', 'status', 'priority', 'assignee', 'updated', 'duedate', 'issuelinks'];

// Keeps each action comfortably inside Forge's function time limit.
const MAX_OPEN_ISSUES = 500;
const MAX_FINISHED_ISSUES = 50;
const MAX_COMMENT_LENGTH = 2000;

/**
 * Wrap an action so that a failure becomes a message the agent can relay.
 * Unexpected errors are logged for us, but not described to the user.
 */
function action(handler) {
  return async (payload) => {
    try {
      return await handler(payload ?? {});
    } catch (error) {
      if (error instanceof UserFacingError) return { ok: false, error: error.message };
      console.error('Unexpected action failure:', error?.name, error?.stack);
      return { ok: false, error: 'Something went wrong inside the app. Please try again.' };
    }
  };
}

/** Standup view of a project: what finished recently and what is at risk now. */
export const getStandup = action(async (payload) => {
  const projectKey = resolveProjectKey(payload);
  if (!projectKey) throw new UserFacingError('Which project? Please give a project key, such as ABC.');

  const staleDays = boundedInteger(payload.staleDays, { fallback: 5, min: 1, max: 90 });
  const lookbackDays = boundedInteger(payload.lookbackDays, { fallback: 1, min: 1, max: 14 });

  // projectKey is validated and the numbers are bounded, so this JQL is safe.
  // The searches do not depend on each other, so run them at the same time.
  const [open, finished] = await Promise.all([
    searchIssues(
      `project = "${projectKey}" AND statusCategory != Done ORDER BY updated ASC`,
      ISSUE_FIELDS,
      MAX_OPEN_ISSUES,
    ),
    searchIssues(
      `project = "${projectKey}" AND statusCategory = Done AND statusCategoryChangedDate >= -${lookbackDays}d ORDER BY updated DESC`,
      ['summary', 'assignee'],
      MAX_FINISHED_ISSUES,
    ),
  ]);

  return {
    ok: true,
    projectKey,
    staleDays,
    lookbackDays,
    // Tells the agent to admit when it has not looked at everything.
    onlyPartOfProjectChecked: open.truncated,
    recentlyFinished: finished.issues.map((issue) => ({
      key: issue.key,
      summary: issue.fields.summary ?? '',
      assignee: issue.fields.assignee?.displayName ?? 'Unassigned',
    })),
    ...analyseProject(open.issues, { staleDays, now: Date.now() }),
  };
});

/** Load issues by key. Keys must come from Jira itself, or be validated first. */
const loadIssuesByKey = async (keys) => {
  const jql = `issue in (${keys.map((key) => `"${key}"`).join(', ')})`;
  return (await searchIssues(jql, ISSUE_FIELDS, keys.length)).issues;
};

/** Trace one issue back to whatever is really holding it up. */
export const findRootBlocker = action(async (payload) => {
  const issueKey = resolveIssueKey(payload);
  if (!issueKey) throw new UserFacingError('Which issue? Please give an issue key, such as ABC-123.');

  const result = await traceBlockers(issueKey, loadIssuesByKey);
  if (!result.found) throw new UserFacingError(`Could not find ${issueKey}, or you cannot see it.`);
  return { ok: true, issueKey, ...result };
});

/** Post a comment. The agent's prompt requires the user to approve it first. */
export const commentOnIssue = action(async (payload) => {
  // Never fall back to the page being viewed: a write needs an explicit target.
  const issueKey = requireExplicitIssueKey(payload);
  if (!issueKey) throw new UserFacingError('Which issue should I comment on? Please give its key, such as ABC-123.');

  const message = String(payload.message ?? '').trim();
  if (!message) throw new UserFacingError('The comment is empty, so nothing was posted.');
  if (message.length > MAX_COMMENT_LENGTH) {
    throw new UserFacingError(`The comment is over ${MAX_COMMENT_LENGTH} characters, so nothing was posted.`);
  }

  const comment = await addComment(issueKey, message);
  return { ok: true, issueKey, commentId: comment.id, message: `Comment posted on ${issueKey}.` };
});

/** Add four linked sample jobs, so anyone can try Twiddle straight away. */
export const makePracticeJobs = action(async (payload) => {
  // Like comments, this is a write: the project must be named, never guessed.
  const projectKey = resolveProjectKey({ projectKey: payload.projectKey });
  if (!projectKey) throw new UserFacingError('Which project should I put the practice jobs in? Please give its key, such as ABC.');
  return { ok: true, projectKey, ...(await createPracticeJobs(projectKey)) };
});

/** Read one issue and the line of work around it, then explain it at all five levels. */
async function buildExplanation(issueKey) {
  // Remember the issue being viewed: we also need the work waiting on it.
  let viewedIssue;
  const trace = await traceBlockers(issueKey, async (keys) => {
    const issues = await loadIssuesByKey(keys);
    viewedIssue ??= issues.find((issue) => issue.key === issueKey);
    return issues;
  });
  if (!trace.found) throw new UserFacingError(`Could not find ${issueKey}, or you cannot see it.`);

  return explainIssue({
    done: isDone(viewedIssue.fields),
    trace,
    waitingOnThis: readBlockingLinks(viewedIssue).blocks.filter((other) => !other.done),
  });
}

/** Everything the issue panel needs, with all five levels ready to show. */
const getIssueExplanation = action(async ({ issueKey: requestedKey }) => {
  const issueKey = requireExplicitIssueKey({ issueKey: requestedKey });
  if (!issueKey) throw new UserFacingError('Twiddle could not tell which issue this is. Please reload the page.');
  return { ok: true, issueKey, ...(await buildExplanation(issueKey)) };
});

/** The knob for other AI apps: the same words as the panel, one level at a time. */
export const explainJob = action(async (payload) => {
  const issueKey = resolveIssueKey(payload);
  if (!issueKey) throw new UserFacingError('Which job? Please give its key, such as ABC-123.');
  const level = boundedInteger(payload.level, { fallback: 1, min: 1, max: LEVELS.length });
  return { ok: true, issueKey, ...pickLevel(await buildExplanation(issueKey), level) };
});

/** Connects the issue panel to the code above. */
const resolver = new Resolver();
// The key comes from Jira's own page context, not from anything typed in.
resolver.define('getIssueExplanation', ({ context }) => (
  getIssueExplanation({ issueKey: context?.extension?.issue?.key })
));
export const panelResolver = resolver.getDefinitions();
