/**
 * Validation for values passed to our actions.
 *
 * Rovo's language model fills in action inputs, so they can be missing, wrong
 * or invented. Strict checks here also stop anything unexpected from being
 * placed inside a JQL query.
 */

const PROJECT_KEY = /^[A-Z][A-Z0-9_]{0,99}$/;
const ISSUE_KEY = /^[A-Z][A-Z0-9_]{0,99}-[1-9][0-9]{0,11}$/;

const normalise = (value) => String(value ?? '').trim().toUpperCase();

/** First valid project key from: the input, then the page the user is viewing. */
export function resolveProjectKey(payload) {
  const candidates = [payload?.projectKey, payload?.context?.jira?.projectKey];
  return candidates.map(normalise).find((key) => PROJECT_KEY.test(key)) ?? null;
}

/** First valid issue key from: the input, then the page the user is viewing. */
export function resolveIssueKey(payload) {
  const candidates = [payload?.issueKey, payload?.context?.jira?.issueKey];
  return candidates.map(normalise).find((key) => ISSUE_KEY.test(key)) ?? null;
}

/** Only the explicit input counts. Used for writes, where guessing is unsafe. */
export function requireExplicitIssueKey(payload) {
  const key = normalise(payload?.issueKey);
  return ISSUE_KEY.test(key) ? key : null;
}

/** Whole number within a range, or the fallback when missing or not a number. */
export function boundedInteger(value, { fallback, min, max }) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Math.floor(Number(value));
  return Number.isFinite(number) ? Math.min(max, Math.max(min, number)) : fallback;
}
