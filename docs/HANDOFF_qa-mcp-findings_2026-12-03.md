# Handoff: qa-mcp findings → bdd2pw v4.7.2

**From:** bdd2pw dev session
**To:** qa-mcp team
**Date filed:** 3 Dec 2026
**Version shipped:** `@vijaypjavvadi/bdd2pw` 4.7.2 (and `vijaypjavvadi.bdd2pw` 4.7.2)
**Source report:** qa-mcp handoff, 3 Dec 2026

## Response summary

All six findings land in v4.7.2. Three of them (1, 2, 4) compounded
into the "Copilot silently rewrote the spec and reported success"
surface the report describes; closing any one of them would have
been enough to make the failure visible, but it's safer to close all
three.

| # | Finding | Status | Where |
|---|---|---|---|
| 1 | `scaffold` overwrites an existing spec file without `--force` | **Fixed** | `src/index.ts` — spec write now gated on `--force` / `--merge`; review error + stdout notice on refusal; meta-sidecar follows the same gate |
| 2 | Spec is generated against a Page Object that was not written | **Fixed** | `src/index.ts` — `shouldSkipPomEmit` computed BEFORE matching; `pomForBindings` resolves to the kept on-disk Page Object's interface in the skip case |
| 3 | Steps bound to the wrong elements on SauceDemo (help-text divs as fields) | **Fixed** | `src/transformers/locatorPicker.ts` — `pickLocator` drops candidates with no affordance (name / label / placeholder / testId / interactive role) and text > 60 chars |
| 4 | Run reports success when it should not (`tscErrorCount: 0` when skipped) | **Fixed** | `src/types.ts`, `src/validate/tscRunner.ts`, `src/reports/reviewReport.ts` — new `tscSkipped: boolean` on `ScaffoldResult` + `TscResult`; BDD_REVIEW.md summary line reads "tsc: SKIPPED (not checked)" when applicable |
| 5 | Step text in the spec differs from the feature file ("in" → "into") | **Fixed** | `src/transformers/stepMatcher.ts` — matcher restores the ORIGINAL step object on every rule-matched binding; labels now grep against the .feature |
| 6 | Failures are hard to read (pino JSON stack traces) | **Fixed** | `src/cli.ts` — `reportAndExit()` prints one plain-English line to stderr BEFORE the pino log for known shapes (chromium missing, Gherkin parse error, governance unreachable, `.feature` missing, snapshot unreadable, `--repo` is a file) |

## Reproduction, re-run, and what each fix changes

Original repro (unchanged):

```
sel2pw convert <path>/functional-equivalence-target --out pw
bdd2pw scaffold login.feature --url https://www.saucedemo.com/ --page LoginPage --repo pw
```

With v4.7.2 the second command now:

- Exits with `pw/tests/login.spec.ts` byte-identical to what sel2pw
  wrote — the file is left on disk, and `BDD_REVIEW.md` carries an
  **Errors** section explaining why it was refused. If the user
  intends to replace it, they can re-run with `--force`. If they
  intend to keep sel2pw's tests alongside bdd2pw's, they can re-run
  with `--spec-name login-bdd` so the two coexist. If they intend to
  layer bdd2pw-managed updates over sel2pw's tests, `--merge` is the
  right flag.
- Still skips the LoginPage rewrite (the existing POM has unparseable
  fields) — unchanged from v4.7.1.
- No longer has help-text divs in its field candidates. The SauceDemo
  "Accepted usernames are: ..." and "Password for all users: ..."
  blocks are now dropped at `pickLocator` because they have no
  affordance and > 60 chars of text.
- Reports `tscSkipped: true` in the returned `ScaffoldResult` and
  `tsc: SKIPPED (not checked)` in `BDD_REVIEW.md`'s summary line,
  because the scaffolded repo has no `node_modules`. Readers (human
  or assistant) that previously took `tscErrorCount: 0` as green now
  have the signal they need.

## Not verified by bdd2pw CI

- Running the full qa-mcp Copilot loop end-to-end against v4.7.2. We
  verified each fix in isolation (unit + integration tests in
  `tests/e2e/v472QaMcp.test.ts`) and typecheck is green, but
  reproducing the exact "Copilot silently rewrote the spec" path
  needs the qa-mcp server + a Copilot session, neither of which lives
  in this repo. Please give it a run and flag anything that still
  misleads downstream assistants.
- macOS or Linux reproduction of finding 1. The fix is OS-agnostic
  (`fs.pathExists` on `specPath`) but the original qa-mcp run was
  Windows 11 only.

## Scope deliberately NOT changed

- Finding 3's fix is a leaf-level filter in `pickLocator`, not a
  scanner rewrite. A deeper fix (teach the DOM-scan pass itself to
  score static prose lower before it reaches the picker) is
  reasonable future work but was out of scope for v4.7.2 — the
  user-visible symptom (invented field names leaking into the spec)
  is fully closed by the filter + finding 2's `pomForBindings` route.
- qa-mcp's own guard mentioned in the handoff ("refuse
  `bdd2pw_scaffold` when the target spec file already exists and
  `force` is not set") is still useful as defence-in-depth — v4.7.2
  returns a review error, not a non-zero exit, so an MCP wrapper that
  only keys off exit codes would still want a guard of its own. We
  don't want to flip the exit-code contract here without a dedicated
  handoff on what current consumers expect.

## Thank you

The report was precise enough that every finding mapped cleanly to a
specific place in the code. The "most serious first" ordering saved
a round of triage. Please keep sending them in this shape.
