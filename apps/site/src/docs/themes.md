# Themes and templates

## Theme proposals

Users can ask for a look as well as a view: _"use our company colours"_, _"rounder corners"_. The model proposes values for the contract's `theme` tokens and nothing else. Every value is checked against its token's type: a color, a length, or one of the listed options. Nothing can carry CSS, a URL or HTML.

Turn proposals on by passing `onThemeApply`:

```tsx
<BisqueProvider
  // …
  theme={workspaceTheme}
  onThemeApply={async (tokens) => {
    if (!contrastOk(tokens)) return { ok: false, message: "The text would be hard to read on that background." };
    await saveWorkspaceTheme(tokens);
  }}
  onThemePreview={(tokens) => setPreviewTheme(tokens)} // null when the proposal closes
>
```

- **Who can change it.** A theme applies to the whole workspace, so only roles that may share views workspace-wide can apply one.
- **Applying.** `onThemeApply` receives the full token set, merged with the current values. Return `{ ok: false, message }` to refuse it.
- **Previewing.** `onThemePreview` gets the proposed tokens while the card is open, so you can show the change on your own UI too.
- **Without the callback**, theme requests get an explanation instead of a proposal.

For a settings page, `ThemeControls` draws an input for each token and `ThemeSwatches` shows a token set as color chips:

```tsx
import { ThemeControls } from "{{scope}}/react";

<ThemeControls values={tokens} onChange={(token, value) => setTokens({ ...tokens, [token]: value })} />;
```

On your server, check what you store with `validateThemeTokens(tokens, manifest, { role })` from `{{scope}}/spec`.

## Templates

A template is a saved view shared beyond its workspace, for example in a gallery other workspaces can add from. A spec is data that every app checks again against its own contract and runs on the installer's own data, so sharing one doesn't share code or rows.

```ts
import { fromTemplate, templateDisclosure, toTemplate } from "{{scope}}/spec";

// Publishing: show the author what would leave their workspace.
const { text, values } = templateDisclosure(artifact.draft);
const template = toTemplate(artifact.draft, manifest);

// Installing: validated against this contract and the installer's role.
const imported = fromTemplate(template, manifest, { role: session.role });
if (imported.ok) await store.save({ draft: imported.draft /* … */ });
```

- **`toTemplate`** keeps only the draft. Owner, history, revision and visibility stay behind.
- **`templateDisclosure`** lists the text a template carries: titles, labels, and the literal values it filters on. Those can be names of the author's customers, so show the list and ask before publishing.
- **`fromTemplate`** validates the template and migrates it across renamed fields when you pass the contract diff's `renames`.
