# Project notes

Internal notes on where Bisque came from and what is still open. The product README is the front page; this is the working record.

## Origin

Bisque is the v1 build from Appendix C of the working paper (see `paper/` for the current short version). References such as C.2 or D5 below point at that appendix's sections and decisions.

- **D5, the name.** "Bisque" is a working name pending trademark clearance. The unscoped npm name `bisque` belongs to an unrelated package, so docs and hints use `npx --no bisque`.
- **D6, prior art.** No Vendo code was copied, so there is no `NOTICE` yet. The host confirm follows Vendo's approval-card idea (labels and display formats per argument) in original code.

## Integrations

The real 4caster integration belongs on a branch of the 4caster repository (C.4). Canon (`../curia`) vendors main's tarballs on its `bisque-automations` branch (built on `bisque-integration`): its plugin sandbox, marketplace and conductor were replaced by Bisque views, a template gallery, theme proposals and automations delivered by email from its daily cron. Canon's `docs/bisque-integration.md` is the full account of installing from tarballs.

## Milestones (C.5)

|        | Status                                                                                                                                                                                                            |
| ------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| M0     | ✓ Proposition 1 property test; derived `sales` equals the month table's total on a fixture month                                                                                                                  |
| M1     | ✓ Renderers, describer snapshot, structured rejections. Renders through Bisque's own SVG catalog; hosts can pass their own components (`renderers`, I4). Wiring 4caster's Recharts happens on the 4caster branch. |
| M2     | ✓ in the demo and tests (A1–A7, A10–A11 equivalents); latency and tokens logged per call type                                                                                                                     |
| M3     | ✓ one confirm for a batch, audit rows carry the artifact id, undeclared or bad-arg intents refused                                                                                                                |
| M4     | ✓ CLI and agent kit. Not yet run against a fresh copy of 4caster by an agent.                                                                                                                                     |
| M5     | ✓ CI canary test, using the scripted stand-in; `pnpm --filter @bisque/eval corpus` runs the same corpus against the real model when a key is set, nightly once the secret is added                                |
| M6, M7 | not started (stretch / after v1)                                                                                                                                                                                  |

## Not in v1 (C.2), as planned

Not yet built:

- L2 patches and L3 code artifacts (with their sandbox origin);
- extension points;
- `disclose: "aggregate"`;
- adapters for databases other than Postgres and SQLite (`serveSql` covers those two);
- billing.

Views still run only while open: the spec validator rejects `schedule`, `channel`, `cron` and `notify` in a view and points at automations instead. No Vendo code was copied, so there is no `NOTICE` yet (D6). The host confirm follows its approval-card idea (labels and display formats per argument) in original code.

## Open questions for George (C.8)

1. Access to the 4caster repository and a non-production Supabase project for the integration branch.
2. Whether Canon (`curia`) code can be extracted for the L3 bridge and manifest gate. (Canon now runs on Bisque L1; its old sandbox code is in its git history if L3 wants it.)
3. Model and provider for the conductor. The default is `claude-opus-5-5` with server-side fallbacks, behind the `ModelProvider` seam. `BISQUE_MODEL` overrides it.
4. Who signs the 4caster review sheet.
