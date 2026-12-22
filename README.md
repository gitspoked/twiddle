# Twiddle

**One friendly knob that explains why your work is stuck, from "Huh?" to receipts. Twiddle with it until Jira makes sense.**

[Watch the demo](https://www.youtube.com/watch?v=p8aL1Dd7aa4)

Twiddle is an Atlassian Forge app for Jira and Rovo, built for Codegeist 2026.

## What it does

- **The knob:** a panel on each Jira issue that says why it is stuck and what to do next, at five levels of detail. The words change. The facts don't.
- **The agent:** ask Twiddle in Rovo Chat what is stuck, what a work word means, or what a piece of code does. It can also make practice jobs to try it on.
- **The skill:** plain-English meanings and advice for common situations.
- **The MCP server:** read-only tools for other AI apps, if a site admin turns that on.

Twiddle uses your own Jira permissions and asks before it changes anything.

## Where things are

| Path | What it is |
| --- | --- |
| `manifest.yml` | The Forge modules, actions and permissions |
| `src/index.js` | The actions and the panel's backend |
| `src/analysis.js` | Finds what is really blocking an issue |
| `src/explain.js` | Turns the facts into five levels of wording |
| `src/practice.js` | Makes the practice jobs |
| `src/jira.js` | All calls to Jira |
| `src/frontend/` | The knob |
| `skills/unstick-my-work/` | The knowledge pack the Rovo agent uses |
| `skills/twiddle/` | A skill that teaches other AI apps to use the MCP tools |
| `test/` | Tests |

## Run it yourself

You need Node.js, the Forge CLI and a Jira site with Rovo.

```
npm install
npm test
forge register
forge deploy
forge install
```

`forge register` gives your copy its own app ID.
