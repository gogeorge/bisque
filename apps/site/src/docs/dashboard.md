# Dashboard and permissions

> **The dashboard is a preview.** Its accounts, apps and keys are simulated and stay in your browser. Everything it writes is config you can copy.

The dashboard keeps one app per product you add {{name}} to. Every setting there maps to code you commit: each tab shows the part of `{{config}}`, the token route, the conductor route or the environment it writes.

## Two kinds of roles

- **Team roles** are for the people who build the integration, on the dashboard: owner, admin, developer and viewer.
- **App roles** are for your own users, inside your product. They come from your session token, and the contract's `roles` say what each one may read and do.

They never mix. A viewer on your team can't change what your users can see, and none of your users ever sees the dashboard.

## Team roles

| Ability                                  | Owner | Admin | Developer | Viewer |
| ---------------------------------------- | ----- | ----- | --------- | ------ |
| See apps, settings and activity          | Yes   | Yes   | Yes       | Yes    |
| Reveal and copy secret keys              | Yes   | Yes   | Yes       | No     |
| Change contracts, permissions and limits | Yes   | Yes   | Yes       | No     |
| Sign review sheets and push contracts    | Yes   | Yes   | No        | No     |
| Rotate keys, add and delete apps         | Yes   | Yes   | No        | No     |
| Invite people and change their roles     | Yes   | Yes   | No        | No     |
| Delete the account                       | Yes   | No    | No        | No     |

Only a person signs a review sheet. A coding agent can draft a contract, but its changes wait for someone with the right to sign.

## App roles

Each role gets three answers:

- **Can read:** every resource, some, or none.
- **Can do:** every action, some, or none.
- **Workspace changes:** whether it can share views with the whole team with edit rights, and change the theme and labels. Owners and admins can by default.

They're written as the contract's `roles`:

```ts
roles: {
  owner: { reads: "*", intents: "*", workspace: true },
  member: { reads: ["accounts", "orders"], intents: ["note.add"], workspace: false },
},
```

Once a contract lists roles, a token with any other role can't use views. These rules narrow what your own access rules already allow; they never widen it, because queries run on data your app has already loaded for that user.

## Environments

|                    | Development                    | Production |
| ------------------ | ------------------------------ | ---------- |
| Origins            | https, and http on localhost   | https only |
| Unsigned contracts | Can be served, if you allow it | Never      |

Switching an app to production turns signed reviews back on and refuses `http://` origins.

## Settings that change the contract

Permissions, actions, themes and automations are part of the contract, so changing them changes its hash. The review then needs signing again, and the version a bump, before the next push. The dashboard says so before you save.

Limits, the model and token lifetime aren't in the contract. They change the environment and your routes, and take effect on your next deploy.

## Features

- **Actions** off: the contract declares no intents, so views only read.
- **Themes** off: no theme tokens, so views keep your app's look.
- **Automations** on: users can ask for scheduled rules. Choose the scheduler's cadence, the time zone, how many each user may keep, the channels you deliver through, and which actions may run with nobody clicking. Actions that ask first, write money or delete data never can. See [Automations](/docs/automations).

## The model

List the providers to use, in order. The conductor uses the first, and moves to the next only when one is down, rate-limited or missing its key. Records reach none of them.

## Limits

Requests a minute per user and per tenant, and model tokens a day per tenant. See [Limits and operations](/docs/operations#default-limits) for the defaults and what a refused request gets back.

## Your account

From **Account** on the [dashboard](/dashboard) you can change your profile and password, choose which emails you get, download everything the account holds as JSON, and delete the account with all its apps.
