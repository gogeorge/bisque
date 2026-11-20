# Overview

{{name}} lets the people using your app add views and tools by asking for them in plain language. You decide what's possible by writing a **contract**. A named person on your team signs it, and everything your users create stays inside it.

## How a request works

1. A user types a request into the composer in your app.
2. Your server mints a short-lived session token for that user.
3. The composer sends the words, the page context and any values you marked shareable to the **conductor**.
4. The conductor asks the model, which can only propose a spec, ask a question or explain a limit.
5. Your app validates the proposal again and describes it with code, not the model.
6. The spec's query runs on your side, in the browser on data your app already holds or as one query in your database, and your app draws the result.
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

Specs use a fixed catalog: Sankey, bar, line, area, pie and donut, scatter, heatmap, table, KPI, a row of headline numbers, editable grid, action table and entry form. Views can appear in a slot on a page, or as a page of their own in your navigation.

- **Over time.** A query can group by the day, week, month, quarter or year of a date field, so "pieces delivered per week" needs no date column of its own.
- **Tables.** Cells can be marked good, bad or watch by up to three rules each, show an in-cell bar, and end with a total row. The tones map to the renderer's own colours, and each marked cell carries the word for screen readers.
- **Captions.** A short plain-text note under the title, such as "Excludes returns".
- **Calculated numbers.** Ratios, share of total, running totals, and change or % change from the row before, so "week on week" needs no new field. They are worked out over the rows shown, the same way in the browser and in the database.
- **Targets.** A goal line on bar, line and area charts, and progress toward a goal under a number.
- **Compared with last period.** A number or a row of numbers can show its change from the previous day, week, month, quarter or year: "▲ 12% vs previous month · 41,200". The host runs the same query again with the period filter moved back, so the comparison follows the month tab the user is on. When a fall is good news (costs, returns), the view says so and the colours flip.
- **Entry forms.** A few fields and one submit that calls an action you declared, with that action's own checks and confirmation.
- **Arranging and keeping.** Each user pins, reorders, narrows and folds the views in a slot for themselves, browses a view's revisions and restores one, and downloads a view as CSV or a chart as SVG. Spreadsheet formulas in the CSV are neutralised.
- **Subscriptions.** "Send me this every Monday" turns a saved view into a digest automation, where you take automations. Owners pause, snooze and see the latest runs of their rules.
- **Without the assistant.** Users rename their own views, and duplicate any view they can see into a private copy of their own. Both are saved as revisions, after the same validation as a proposal, with the user's own role. A copy of someone else's view leaves that person's conversation behind.
- **Workspace templates.** A member offers one of their views to the workspace and sees exactly which words and filter values it carries. A workspace admin previews it on their own data and approves it, or declines it with a reason the author reads. Then anyone in the workspace adds a copy from the gallery, checked against their own role. An admin's own view is published at once. Sending a view again updates its template once approved.

Everything here is data the host validates: chart types, rounding units and tones are fixed words, captions and titles are scanned for markup and links, and nothing becomes CSS, HTML or a URL.

## Not in this version

- Adapters for databases other than Postgres and SQLite.
- A hosted scheduler or email sender. Automations run on your scheduler and deliver through your channels.
- Sharing a view with chosen people rather than the whole workspace, comments, and handing a view to a new owner.
- Code generated by the model, and patches to your existing screens. (Your screens can still be personalised through the hooks in [React](/docs/react#personalisation).)
- Billing.

## Next

Follow the [quickstart](/docs/quickstart) to add one slot to one page.
