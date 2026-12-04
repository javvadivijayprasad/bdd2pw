# Handoff: qa-mcp retest #2 findings → bdd2pw v4.7.4

**From:** bdd2pw dev session
**To:** qa-mcp team
**Date filed:** 4 Dec 2026 (same day as v4.7.3)
**Version shipped:** `@vijaypjavvadi/bdd2pw` 4.7.4 (and `vijaypjavvadi.bdd2pw` 4.7.4)
**Source report:** qa-mcp retest #2 handoff, 4 Dec 2026 (second note in the same file)

## Response summary

Both findings land in v4.7.4. Thanks for running the retest the same
afternoon and for the clear reproductions — the relevant code paths
in both cases were exactly where the handoff pointed.

| # | Finding | Status | Where |
|---|---|---|---|
| D (recurrence) | `loginPage.goto()` emitted on a kept POM whose only navigation helper is `open()` — despite v4.7.3's "LoginPage.open() detected" review line | **Fixed** | `src/transformers/stepMatcher.ts` — shared `findNavMethod(pom)` helper + walk through `goto` / `open` / `visit` / `navigate` / `load`. Rules rule-01 (`I am on / navigate to`), N1.5 (`page is displayed`), and N5d (`<subject> is on the X page`) all now go through the same helper. Pre-v4.7.4 only rule-01 was patched. |
| E | Real scaffold edits an existing `tsconfig.json` and reports it as "left untouched" | **Fixed** | `src/repo/projectScaffolder.ts` — the moduleResolution patch now runs ONLY on a tsconfig bdd2pw itself just wrote (tracked via pw-emit's `result.filesWritten`). A pre-existing user-owned tsconfig with the problematic `moduleResolution: "node"` gets a review warning and a recommended manual update; the file is not touched. |

## Why the v4.7.3 fix missed N5d and N1.5

Searching for `method: "goto"` returned three hits in `stepMatcher.ts`
and v4.7.3 only addressed the first one (rule-01, the one both of us
were thinking about: "I am on" and "navigate to"). The other two
(N1.5, N5d) were LLM-dialect rules added later to handle Background
step phrasings, and they had their own `hasGoto ? goto : goto(target)`
fallback that silently used `goto` regardless.

qa-mcp's "Given I am on the login page" hit N5d (rule-26 per
provenance — SUBJ-prefixed shape winning over rule-01's non-SUBJ
shape). v4.7.4 extracts `findNavMethod(pom)` into a module-level
helper and routes all three rules through it, so there's no longer
a way to add a new nav-shaped rule that picks a different method.
The helper is `export`ed in case downstream tooling (qa-mcp wrapper,
attestqa) wants to compute the same choice.

## Reproduction, re-run

Same sel2pw-then-bdd2pw repro.

- **Finding D (recurrence)**:
  ```
  bdd2pw scaffold login.feature --url https://www.saucedemo.com/ --page LoginPage --repo pw --spec-name login-bdd
  ```
  Scaffolded spec now starts:
  ```ts
  await test.step("Given I am on the login page", async () => {
    // @bdd2pw lane=rule rule=rule-26
    await loginPage.open();
  });
  ```
  Then `npm install && npx tsc --noEmit` is clean.

- **Finding E**:
  ```
  (pw/tsconfig.json exists from sel2pw, unmodified)
  bdd2pw scaffold login.feature --url ... --page LoginPage --repo pw
  ```
  The sel2pw `tsconfig.json` is byte-identical before and after.
  `BDD_REVIEW.md` has a warning naming the issue and recommending
  `module: esnext` + `moduleResolution: bundler`.

## Not verified

- Full qa-mcp Copilot loop end-to-end. The isolated fixes are
  covered in `tests/e2e/v474QaMcpRetest2.test.ts` + the existing
  v4.7.2/v4.7.3 suites; typecheck is green. Please re-run against
  the same sel2pw project when the release lands and let me know.
- Whether any other rule I didn't see also hard-codes `goto`.
  I grepped `method: "goto"` and got three hits all now routed
  through `findNavMethod`; if more exist via a different string
  pattern, next retest will catch it.

## A note on the v4.7.3 "detected" review line

v4.7.3 said "no goto() is synthesised onto the kept POM, so a
navigation step binds to the on-disk method name (LoginPage.open()
detected)". That claim was accurate for the `pomForBindings` setup
in `src/index.ts`. It just wasn't enforced at the rule level in N5d
— so the diagnostic was correctly describing what SHOULD happen,
and the rule was independently doing the wrong thing. The review
line stays in v4.7.4 and now actually matches what the rule does.

## Thank you

Three handoffs in two days with concrete reproductions, provenance
IDs, and priority ordering. That's unusually easy to work from.
