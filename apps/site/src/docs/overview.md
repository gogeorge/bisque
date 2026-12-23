# Overview

{{name}} lets the people using your app add views and tools by asking for them in plain language. You decide what's possible by writing a **contract**. A named person on your team signs it, and everything your users create stays inside it.

## How a request works

1. A user types a request into the composer in your app.
2. Your server mints a short-lived session token for that user.
3. The composer sends the words, the page context and any values you marked shareable to the **conductor**.
4. The conductor asks the model, which can only propose a spec, ask a question or explain a limit.
5. Your app validates the proposal again and describes it with code, not the model.
6. The spec's query runs on your side: in the browser on data your app already holds, or on your server (`serveQuery`, or `serveSqlQuery` for Postgres, MySQL and SQLite). Your app draws the result.
7. If the user clicks **Apply**, the view is saved as an artifact in your own database.

The model never receives a record. Neither does the conductor, apart from the two exceptions listed in [Security](/docs/security).

## The parts

| Part               | Where it lives                | What it does                                                      |
| ------------------ | ----------------------------- | ----------------------------------------------------------------- |
| Contract           | Your repository, `{{config}}` | Declares resources, actions, page context, slots and theme        |
| Provider and slots | Your React app                | Show the composer and saved views, and run queries                |
| Token route        | Your server                   | Exchanges your session for a short-lived token                    |
| Conductor          | A separate service            | Talks to the model and returns proposals. It can't write anything |
| Artifact store     | Your database                 | Holds specs and their revisions, never data                       |

## What people can make

- **Views.** Specs use a fixed catalog: Sankey, bar, line, area, table, KPI, editable grid and action table. Views can appear in a slot on a page, or as a page of their own in your navigation.
- **Tools that act.** Action tables and grids call intents you declared, with checked arguments, behind your own confirm dialog. See [the contract](/docs/contract).
- **Changes to your own screens.** Where your contract allows it, people can hide, rename and reorder items in a menu or list, and add computed columns to your tables. See [Your own screens](/docs/contract#your-own-screens).
- **Automations.** Rules your scheduler runs: a digest, an alert, or a short workflow per row. They're off unless the contract declares them. See [Automations](/docs/automations).

## Not in this version

- Native adapters for databases other than Postgres, MySQL and SQLite. Other server-side data goes through your own loader with `serveQuery`.
- A hosted scheduler or email sender. Automations run on your scheduler and deliver through your channels.
- Changes to parts of your screens that the contract does not list.
- A public hosted conductor with paid plans. The service is in the repository (`apps/hosted`) for whoever wants to run one, and this site is a preview of its dashboard.

## Next

Follow the [quickstart](/docs/quickstart) to add one slot to one page.
