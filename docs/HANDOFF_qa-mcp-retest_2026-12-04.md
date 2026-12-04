# Handoff: qa-mcp retest findings → bdd2pw v4.7.3

**From:** bdd2pw dev session
**To:** qa-mcp team
**Date filed:** 4 Dec 2026
**Version shipped:** `@vijaypjavvadi/bdd2pw` 4.7.3 (and `vijaypjavvadi.bdd2pw` 4.7.3)
**Source report:** qa-mcp retest handoff, 4 Dec 2026 (follows the 3 Dec findings)

## Response summary

All three new findings land in v4.7.3, plus the sub-bug of 3-Dec
finding 2 that the retest footnote flagged (`loginPage.goto()` vs
the kept POM's `open()`). qa-mcp's two workarounds (searching the
output for the refusal text, dry-run diffing) can be retired on
v4.7.3 — the CLI now gives a non-zero exit and the dry run is
genuinely read-only.

| # | Finding | Status | Where |
|---|---|---|---|
| A | `--dry-run` writes files, including a destructive `tsconfig.json` patch | **Fixed** | `src/index.ts` — `scaffoldProject`, `writeReviewReport`, and the llm-stats sidecar all gated on `!opts.dryRun`; a single info item in the review explains what a real run would do |
| B | Refused overwrite exits with code 0 | **Fixed** | `src/types.ts`, `src/index.ts`, `src/cli.ts` — new `specRefused: boolean` on `ScaffoldResult`; CLI exits with code **6** ("refused write") when set. Narrow to this one shape; other review-error shapes still exit 0 as before. |
| C | `--merge` named in refusal message but missing from `--help` | **Fixed** | `src/cli.ts` — registered in commander; threaded as `opts.merge`. Behaviour unchanged for API callers. |
| 2 (sub-bug) | Spec called `loginPage.goto()` though the kept POM has `open()` | **Fixed** | `src/index.ts` — `pomForBindings` no longer synthesises `goto()`; `src/transformers/stepMatcher.ts` — nav rule now looks up `goto`/`open`/`visit`/`navigate`/`load` in priority order and falls to TODO with a warning when none exist (was: silent `.goto(target)` on a POM with no `goto`) |

## Reproduction, re-run, and what each fix changes

Same sel2pw-then-bdd2pw repro.

- **Dry run (finding A)**:
  ```
  bdd2pw scaffold login.feature --url https://www.saucedemo.com/ --page LoginPage --repo pw --dry-run
  ```
  On an existing sel2pw `pw/` dir: `tsconfig.json` bytes identical
  before and after. No `BDD_REVIEW.md` created. The returned
  `ScaffoldResult.reviewReportPath` is `""`. On a fresh `--repo
  empty` dir: the directory exists (created by shell path resolution
  earlier in the pipeline) but is empty.

- **Refused overwrite (finding B)**:
  ```
  (pw/tests/login.spec.ts exists from sel2pw)
  bdd2pw scaffold login.feature --url ... --page LoginPage --repo pw
  echo $LASTEXITCODE   # now 6, was 0
  ```
  The sel2pw spec is kept byte-identical. Review error unchanged
  from v4.7.2. Stdout refusal line unchanged. The one new behaviour
  is the exit code. qa-mcp's text-search workaround keeps working;
  you can also switch to the exit-code check.

- **--merge now in --help (finding C)**:
  ```
  bdd2pw scaffold --help
  ```
  Lists `--merge` with its description. Passing `--merge` on the
  same repro preserves any `// bdd2pw:user-block id="..."` sections
  in the existing spec and prepends the `// bdd2pw:generated` header.

- **Navigation step binds to open() (sub-bug of 2)**:
  The scaffolded spec now starts:
  ```ts
  await loginPage.open();
  ```
  not `await loginPage.goto()`. The returned `ScaffoldResult.reviewItems`
  includes `"LoginPage.open() detected"` in the kept-POM info line.
  If a different POM has neither `goto` / `open` / `visit` /
  `navigate` / `load`, the step is emitted as a TODO with a plain
  warning rather than a broken `.goto()` call.

## Exit-code contract

The scaffold command now exits with one of:

- `0` — scaffold wrote its output as planned.
- `2` — Gherkin parse failure (unchanged).
- `3` — file-system error (unchanged).
- `4` — MCP / governance failure (unchanged).
- `5` — emitter consistency check failed (unchanged).
- **`6` (new) — spec overwrite refused** (`--force` or `--merge` not
  set and the target spec file exists).
- `1` — unknown failure (unchanged).

`--fail-on-drift` still overrides to code `2` when drift is
detected. If both drift and spec-refusal fire, drift wins (drift is
evaluated earlier in the orchestrator and exits first).

## What qa-mcp can simplify

The two workarounds the retest named can both come out on v4.7.3:

1. "Reports a refused overwrite as an error ... now searches the
   output for the refusal text" — switch to `exit_code === 6`.
2. "On a dry run, compares the target folder before and after" — a
   dry run on v4.7.3 is genuinely read-only; the pre/post diff is
   now empty by construction.

The `spec_name` mapping (qa-mcp workaround 2) stays useful as a
first-class product feature — the one tool for "I want the bdd2pw
output alongside existing tests without changing them". That one
doesn't need to change.

## Not verified by bdd2pw CI

- Full qa-mcp Copilot loop against v4.7.3. The isolated fixes are
  covered by unit + integration tests in
  `tests/e2e/v473QaMcpRetest.test.ts`; typecheck is green.
- Exit-code behaviour under PowerShell vs bash. Node's `process.exit`
  is cross-platform, but some shells swallow non-zero exits in
  pipelines without `-o pipefail`. Flag if you see this.

## Thank you

The retest showed up on the same working day as the original fix,
with clean reproductions and a clear priority ordering again. That
is unusually fast and unusually useful — please keep it up.
