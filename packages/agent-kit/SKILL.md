---

name: install-bisque
description: Install the Bisque SDK into a web app: scaffold with `bisque init`, draft the contract from the schema, extract writes into intents, mount the provider and slots, and stop at the review sheet for a human to sign. Use when asked to add Bisque, user-built views, or "end-user customization" to an app.
---

# Install Bisque

Read `agents.md` in this package and follow it step by step. It is the
playbook. This file only says when to use it and what "done" means.

**Done** means all of these are true:
- `npx --no bisque check` fails only because the review sheet is unsigned;
- the app builds and its own tests pass;
- you have reported the review sheet and the open questions;
- you have **not** signed the review sheet or pushed the contract. The
  contract is a security boundary, and a person signs it (`bisque review --sign`).

If the repository has no database schema that `bisque introspect` can read,
draft resources by hand from the app's TypeScript types, using the same
rules, and say so in your report.
