/**
 * Practice jobs: four made-up issues that tell one small story, so a new user
 * can see Twiddle work without building anything by hand.
 */
import { readBlockingLinks } from './analysis.js';
import {
  createIssue, findBasicIssueType, findBlocksLinkType, linkBlocker, searchIssues, startIssue, updateIssue,
} from './jira.js';

const DAY_IN_MS = 24 * 60 * 60 * 1000;
const CONTRACT = 'Approve the payment provider contract';
const PAYMENTS = 'Connect the payment API';
const CHECKOUT = 'Build the checkout page';
const HELP_PAGE = 'Update the help page';
const SUMMARIES = [CONTRACT, PAYMENTS, CHECKOUT, HELP_PAGE];

// Each pair reads: the first job must be finished before the second can start.
const WAITING_PAIRS = [[CONTRACT, PAYMENTS], [PAYMENTS, CHECKOUT]];

/** Open practice jobs already in the project, by summary. The oldest wins. */
async function findExistingJobs(projectKey) {
  const anySummary = SUMMARIES.map((summary) => `summary ~ "\\"${summary}\\""`).join(' OR ');
  const { issues } = await searchIssues(
    `project = "${projectKey}" AND statusCategory != Done AND (${anySummary}) ORDER BY created ASC`,
    ['summary', 'issuelinks'],
    SUMMARIES.length * 5,
  );
  const jobs = new Map();
  for (const issue of issues) {
    const { summary } = issue.fields;
    // Jira's text search is loose, so keep exact matches only.
    if (SUMMARIES.includes(summary) && !jobs.has(summary)) jobs.set(summary, issue);
  }
  return jobs;
}

/**
 * Make sure all four jobs and both links exist, adding only what is missing.
 * Asking twice makes no copies, and asking again after a failure repairs it.
 */
export async function createPracticeJobs(projectKey) {
  const existing = await findExistingJobs(projectKey);
  const missingJobs = SUMMARIES.filter((summary) => !existing.has(summary));
  const missingLinks = WAITING_PAIRS.filter(([blocker, blocked]) => {
    if (!existing.has(blocker) || !existing.has(blocked)) return true;
    const { blockedBy } = readBlockingLinks(existing.get(blocked));
    return !blockedBy.some((other) => other.key === existing.get(blocker).key);
  });

  const keys = Object.fromEntries([...existing].map(([summary, issue]) => [summary, issue.key]));
  let skipped = 0;

  if (missingJobs.length > 0 || missingLinks.length > 0) {
    // Check everything we need before creating anything.
    const [issueTypeId, linkTypeName] = await Promise.all([findBasicIssueType(projectKey), findBlocksLinkType()]);
    for (const summary of missingJobs) keys[summary] = await createIssue(projectKey, issueTypeId, summary);
    for (const [blocker, blocked] of missingLinks) await linkBlocker(linkTypeName, keys[blocker], keys[blocked]);

    // Nice to have: some projects hide due dates or use unusual workflows.
    const yesterday = new Date(Date.now() - DAY_IN_MS).toISOString().slice(0, 10);
    const extras = missingJobs.filter((summary) => summary !== CHECKOUT).map((summary) => startIssue(keys[summary]));
    if (missingJobs.includes(HELP_PAGE)) extras.push(updateIssue(keys[HELP_PAGE], { duedate: yesterday }));
    skipped = (await Promise.allSettled(extras)).filter((result) => result.status === 'rejected').length;
  }

  return {
    alreadyThere: missingJobs.length === 0 && missingLinks.length === 0,
    jobs: SUMMARIES.map((summary) => ({ key: keys[summary], summary })),
    stuckJob: keys[CHECKOUT],
    notes: skipped > 0 ? ['Some finishing touches, like due dates, did not work in this project. The jobs still work.'] : [],
  };
}
