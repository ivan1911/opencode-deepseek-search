# Local Markdown issue tracker

Keep work in `.scratch/<feature-slug>/` at the repository root. Git ignores this directory. Publishing to the tracker means writing a local file. Create directories as needed.

- Write the feature spec in `spec.md`.
- Give each implementation ticket its own file in `issues/NN-<slug>.md`. Start at `01` for each feature.
- Put a `Status:` line near the top using [the triage labels](triage-labels.md).
- Append discussion under `## Comments` at the end of the ticket.

To fetch a ticket, open the supplied path or resolve its number within the feature's `issues/` directory.

## Wayfinder

Keep the map in `.scratch/<effort>/map.md` with Notes, Decisions-so-far and Fog. Write each question in a separate numbered ticket under the effort's `issues/` directory.

- Set `Type:` to `research`, `prototype`, `grilling` or `task`. Wayfinder tickets use their own lifecycle in place of triage labels.
- List dependencies near the top as `Blocked by: 01, 02`. A ticket is unblocked when all listed tickets are resolved.
- Pick the lowest-numbered open, unblocked, unclaimed ticket. Save `Status: claimed` before starting work.
- Append the result under `## Answer`, set `Status: resolved` and add a summary and link to Decisions-so-far in the map.
