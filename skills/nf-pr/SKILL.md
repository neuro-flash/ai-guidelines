---
name: nf-pr
description: Use when drafting or editing a neuroflash PR title, priority, labels, task link or description.
---

# PR title and description (neuroflash)

Prepare a draft first. Get explicit approval before creating or editing a PR, a label or a task. A review of someone else's PR does not change its title, labels or description. A reader of the PR list must see the priority and the task without opening the PR.

## Priority

Every PR has one priority. Take the first row that fits.

| Priority | Color | Security | Bug | Review, merge, deploy |
|---|---|---|---|---|
| P0 | 🔴 red | Attack seen on prod | Prod is down, or loses data or money now | First, same day |
| P1 | 🟠 orange | Hole can be used now. No use found, or not checked | Customers hit the bug on prod now | Before P2 and PRs without a marker |
| P2 | 🟡 yellow | Hardening, follow-up, cleanup or tooling after an incident. Finding that cannot be used directly | Bug on prod with a workaround or a small effect | Before PRs without a marker |
| none | none | - | - | Features, refactors, docs, dependency updates without an advisory |

- P0 needs evidence: date, what was seen, where (log query, ticket, cost report). Without evidence it is P1 with `Seen: Not checked`.
- The priority says what was seen. A temporary block on prod does not lower it. The `State on prod` line says what is open now.
- Several findings in one PR: the highest priority counts.
- A PR that a marked PR needs before its merge or apply gets the same type and priority, and a `Blocks` line with the link.
- Same change in several repos: each PR gets the priority of the hole in its own repo.
- Facts change while the PR is open (use found later, fix deployed, duplicate PR opened): update title, label and block in the same turn.
- Other people's PRs: change title and description only with the developer's OK.

## Title

Format:

```
<color> [<Type> <Priority>] CU-<task id>: <what changes>
```

- `<color>`: 🔴, 🟠 or 🟡. First character of the title.
- `<Type>`: `Security` or `Bug`.
- `CU-<task id>:` directly after the bracket. This is the position the team already uses. No task: leave it out.
- PRs without a priority have no color and no bracket: `CU-<task id>: <what changes>`.
- A prefix of the repo stays, after the task id: `feat:`, `fix:`, `shared:`, a gitmoji.

Text part:

- Says what the service does after the merge. Starts with a verb: Refuse, Require, Block, Limit, Remove, Read.
- Names the route, role, resource or customer action that changes. No function, file or class names.
- A fix names the wrong behavior that ends: "Fix invoice totals missing from PDF exports".
- A reader who knows the product and not this code understands it.
- No finding ids, no report names, no "from the security audit". Those are in `Source`.
- "Hardening", "improve security" or "security fixes" alone is not a title.
- At most about 90 characters after the prefix.

Examples

```
🟠 [Bug P1] CU-abc123: Fix missing totals on exported invoices
🟡 [Bug P2] Restore the date filter after a page reload
CU-def456: Add CSV export for invoices
```

## Labels

Marked PRs get two labels: the priority and the type.

| Label | Color | Description |
|---|---|---|
| `P0` | `B60205` | Attack seen on prod, or prod broken now |
| `P1` | `D93F0B` | Hole or bug that can be hit on prod now |
| `P2` | `FBCA04` | Hardening, follow-up, cleanup |
| `security` | `5319E7` | Closes or narrows a security hole |
| `bug` | GitHub default | Fixes wrong behavior on prod |

- Missing label in a repo: `gh label create P0 -R neuro-flash/<repo> --color B60205 --description "Attack seen on prod, or prod broken now"`.
- Set on create: `gh pr create ... --label P0 --label security`. Later: `gh pr edit <n> --add-label P1 --remove-label P0`.
- All open P0 PRs: https://github.com/pulls?q=is%3Apr+is%3Aopen+org%3Aneuro-flash+label%3AP0
- All open security PRs by priority: https://github.com/pulls?q=is%3Apr+is%3Aopen+org%3Aneuro-flash+label%3Asecurity+sort%3Acreated-asc

## Description

Order of the parts: header block, `---`, body. Footers that tools add stay at the end.

### Header block of a marked PR

The first line is a colored box with the same color and text as the title prefix.

P0:

```markdown
> [!CAUTION]
> **🔴 Security P0** - attack seen on prod. Review, merge and deploy first.

- **Task:** [Example task](https://app.clickup.com/t/abc123)
- **Hole:** <verified effect on the caller, omit sensitive details>
- **Seen:** <date and evidence>
- **State on prod:** <current state>
- **Source:** <link to evidence appropriate for the audience>
---
```

First line per priority:

| Priority | First line |
|---|---|
| P0 | `> [!CAUTION]` then `> **🔴 Security P0** - attack seen on prod. Review, merge and deploy first.` |
| P1 | `> [!WARNING]` then `> **🟠 Security P1** - hole can be used now, <no use found / use not checked>.` |
| P2 | `> **🟡 Security P2** - <hardening / follow-up / cleanup after an attack / tool for incidents>.` (no box type) |

For `Bug`, the same lines with `Bug` and the text of the priority table.

A PR with a `Blocks` line has this text after the dash: ``needed before the <priority> PRs in `Blocks`.``

Fields, in this order:

| Field | Needed | Content |
|---|---|---|
| `Task` | always | ClickUp task name as a link to the task URL. Several tasks: all of them. A closed task: add `(closed)`. No task: `none`. |
| `Hole` | Security P0, P1 | Who can do what, through which route, with which precondition. One to three sentences. Facts, no "could potentially". Several holes: `Holes` with a list. |
| `Purpose` | Security P2 | What the PR adds and against what. Replaces `Hole`. |
| `Bug` | Bug | What goes wrong, for whom, on which action. Replaces `Hole`. |
| `Seen` | always | What happened on prod, with date. Or what was checked: which logs, which period, the result. `Not checked` when no check was run. Never "no use" without a check. |
| `State on prod` | always | Is the hole or bug open now. A temporary block: what and since when. Is the fix deployed. |
| `Source` | always | Where the finding comes from: incident (date, ticket link), report (name, date, finding id, severity), code audit (date), review comment (link). |
| `Related` | if any | Other PRs for the same hole, each with link and state (open, merged). For duplicates: which one to merge. |
| `Order` | if any | Merge or deploy order across PRs. |
| `Blocks` | if any | The marked PR that needs this one, with link. |

### Header of a PR without a priority

One line, then the body:

```markdown
**Task:** [Add CSV export for invoices](https://app.clickup.com/t/def456)
```

### Task

- Every PR names its ClickUp task: `CU-<id>` in the title and the `Task` line with the full link.
- Find the task in this order: the user's request, the thread, the branch name, the report or incident ticket the work comes from.
- No task found: write `Task: none`. Do not create a task without the developer's OK.
- P0 or P1 without a task: say so in the turn summary, with the PR link.

### Body

1. What the service does after the merge. One to three sentences, from the view of the caller or customer.
2. `Before`: what it did before and what that allowed. Leave out what the `Hole` line already says.
3. `Changes visible outside`, as a list: API (route, status code, error key), events, config, env vars, secrets, migrations, infra resources. No entry: leave the list out.
4. `Before a merge` or `Deploy`: manual steps, the order, what breaks with the wrong order.
5. `Checks`: which path was run, where (local, qa, prod), the result. Then the query check: each query with its index, or "No query added or changed."

Rules for the text:

- Each sentence states a fact a reviewer can check.
- Identifiers only for routes, roles, config keys, error keys and env vars. An internal term is explained on first use or not used.
- Not in the description: lists of files, classes or functions, refactors, renames, how the work went, review rounds.
- No secrets, tokens, customer names or emails.
- In a public repo omit private links, incident details and sensitive information. Use `Task: private` for internal tasks.
- Every PR, task, report and ticket is a markdown link with the full URL.
- Length: header block at most about 10 lines, body at most about 25 lines.

## Steps before `gh pr create`

1. Type and priority: read the evidence in the thread (report, ticket, logs). Write down the `Seen` line first. The priority follows from it.
2. Task: find the ClickUp id.
3. Title: check it against "Text part".
4. Description: header block, then body.
5. Show the draft. After approval, create the PR with the agreed labels.
6. Turn summary: the PRs sorted by priority, each with full link, priority and task.
