/**
 * All communication with the Jira REST API lives here.
 *
 * Every request uses `asUser()`, so Jira applies the permissions of the person
 * chatting with the agent. They can never see, or comment on, anything through
 * this app that they could not already reach in Jira itself.
 */
import api, { route } from '@forge/api';

const PAGE_SIZE = 100;

/** An error whose message is safe and useful to show to the user. */
export class UserFacingError extends Error {}

/** Turn a failed Jira response into a clear message, without leaking details. */
function toUserFacingError(status, what) {
  // Log the status only: response bodies can contain customer data.
  console.error(`Jira request failed: ${what}, status ${status}`);
  if (status === 400) return new UserFacingError(`Jira rejected the request to ${what}. Check that the project or issue exists.`);
  if (status === 401 || status === 403) return new UserFacingError(`You do not have permission to ${what}.`);
  if (status === 404) return new UserFacingError(`Could not ${what}: it does not exist, or you cannot see it.`);
  if (status === 429) return new UserFacingError('Jira is rate limiting requests. Please try again in a minute.');
  return new UserFacingError(`Jira could not ${what} (status ${status}). Please try again.`);
}

/**
 * Run a JQL search, following pages until done or until `maxIssues` is reached.
 * Callers MUST validate any user-supplied value before placing it in the JQL.
 */
export async function searchIssues(jql, fields, maxIssues) {
  const issues = [];
  let nextPageToken;
  let isLast = false;

  while (!isLast && issues.length < maxIssues) {
    const response = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        jql,
        fields,
        maxResults: Math.min(PAGE_SIZE, maxIssues - issues.length),
        // The first page must not send a token at all.
        ...(nextPageToken ? { nextPageToken } : {}),
      }),
    });
    if (!response.ok) throw toUserFacingError(response.status, 'search issues');

    const page = await response.json();
    issues.push(...(page.issues ?? []));
    nextPageToken = page.nextPageToken;
    isLast = !nextPageToken;
  }

  return { issues, truncated: !isLast };
}

/** Send one request as the current user, and return the JSON reply (if any). */
async function requestAsUser(path, what, { method = 'GET', body } = {}) {
  const response = await api.asUser().requestJira(path, {
    method,
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw toUserFacingError(response.status, what);
  // Links and status changes reply with an empty body.
  const text = await response.text();
  return text ? JSON.parse(text) : {};
}

/** The id of an ordinary issue type in this project: Task if there is one. */
export async function findBasicIssueType(projectKey) {
  const page = await requestAsUser(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`, `read ${projectKey}`);
  const types = (page.issueTypes ?? []).filter((type) => !type.subtask);
  const best = types.find((type) => type.name === 'Task') ?? types.find((type) => type.name !== 'Epic');
  if (!best) throw new UserFacingError(`You cannot create jobs in ${projectKey}. Try another project.`);
  return best.id;
}

/** The name of the link type that means "is blocked by". Admins can rename it. */
export async function findBlocksLinkType() {
  const { issueLinkTypes = [] } = await requestAsUser(route`/rest/api/3/issueLinkType`, 'read link types');
  const blocks = issueLinkTypes.find((type) => /\bblocked by\b/i.test(type.inward ?? ''));
  if (!blocks) throw new UserFacingError('This Jira site has no "is blocked by" link, so practice jobs cannot be linked.');
  return blocks.name;
}

/** Create one issue and return its key. */
export async function createIssue(projectKey, issueTypeId, summary) {
  const fields = { project: { key: projectKey }, issuetype: { id: issueTypeId }, summary };
  return (await requestAsUser(route`/rest/api/3/issue`, `create a job in ${projectKey}`, { method: 'POST', body: { fields } })).key;
}

/** Record that `blockedKey` cannot start until `blockerKey` is finished. */
export async function linkBlocker(linkTypeName, blockerKey, blockedKey) {
  await requestAsUser(route`/rest/api/3/issueLink`, 'link the jobs', {
    method: 'POST',
    body: { type: { name: linkTypeName }, inwardIssue: { key: blockerKey }, outwardIssue: { key: blockedKey } },
  });
}

/** Move an issue into the first "in progress" status its workflow offers. */
export async function startIssue(issueKey) {
  const { transitions = [] } = await requestAsUser(route`/rest/api/3/issue/${issueKey}/transitions`, `read ${issueKey}`);
  const start = transitions.find((item) => item.to?.statusCategory?.key === 'indeterminate');
  if (!start) return;
  await requestAsUser(route`/rest/api/3/issue/${issueKey}/transitions`, `start ${issueKey}`, { method: 'POST', body: { transition: { id: start.id } } });
}

/** Set some fields on an existing issue. */
export async function updateIssue(issueKey, fields) {
  await requestAsUser(route`/rest/api/3/issue/${issueKey}`, `update ${issueKey}`, { method: 'PUT', body: { fields } });
}

/** Add a plain-text comment to an issue, authored by the current user. */
export async function addComment(issueKey, text) {
  // Jira's v3 API needs Atlassian Document Format (ADF) rather than a string.
  // Putting the message in text nodes means it is never treated as markup.
  const content = text
    .split(/\n+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => ({ type: 'paragraph', content: [{ type: 'text', text: line }] }));

  const response = await api.asUser().requestJira(route`/rest/api/3/issue/${issueKey}/comment`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json' },
    body: JSON.stringify({ body: { type: 'doc', version: 1, content } }),
  });
  if (!response.ok) throw toUserFacingError(response.status, `comment on ${issueKey}`);

  return response.json();
}
