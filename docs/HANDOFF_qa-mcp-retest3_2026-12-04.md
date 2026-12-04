# Handoff: qa-mcp retest #3 findings → bdd2pw v4.7.5

**From:** bdd2pw dev session
**To:** qa-mcp team
**Date filed:** 4 Dec 2026 (third retest the same day)
**Version shipped:** `@vijaypjavvadi/bdd2pw` 4.7.5 (and `vijaypjavvadi.bdd2pw` 4.7.5)
**Source report:** qa-mcp retest #3 (third note in `bdd2pw-handoff-qa-mcp-retest-2026-12-04.md`)

## Response summary

Finding E confirmed fixed. Finding D fixed at the ROOT this time —
your `dist/index.js` trace was exactly right. v4.7.5 is a one-line
change plus a regression test that pins the full scaffold path.

| # | Finding | Status | Where |
|---|---|---|---|
| D (root cause) | `loginPage.goto()` still emitted on the kept POM; review line reported 7 methods on a 6-method class | **Fixed** | `src/index.ts` — `finalPom.methods` is now a cloned array (`[...finalPomRaw.methods]`) instead of a shared reference. Step 6.5's `finalPom.methods.push({ name: "goto", ... })` no longer escapes into `existingPomForBindings`, so `findNavMethod` returns the real `open()` and the method count stays accurate. |
| E | Already fixed in v4.7.4 — confirmed | **Confirmed** | n/a |

## Why your diagnosis landed the fix in one commit

Your four-point trace in the handoff ("the review says 7 methods on a
6-method class → something added one in memory → step 6.5 pushes
goto → the arrays are shared, so the push leaks") was the complete
story. The `methods: [...finalPomRaw.methods]` clone is exactly the
"copy the methods array when building finalPom" option you suggested.

The alternative ("skip step 6.5 when the write will be skipped")
would also work but would change behaviour for CREATE paths too —
not what we want. Filtering `origin: "generated"` from
`findNavMethod` would be the most defensive option, but it would
exclude legitimate `origin: "generated"` navigation methods the user
might have added elsewhere.

Cloning the array is the narrowest fix.

## Reproduction, re-run

Same sel2pw-then-bdd2pw repro.

```
sel2pw convert <path>/functional-equivalence-target --out pw
bdd2pw scaffold login.feature --url https://www.saucedemo.com/ --page LoginPage --repo pw --spec-name login-bdd
```

Scaffolded spec now starts:
```ts
await test.step("Given I am on the login page", async () => {
  // @bdd2pw lane=rule rule=rule-26
  await loginPage.open();
});
```

`BDD_REVIEW.md` info line reads:
```
Spec bindings will resolve against the existing LoginPage on disk
(4 field(s), 6 method(s)), not the scanner's candidate.
... (LoginPage.open() detected).
```

`npm install && npx tsc --noEmit` clean.

## Test coverage

`tests/e2e/v475StepSixFiveMutation.test.ts` — matches your
"suggested test" verbatim: constructs a sel2pw-shaped LoginPage
with constructor-assigned locators + `open()`, scaffolds a feature
whose first step is "Given I am on the login page", and asserts
both the spec text and the review's method count.

## Not verified

- Full qa-mcp Copilot loop. Please re-run against the same sel2pw
  project when v4.7.5 publishes and let me know.
- Whether any other place in the orchestrator mutates shared
  arrays. I did a grep for `.push(` on `finalPom`, `existingPom`,
  `pomForBindings`, and `repoState.pageObjects` — step 6.5 was the
  only offender for method arrays. Please flag if you spot another.

## Thank you

Three retests in a day plus a code-level diagnosis that read the
published `dist`. That is not standard QA-team practice — you went
to source without being asked and saved a round of my guessing. It
is appreciated. Last fix this release cycle, I hope.
