# bdd2pw — CHANGELOG

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

_Nothing yet._

## [4.7.6] — 2026-12-04

### Theme: qa-mcp npm-audit handoff — close every high + moderate warning reaching downstream

qa-mcp's `npm audit --omit=dev` through `@testforge-ai/qa-mcp`
reported 23 warnings transitively from bdd2pw's dependencies
(10 moderate, 13 high). This release closes every one. Full
reachability + decision rationale in
`docs/HANDOFF_npm-audit_2026-12-04.md`.

### Breaking (small) — XLSX input format removed

Every version of the `xlsx` package on npm carries GHSA-4r6h-8v6p-xvw6
(prototype pollution) and GHSA-5pgg-2g8v-p4x9 (ReDoS). SheetJS now
distributes maintained builds outside npm, so a version bump isn't
available. Rather than keep a vulnerable optional dep or pin to a
CDN-hosted build, v4.7.6 drops XLSX support.

- `--data file.xlsx` now exits with a clear error naming the
  conversion path: `libreoffice --headless --convert-to csv file.xlsx`
  or `ssconvert file.xlsx file.csv`. CSV and JSON remain supported.
- `optionalDependencies.xlsx` removed from `package.json`.
- `parseXlsx` export removed from `src/data/dataLoader.ts`.
- No change to CSV or JSON loaders; existing tests pin that behaviour.

### Upgraded — high-severity dependencies

- `zod` ^3.23.8 → ^4.6.6 (GHSA-mrhx-c7xc-m3w5 memory exhaustion).
  `src/http/schemas.ts` migrated from `z.string().url()` to the
  standalone `z.url()` constructor (zod 4 split URL/email/uuid into
  their own schemas). `src/http/routes.ts` migrated from the removed
  `ZodError.errors` alias to `ZodError.issues`. No other behavioural
  change; all HTTP endpoints validate the same request shapes.
- `@faker-js/faker` ^9.3.0 → ^10.4.1 (GHSA-qxc2-j82w-r537 `helpers.fake`
  code execution). Dotted-path lookup in `synthGenerator.ts` is
  API-stable across the bump.
- `openai` (optional) ^4.77.0 → ^5.0.0 — needed to accept zod ^4 in
  its own schema validation stack. The `new OpenAI({ apiKey })` + 
  `chat.completions.create({...})` API shape bdd2pw uses is
  unchanged across v4 → v5.

### Upgraded — moderate-severity transitive deps (via `overrides`)

Direct deps that pull these in (`@cucumber/*`, `archiver`,
`ts-morph`) don't yet publish fixed releases, so v4.7.6 uses npm
`overrides` in `package.json` to force safe versions of the leaf
packages directly. Same effect as a direct bump, but doesn't wait
on an upstream release.

- `minimatch` pinned to `^10.0.3` (closes GHSA-3g3m-2fjr-6pw4
  reaching bdd2pw via archiver 7 and ts-morph 22).
- `glob` pinned to `^11.0.3` (closes GHSA-g3hv-75wg-m249,
  GHSA-c859-jr93-m5j4 via archiver 7).
- `uuid` pinned to `^11.1.1` (closes GHSA-w5hq-g745-h8pq via
  @cucumber/messages 24).
- `zod` is also in the overrides block so the openai 5.x peerOptional
  `zod@^3` declaration doesn't pull in zod 3 alongside zod 4 (bdd2pw
  doesn't use openai's zod-structured-outputs surface, so the peer
  mismatch is cosmetic).

### Verification

`tests/e2e/v476NpmAudit.test.ts` pins the XLSX-removal shape:
.xlsx / .xls throw with the conversion-path error; .csv / .json
unchanged; `parseXlsx` no longer exported. Every other upgrade is
verified by the full existing test suite running green against the
new lockfile — no additional targeted test is more informative than
that for a version-only bump.

**Done means:** `npm audit --omit=dev` in a fresh folder with only
bdd2pw installed reports no high or critical warnings.

## [4.7.5] — 2026-12-04

### Theme: qa-mcp retest #3 — root-cause finding D

The qa-mcp team retested v4.7.4 and the goto-vs-open bug came back,
same symptom as v4.7.3. Their diagnosis (reading `dist/index.js`,
spotting a method-count discrepancy in the review line, tracing it
to a shared array reference) was precise enough that v4.7.5 is a
one-line fix.

Handoff: `docs/HANDOFF_qa-mcp-retest3_2026-12-04.md`.

### Fixed — step 6.5's `goto` synth escaped via a shared methods array (finding D, root cause)

`buildFinalPom` on the AUGMENT path returned a `finalPomRaw` whose
`methods` array was the SAME object as the existing POM's methods
array (shared by reference). Step 6.5 at `src/index.ts` then did
`finalPom.methods.push({ name: "goto", ... })` to make the goto
rule bind — and the push also mutated the existing POM's methods
array held in `repoState.pageObjects`.

`pomForBindings` (v4.7.2 fix) correctly pointed the matcher at the
existing POM. But the existing POM had just been mutated to include
the fake `goto`. `findNavMethod` walks `NAV_SYNONYMS` in priority
order (`goto, open, visit, navigate, load`), returned the injected
method, and the emitted spec called `loginPage.goto()` even though
the on-disk class had no such method. The diagnostic "LoginPage.open()
detected" review line used a different lookup (array-order first
match) that didn't see the pushed goto, so review and spec disagreed
— which was the smoking gun qa-mcp spotted.

v4.7.5 clones the methods array when constructing `finalPom`:

```ts
const finalPom: PageObjectIR = {
  ...finalPomRaw,
  fields: finalPomRaw.fields.filter((f) => f.confidence !== "unparseable"),
  methods: [...finalPomRaw.methods], // <— v4.7.5
};
```

The synth push now only affects `finalPom`; `existingPomForBindings`
stays untouched, `findNavMethod` returns the real `open()`, and the
emitted spec calls `loginPage.open()`.

`tests/e2e/v475StepSixFiveMutation.test.ts` pins the end-to-end shape
(existing LoginPage with `open()` + constructor-assigned locators,
"Given I am on the login page" → spec calls `loginPage.open()` and
the review's method count equals the file's).

## [4.7.4] — 2026-12-04

### Theme: qa-mcp retest #2 — two more gaps uncovered by v4.7.3 testing

The qa-mcp team retested v4.7.3 the same afternoon it shipped and
caught two more finding-D style leaks: the navigation-method fix in
v4.7.3 only patched one of three nav-shaped rules, and the
tsconfig patch I added in v4.7.1 was mutating user-owned configs
silently.

Handoff: `docs/HANDOFF_qa-mcp-retest2_2026-12-04.md`.

### Fixed — nav rules N1.5 and N5d bypassed the v4.7.3 findNavMethod patch (finding D recurrence)

v4.7.3 patched the primary navigation rule (rule-01, "I am on" /
"navigate to") to look up `goto` / `open` / `visit` / `navigate` /
`load` in priority order instead of blindly emitting `.goto()`. Two
other nav-shaped rules kept the old pattern:

- **N1.5** — `"<X> page is displayed/loaded/shown/visible/open"`
- **N5d** — `"<subject> is on (the) <X> page [at 'URL']"`

The qa-mcp retest showed `"Given I am on the login page"` hitting
N5d (rule-26) and emitting `loginPage.goto()` on a kept POM that
only had `open()`. The scaffolded project didn't compile.

v4.7.4 extracts a shared `findNavMethod(pom)` helper and routes all
three nav rules through it. Also exported so the TypeScript API
consumers can match the matcher's choice in their own tooling.

### Fixed — scaffoldProject silently rewrote user-owned tsconfig.json (finding E)

The v4.7.1 tsconfig-moduleResolution patch (TypeScript 5.5+ removed
the `node10` alias; the bundled pw-emit template needed updating)
ran against any existing tsconfig.json in the target repo, whether
pw-emit had just written it or the user owned it. The review line
said "tsconfig.json already exists — left untouched" even in the
patch-applied case.

v4.7.4 only applies the patch to a tsconfig **bdd2pw itself just
wrote** (tracked via `pw-emit`'s `result.filesWritten`). For a
pre-existing user-owned tsconfig with the problematic
`moduleResolution: "node"` setting, scaffoldProject now pushes a
review warning with the recommended manual update and leaves the
file alone. "Your config to own" is the policy.

## [4.7.3] — 2026-12-04

### Theme: qa-mcp retest — close the three gaps in v4.7.2, plus a sub-bug of finding 2

The qa-mcp team ran v4.7.2 against the same SauceDemo + sel2pw repro
that produced the original 3 Dec handoff and reported back the same
day. Findings 1-5 from the first handoff are confirmed fixed; three
new findings plus one sub-bug of finding 2 ship in v4.7.3.

Handoff: `docs/HANDOFF_qa-mcp-retest_2026-12-04.md`.

### Fixed — `--dry-run` wrote files, including a destructive tsconfig patch (finding A)

`--dry-run` is documented as "Print plan, write nothing" but the v4.7.1
tsconfig-moduleResolution patch and the review-report writer both ran
unconditionally. On an EXISTING sel2pw project a dry run rewrote
`tsconfig.json`'s `"module": "commonjs"` → `"esnext"` and
`"moduleResolution": "node"` → `"bundler"`, changing how the project
compiled. On an EMPTY `--repo` dir a dry run created `.gitignore`,
`BDD_REVIEW.md`, `package.json`, `playwright.config.ts`, and
`tsconfig.json`.

v4.7.3 gates every write under `--dry-run`:

- `scaffoldProject` (the pw-emit delegate + tsconfig patch + heal
  template + artefacts dir) — skipped; a single info item in the
  review explains what a real run would have done.
- `writeReviewReport` — skipped; `reviewReportPath` returns `""`.
- LLM telemetry sidecar — skipped.
- POM + spec + meta-sidecar writes were already gated via `!opts.dryRun`
  above the emit block — unchanged.

### Fixed — refused spec overwrite exited with code 0 (finding B)

When v4.7.2's spec-overwrite guard refused the write, the review
carried an error item and stdout printed the refusal, but the CLI
still exited 0. MCP wrappers (qa-mcp, attestqa) that key off the exit
code reported success.

v4.7.3 adds `specRefused: boolean` to `ScaffoldResult`. The CLI
`scaffold` command exits with code **6** ("refused write") when the
flag is set. No change to exit codes for any other review-error
shape, so pre-v4.7.3 orchestrators that distinguish by exit code
keep working.

### Fixed — `--merge` named in refusal message but missing from `--help` (finding C)

The v4.7.2 spec-refusal message advertised `--force`, `--merge`, and
`--spec-name` as the three ways forward. `--force` and `--spec-name`
were registered in commander; `--merge` was API-only (opt-in via
`merge: true` in the TypeScript API since v3.2.0) and didn't appear
in `bdd2pw scaffold --help`. Users following the refusal advice hit
"unknown option '--merge'".

v4.7.3 registers `--merge` in commander and threads `opts.merge` to
the scaffold call. Behaviour unchanged for anyone already using the
API flag.

### Fixed — v4.7.2 synthesised goto() onto the kept POM; `loginPage.goto()` didn't exist (finding 2 sub-bug)

v4.7.2's `pomForBindings` extended the kept POM with a fresh `goto()`
method when none existed, so the navigation step would bind. But
sel2pw's `LoginPage` exposes `open()`, not `goto()` — same class of
bug v4.7.2 was fixing: the spec called a member that didn't exist on
disk.

v4.7.3 removes the synth. The navigation rule in `stepMatcher.ts`
now looks for any of `goto` / `open` / `visit` / `navigate` / `load`
on the POM (in that priority order) and binds to whichever exists.
When none exist it emits a TODO with a clear warning instead of the
pre-v4.7.3 fallback that emitted `.goto(target)` on a POM that had
no `goto`, which would throw at runtime. The kept-POM info line in
the review surfaces which navigation method was detected, if any.

## [4.7.2] — 2026-12-03

### Theme: qa-mcp handoff — close silent-data-loss + silent-failure surfaces

The qa-mcp team (an MCP server wrapping the published bdd2pw CLI as a
tool for AI assistants) shipped their first end-to-end run through
VS Code Copilot and wrote up six findings. Three of them compounded
into a silent-failure cascade: bdd2pw overwrote an existing spec
without a warning, emitted a spec that referenced a Page Object it
had explicitly decided NOT to write, and reported `tscErrorCount: 0`
when the type-check never ran — so the Copilot assistant saw "0
errors · 2 warnings" and reported success on a repo that didn't
compile. v4.7.2 closes all six.

Handoff: `docs/HANDOFF_qa-mcp-findings_2026-12-03.md`.

### Fixed — scaffold silently overwrote an existing spec (finding 1)

`--force` has been documented since v3.x as "Overwrite existing spec
files" but was never consulted by the write code; any pre-existing
spec at `tests/<stem>.spec.ts` was clobbered. When sel2pw writes a
spec and bdd2pw then scaffolds into the same folder, this is exactly
the shape it hit.

v4.7.2 refuses the write when a spec already exists, unless either
`--force` or `--merge` is set. A review error pins the refusal; a
one-line `[bdd2pw] Refused to overwrite ...` notice lands on stdout.
The meta-sidecar follows the same gate so it can't describe a spec
file that disagrees with what's on disk.

### Fixed — spec bound to the Page Object that was not written (finding 2)

When the resolver decides AUGMENT or REUSE and the existing POM has
fields the scanner can't round-trip (`shouldSkipPomEmit`), the POM
file is kept verbatim — but pre-v4.7.2 the step matcher still bound
against the scanner's discarded candidate. The resulting spec called
members that only existed on the candidate (e.g.
`loginPage.acceptedUsernamesAreStandardUserlock.fill(...)`) — a
member that doesn't exist on the kept Page Object.

v4.7.2 computes `shouldSkipPomEmit` BEFORE matching and routes
`matchScenarioWithLLM` / `diagnoseStep` through a
`pomForBindings` that resolves to the EXISTING on-disk Page Object's
public interface in the skip case. Bindings therefore reference
field + method names that are actually there after bdd2pw refuses the
overwrite, or fall to clearly-labelled TODOs the review report
surfaces.

### Fixed — static help-text nominated as a POM field (finding 3)

The SauceDemo login page's "Accepted usernames are: standard_user
…" and "Password for all users: secret_sauce" blocks are `<div>`s
with no role / name / label / placeholder / testId but a long text
body. The scanner nominated them as field candidates, producing
`acceptedUsernamesAreStandardUserlock` and
`passwordForAllUsersHeading` — both nothing a Gherkin step would
ever ask for and a hazard for the step matcher.

v4.7.2 drops elements at the `pickLocator` entry when they look like
static prose: no explicit affordance (name / label / placeholder /
testId / interactive ARIA role) and text > 60 chars. Short status
regions (`<div id="error">Your password is invalid!</div>`) still
flow through — they carry an id and short text, and the existing
status-region handling continues to apply.

### Added — `tscSkipped` on `ScaffoldResult` (finding 4)

Pre-v4.7.2 the scaffold result reported `tscErrorCount: 0` whether
tsc had passed or had never run (no `node_modules` in the scaffolded
repo). The qa-mcp wrapper and its Copilot assistant took 0 as green;
the scaffolded project actually didn't compile.

v4.7.2 adds `tscSkipped: boolean` to `ScaffoldResult` and `TscResult`.
`BDD_REVIEW.md`'s summary line reads `0 errors · 2 warnings · 1 info
· **tsc: SKIPPED (not checked)**` in that state, so humans AND
assistant wrappers can tell "ran clean" apart from "never ran". The
info item pushed into `reviewItems` says explicitly that the result
is NOT a passing type-check.

### Fixed — `test.step` labels used the normalised text, not the raw Gherkin (finding 5)

`stepNormalizer` rewrites `in the field` → `into the field` (among
other canonicalisations) for tolerant rule matching. But the
`StepBinding.step.text` that reached the emitter was the normalised
copy — so a feature file saying `I enter "x" in the username field`
produced a `test.step("When I enter \"x\" into the username field",
...)` label that no longer greps against the `.feature`.

v4.7.2 wraps every rule-matched binding to restore `step` to the
ORIGINAL object (identity-preserving — if the normaliser didn't
change the text, nothing happens). Labels now match the feature file
verbatim.

### Added — plain-English stderr line for known failures (finding 6)

`cli.ts` now wraps the three catch sites (`scaffold`, `analyze`,
`update-pom`) in `reportAndExit()`, which prints a one-sentence
plain-English line to stderr BEFORE the pino structured log for
recognised failure shapes:

- Playwright chromium not installed → "bdd2pw: couldn't launch
  chromium. Run `npx playwright install chromium`, then retry."
- `.feature` file missing / unreadable
- `--snapshot-file` path unreadable
- `GherkinParseError` — file didn't parse as Gherkin
- `GovernanceError` — ai-governance sidecar unreachable
- `--repo` points at a file, not a directory

Unknown errors fall through to the pino log unchanged, so
non-recognised shapes behave as before.

## [4.7.1] — 2026-11-16

### Theme: POMWright PoC — three review gates closed (POMWright#73)

The POMWright maintainer (DyHex) reviewed v4.7.0's `--target=pomwright`
PoC on [POMWright#73](https://github.com/DyHex/POMWright/pull/73) and
named three concrete gates for the integration to be ready for the
"Community integrations" page he offered. v4.7.1 closes all three
plus the self-healing disclosure.

### Fixed — hierarchy inference emits the wrong Playwright call (gate 1)

v4.7.0's `hierarchyInferrer` collapsed every ancestor attribute source
into the segment name and let the emitter assume every value was an
accessible name. The emitted `getByRole("form", { name: "Login" })`
for `<form id="login">` **never matched** on a real page, because
Playwright's `getByRole(role, { name })` requires the name to come
from `aria-label` or the browser's computed name — `id` alone doesn't
satisfy it. Every leaf below the form segment was silently dead.

v4.7.1's `hierarchyInferrer` now carries per-segment `AncestorMeta`
(`tag`, `attrSource`, `attrValue`) through to the emitter, which
picks the right Playwright call per source:

- `aria-label="X"` → `getByRole(role, { name: "X" })` ✓ real accessible name
- `id="X"` only → `.locator("<tag>#X")` ✓ CSS id fallback
- `aria-labelledby="Y"` → `.locator('<tag>[aria-labelledby="Y"]')` + review warning (snapshot doesn't carry element#Y's text; user tightens)
- `name="X"` (form attr) → `.locator('<tag>[name="X"]')`
- landmark (`main`, `nav`, `header`, `footer`, `aside`) → `getByRole(landmark)` unchanged

Verified against three cases: `form[@id="login"]`, `form[@aria-label="Checkout"]`, `dialog[@aria-labelledby="h"]`.

### Added — end-to-end CI check (gate 2)

New `scripts/e2e-pomwright.mjs` scaffolds `examples/pomwright-login/`
into a tmp dir with `--target=pomwright`, runs `npm install` to pull
real `pomwright@^3`, patches the pw-emit-emitted tsconfig's
`moduleResolution` from `"node"` (removed as the `node10` alias in
TypeScript 5.5+) to `"bundler"`, and runs `tsc --noEmit`. Wired into
`release.yml`'s `check` job on both Windows and Ubuntu. Proves the
emitted POM + spec actually compile against the real library's type
definitions — not just against a string-compare expectation.

Also exposed as the `e2e:pomwright` npm script for local use.

### Changed — PoC scope narrowed to new-POM only (gate 3)

Per the POMWright#73 review, the PoC merge contract is deliberately
new-POM-only — as originally agreed on #63. `--pomwright-step-methods`
and the AUGMENT-of-existing-POM code are still in the code (both
work; both pass unit tests), but `docs/POMWRIGHT_TARGET.md`,
`examples/pomwright-login/README.md`, and the top-level README now
label them as **experimental, opt-in, not part of the PoC merge
contract**. Teams that want them can still use them; the first-round
POMWright integration doesn't promise them.

### Added — explicit self-healing / POMWright incompatibility note

`--self-healing` and `--target=pomwright` are orthogonal flags; nothing
at the CLI prevents the combination. But self-healing's "find a
similar element when the primary locator fails" behaviour silently
weakens [POMWright's fail-fast principle](https://dyhex.github.io/POMWright/docs/principles/).
`docs/POMWRIGHT_TARGET.md` now carries an explicit "do not combine"
section with the rationale; `examples/pomwright-login/README.md` echoes
it; the top-level README mentions it in the v4.7 what's-new.

### Credit

POMWright#73 review by @DyHex on 2026-11-16 naming all three gates
(hierarchy-inference name attribute, end-to-end CI check, PoC scope
narrowing) + the self-healing disclosure request. Thanks for the
honest shaping — the integration is better for it.

## [4.7.0] — 2026-11-10

### Theme: POMWright integration — `--target=pomwright` emits DyHex/POMWright-shape POMs

Per the design discussion with POMWright's author on
[POMWright#63](https://github.com/DyHex/POMWright/issues/63). Classic
emission is byte-identical to v4.6.x; the new target is behind an
opt-in flag.

### Added

- **`--target={classic|pomwright}`** CLI flag (default `classic` — no
  change to existing behaviour). When `pomwright`, the scaffolder
  emits POMs that extend POMWright's `PageObject<Paths>` with
  `LocatorRegistry` paths like `main.form@login.input@username`, and
  tests use POMWright's own `test` fixture + `getNestedLocator(path)`.
- **`src/transformers/hierarchyInferrer.ts`** — walks each scanned
  element's xpath (CSS fallback) for stable ancestor containers
  (landmarks `main`/`nav`/`header`/`footer`/`aside`; named containers
  `form@login`/`section@checkout`/`dialog@...`); drops positional and
  unnamed ancestors. Returns a flat-path + review-marker fallback
  when no stable ancestor is found — per DyHex's explicit request.
- **`src/emitters/pomwrightEmitter.ts`** — emits POMWright POM class,
  `defineLocators()` body, and the companion spec with every
  `pom.<field>` rewritten to `pom.getNestedLocator("<path>")` and
  `pom.goto()` rewritten to `pom.navigation.goto()` (POMWright's own
  base-class API).
- **`--pomwright-step-methods`** — opt-in variant that turns each
  scenario into a `@step()`-decorated POM method; the test calls that
  method instead of inlining `test.step(...)`. Matches a hand-written
  POMWright suite's shape. Inside method bodies, references become
  `this.<x>` / `this.getNestedLocator(...)`.
- **`src/repo/pomwrightScanner.ts`** — parses an existing POMWright
  POM's `defineLocators()` body + `@step()` methods back into IR for
  AUGMENT. Re-scaffold preserves hand-curated registrations verbatim
  (new scan can't overwrite a `getByTestId("custom-username")` with a
  freshly-picked `getByLabel("Username")`). `@step()` methods survive
  byte-for-byte. The attestqa v4.5.x safety nets apply unchanged
  because POMWright POMs now populate `repoState.pageObjects` just
  like classic POMs.
- **Auto-add `pomwright` to scaffolded `package.json`** when
  `--target=pomwright` is set — `npm install` in the output repo just
  works. Idempotent on re-scaffold.
- **Unbound-step defence parity (v4.6.4)** — POMWright-target tests
  with any TODO binding now get `test.fixme(true, "bdd2pw: N step(s)
  not bound: …")` at the top, same as the classic target. Playwright
  reports the test as skipped rather than silently passed.
- **`tests/unit/pomwrightEmitter.test.ts`** — 8 cases pin the
  hierarchy inference, POM emission, spec rewrite, `@step()` decoration,
  and unknown-field warning behaviour.
- **`examples/pomwright-login/`** — runnable fixture with feature,
  snapshot, and before/after walkthrough README.
- **`docs/POMWRIGHT_TARGET.md`** — full integration contract,
  CLI/HTTP surface, hierarchy rules, PoC-covered-vs-deferred list,
  feedback channel.

### Changed — docs tidy

- README section header advanced from `## What `bdd2pw` is and isn't
  (as of v4.4.0)` → `(as of v4.7.0)`.
- README `## What's new in v4.0.0` rewritten as `## What's new in
  v4.7.0` with a compact history of v4.1 → v4.6.
- README Verification table — test count advanced from `101/101 green
  across 10 test files` to `455+ passing across 34+ test files` plus
  a new POMWright verification row.

### Changed — CI quiet

- 13 pre-existing unused-import / unused-var lint warnings cleaned up
  (drop unused imports in `anthropicClient`, `facade`, `openaiClient`,
  `specMerge`, `v3110OpenAI.test`, `v400Data.test`; `_`-prefix
  intentional-but-unused locals; drop catch binding where the error
  is ignored). `npm run lint` is now `0 errors, 0 warnings`.

### Known limitations of the POMWright target (deferred — tracked in `docs/POMWRIGHT_TARGET.md`)

- Method parameter round-trip — AUGMENT preserves method bodies
  verbatim but `params: []`; `loginAs(user: string)` becomes
  `loginAs()` with `user` referenced undefined inside.
- Shared-segment deduplication across pages (POMWright's locator
  modules).
- Session-storage overload — `super(..., { sessionStorage })` not
  parsed or emitted; needs a Gherkin step shape to motivate it.

### Breaking? No

Classic target is byte-identical. All POMWright work is behind
`--target=pomwright`. Engine ↔ extension version-lock from v4.6.6
holds (both bumped to v4.7.0).

- **#3 Auto-add `pomwright` to scaffolded `package.json`** — when `--target=pomwright`,
  `scaffoldProject` now appends `"pomwright": "^3.0.0"` to the emitted
  repo's `devDependencies`. The first `npm install` in the output
  resolves `import { PageObject } from "pomwright"` out of the box.
- **#2a Emit methods with `@step()` decoration** — new
  `--pomwright-step-methods` flag (and `ScaffoldOptions.pomwrightStepMethods`).
  When set, each scenario becomes a `@step()`-decorated method on the
  POM (`scenarioSuccessfulLogin()`), and the test calls that method
  instead of inlining `test.step(...)`. Matches the shape of a
  hand-written POMWright suite and makes the Playwright report viewer
  show one row per scenario. Method bodies use `this.<x>` /
  `this.getNestedLocator(...)` (not `pom.<x>`) so they're valid inside
  the class.
- **#1 AUGMENT existing POMWright POMs** — new `src/repo/pomwrightScanner.ts`
  parses an existing POMWright POM's `defineLocators()` body + its
  `@step()` methods into the same `PageObjectIR` the classic scanner
  produces. On re-scaffold, existing registrations are preserved
  verbatim (`this.add("…").method(args)` kept byte-identical) and only
  genuinely-missing paths are added; `@step()` methods are carried
  forward verbatim. The attestqa v4.5.x safety nets (P0-1 REUSE no-op,
  P0-3 unparseable → missing, P0-4 spec-reference guard) apply
  unchanged because POMWright POMs now populate `repoState.pageObjects`
  the same way classic POMs do.

Known PoC limitations after this round (deferred):
- Method params aren't round-tripped — `loginAs(user: string)` comes
  back as `loginAs()` after AUGMENT. Method body is preserved but any
  parameter references inside become undefined. Fix: extend
  `pomwrightScanner`'s method-param parser (currently `params: []`).
- Shared-segment deduplication across pages (POMWright's locator
  modules) still not synthesised.
- Session-storage `super(..., { sessionStorage })` overload not parsed
  or emitted — needs a Gherkin step shape to motivate it.

## [4.6.7] — 2026-11-04

### Fixed — rule 1 (navigation) no longer drops the captured path

attestqa handoff `bdd2pw-handoff-rule-26-drops-path-2026-11-04.md` (their
finding F-0095 from Juice Shop run `20261023T173121Z-2fc20316`): when
the POM already had a no-arg `goto()` helper, the navigation rule bound
`I navigate to "<path>"` to `pageObject.goto()` — which opens the base
URL, silently discarding the captured path. The test ran on the home
page, asserted "Apple Juice (1000ml)" is visible (true on the home page
too), and passed green against the wrong page.

**Fix:** when the captured target looks like a path (starts with `/`,
`#`, `http://`, `https://`, or contains `?`), rule 1 now emits
`<pageVar>.page.goto("<path>")` directly via `customBody`, bypassing
the no-arg helper. Narrative targets like "the login page" or
"dashboard" still route to the POM's `goto()` helper so the baked-in
default URL continues to work.

Verified against 7 step shapes: `I navigate to "/#/search?q=…"` →
`page.goto("/#/search?q=…")`; `I navigate to the login page` → still
calls `pageObject.goto()`; pagination veto still fires on
`I navigate to page 2`.

## [4.6.6] — 2026-11-03

### Theme: unified release pipeline + version-lock between engine and extension

- **Version-lock (NEW)**: engine (`@vijaypjavvadi/bdd2pw` on npm) and
  VS Code extension (`vijaypjavvadi.bdd2pw` on the Marketplace) now
  share a single version number per release. `release.yml` refuses a
  tag that doesn't match both `package.json` and
  `vscode-extension/package.json`. Fixes the pre-v4.6.6 drift that
  let the Marketplace sit at 0.3.0 while the engine moved through
  five minors.
- **Extension bump 0.3.0 → 4.6.6**: aligns with the engine; extension
  code itself unchanged.
- docs: add Examples section to README landing (closes gap flagged in vitalets/playwright-bdd#405).
- chore(release): unified `release.yml` per 2026-11-03 handoff — single workflow, check (Windows + Ubuntu) + publish (npm, VS Code Marketplace, GitHub release + Zenodo), idempotent, trusted-publishing only (no tokens). Deletes `ci.yml`.
- chore(release): `CITATION.cff` restructured to concept-DOI shape (placeholder for the Zenodo-GitHub concept DOI, set after the first auto-archive).
- chore(release): add `preflight`, `format:check`, `typecheck`, `smoke` npm scripts.
- chore(release): `.prettierignore` extended to skip `tests/expected-output/`, `examples/`, `bench/` — fixtures the generator must match byte-for-byte.
- docs: add `docs/RELEASING.md` (four-step routine; obsoletes `docs/RELEASE.md`).
- docs: add `RELEASE_NOTES.md` (per-release body for the GitHub release).
- docs: add `CODE_OF_CONDUCT.md` (Contributor Covenant 2.1)
- docs: add `SECURITY.md` with supported-versions matrix + private reporting flow
- docs: add `SUPPORT.md` routing table for different question types
- docs: add `.github/ISSUE_TEMPLATE/bug_report.yml` + `feature_request.yml` + `config.yml`
- docs: add `.github/PULL_REQUEST_TEMPLATE.md`
- docs: add "Your first contribution" section to `CONTRIBUTING.md` with link to the new templates and labels

## [4.6.5] — 2026-10-19

### Theme: unbound steps + repeated elements + negative pagination assertion

attestqa handoff `bdd2pw-handoff-empty-todo-steps-2026-10-19.md`
had three items that landed before v4.6.4 shipped to npm. Rolling
them all into v4.6.5 for a single publish.

### Added — list-field detection in `dedupeLocators` (attestqa item 2)

`dedupeLocators` previously collapsed N raw picks with the same
`(api, args)` pair into one SINGULAR field, which hid the fact
that N elements on the live page matched the same stable
locator. For a Toolshop scan with 9 product cards each carrying
`data-test="product-name"`, the dedupe pass kept one
`productName` field and dropped the information that it was a
list — so a step like "each product card shows a name" had no
field to point at and fell to TODO under the no-invented-locator
rule.

v4.6.5 counts the collisions in `src/transformers/locatorPicker.ts`
and, when > 1:

1. Pluralises the kept field name (`productName` → `productNames`,
   `productPrice` → `productPrices`, `category` → `categories`,
   `box` → `boxes`, `match` → `matches`, …). Already-plural names
   are left alone.
2. Stamps `LocatorChoice.multiplicity` with the real raw count.

Playwright locators resolve lazily, so the single
`this.page.getByTestId("product-name")` already matches all 9
cards at runtime — `.first()`, `.count()`, `.all()`, `.nth(n)`
all work. The POM gets the semantically correct plural identifier
and the step-matcher can bind list assertions.

### Added — rules N4e / N4f (list assertions)

Two new rules in `src/transformers/stepMatcher.ts` cover the step
shapes the handoff named:

- **N4e** — `(each|every) <item> (shows|has|have|displays|contains) (a|an|the) <part>`.
  Looks up the POM field by trying `<item><Part>`, its plural, and
  a part-first alias. On a match, emits
  `await expect(pom.<field>.first()).toBeVisible(); expect(await pom.<field>.count(), "…").toBeGreaterThan(0);`.
  On no match, emits a `warning` TODO naming the candidates it
  tried — honest signal, no silent pass.
- **N4f** — `the <items> list is not empty` / `at least one <item>
  is shown` / `some <items> are displayed`. Same emit as N4e for
  the found field; same honest TODO on miss.

Alternation order inside N4e (`an|a|the` not `a|an|the`) with a
`\b` tail stops "an image" from being consumed as just "a" with
"n image" left over.

### Added — `stripUiSuffix` tolerates collection-item suffixes

Widened to also strip `card`, `row`, `tile`, `item`, `entry`,
`cell`, `line`, `record` so N4e can map "product card" → "product"
and find `productNames`. Rule authors elsewhere that call
`stripUiSuffix` get the widening too, which is the honest
semantics (these words name a container, not a locator).

### Added — rule N4d-neg (negative active-page assertion)

Needed by paged tests like Toolshop AC-3 (after clicking Page-2,
page 1 should stop being marked current). Shares N4d's locator
and three-marker OR; the poll callback returns true when ALL
three markers are ABSENT. Accepts the same step-shape variants
as N4d plus `not`:

- `page N is not active|current|highlighted|selected`
- `the "Page-N" (button|link|control|item) is not (marked as)? active|current|...`
- `the page N (button|link|control|item) is not (marked as)? active|current|...`

Same `expect.poll()` wrap as N4d so Angular/React apps that
clear the `active` class asynchronously don't race the DOM.

### Changed — unbound-step emission (attestqa item 1)

(Carried over from the v4.6.4 scope; v4.6.4 never published.)

A step bdd2pw can't bind no longer passes silently. Any test
with ≥1 TODO binding gets `test.fixme(true, "bdd2pw: N step(s)
not bound — <titles>")` at the top of its body. Playwright
reports the test as *skipped* with the reason. Opt out via
`--todo-step-handling throw` (louder; test fails at the TODO
step) or `--todo-step-handling none` (pre-v4.6.5 silent-pass,
only for consumers like attestqa's cucumber adapter that rewrite
the status downstream). The `[SKIPPED]` step-title prefix is
retained in all three modes as a reader's hint.

### Added — API surface

- `LocatorChoice.multiplicity?: number`
- `ScaffoldOptions.todoStepHandling?: "skip" | "throw" | "none"`
- `EmitTestFileInput.todoStepHandling?`
- `src/http/schemas.ts` — `options.todoStepHandling`
- `src/http/routes.ts` — forwards the new field

### Breaking change

CI that treated a green bdd2pw suite as proof of coverage despite
TODO steps now sees skipped tests when any step is unbound. Fix:
either bind the step (annotate the element so bdd2pw discovers
it, hand-author the locator, or let v4.6.5's list-field rules
cover it) or pass `--todo-step-handling none`.

### Credit

attestqa handoff `bdd2pw-handoff-empty-todo-steps-2026-10-19.md`
naming the three items; run `20261019T171551Z-fd33c2d4` for the
Toolshop reproduction.

## [4.6.4] — 2026-10-19 (not published)

### Theme: an unbound step must not pass

attestqa handoff `bdd2pw-handoff-empty-todo-steps-2026-10-19.md`
reported run `20261019T171551Z-fd33c2d4` where the Toolshop scaffold
left 6 of 10 assertion steps unbound. Each unbound step emitted
only a `// TODO:` comment inside an otherwise-empty `test.step`
block, which Playwright reports as **passed**. The suite summary
read "4 passed, 0 failed, 0 skipped" even though three of the four
tests tested nothing and the fourth checked only one of its two
expectations. Any consumer of bdd2pw outside attestqa's own
agent — including a developer running `npx playwright test` — saw
a green suite that proved nothing.

### Changed — default emission for unbound steps now marks the test skipped

A step that lands in the TODO lane (no `pomCall`, no `assertion`,
no `customBody`) now triggers `test.fixme(true, "<reason>")` at
the top of its enclosing test. Playwright reports the test as
*skipped* with the reason, which includes the first three unbound
step titles and the total count. The step bodies stay as
`// TODO:` comments — fixme short-circuits execution before any
of them run.

Rationale: silent pass is wrong; the handoff asked for either
`test.fixme` (option 1, "skipped") or `throw` (option 2, "failed").
`test.fixme` is the handoff's preferred option because it keeps
the test as "not implemented" rather than mixing bdd2pw's own
guesswork into the failure signal. v4.6.4 adopts it as the
default.

### Added — `--todo-step-handling <mode>`

Opt into one of three modes:

- **`skip`** (default) — `test.fixme(true, "bdd2pw: N step(s) not
  bound — <titles>")` on any test with ≥1 TODO binding. Playwright
  reports it as *skipped*.
- **`throw`** — each TODO step body throws
  `Error("TODO (bdd2pw): step not implemented — <warning>")`.
  Playwright reports the test as *failed* at the first unbound
  step. Louder, closer to the handoff's option 2.
- **`none`** — pre-v4.6.4 silent-pass behaviour. The step body is
  a `// TODO:` comment, no runtime signal. Only choose this if a
  downstream consumer greps the `[SKIPPED]` step prefix and
  rewrites the status itself (attestqa's cucumber adapter does
  this; it's the only reason the pre-v4.6.4 behaviour was ever
  defensible).

The HTTP body option is `options.todoStepHandling`. The
`[SKIPPED]` prefix on the step title is retained in all three
modes as a reader's hint — it is no longer the only signal.

### Added — API surface

- `ScaffoldOptions.todoStepHandling?: "skip" | "throw" | "none"`
- `EmitTestFileInput.todoStepHandling?` (threaded into
  `bindingsToBody` via a new entry on its stepOpts param)
- `src/http/schemas.ts` — `options.todoStepHandling` enum
- `src/http/routes.ts` — forwards the field into ScaffoldOptions

### Breaking change for callers who were depending on silent pass

If you had CI tooling that treated a green bdd2pw suite as proof
of coverage despite TODO steps, that pattern breaks on v4.6.4: a
run with any unbound step now reports some skipped tests. The
fix is to either bind the step (annotate the page element so
bdd2pw's discovery picks it up, hand-author the locator) or
accept the pre-v4.6.4 behaviour explicitly with
`--todo-step-handling none`. The one-liner `test.fixme` is also
inside the test body, so merge-mode spec edits that preserve
`// bdd2pw:user-block` sections keep working.

### Credit

attestqa handoff `bdd2pw-handoff-empty-todo-steps-2026-10-19.md`
and run `20261019T171551Z-fd33c2d4` for the reproduction.

## [4.6.3] — 2026-10-19

### Theme: rule N4d review — fix the race, the bare-N label, strict-mode, two new step shapes, and a bad regex escape

attestqa reviewed v4.6.2's rule N4d before adopting it and named
three real defects plus two step shapes it emits in practice.
v4.6.3 lands all five changes in `src/transformers/stepMatcher.ts`.
The published tag v4.6.2 was never promoted on npm (`npm view`
still ends at v4.6.1 at review time), so this picks up the chain
cleanly.

### Fixed — the attribute reads raced the DOM (critical)

v4.6.2 read `aria-current` + the two `class` attributes once with
`Promise.all` and asserted on a plain boolean. Playwright does not
retry `expect(boolean)`, so a `click("Page-2")` → `page 2 is
active` sequence against Toolshop (Angular, updates `active` on
data-arrival) hit the three reads before the state transition and
failed, which attestqa then surfaced as three false "page 2 shows
page-1 products" bug proposals in run `20261019T155404Z`.

The emitted body now wraps the OR check in `expect.poll()`:
Playwright re-runs the callback until it returns `true` or the
poll budget expires. A `lastObserved` object inside the closure
captures the real last values each iteration so the failure
message carries live diagnostics rather than the stale first
read.

### Fixed — bare `N` label (e.g. `"2"`) now matched

The release note for v4.6.2 claimed "bare N" was accepted, but the
emitted regex was `^(?:go to\s+)?page[-\s]?N$` — the `page`
prefix was mandatory. Bootstrap pagination (accessible name `"2"`)
and Material pagination (accessible name `"Page 2"`) both failed
to locate.

The regex now reads
`^(?:(?:go to\s+)?page[-\s]?)?${activeN}$`, with the entire
`page[-\s]?` prefix optional. Both Bootstrap's `"2"`, Material's
`"Page 2"`, and Toolshop's `"Page-2"` match.

### Fixed — strict-mode violation on multi-match

`getByRole("button").or(getByRole("link"))` resolves to >1 node
whenever an app renders pagination above AND below a list (common
pattern) or offers both a button and a link form. The
`.getAttribute()` call then threw a strict-mode violation that
looked like a locator bug.

The combined locator now ends with `.first()`.

### Added — two new step shapes attestqa emits in practice

- `the "Page-N" (button|link|control|item) is (marked as)? (active|current|highlighted|selected)(?: page)?`
- `the page N (button|link|control|item) is (marked as)? (active|current|highlighted|selected)(?: page)?`

Both forms were going to the LLM lane; now covered by the rule
lane with the same deterministic emission as the bare `page N
is active` shape.

### Fixed — regex escape bug in the emission template

The template literal that produces the emitted code used
`/\\\\bactive\\\\b/i`, which rendered as `/\\bactive\\b/i` in
the spec. That regex matches the literal two-character sequence
`\b` + `active` + `\b`, not a word boundary. Fixed to
`/\\bactive\\b/i` in the source → emits `/\bactive\b/i` → real
word-boundary semantics. Caught by rendering the body and inspecting it.

### Not changed

- The rule still vetoes non-numeric targets (`"the login page is
  active"` is unchanged behaviour, falls through to other rules).
- The `activeN` sentinel keeps the number verbatim — leading
  zeros preserved for widgets that render `"Page-02"`.

### Credit

attestqa handoff reviewing commit `4cecf83` (tag v4.6.2); flaky
runs tracked under attestqa run `20261019T155404Z`.

## [4.6.2] — 2026-10-19

### Theme: active-page assertion rule — tolerate both `aria-current="page"` and `.active`-class pagination conventions

Follow-up to the attestqa 2026-10-19 Toolshop handoff. The handoff's
"Minor, for information" section observed that the LLM lane asserts
`aria-current="page"` on the active pagination button, which fails
on apps (Toolshop, Bootstrap, Angular Material) that mark the
active state with an `active` class on the parent `<li.page-item>`
instead. The LLM can't know the DOM convention from step text
alone, so v4.6.1 called this "the right layer is attestqa's agent".
v4.6.2 reconsiders: a rule-lane binding that tolerates BOTH shapes
is more honest than the LLM's guess, works on every app regardless
of its pagination widget, and removes one more guess-based failure
mode from the LLM lane's responsibility.

### Added — rule N4d (active-page assertion)

Matched step shapes:

- `page 2 is active`
- `page 2 is the active page`
- `page 2 is highlighted`
- `page 3 is selected`
- `the active page is 2`
- `the current page is page 2`

The emitted assertion is a `customBody` block that:

1. Locates the pagination button or link by role, matching labels
   `Page-2`, `Page 2`, `Go to page 2`, and the bare `2` (case-
   insensitive, hyphen-or-space-tolerant).
2. Reads `aria-current`, the button's own `class`, and the parent
   element's `class` in parallel.
3. Resolves `true` if ANY of: `aria-current === "page"`, the
   button has an `active` class on itself, or the parent (the
   common `<li.page-item>` wrapper) has an `active` class.
4. `expect(..., message).toBe(true)` with a diagnostic message
   that includes all three observed values, so when it fails the
   user sees which shape was off.

Scope: numeric page targets only. `"the login page is active"`
falls through so the login-page semantics aren't accidentally
hijacked.

### Not changed

- Everything else from v4.6.1. The LLM prompt still forbids
  LLM-generated axe bindings and guards against pagination
  `goto()` and locator fabrication.
- `aria-current` remains the ARIA-compliant default; apps that use
  it keep working through branch (1) of the OR.

### Credit

attestqa handoff `bdd2pw-handoff-pom-wipe-2026-10-19.md`
"Minor, for information" section.

## [4.6.1] — 2026-10-19

### Theme: attestqa 2026-10-19 Toolshop run — three generation mistakes in one scaffold

attestqa reported three independent defects from a single Toolshop
run (`20261019T144404Z-82c5035b`, TOOL-6): a pagination step
silently binding to `goto()`, the LLM lane generating against the
wrong axe API, and a fabricated locator. v4.6.1 fixes 1 and 2
structurally in the rule lane, and tightens the LLM prompt for 3.

### Fixed — rule 1 (navigation) now vetoes pagination phrases

`When I navigate to page 2` used to match the generic navigation
rule and bind to `goto()`, which opens the home page. The next
assertion then compared page 1 with page 1 — tests passed for the
wrong reason. The rule now inspects the whole step text (not just
the captured target, since the inner `(?:.+?\s+)?` sub-pattern
could swallow "next " and leave the target as a bland "page"):
if the text matches `\bpage \d+\b` or `\b(next|previous|prev|last|first) page\b`,
the step emits a `warning` TODO naming the pagination control
the user should bind it to (e.g. `Page-${N}`). Legitimate
`navigate to /checkout`, `navigate to the login page`, and URL
forms are unchanged.

### Added — rule for `the <X> passes axe accessibility checks`

Previously handled only by the LLM lane, which generated the wrong
API in production: `const { checkA11y, injectAxe } = await import('@axe-core/playwright')`
→ `TypeError: injectAxe is not a function` at runtime, because
those exports belong to the sibling `axe-playwright` package.
`@axe-core/playwright` exports `AxeBuilder` and nothing else.

v4.6.1 adds `src/transformers/stepMatcher.ts` rule N4c, which
matches both `the page passes axe accessibility checks` and the
scoped `the <subject> (region)? passes axe accessibility checks`
forms, and emits the correct AxeBuilder incantation inline (no
top-of-file import changes needed — uses dynamic `import()`):

```ts
const { default: AxeBuilder } = await import("@axe-core/playwright");
const axeResults = await new AxeBuilder({ page: productCataloguePage.page })
  .withTags(["wcag2a", "wcag2aa"])
  .analyze();
expect(axeResults.violations.map((v) => v.id).sort(), `axe violations: ${JSON.stringify(axeResults.violations, null, 2)}`).toEqual([]);
```

Scope: always page-wide. `AxeBuilder.include()` needs a CSS
selector string and bdd2pw cannot synthesise one reliably from a
POM Locator; scoped forms emit the page-wide shape plus a review
warning naming how to tighten it. This is the honest trade-off
until a selector-source field is added to `LocatorChoice`.

### Changed — LLM prompt tightening (v4.6.1 additions in `src/llm/prompt.ts`)

Three new instructions targeted at the attestqa failure modes:

1. **No fabricated locator text.** Spelled out: a locator like
   `page.getByRole("link", { name: /ABCDE/ })` where no element
   on the page contains "ABCDE" is a hallucination. If a real
   locator can't be found, emit a `warning` rather than guess.
2. **No LLM-generated axe bindings.** bdd2pw has a built-in rule
   for the axe shape as of this release; the LLM should emit a
   `warning` naming the step if it ever sees "passes axe
   accessibility checks" without a rule-lane binding, rather
   than reaching for `@axe-core/playwright` or `axe-playwright`
   APIs (both have been generated wrong in production — the
   prompt names the specific wrong exports).
3. **Pagination phrases are not navigation targets.** Explicit
   list ("page 2", "page N", "next/previous/last/first page").
   Bind to a pagination control from the POM if one exists;
   otherwise emit a `warning`.

### Not covered

- **Minor from the handoff — `aria-current="page"` on the Toolshop
  active page button.** Correct observation that Toolshop uses the
  `active` class on `li.page-item` rather than aria-current; this
  is an application-specific DOM detail the LLM can't know from
  step text alone. attestqa's agent repairs it downstream, which is
  the right layer. Not an upstream fix.

### Credit

attestqa handoff `bdd2pw-handoff-pom-wipe-2026-10-19.md` naming
the three defects verbatim, with the Toolshop run reproduction
pointer.

## [4.6.0] — 2026-10-18

### Theme: attestqa continuity — browser-channel flag, spec-reference safety net, tsc-regression rollback

Closes the three attestqa continuity asks the v4.5.x releases had
left queued: Request C (`--browser-channel`), P0-4 (spec-reference
safety net), P1-1 (tsc-regression auto-rollback). Minor bump
because the three are backward-compatible additions — defaults are
chosen so a v4.5.5 → v4.6.0 upgrade with no new flags behaves
identically.

### Added — `--browser-channel {chrome|msedge|chromium}` (attestqa Request C)

bdd2pw's page discovery used to always launch Playwright's bundled
Chromium. attestqa needed to drive discovery against the Chrome
stable channel it already runs its real tests under (so cookie
banners, consent walls, and user-agent-sniffing sites behave the
same way). v4.6.0 adds a launch-channel knob with three sources,
checked in order:

1. `--browser-channel` CLI flag.
2. `BDD2PW_BROWSER_CHANNEL` env var.
3. Default — Playwright's bundled Chromium (unchanged behaviour).

Accepted values: `chrome`, `msedge`, `chromium`. The flag is wired
through the HTTP worker's `POST /scaffold` body (`options.browserChannel`)
and the `ScaffoldOptions` + `AnalyzeOptions` + `UpdatePomOptions`
API surfaces. Launch failures that cite a specific channel now
include an actionable hint (`npx playwright install chrome`).

### Added — spec-reference safety net (attestqa P0-4)

Before writing any Page Object, bdd2pw now scans
`${repo}/tests/**/*.spec.ts` for `<pomVar>.<member>` references
(where `<pomVar>` is `camelCase(pageClassName)`) and refuses the
write if the new POM would omit any member a spec still uses. The
check is lexical with a `//` / `/* */` / string-literal strip, so
references in comments or inside quoted strings don't count. The
`.page` member is explicitly skipped (every POM exposes
`.page: Page` via the base class).

Default: refuse (push an `error` review item, emit the
`[bdd2pw] Refused to overwrite ${path}...` stdout notice, leave
the existing file untouched). Opt into the destructive overwrite
with `--force-pom-overwrite` (the same flag the Bug B guard uses).

This is the general safety net the handoff asked for: it catches
the Bug B class, the P0-1 / P0-3 class, and any future "candidate
POM lost a method a spec relies on" shape with one check regardless
of the resolver's decision path.

### Added — `--rollback-on-tsc-errors` (attestqa P1-1)

Opt-in flag that snapshots every file bdd2pw is about to overwrite
BEFORE emit, runs tsc after emit, and if tsc reports any error on
the scaffold output, restores all pre-emit snapshots (deleting
files that didn't exist before) and logs what was rolled back.
`filesWritten` in the result reflects what's actually on disk
after the rollback. Default: `false` — pre-v4.6.0 behaviour kept so
CI tooling that inspects the output on tsc errors still runs. The
HTTP body option is `options.rollbackOnTscErrors`.

### Added — API surface

- `ScaffoldOptions.browserChannel?: "chrome" | "msedge" | "chromium"`
- `ScaffoldOptions.rollbackOnTscErrors?: boolean`
- `AnalyzeOptions.browserChannel?`, `UpdatePomOptions.browserChannel?`
- `src/http/schemas.ts` — `options.browserChannel`, `options.rollbackOnTscErrors`
- `src/http/routes.ts` — forwards both new fields into ScaffoldOptions

### Changed — nothing without opt-in

A v4.5.5 → v4.6.0 upgrade with no CLI flags behaves identically:
bundled Chromium still launches, the spec-reference check still
refuses destructive writes (same opt-out via `--force-pom-overwrite`
as Bug B), and the rollback is dormant until the flag is set.

### Not yet done

- **P2** (parse constructor-assigned locators in `repoScanner`) still
  queued for v5.0. v4.5.5's P0-1 + P0-3 + v4.6.0's P0-4 together
  remove the damage; P2 removes the cause.

### Credit

attestqa handoff `bdd2pw-handoff-pom-wipe-2026-10-16.md` naming
P0-4 and P1-1 verbatim; v4.5.0 Request C ask.

## [4.5.5] — 2026-10-18

### Theme: close the three remaining attestqa P0 defects in the v4.5.1→v4.5.4 chain + fix the `$`-mangling in emitted locators

attestqa's 2026-10-16 handoff (`juice-shop/BDD_REVIEW.md` 18:32 UTC
run) and 2026-10-18 Toolshop run `20261018T125846Z` named four
real bugs. v4.5.4 landed one (REUSE+AUGMENT guard parity). v4.5.5
lands the structural fixes for the other three.

### Fixed — P0-1: never emit the Page Object on REUSE

`REUSE` by its own definition means "the existing POM is good
as-is; no new fields to append" — the emit path has nothing to do.
Before v4.5.5, however, the REUSE branch still ran `emitPageObject`
and wrote the file, which turned the v4.5.1 unparseable-field
filter into a destructive rewrite: a POM whose 53 locators were
all constructor-assigned (the shape bdd2pw itself emits) parsed as
"all unparseable", the filter stripped them all, and REUSE wrote
an empty class over the original. `src/index.ts` now short-circuits
the POM emit when `decision.decision === "REUSE"`, pushes a
`${pageClassName} reused as-is; not rewritten` info item, and lets
the spec emit downstream proceed against the untouched POM.

### Fixed — P0-3: unparseable fields no longer count as "present" in `resolvePom`

Fields the scanner can't parse are placeholder entries carrying
`confidence: "unparseable"`, not real locators the resolver can
route steps to. v4.5.1 kept them in `found.fields` so AUGMENT
wouldn't try to re-create them, but it also let them satisfy the
"referenced field is present" check — which pushed the LoginPage
case above into REUSE instead of AUGMENT, dodging the AUGMENT-only
overwrite guard. `src/transformers/pomResolver.ts` now excludes
`confidence === "unparseable"` entries when building
`presentFieldNames`, so unparseable-but-referenced fields correctly
surface as missing. Combined with the REUSE no-op above, the full
Juice Shop regression fixture (all 53 fields unparseable, feature
references all of them) now returns AUGMENT and is caught by the
existing guard — the file on disk is byte-identical afterwards.

### Fixed — Addendum: `$`-digit sequences inside emitted string literals got mangled

Toolshop run surfaced `page.getByText("$14.15")` emitted as
`page.getByText("$14._15")`, matching nothing. Root cause:
`sanitizeLocatorReferences()` in `src/emitters/facade.ts` scans the
whole emitted file for `.<digit>…` member-access patterns to prefix
with `_` (a v2.2.5 safety net for cached LLM bindings whose field
names start with a digit). The regex didn't skip string literals,
so `"$14.15"` → `"$14._15"` as a drive-by rewrite. Fix: added a
small source-code walker that identifies ranges inside single-quote,
double-quote, backtick, and `//` / `/* */` comment contexts, and
only applies the sanitize rewrite outside those ranges (template-
literal `${…}` interpolations still get sanitized because they're
real code). Covered by a seven-case node smoke that includes
`"$14.15"`, `"Total: $1,234.50"`, backticked templates, legitimate
`foo.0Of0` member access, and comments.

### Not covered

- **P0-4 (spec-reference safety net — refuse any write that drops a
  property a spec still uses).** Needs design; filed for v4.6.0 so
  the guard runs after a dry-emit and compares property sets rather
  than textually scanning every `.spec.ts`.
- **P1-1 (automatic rollback on tsc regression with `.bak` files).**
  Needs design; filed for v4.6.0 together with P0-4.
- **P2 (parse constructor-assigned locators in `repoScanner`).**
  Still queued for v5.0 as planned. P0-1 and P0-3 together remove
  the damage path; P2 removes the cause.

### Credit

attestqa handoff `bdd2pw-handoff-pom-wipe-2026-10-16.md` naming
P0-1, P0-3, P1-2, and the 2026-10-18 addendum verbatim.

## [4.5.4] — 2026-10-16

### Theme: v4.5.1 Bug B fix was incomplete — close the REUSE path and fix the misleading flag name

attestqa reported a 2026-10-16 run where bdd2pw still destroyed a
53-field hand-maintained Page Object despite the v4.5.1 guard. Three
real defects:

1. **Guard only fired on AUGMENT.** The common case for POMs bdd2pw
   itself emitted is "every field unparseable" (all locators sit in
   the constructor body, which the scanner can't parse). With no
   missing fields, the resolver returned `REUSE` — my AUGMENT-only
   guard didn't trigger, pw-emit regenerated from the IR after the
   unparseable filter stripped every field, and the file was
   overwritten with an empty class.
2. **Suggestion message named a non-existent flag.** It read
   "pass `--no-pom-overwrite`"; the only real flag is
   `--force-pom-overwrite` (and its polarity is inverted — SKIP is
   now the default).
3. **Spec tsc gate let the broken file through.** Downstream of (1),
   the spec file referenced 7 `loginPage.loginButton` call sites that
   no longer existed on the emptied POM. Validation surfaced the
   errors but the file had already landed. (1) is the only root
   cause; fixing it removes the cascade.

### Fixed

- **`src/index.ts`** — `shouldSkipPomEmit` guard now triggers on
  BOTH `decision === "AUGMENT"` and `decision === "REUSE"` when the
  existing POM has unparseable fields. REUSE in the all-unparseable
  state is semantically identical to AUGMENT with
  `missingFields=[]` — same destructive outcome if we re-emit.
- **`src/index.ts`** — the review warning's `suggestion` field now
  references `--force-pom-overwrite` with the correct polarity ("the
  default is to skip; pass this to opt into destruction") instead of
  the non-existent `--no-pom-overwrite`.

### Not a behaviour change for callers who were fine on v4.5.1

If v4.5.1 was already protecting your POM (because the resolver was
picking AUGMENT), v4.5.4 keeps protecting it the same way. The fix
only catches the extra case where the resolver was picking REUSE
because the unparseable placeholders made all missing fields
"present".

### Credit

attestqa 2026-10-16 report naming the three defects above
verbatim; see `docs/handoff/bdd2pw-pw-emit.md` for the integration
contract.

## [4.5.3] — 2026-10-12

### Theme: repo hygiene — unblock CI, kill status-bar noise, drop long-lived publish token

Clears four of the hygiene issues the v4.5+ roadmap tracked (#4–#7).
No code changes to the library; purely CI, gitignore, and release
machinery.

### Changed

- **npm publish is now OIDC Trusted Publishing.** `release.yml` no
  longer references the `NPM_TOKEN` secret. The workflow uses the
  `id-token: write` permission already granted and `npm publish
  --provenance` validates against npm's registered trusted publisher
  for this package. Maintainer-side setup: npmjs.com →
  `@vijaypjavvadi/bdd2pw` → Settings → Trusted publishers → add
  org `javvadivijayprasad`, repo `bdd2pw`, workflow `release.yml`,
  environment blank. After that, tag pushes publish automatically;
  the four manual publishes v4.4.0 → v4.5.2 did from the maintainer's
  laptop can go back through CI. (closes v4.6-roadmap Issue #4)
- **`.gitignore`** now also excludes `.pwheal/heal-events.jsonl`
  (self-healing runtime telemetry), `artefacts/quarantine-stats.json`,
  and `artefacts/coverage.json`. `git status` after a bench + healing
  run is finally clean. (closes v4.6-roadmap Issue #6)

### Already shipped (now closed via this entry)

- **`.gitattributes`** was added in v4.4.0 along with the attestqa
  `--spec-name` flag. Confirmed present with the full LF/CRLF/binary
  matrix the issue called for. (closes v4.6-roadmap Issue #5)
- **Dependabot PR #15** (`actions/setup-node`): the two blockers the
  roadmap called out (ESLint src/ errors; missing NPM_TOKEN) are both
  now resolved — the former by v4.3.1/v4.3.2 lint cleanup, the latter
  by this release's Trusted Publishing switch. Rebase the PR and it
  should go green. (closes v4.6-roadmap Issue #7)

## [4.5.2] — 2026-10-12

### Theme: v4.5.1 follow-up — HTTP worker now honours the new discovery flags

v4.5.1 added `allowEmptyDiscovery` and `forcePomOverwrite` to
`ScaffoldOptions` and to the CLI, but the HTTP worker
(`src/http/routes.ts`) wasn't updated at the same time, so the two
fields were silently dropped from `POST /scaffold` request bodies
and callers couldn't opt in to the pre-v4.5.1 soft-warn behaviour
over HTTP. The in-process e2e that scaffolds against the live
practice site (no Playwright chromium installed on CI) therefore
started hard-failing on discovery under v4.5.1 and tripped CI.

### Fixed

- **`src/http/schemas.ts`** — the zod `ScaffoldRequestSchema` now
  declares `allowEmptyDiscovery`, `forcePomOverwrite`, `snapshotFile`,
  and `noDiscovery` on `options`. Zod strips unknown keys by default,
  so even once routes forwarded them, the fields were being dropped
  at the HTTP boundary before the handler ever saw them.
- **`src/http/routes.ts`** now forwards `body.options.allowEmptyDiscovery`
  and `body.options.forcePomOverwrite` into the `ScaffoldOptions`
  it hands to `scaffold()`. The HTTP contract is otherwise unchanged.
- **`tests/e2e/httpWorker.test.ts`** now sets `allowEmptyDiscovery: true`
  in the fixture request body — the test was built around the
  soft-warn cascade and already tolerates it in its "zero warnings"
  check; this makes that opt-in explicit now that it has to be.

### No API or CLI changes

Everything else from v4.5.1 is unchanged. If you're consuming
bdd2pw purely via the CLI, upgrading from v4.5.1 → v4.5.2 is a
no-op.

## [4.5.1] — 2026-10-11

### Theme: attestqa Bug A + Bug B — stop writing `page.locator("")` and stop destroying hand-maintained POMs

Two silent-corruption bugs attestqa found on its 2026-10-11T22:25Z
Juice Shop run (41 of 53 fields emitted as `page.locator("")`,
12 real locators overwritten with empties). Both fixed; one new
opt-out flag added.

### Fixed — Bug A: never emit `page.locator("")`

`pickLocator` previously had a last-resort fallback that returned a
tag-only locator even when `element.tag` was an empty or whitespace-
only string, which produced `page.locator("")`. Playwright can't parse
that selector (`Unexpected token "" while parsing css selector ""`) and
every test that touched the field failed at the first action.

- `pickLocator()` now returns `undefined` when it cannot synthesise a
  stable locator (no role / label / placeholder / testId / text /
  cssSelector / xpath, AND an empty or missing tag).
- `dedupeLocators()` accepts the mixed array and filters undefineds.
- The scaffold emits a new review warning on `BDD_REVIEW.md` naming
  the count of unresolved fields, plus a one-line notice on stdout:
  `[bdd2pw] N of M fields unresolved — review BDD_REVIEW.md`.
- Follow-up guidance (add a data-testid / role / aria-label to the
  affected element and re-scaffold) is in the warning's suggestion.

### Fixed — Bug B: never destroy hand-maintained POMs on re-scaffold

Two independent causes contributed to the 12-locator loss on
`pages/login.page.ts` in attestqa's run:

1. **The scaffold used to swallow discovery errors.** If
   `scanPage()` threw (bundled Chromium missing, URL unreachable,
   browser launch rejected), the catch pushed a warning and
   continued with an empty element list. The POM was then rewritten
   from the empty list, blanking it.
2. **The repo scanner used to synthesise `args: '""'`** for any
   existing field whose initialiser didn't match the regex
   `page.<api>(...)` — e.g. custom factory wrappers, multi-line
   declarations, `withSelfHealing(...)` wrappers. On AUGMENT, those
   fields were handed back to the emitter as empty-args locators,
   which pw-emit happily rendered as `page.locator("")`.

Both now defended:

- **Discovery failure throws by default.** `scaffold()` exits with
  code `4` (same code `analyze` uses on discovery failure). No POM
  is written. Pass `--allow-empty-discovery` / `allowEmptyDiscovery: true`
  to restore the pre-v4.5.1 soft-warn behaviour (for CI jobs that
  tolerate discovery outages and don't re-scaffold important POMs).
- **`parseLocatorField()` returns `undefined` on regex miss.** The
  repo scanner now tracks these field names in a new
  `RepoScanResult.unparseableFieldNames: Map<className, string[]>`
  and injects a `confidence: "unparseable"` placeholder into the IR
  so the resolver still sees them as "present" (AUGMENT doesn't
  re-create them). The emit path filters these placeholders before
  handing the IR to pw-emit — pw-emit never sees them, so it never
  rebuilds them as `page.locator("")`.
- **Review warning** names each affected field so the user can
  restore from git. v5.0 will teach pw-emit to preserve unknown
  field initialisers verbatim; v4.5.1 ships the stop-the-bleeding
  patch.

### Added — CLI flag

- `--allow-empty-discovery` — opt-in soft-warn behaviour on
  discovery failure. Default is now the hard-fail (exit 4).

### Added — API surface

- `ScaffoldOptions.allowEmptyDiscovery?: boolean` — programmatic
  equivalent.
- `RepoScanResult.unparseableFieldNames: Map<string, string[]>` —
  new field on the public scanner result. Keyed by class name;
  values are the field names whose initialisers couldn't be parsed.
- `LocatorChoice.confidence` gained a `"unparseable"` enum member.
  Treated by the emit pipeline as a filter signal.

### Breaking contracts? Partial — read this.

Two defaults changed. Both change behaviour that was silently
destroying POMs, so moving them behind opt-ins is the right call,
but you need to know what to expect.

**1. Discovery failure now hard-fails (exit 4).** Users who were
relying on the pre-v4.5.1 "warn-and-continue on discovery failure"
behaviour must pass `--allow-empty-discovery` explicitly. If that
flag is set, the pre-v4.5.1 output is reproduced verbatim.

**2. AUGMENT now defaults to SKIP the POM overwrite whenever the
scanner sees any un-parseable field initialiser in the existing POM.**
In practice this is wider than it reads: `parseLocatorField` only
recognises an initialiser whose text is exactly `page.<api>(...)` at
property-declaration time. Real bdd2pw-emitted POMs assign locators in
the constructor body, so `ts-morph` sees no init on the declaration
and every field reports as un-parseable. **Net effect: on any
existing bdd2pw-generated POM, AUGMENT will keep the file on disk
untouched and only emit the spec (which is written against the POM's
existing public interface).** To restore the previous
overwrite-on-every-AUGMENT behaviour, pass `--force-pom-overwrite` /
`forcePomOverwrite: true`. The underlying "scanner reads constructor
assignments" fix is scheduled for pw-emit v1.5.0 / bdd2pw v5.0.0;
until then this is the safe default.

Scaffolds that used to succeed will continue to succeed on their
spec output. Scaffolds that used to produce `page.locator("")`
fields on fresh POMs now produce a Page Object WITHOUT those fields
(and a review warning naming them) rather than emit broken
Playwright code.

### Not covered by this patch

Preserving existing unknown field initialisers verbatim (so a
hand-wrapped `withSelfHealing(page.getByRole(...))` round-trips
through re-scaffold without being dropped) requires pw-emit to
accept the existing file text as a starting point. That's queued
for pw-emit v1.5.0 and bdd2pw v5.0.0.

### Credit

Both bugs identified by attestqa run `20261011T222522Z` against
OWASP Juice Shop on `http://localhost:3100`. See
`docs/handoff/bdd2pw-pw-emit.md` for the full attestqa integration
contract.

## [4.5.0] — 2026-10-11

### Theme: fixtures emission routed through pw-emit — one place to look

v4.3.0 introduced `tests/fixtures.ts` emission for the `--self-healing`
flow. The renderer lived inline in `src/repo/projectScaffolder.ts` as
`renderPwSelfHealFixtures()`. That worked, but it meant every file
bdd2pw writes EXCEPT the fixtures came from `@vijaypjavvadi/pw-emit` —
and the fixtures emission duplicated code with sibling scaffolders.

pw-emit v1.4.0 lifts that renderer into the shared library as the new
`emitFixtures()` export. v4.5.0 wires bdd2pw's `--self-healing` path
to it. Every file bdd2pw writes now comes from pw-emit except the
legacy `lib/heal.ts` (already slated for v5.0 removal).

Attestqa integration (reply dated 2026-10-11, ask #4) — closed.

### Changed

- **Peer dependency**: `@vijaypjavvadi/pw-emit` `^1.3.0` → `^1.4.0`.
- **`src/repo/projectScaffolder.ts`**: `renderPwSelfHealFixtures()`
  removed; `emitPwSelfHealScaffold()` now calls
  `emitFixtures({ selfHealing: mode })` from pw-emit.
- **Emitted `tests/fixtures.ts` contents**: byte-identical to v4.3.0
  through v4.4.1 output when `--self-healing` is set. Confirmed by
  the pre-existing `scripts/smoke-v430-selfheal.mjs` (8/8 pass).

### Backwards compat

Users of `bdd2pw scaffold --self-healing` see **zero visible change**
in the emitted project. The fixture file still has the same imports,
the same `withSelfHealing(base, { mode })` wrapper, the same
`export { expect } from "@playwright/test";` re-export, and the same
`.pwheal/.gitkeep` placeholder.

### Why the minor bump

pw-emit `^1.4.0` is a hard peer-dep bump — users who run
`npm i @vijaypjavvadi/bdd2pw@4.5.0` will see their lockfile pull
pw-emit `1.4.0` or newer. That's a visible dep tree change, so it's
a minor bump (per our policy from v4.0+).

### Not shipped in v4.5.0 — moved to later

Slice 3 (mobile dialect pack — touch, swipe, scroll-into-view,
responsive viewport assertions) was originally bundled with the
pw-emit refactor in the attestqa reply. Shipping v4.5.0 as the
pw-emit refactor alone lets attestqa take the dep today instead of
waiting on the mobile pack. Mobile dialect ships as v4.6.0 or
later; its roadmap entry is now independent of attestqa.

## [4.4.1] — 2026-10-11

### Theme: in-spec provenance comments + SemVer-covered contract

v4.4.0 recorded per-step provenance in the `*.spec.meta.json` sidecar.
v4.4.1 lifts that provenance into the emitted spec itself, so a reader
can tell at a glance (or a `grep`) which lane bound each step without
cross-referencing the sidecar.

### Added — `// @bdd2pw` provenance comments

Every emitted step gets exactly one provenance comment as the first
line inside its `test.step` body:

```typescript
await test.step("When I enter my ssn", async () => {
  // @bdd2pw lane=rule rule=domain-03 pack=banking
  await loginPage.ssnField.fill("123-45-6789");
});

await test.step("When I confirm with my recovery phrase", async () => {
  // @bdd2pw lane=llm provider=anthropic model=claude-sonnet-4-6 cached=false governance=sanitised
  await loginPage.recoveryField.fill("...");
});

await test.step("Then I should see a success animation", async () => {
  // @bdd2pw lane=todo
  // TODO: no rule matched: "Then I should see a success animation"
});
```

### Added — SemVer-covered grammar

The grammar is documented as a public contract in the new
`docs/PROVENANCE_CONTRACT.md`:

- One line per step. `// @bdd2pw` always starts the comment.
- Field order is fixed: `lane=` first, then (rule/pack) for the rule
  lane, or (provider/model/cached/governance) for the llm lane.
- Field keys never change spelling.
- New fields may be appended at the end of their lane's block in a
  minor release but never prepended or inserted.
- Removing a field is a major-version change.
- `cached` is lowercase `true`/`false`; `governance` is `sanitised`
  (British spelling, matching the sidecar from v4.4.0).

### Added — CLI + API

- `--no-provenance-comments` CLI flag suppresses the comments for
  byte-stable comparison against pre-v4.4.1 output. Default: comments
  are on.
- `ScaffoldOptions.provenanceComments?: boolean` programmatic
  equivalent. Default: `true`.

### Added — tests

- 11-case vitest suite in `tests/unit/v441ProvenanceComments.test.ts`
  pinning the grammar: rule / llm / todo lanes, field ordering,
  opt-out, one-comment-per-step on multi-step scenarios, legacy
  binding fallback.
- 8-case Node.js smoke runner in `scripts/smoke-v441-provenance.mjs`.
- The new `docs/PROVENANCE_CONTRACT.md` describes the identical
  schema for the sidecar's `rule` + `llm` blocks so parsers have one
  reference for both forms.

### No breaking changes

Additive-only. Scenarios scaffolded without `--llm` still emit
`// @bdd2pw lane=rule rule=...` for each rule-bound step; no sidecar
or spec-wide behaviour changes.

Users targeting byte-stable pre-v4.4.1 output (bench harness diffs,
golden file tests) pass `--no-provenance-comments` or
`provenanceComments: false` to opt out.

### Contract note for upstream consumers

Per the attestqa integration reply dated 2026-10-11, the contents of
`docs/PROVENANCE_CONTRACT.md` are the authoritative schema for both
the in-spec comment and the `*.spec.meta.json` sidecar. Changes to
either are reflected in that document and announced in CHANGELOG.

## [4.4.0] — 2026-09-26

### Theme: legible provenance — which lane, which rule, which pack

v4.3 made the LLM fallback safe (governance sidecar, cache, three
providers, in-process healing). v4.4 makes it **legible**. A reader
of a generated suite should be able to tell — per scenario, per
step — where each line came from: a deterministic rule (with which
rule id and which pack), the LLM fallback (with which provider and
which model), or a person's hand-edit.

Two new CLIs land here:

- `bdd2pw quarantine-stats <repo>` splits the suite into a trusted
  lane (only rule-bound scenarios) and a review lane (`@llm-generated`
  scenarios) and reports both. Slice 1.
- `bdd2pw coverage <repo>` turns the same provenance data into
  decisions — which rules earned their place in the table, which
  packs pulled their weight, which locators keep needing to heal.
  Slice 2.

Both write JSON sidecars (`artefacts/quarantine-stats.json`,
`artefacts/coverage.json`) with a shared shape on the fields they
have in common, so a dashboard can consume either without switching
schemas. Both are reports, not gates — they exit non-zero only on a
real I/O error against the repo root.

### Added — `--spec-name <stem>` for consumer-controlled spec filenames

Upstream consumers (attestqa, custom orchestrators) that keep one
feature file per epic and expect `tests/<feature-stem>.spec.ts`
regardless of which POM the feature targets can now override the
emitted spec filename.

```bash
bdd2pw scaffold features/epic-scrum-5-customer-account-access.feature \
  --url https://... \
  --page LoginPage \
  --repo ./out \
  --spec-name epic-scrum-5-customer-account-access
# → tests/epic-scrum-5-customer-account-access.spec.ts
```

Programmatic API: `ScaffoldOptions.specName?: string`. When set, the
spec file is written to `tests/<specName>.spec.ts` and the
`*.spec.meta.json` sidecar follows the same stem. The POM filename,
class name, and `../pages/<pomStem>` import path are unaffected.

Trailing `.spec.ts` / `.spec` suffixes are tolerated so callers can
pass either form. Empty / whitespace-only values fall back to the
historical POM-derived default. Default behavior (`specName` unset
or omitted) is byte-identical to v4.3 — zero risk to existing users.

### Added — Slice 1: LLM quarantine lane

- **`@llm-generated` scenario tag.** Any scenario whose emission
  used the LLM for at least one step is emitted with the tag next to
  its existing tags. That's all the wiring needed to filter runs
  with Playwright's own `--grep-invert @llm-generated` (trusted lane)
  or `--grep @llm-generated` (review lane).
- **Per-step provenance in `*.spec.meta.json`.** Rule-bound steps
  carry `"rule": { "ruleId", "pack"? }`. LLM-bound steps carry
  `"rule": null` plus `"llm": { provider, model, cached, governance,
  at }`. Nothing about a scenario's binding is guessed from text
  anymore; it's recorded at the source.
- **`bdd2pw quarantine-stats <repo>` CLI.** Reports per feature and
  per repo: scenarios (total / `@llm-generated` / deterministic),
  steps (by rule / by LLM), LLM cache-hit share, and promotions
  (candidate step-texts recorded in `candidate-rules.jsonl` that
  are no longer LLM-bound because a rule now covers them). `--json`
  for CI, human table by default.

### Added — Slice 2: Rule + pack coverage

- **`bdd2pw coverage <repo>` CLI.** Reads sidecars +
  `candidate-rules.jsonl` + `heal-events.jsonl` (both v4.2
  `artefacts/` and v4.3 `.pwheal/` locations). Reports:
  - **rule hit rate** — per rule, how many steps it bound, plus up
    to 3 sample step texts.
  - **dead rules** — every registry rule that did NOT fire in this
    repo. Repo-scoped observation, not a global verdict.
  - **per-pack hit rate** — which domain packs pulled their weight;
    packs whose rules all died appear under `packs.dead`.
  - **promotion trail** — same shape as `quarantine-stats.promotions`.
  - **heal pressure** — top locators from the heal-events log; a
    rule that binds and then always needs healing is worse than no
    rule.
- **`--suggest-retire`** prints a copyable stanza listing dead
  packs and dead rules. Never edits `stepMatcher.ts` or any config.
- **`--domains <list>`** matches the scaffold's flag so the
  ruleId ↔ pack mapping the coverage report uses agrees with what
  the sidecar would have written.
- **Cross-report agreement** — `coverage.totals` and
  `coverage.promotions` are byte-identical to the same-named blocks
  in `quarantine-stats.json` on the same repo. Locked by a property
  test.

### Added — provenance surface (foundation for both slices)

- **`StepBinding.provenance?: { source: "rule" \| "llm", ... }`.**
  New optional field on the internal binding shape. Rule provenance
  carries `ruleId` (matches `ruleIdFor()` — e.g. `"rule-14"`,
  `"domain-03"`) and `pack` when the rule is domain-scoped. LLM
  provenance carries provider / model / cached / governance / at.
- **`matchStep()` decorates every rule-produced binding** with its
  ruleId + pack on the way out. No rule build() callback had to
  change.
- **`llmStepMatcher.matchStepWithLLM` and `matchScenarioWithLLM`
  decorate every LLM binding** (both per-step and batch paths)
  with the same shape. The candidate-rules writer's hard-coded
  `provider: "anthropic"` is fixed — it now reflects the actual
  client used.
- **`LLMClient.providerName()` + `governanceSkipped()`** accessors
  on the client interface, implemented for all three providers
  (Anthropic, OpenAI, Gemini). Optional for backwards compat.
- **`listAllRuleIds()`** — new public export from
  `transformers/stepMatcher.ts`. Returns the ordered registry list
  (core + active domain packs) so the coverage CLI can compute the
  dead-rule set.

### Added — tests

- 7-case vitest suite in `tests/unit/v440QuarantineLane.test.ts`
  covering all five Slice 1 acceptance criteria plus a malformed-
  sidecar bonus.
- 5-case vitest suite in `tests/unit/v440Coverage.test.ts` covering
  all four Slice 2 acceptance criteria plus a heal-pressure sort case.
- 6-case Node.js smoke runner in `scripts/smoke-v440-quarantine.mjs`.
- 5-case Node.js smoke runner in `scripts/smoke-v440-coverage.mjs`.

### No breaking changes

Additive-only. Users NOT using `--llm` see identical scaffold output
to v4.3 (no provenance block, no `@llm-generated` tag, no `llm`
entries in the sidecar). Users NOT calling `quarantine-stats` or
`coverage` see no change. Existing consumers of the meta-sidecar
tolerate the new optional `rule` and `llm` fields; the shape is
strictly a superset of v4.3.

Slice 3 (mobile dialect domain pack) moves to v4.5.0.

## [4.3.2] — 2026-09-18

### Fixed

Three ESLint errors in `src/` that survived v4.3.1's fixture-only
lint cleanup and blocked CI publish:

- `src/llm/anthropicClient.ts` — remove needless `\[` `\]` escapes
  inside the CSS-selector-detection character class (`no-useless-escape`).
- `src/llm/telemetry.ts` — wrap the `provider_call_start` case
  body in braces so the `const pricing` declaration has its own
  scope (`no-case-declarations`).
- `src/transformers/stepNormalizer.ts` — drop needless `\.` escape
  inside a character class (`no-useless-escape`).

No behavioural changes at runtime. `npm i @vijaypjavvadi/bdd2pw@4.3.2`
is byte-identical to `@4.3.1` for the emitted code paths — only the
release workflow now completes.

## [4.3.1] — 2026-09-18

### Fixed

Lint gate for the release workflow. v4.3.0 was tagged but the CI
release workflow failed on pre-existing ESLint errors that had
accumulated in fixture files. v4.3.1 clears them so `npm publish`
can complete:

- Add `tests/expected-output/`, `test-v4/`, `test-v430/`,
  `bench/.work/`, and `scripts/` to `.eslintrc.json`
  `ignorePatterns`. These are generated fixtures or scratch dirs
  that shouldn't participate in the source lint.
- Refactor the UTF-8 BOM literal in
  `tests/unit/v400Data.test.ts` to use the `﻿` escape sequence
  instead of an inline BOM character, so `no-irregular-whitespace`
  no longer trips. Behaviour identical at runtime.

No source or emitted behaviour changes. `npm i @vijaypjavvadi/bdd2pw@4.3.1`
is byte-identical to `@4.3.0` at runtime — only the release workflow
now completes.

## [4.3.0] — 2026-09-18

### Theme: in-process self-healing via `@vijaypjavvadi/pw-self-heal`

`--self-healing` used to emit a 450-line `lib/heal.ts` shim, patch
`tsconfig.json` with a path alias, and require an external HTTP
service at `SELF_HEALING_URL` to actually rank replacement locators.
That worked but the operational burden — a Python service, a
database, network hop on every heal — meant most users never turned
it on.

v4.3 replaces that entire stack with `@vijaypjavvadi/pw-self-heal`
— the trained-ONNX-ranker sibling package with a published Zenodo
DOI (10.5281/zenodo.19684439). It runs in-process, needs no server,
no API key, no Python, and the DOM never leaves the machine.

Emitted repos with `--self-healing` now get a **3-line**
`tests/fixtures.ts`:

```typescript
import { test as base } from "@playwright/test";
import { withSelfHealing } from "@vijaypjavvadi/pw-self-heal";
export const test = withSelfHealing(base, { mode: "hybrid" });
export { expect } from "@playwright/test";
```

Every emitted spec's top-of-file import auto-rewrites from
`@playwright/test` to `./fixtures`. POM classes are unchanged —
they receive the healing-wrapped `page` transparently, so
`await loginPage.usernameInput.fill("x")` heals on locator drift
without a single `healOrThrow(...)` wrapper.

### Added — pw-self-heal scaffold emission (default when `--self-healing`)

- **`tests/fixtures.ts`** — wraps `@playwright/test`'s base `test`
  with `withSelfHealing({ mode })`. Re-exports `test` and `expect`.
  Overwritten idempotently on every re-scaffold so mode changes
  propagate; hand-editing this file is supported (rename it or move
  it out of `tests/` to prevent overwrite).
- **`.pwheal/.gitkeep`** — placeholder so the telemetry directory
  exists on fresh clones. pw-self-heal appends
  `.pwheal/heal-events.jsonl` at runtime; the JSONL itself is
  gitignored.
- **Emitted `package.json` devDependencies** get
  `@vijaypjavvadi/pw-self-heal ^1.1.2` unconditionally, and
  `onnxruntime-node ^1.18.0` only when the ranker mode is `ml` or
  `hybrid` (the `heuristic` mode has zero native deps).
- **Spec import rewrite** — the top-of-file
  `import { test, expect } from "@playwright/test"` in every
  emitted spec is redirected to `"./fixtures"` when
  `--self-healing` is on without `--legacy-healing`. Exact single-
  line regex — inline type-only imports elsewhere in the spec are
  left untouched.
- **POM emission** — `--self-healing` no longer passes
  `selfHealingShim: true` to `pw-emit`, so POM fields are plain
  `page.getByLabel(...)` calls without the `healOrThrow(page, {...})`
  wrapping. The healing happens invisibly through the wrapped
  fixture instead.

### Added — CLI flags

- **`--self-healing-mode <heuristic|ml|hybrid>`** — pass through to
  `withSelfHealing({ mode })`. Default `hybrid`. Matches pw-self-heal's
  production default (0.4·heuristic + 0.6·ml, 68.63% HSR on their
  bench).
- **`--legacy-healing`** — DEPRECATED. Keeps emitting the v4.2
  `lib/heal.ts` + external service shim for one release. Prints a
  `warn`-severity entry in `BDD_REVIEW.md` so users see the
  deprecation path. Removed in v5.0.

### Added — API surface

Two new optional fields on the public types:

```typescript
interface ScaffoldOptions {
  // ... existing fields
  selfHealingMode?: "heuristic" | "ml" | "hybrid"; // v4.3.0
  legacyHealing?: boolean;                          // v4.3.0
}
```

### Added — tests

- 10-case vitest suite in `tests/unit/v430PwSelfHeal.test.ts`
  covering: default mode, mode override, re-emit idempotency,
  `.pwheal` gitkeep, package.json devDependency patching (hybrid
  vs. heuristic), legacy-healing deprecation warning, and
  self-healing-off no-op.
- 8-case Node.js smoke runner in `scripts/smoke-v430-selfheal.mjs`
  that bypasses vitest.

### Deprecated

- **`--legacy-healing`** (v4.3.0 → removed in v5.0.0). One-release
  window for existing users to migrate off the external
  `SELF_HEALING_URL` service. The `bdd2pw heal-stats` CLI continues
  to work — it now reads `.pwheal/heal-events.jsonl` by default
  and falls back to the v4.2 `artefacts/heal-events.jsonl` path.

### No breaking changes

Users NOT passing `--self-healing` see identical output to v4.2.
Users on `--self-healing --legacy-healing` see the same
lib/heal.ts + tsconfig-alias emission as v4.2. Users adopting the
new `--self-healing` default get a smaller emitted repo (no
`lib/heal.ts`, no tsconfig `paths`, no external service required)
plus a strictly better runtime healer.

### Migration

`npm i @vijaypjavvadi/bdd2pw@4.3.0` — no code changes required.
Re-scaffold repos that use `--self-healing` and the new fixture
wiring lands automatically. If you were relying on the v4.2
`SELF_HEALING_URL` service, either:

1. Drop it and adopt the new default (recommended — trained ONNX
   ranker with a published DOI, no service to run).
2. Pass `--legacy-healing` for one release while you plan the
   migration. Deprecation warning appears in `BDD_REVIEW.md`.

## [4.2.0] — 2026-09-02

### Theme: Silent problems, made loud — DOM drift detection

Silent UI changes are the second-worst failure mode in Playwright
suites (the worst being flaky locators — which bdd2pw's healing loop
already addresses). A vendor updates their design system, a component
library rolls out a new variant, a form input's role attribute
changes — and a week later three tests start failing with `element
not found` and no obvious cause. The team spends an hour bisecting
the DOM instead of an hour fixing the UI.

v4.2 embeds a **stable sha256 of the page's accessibility tree** in
every emitted POM's header comment. On re-scaffold, bdd2pw compares
the new snapshot against the hash stored in the existing POM. If
they differ, a `DOM DRIFT` warning lands in `BDD_REVIEW.md` with
both hashes and a suggested triage path. A new `--fail-on-drift`
CLI flag turns the warning into a non-zero exit code so CI can
gate merges on silent UI regressions.

Credit for the idea: a LinkedIn commenter on the v4.1 release post
suggested "version the emitted POM against a DOM snapshot hash so a
silent UI change shows up as a diff rather than a mystery failure
next run." That's exactly what v4.2 does.

### Added — DOM-hash utilities (`src/discovery/domHash.ts`)

- `computeDomHash(snapshot)` — deterministic sha256 of the
  accessibility tree via canonical JSON stringify (sorted keys at
  every object level). Identical trees always produce identical
  hashes regardless of MCP's property ordering. Only the tree
  contributes to the hash — url, title, and raw DOM string are
  ignored so unrelated changes don't false-positive.
- `buildDomHashHeader(hash, url, at?)` — the JSDoc-formatted
  `@bdd2pw` comment block prepended to every emitted POM.
- `extractDomHashFromPom(contents)` — reverse operation for drift
  detection on re-scaffold.
- `prependDomHashHeader(contents, header)` — idempotent header
  injection; replaces any prior `@bdd2pw` block instead of
  stacking duplicates.

### Added — POM header emission

Every emitted POM now carries a comment block above the imports:

```typescript
/**
 * @bdd2pw generated 2026-09-02T14:32:00.000Z
 * @bdd2pw dom-hash a3f8c2e4d5f6a7b8c9d0e1f2a3b4c5d6e7f8a9b0c1d2e3f4a5b6c7d8e9f0a1b2
 * @bdd2pw url https://saucedemo.com/
 *
 * The dom-hash line is used by bdd2pw to detect DOM drift on
 * re-scaffold. Do not edit it by hand — regenerate with `bdd2pw
 * scaffold` or `bdd2pw update-pom` to refresh.
 */
import { Page } from "@playwright/test";
export class LoginPage { ... }
```

Emission is unconditional — deterministic-only runs, LLM-fallback
runs, and `--dry-run` all produce the header when a snapshot exists.
`--no-discovery` runs (no snapshot) skip the header, and re-scaffold
against a v4.1-or-earlier POM emits an info-level `BDD_REVIEW.md`
note that says the baseline hash was just planted.

### Added — drift detection on re-scaffold

When `scaffold()` runs in `augment` mode (existing POM present) and
the new snapshot's hash differs from the one embedded in the POM:

- A `warn`-severity `ReviewItem` is added to `BDD_REVIEW.md` with
  both truncated hashes and a suggested review path.
- `ScaffoldResult.driftDetected` is set to `true` for programmatic
  callers.

### Added — `--fail-on-drift` CLI flag

`bdd2pw scaffold ... --fail-on-drift` exits with code `2` when
drift is detected, AFTER the scaffold completes writing (so
`BDD_REVIEW.md` and the refreshed POM are still on disk for the
developer to inspect). Exit code `2` is distinct from `1` (used for
other scaffold errors) so CI can special-case drift vs. real failures.

### Added — API surface

Two new optional fields on the public types:

```typescript
interface ScaffoldOptions {
  // ... existing fields
  failOnDrift?: boolean;   // v4.2.0
}

interface ScaffoldResult {
  // ... existing fields
  driftDetected?: boolean; // v4.2.0
}
```

### Added — tests

- 15-case vitest suite in `tests/unit/v420DomHash.test.ts` covering
  hash determinism, canonical key ordering, round-trip
  extract/build, and idempotent header injection.
- 11-case Node.js smoke runner in `scripts/smoke-v420-domhash.mjs`
  that bypasses vitest.

### No breaking changes

Additive-only. Programmatic callers that don't set `failOnDrift`
see no behavioural change (drift is still detected and reported in
`BDD_REVIEW.md`, but the process exit code is unchanged). Emitted
POMs gain a comment block above the imports; all downstream
consumers (Playwright itself, `merge` mode, `updatePom`) tolerate
the comment. `updatePom`'s append-only guarantee is preserved.

### Migration

`npm i @vijaypjavvadi/bdd2pw@4.2.0` — no code changes required. The
first re-scaffold of an existing repo plants the baseline hash and
emits an info-level `BDD_REVIEW.md` line. From the second re-scaffold
onward, DOM drift will be detected and warned about.

## [4.1.0] — 2026-08-21

### Theme: LLM-binding rewriter — 3/8 → 8/8 bench apps compile cleanly

v4.0 (paper release) landed 3/8 bench apps that emitted a fully
compiling Playwright TypeScript spec via the LLM fallback. The other
5 hit specific LLM emission patterns that the v4.0.1 hallucination
gates correctly rejected — meaning the steps landed as `// TODO`
comments and the spec failed to compile.

v4.1 introduces a **binding-rewriter suite** that mechanically
transforms six well-known LLM emission patterns into valid
Playwright-idiomatic code, then runs the resulting binding through
the existing v4.0.1 gates. If any rewrite would produce compile-fail
code, the binding is dropped and the step lands as `// TODO` (the
fail-closed guarantee is unchanged). The result: **every one of the
8 benchmark apps now emits a spec that passes `tsc --noEmit`.**

### Added — six LLM-emission rewrite patterns

1. **Pattern A** — `{method:"fill", args:["pomVar.field", "\"x\""]}` →
   `{method:"field.fill", args:["\"x\""]}`. Catches OpenAI
   gpt-4o-mini's "invented helper on the POM" shape.

2. **Pattern B** — `{method:"fill", args:["field", "value"]}` →
   `{method:"field.fill", args:["\"value\""]}`. Bare-field variant
   with auto-quoting of unquoted string values (email addresses,
   punctuation-bearing text, human-readable strings, bare
   identifiers). Reserved literals (`true`, `false`, `null`,
   `undefined`, numbers) and property-access chains
   (`data.foo`, `env.USER`) are left untouched. Fixes the SauceDemo
   `fill(locked_out_user)` regression where the LLM dropped the
   string quotes.

3. **Pattern C** — `{method:"fill", args:["input[name='email']", "x"]}` →
   `customBody: await pomVar.page.locator("input[name='email']").fill("x")`.
   Promotes a raw CSS selector arg to a `page.locator()` chain in
   customBody. Tightened to require actual CSS syntax characters
   (`[`, `#`, `>`, `~`, `+`, `*`, `.identifier`, `:pseudo-class`) —
   plain-text button labels like `"Sign in"` are no longer
   misclassified as selectors.

4. **Pattern D** — inside `customBody`, `page.<locatorMethod>(pomVar.<field>, ...)`
   → `pomVar.<field>.<locatorMethod>(...)`. Catches compound-step
   expansions that accidentally used `page.fill(locator, value)`
   (invalid Playwright API — `page.fill` requires a string
   selector, not a Locator instance).

5. **Pattern F — Page-matcher validation gate.** `expect(page).<matcher>`
   is only valid when `<matcher>` is one of `toHaveURL`,
   `toHaveTitle`, or `toHaveScreenshot`. Locator-only matchers
   (`toHaveText`, `toContainText`, `toBeVisible`, etc.) emitted
   against `page` are dropped and land as TODO instead of shipping
   as compile-fail code.

6. **Pattern G — bare-identifier assertion locator rewrite.**
   `{assertion:{locator:"commentsList", matcher:"toContainText"}}`
   → `{assertion:{locator:"loginPage.commentsList", ...}}` when
   `commentsList` is a known POM field. If the bare identifier
   isn't a known field, the entire assertion is dropped (Conduit
   bench regression: LLM emitted `expect(commentsList)` — an
   undefined reference).

### Added — final empty-binding gate

After all rewriters run, a second empty-binding check drops bindings
that survived initial validation but had every field nuked by a
subsequent rewriter (Pattern G rejection was the primary trigger).

### Added — tests

- 21-case vitest suite in `tests/unit/v410BindingRewriter.test.ts`
  covering all six rewrite patterns plus integration paths for the
  real bench emissions from OpenAI, Gemini, and Anthropic.
- 35-case Node.js smoke runner in `scripts/smoke-v410-rewriter.mjs`
  that bypasses vitest and rollup native binaries — useful for
  environments where the vitest transformer's platform-specific
  binaries aren't installed.

### Benchmark comparison — v4.0 vs v4.1 (`--llm openai --skip-governance`)

| App | v4.0.1 tsc | v4.1 tsc | v4.0.1 TODOs | v4.1 TODOs |
|---|---|---|---|---|
| 01-saucedemo | fail | **pass** | 4 | **0** |
| 02-the-internet | fail | **pass** | 4 | **0** |
| 03-juice-shop | pass | pass | 13 | 9 |
| 04-opencart | fail | **pass** | 4 | 5 |
| 05-magento | fail | **pass** | 6 | 4 |
| 06-conduit | fail | **pass** | 6 | 11 |
| 07-reqres-api | pass | pass | 10 | 10 |
| 08-automation-practice | pass | pass | 5 | **2** |
| **Total** | **3/8 pass** | **8/8 pass** | 52 | 41 |

TODOs may go up in a few apps because Pattern G / Pattern F now
correctly reject bindings that previously slipped through as
compile-broken code. Fewer *broken* lines shipped is the intended
tradeoff.

### No breaking changes

Feature release. Public API surface identical to v4.0.1. Zero-config
users see no behavioural change on scaffolds that don't invoke the
LLM fallback. Deterministic mode is byte-identical to v4.0.1.

### Migration

`npm i @vijaypjavvadi/bdd2pw@4.1.0` — no code changes required. The
rewriter is on by default and cannot be disabled (it only ever
increases the compile rate of LLM-emitted bindings; if you want a
binding rejected instead of rewritten, hand-edit the emitted spec).

## [4.0.2] — 2026-07-24

### Documentation-only patch — README refresh to match the actual v4.0.x feature set

The npm storefront (`https://www.npmjs.com/package/@vijaypjavvadi/bdd2pw`)
was still describing bdd2pw "as of v3.8.1" three major/minor versions
later. Anyone landing on the page was reading a description that omitted
data-driven scaffolds, the three v4.0.1 hallucination-rejection gates,
the OpenAI + Gemini providers, and the 8-app reproducible benchmark
harness. That's a versioning-hygiene issue — the code shipped, the
storefront didn't catch up.

### Changed

- **README** — "What `bdd2pw` is and isn't (as of v3.8.1)" → "(as of v4.0.2)".
- **README** — LLM fallback bullet rewritten to name all three providers
  by name (Anthropic Claude Sonnet 4.6, OpenAI gpt-4o-mini, Google
  Gemini 2.5 Flash) and describe the fail-closed governance semantics
  explicitly.
- **README** — New bullet documenting the three v4.0.1 hallucination
  rejection gates (invented-helper, structured pomCall, bare field call)
  and the 19 unit tests locking behaviour.
- **README** — New bullet documenting v4.0.0 data-driven scaffolds
  (`--data`, `--gen-data`, `--schema`, `--seed`).
- **README** — New bullet documenting the 8-app reproducible benchmark
  harness (`bench/runner.ts`) that accompanies the SoftwareX manuscript.
- **README** — "Validated end-to-end against real public sites" list
  expanded from 2 apps to the full 8-app benchmark set.

### No code changes

Patch release. No changes under `src/`, `dist/`, `templates/`, `bin`, or
public API. `npm i @vijaypjavvadi/bdd2pw@4.0.2` is byte-identical to
`@4.0.1` at runtime — only `README.md`, `CHANGELOG.md`, and `package.json`
version differ.

### Why patch and not minor

SemVer patch is correct here: no new user-facing capability, no bug fix
in shipped code, only documentation. Bumping to 4.1 would falsely signal
new features to CI systems that pin ranges like `^4.0.0`.

## [4.0.1] — 2026-06-29

### Fixed — LLM hallucinated POM methods land as TODO instead of broken code

The LLM occasionally invented helpers like `loginPage.fill(locator, value)`
or `loginPage.click(locator)`, treating the Page Object as if it had a
generic `fill`/`click` API. Real POMs only expose `goto`, `page`, and
whatever fields the locator picker discovered — so the emitted spec
failed to compile with `Property 'fill' does not exist on type 'LoginPage'`.

`parseBindingJson` now runs a second hallucination check after the
existing `detectHallucinatedLocators` gate: any `<pomVar>.<token>`
access where `<token>` is not in the known POM identifier set
(`goto`, `page`, plus declared fields and methods) is rejected. The
binding is dropped and the step lands as `// TODO` with a useful
warning, same fail-safe behaviour as the v2.2.3 locator gate.

### Why this matters

In the v4.0 benchmark (R1 evidence for SoftwareX paper), 2 of 8
apps (Conduit, AutomationPractice) emitted specs that failed tsc
because of this exact hallucination. After v4.0.1 the LLM mode should
return to 8/8 compilation passes — the LLM still produces a binding
candidate, but if it invents methods, the candidate is rejected
rather than written to the spec.

### Added

- `detectHallucinatedPomMethods(text, pomVar, knownIdentifiers)` —
  reusable validator, exported from `src/llm/anthropicClient.ts`.
- 12 unit tests in `tests/unit/v401PomHallucination.test.ts` covering
  acceptance and rejection paths.

### No breaking changes

Patch release. Programmatic and CLI surface unchanged.

## [4.0.0] — 2026-06-25

### Theme: Data-driven scaffolds — bring your own data or generate it

v4.0 is a **major version with no breaking changes**. The number bump
reflects the size of the feature bundle, not the risk to existing users.
Scaffolds that don't use the new `--data` / `--gen-data` flags behave
identically to v3.12.

### Added — `--data <path>` external data file injection

Pass a CSV, JSON, or XLSX file. Every Scenario Outline in the .feature
file gets its Examples table swapped with rows from the data file.
Inline Examples in the .feature become the no-data fallback.

```
bdd2pw scaffold login.feature --data data/users.csv --url ... --page LoginPage --repo .
```

- CSV parser is dependency-free (RFC 4180 quoted fields, embedded
  newlines, escaped quotes, mixed CRLF/LF).
- JSON accepts either array of objects or `{rows: [...]}` envelope.
- XLSX lazy-loads via the optional `xlsx` dep; clear `npm install xlsx`
  hint if missing.
- Per-scenario column filtering — extra data columns are dropped per
  scenario, so a single 50-column data file can feed many narrow
  scenarios without each one pulling in noise.
- Scenarios whose placeholders reference columns NOT present in the
  data are skipped with a warning in BDD_REVIEW.md (inline Examples
  preserved).

### Added — `--gen-data` synthetic data generator

For when you need plausible test data but don't have a real dataset.
Pass a schema JSON listing each column's source:

```json
{
  "email": "faker.internet.email",
  "password": "faker.internet.password",
  "url_fragment": "inventory.html",
  "description": "llm:auto insurance claim, one sentence"
}
```

```
bdd2pw scaffold login.feature --gen-data --schema users.schema.json --rows 50 --url ... --page LoginPage --repo .
```

- `faker.X.Y` paths resolve via `@faker-js/faker` (optional dep).
- `llm:<prompt>` routes through the configured LLM provider (Anthropic,
  OpenAI, or Gemini) for context-aware domain-specific data.
- Literal strings repeat the same value in every row.
- Seeded by default (seed=42) so output is reproducible across runs.
  Override with `--seed N`.
- Per-column LLM batching — one provider call per LLM-driven column
  regardless of row count. 3 LLM fields × 50 rows = 3 calls.

### Added — `LLMClient.generateText()` API

Generic single-prompt text generation method on all three providers
(Anthropic, OpenAI, Gemini). Routes through the same governance
sanitisation, budget enforcement, timeout, and telemetry pipeline as
binding generation. Used by the synth data generator; available for
any custom downstream tooling that needs a clean LLM call.

### CLI

- `--data <path>` — load external data file
- `--gen-data` — enable synthetic generation
- `--schema <path>` — schema JSON for `--gen-data`
- `--rows <n>` — row count for `--gen-data` (default 20)
- `--seed <n>` — Faker seed (default 42)

Precedence: `--data` wins if both are passed; warning printed to stderr.

### Programmatic API

`ScaffoldOptions.dataSource: {type: "file"|"synthetic", path?, schemaPath?, rows?, seed?}`
- Failures fall back to inline Examples and surface as ReviewItems.
- Same graceful-degradation pattern as the v2.0 LLM fallback failure mode.

### New `optionalDependencies`

- `@faker-js/faker ^9.3.0` — synthetic data generation
- `xlsx ^0.18.5` — XLSX data file loading

Same defensive `require()` loading pattern as existing optional deps.
Users who only use Anthropic + CSV need neither.

### Tests

`tests/unit/v400Data.test.ts` — 28 cases across DataLoader (CSV/JSON
parsing, file routing, validation), SynthGenerator (literal/Faker/LLM
fields, error cases), and ExamplesInjector (extract placeholders,
swap, skip vanilla, missing-column warning, per-scenario filtering,
zero-row graceful handling).

## [3.12.0] — 2026-06-19

> Note: v3.11.0 was tagged in git but never published to npm. v3.12.0
> on npm is the first release that includes BOTH the v3.11.0 OpenAI
> provider AND the v3.12.0 Gemini provider. Anyone who installs
> `@vijaypjavvadi/bdd2pw@latest` after this release gets all three
> providers (Anthropic, OpenAI, Gemini) with full parity in one go.

### Added — Gemini provider, three-provider parity is complete

`LLMClientOptions.provider` now accepts `"gemini"` alongside
`"anthropic"` and `"openai"`. `createLLMClient` factory routes
`"gemini"` to a new `GeminiLLMClient` that matches the surface
area of the other two:

- Single-step `generateBinding(input)`
- Batched `generateBatchBindings(inputs[])` — same per-step cache
  lookup + one batched prompt as the v3.5.0 Anthropic batching
- Cache hit accounting (`callsMade`, `callsAttempted`,
  `cacheBackendPersistent`, `cacheBackendFallbackReason`)
- Budget enforcement via `maxCalls`
- Governance sanitisation through the same sidecar (fail-closed
  if the sidecar is unreachable — identical to Anthropic/OpenAI)
- Provider timeout enforcement — Gemini's SDK has no native
  timeout option, so we wrap the call in a `Promise.race` against
  `setTimeout`; surfaces a clear `Gemini call exceeded Xms timeout`
  error in logs and the result `error` field
- LLMLogEvent stream that feeds the v3.9.0 telemetry sidecar

### Default model: `gemini-2.5-flash`

For bdd2pw's structured-JSON task, Flash is the price/perf sweet
spot. Pricing snapshot: $0.10 per million input tokens, $0.40 per
million output. That is the cheapest model across all three
providers — cheaper than `gpt-4o-mini` ($0.15) and dramatically
cheaper than `claude-sonnet-4-6` ($3.00). Override via
`LLMClientOptions.model` or `--llm-model`.

### Pricing rows added to `DEFAULT_PRICING`

`telemetry.ts` now includes pricing snapshots for: `gemini-2.5-flash`,
`gemini-2.5-pro`, `gemini-2.0-flash`, `gemini-1.5-flash`,
`gemini-1.5-pro`. v3.9.0 `llm-stats.json` cost estimates work
end-to-end for Gemini runs.

### CLI

`bdd2pw scaffold ... --llm gemini` now works. `--llm-model` help
text updated to list all three provider defaults.

### Auth env vars

Reads `GEMINI_API_KEY` first, then falls back to `GOOGLE_API_KEY`
(both are widely used in the Google AI Studio + Vertex ecosystem).

### `optionalDependencies`

`@google/generative-ai ^0.21.0` added alongside `@anthropic-ai/sdk`
and `openai`. Same defensive `require()` loading pattern — teams
that only use Anthropic do not need to install the Gemini SDK,
and vice versa. Missing-package error message points to
`npm install @google/generative-ai`.

### Cache compat

Cache keys include the model name (since v2.0), so a scaffold
cached under `claude-sonnet-4-6` does NOT hit the cache when re-run
under `gemini-2.5-flash` — you get a fresh provider call. Within
the same model, cache hits work identically regardless of how many
times you switch providers across scaffold runs.

### Tests

`tests/unit/v3120Gemini.test.ts`:
- Default model + DEFAULT_PRICING lookup.
- generateBinding succeeds with a well-formed JSON response.
- generateBatchBindings produces N bindings from ONE provider call
  (cache misses → single batched prompt → JSON array → N bindings).
- Budget exhaustion returns an error without making a provider call.
- Missing API key short-circuits before the SDK loads.
- Malformed JSON response surfaces a parse error.
- Provider timeout aborts a hung call (Promise.race against
  setTimeout works as designed).

## [3.11.0] — 2026-06-08

### Added — OpenAI provider parity

`LLMClientOptions.provider` now accepts `"openai"` alongside
`"anthropic"`. The factory wires up `OpenAILLMClient` which matches
the Anthropic client's surface area completely:

- Single-step `generateBinding(input)`
- Batched `generateBatchBindings(inputs[])` — same per-step cache
  lookup + one batched prompt as v3.5.0 batching
- Cache hit accounting (`callsMade`, `callsAttempted`,
  `cacheBackendPersistent`, `cacheBackendFallbackReason`)
- Budget enforcement via `maxCalls`
- Governance sanitisation through the same sidecar
- Step deadlines + provider timeouts
- LLMLogEvent stream that feeds the v3.9.0 telemetry sidecar

What differs is purely the SDK call shape — OpenAI's
`chat.completions.create()` instead of Anthropic's `messages.create()`,
and the response unpacking (`choices[0].message.content` vs
`content[0].text`, `usage.prompt_tokens` vs `usage.input_tokens`).

### Default model: `gpt-4o-mini`

bdd2pw's task is structured JSON output over regex-shaped
deterministic patterns. Mini handles it reliably and runs ~17x
cheaper than gpt-4o ($0.15 vs $2.50 per million input tokens).
Override via `LLMClientOptions.model` or `--llm-model`.

### Pricing rows added to `DEFAULT_PRICING`

`telemetry.ts` now includes pricing snapshots for: `gpt-4o`,
`gpt-4o-mini`, `gpt-4-turbo`, `o1`, `o1-mini`, `o1-preview`. v3.9.0
`llm-stats.json` cost estimates work end-to-end for OpenAI runs.
Prices are Q4 2025 published rates; override via
`new LLMTelemetry(scaffoldId, version, pricingOverride)` if you
have negotiated rates.

### CLI

`bdd2pw scaffold ... --llm openai` now works. The `--llm-model`
help text updated to reflect both providers' defaults.

### `optionalDependencies`

`openai ^4.77.0` added alongside `@anthropic-ai/sdk`. Like the
Anthropic SDK, it's loaded defensively via `require()` so users who
only want Anthropic don't need to install the OpenAI SDK and vice
versa. Missing-package error message points to `npm install openai`.

### Cache compat

Cache keys include the model name (since v2.0), so a scaffold
cached under `claude-sonnet-4-6` will NOT hit the cache when run
under `gpt-4o-mini` — you get a fresh provider call. Within the
same model, cache hits work identically regardless of how many
times you switch providers across scaffold runs.

### Tests

`tests/unit/v3110OpenAI.test.ts`:
- Default model + DEFAULT_PRICING lookup.
- generateBinding succeeds with a well-formed JSON response.
- generateBatchBindings produces N bindings from ONE provider
  call (cache misses → single batched prompt → JSON array → N
  bindings).
- Budget exhaustion returns an error without making a provider call.
- Missing API key short-circuits before the SDK loads.
- Malformed JSON response surfaces a parse error.

## [3.10.0] — 2026-06-06

### Added — self-healing stats sidecar + `bdd2pw heal-stats` CLI

v1.1+ has shipped a runtime `healOrThrow` helper that emits
`register` / `heal_attempt` / `healed` / `heal_unavailable` events
to `<repo>/artefacts/heal-events.jsonl`. Until now those events
sat in a JSONL file with no offline analyzer — operators had to
grep the file themselves to see if healing was working.

v3.10.0 adds:

**1. `bdd2pw heal-stats <repo>` CLI** — reads
`<repo>/artefacts/heal-events.jsonl` and writes
`<repo>/artefacts/heal-stats.json` with:

    {
      "version": "3.10.0",
      "generatedAt": "2026-06-06T...",
      "source": "<events file>",
      "totals": {
        "registrations": 47,
        "healAttempts": 6,
        "healed": 4,
        "healUnavailable": 2,
        "healRate": 0.6667,
        "uniqueFields": 23,
        "uniquePages": 3
      },
      "topFailingFields": [
        { "page": "LoginPage", "name": "submitButton",
          "attempts": 3, "healed": 2 },
        ...
      ],
      "topErrors": [
        { "error": "timeout <n>ms exceeded", "count": 4 },
        ...
      ],
      "topCandidates": [
        { "selector": "[data-testid='submit']", "promotions": 2,
          "averageConfidence": 0.87 },
        ...
      ],
      "retryLatencyMs": { "p50": 1240, "p95": 3010,
                          "min": 880, "max": 3010 },
      "perScenario": [
        { "scenario": "User can log in", "attempts": 1, "healed": 1 },
        ...
      ]
    }

Where v3.9.0's `llm-stats.json` measures the LLM batching ROI per
scaffold, v3.10.0's `heal-stats.json` measures the self-healing
ROI per TEST RUN.

**2. New module `src/reports/healStats.ts`** — pure
`aggregate(events, source, topN)` function plus the wrapper
`analyseHealStats(opts)` that resolves the input path
(file / repo-dir / artefacts-subdir) and writes the sidecar.

**3. Error normalisation.** The aggregator collapses error messages
into stable buckets (lowercase, strip "Error:"/"TimeoutError:"
prefixes, replace runs of 3+ digits with `<n>`) so transient
timestamps / IDs don't fragment the histogram.

**4. Retry latency derivation.** Pairs each `heal_attempt` with its
matching `healed` (by `page+name+method`) and reports the timestamp
delta as the retry latency. Computes p50 / p95 / min / max across
the run.

**5. Graceful empty-input behaviour.** Pointing the CLI at a repo
with no heal-events.jsonl writes a zero-event summary instead of
failing — `bdd2pw heal-stats` is now safe to run unconditionally
in CI after `npx playwright test`.

### Tests

`tests/unit/v3100HealStats.test.ts`:
- Empty input → all-zero summary.
- Mixed register / heal_attempt / healed / heal_unavailable sequence
  aggregates correctly (counts, healRate, topFailingFields,
  topErrors, topCandidates, p50/p95 latency, per-scenario rollup).
- `topN` honored — top-3 returns 3 entries from 5 distinct fields.
- End-to-end: write JSONL → `analyseHealStats(file)` → read JSON
  back and verify shape + version stamp.
- Missing-file safety: pointing at a directory with no
  heal-events.jsonl returns total=0 and writes an empty summary.
- Repo-path resolution: passing a directory finds
  `artefacts/heal-events.jsonl` automatically.

## [3.9.0] — 2026-06-05

### Added — opt-in LLM telemetry sidecar

`scaffold({ llmStats: true })` now writes
`<repo>/artefacts/llm-stats.json` capturing per-scaffold LLM activity:

    {
      "version": "3.9.0",
      "scaffoldId": "scaffold-...",
      "generatedAt": "2026-06-05T...",
      "totals": {
        "callsAttempted": 5,
        "callsSuccessful": 5,
        "bindingsGenerated": 23,
        "cacheHits": 12,
        "cacheMisses": 11,
        "cacheHitRate": 0.522,
        "inputTokens": 24500,
        "outputTokens": 8200,
        "estimatedCostUsd": 0.0735
      },
      "calls": [
        { "index": 1, "model": "...", "inputTokens": 4900,
          "outputTokens": 1820, "latencyMs": 2310,
          "fromCache": false, "batchSize": 5 },
        ...
      ],
      "latencyMs": { "p50": 2100, "p95": 3450, "min": 1200, "max": 3450 },
      "pricing": { "model": "claude-sonnet-4-6",
                   "inputUsdPerMillion": 3, "outputUsdPerMillion": 15 }
    }

**Why it exists.** v3.5.0 introduced per-scenario LLM batching with
the promise of ~75% cost reduction on unmatched-heavy scaffolds.
Until now, the savings were invisible — operators had no per-scaffold
record of cache hit rate, batch size distribution, token counts, or
estimated cost. This sidecar makes the ROI measurable per run.

**How it works.** New `src/llm/telemetry.ts` ships an `LLMTelemetry`
class that subscribes to the existing `LLMLogEvent` stream
(`cache_hit` / `cache_miss` / `provider_call_start` /
`provider_call_done` / `binding_parsed` events that
`AnthropicLLMClient` already emits). The scaffold orchestrator fans
the log callback to BOTH the existing pino logger AND the telemetry
collector. Zero overhead when disabled — no telemetry instance is
constructed and the fan-out is a single `?.` null check.

**Pricing.** Cost is an ESTIMATE — provider prices change. The
sidecar records the per-million rates used (default snapshot for
Claude Sonnet 4.6: $3/M input, $15/M output) so a reviewer can
re-derive the number against current pricing. Override via
`new LLMTelemetry(scaffoldId, version, pricingOverride)` if you
have negotiated rates or a different model.

**New exports** from `@vijaypjavvadi/bdd2pw`:
- `LLMTelemetry` — the collector class.
- `DEFAULT_PRICING` — per-million USD pricing snapshot. Pre-seeded
  for `claude-sonnet-4-6`, `claude-3-7-sonnet-latest`,
  `claude-opus-4-6`, `claude-haiku-4-5-20251001`.
- Types: `TelemetryCall`, `TelemetrySummary`.

### Default behavior

`llmStats` is **off** by default — pure-UI scaffolds and existing
LLM-enabled scaffolds emit the same files as v3.8.x. Operators opt
in when they want to track spend or debug latency.

### Tests

`tests/unit/v390Telemetry.test.ts`:
- Single-batch aggregates correctly (cache misses incremented,
  tokens captured, latency recorded, bindings counted).
- Cache hit rate computed across mixed cached + uncached calls.
- p50 / p95 latency from a 10-element sample.
- Cost estimation against the known Sonnet pricing snapshot.
- Scaffold context (id, version, generated timestamp) stamped
  into the summary.
- Zero-event scaffold produces a clean empty summary (no crash,
  no NaN).

## [3.8.0] — 2026-05-24

### Added — four more opt-in domain rule packs

bdd2pw now ships seven regulated-industry dialect packs total
(banking, healthcare, insurance from v3.4.0 + the four new ones).
Each pack is opt-in via the `domains` config and adds ~20 patterns
to the matcher.

`DomainName` is now the union of all seven; `ScaffoldOptions.domains`
accepts any combination.

#### Retail / e-commerce (`src/transformers/domains/retail.ts`)

20 rules: cart operations (`add to cart`, item count, empty check,
remove), pricing (`the price is "$X"`, subtotal / total / tax with
quoted-currency support), checkout (`I complete the checkout`), SKU,
inventory status (in stock / out of stock / low stock / backordered /
sold out), shipping address, estimated delivery, promo codes,
discounts, product name, ratings, review counts, wishlist, order
status, order number, size/color/variant selection.

#### Gov / civic (`src/transformers/domains/gov.ts`)

20 rules: form submission, form ID, eligibility status, case number
and case status, benefit amounts (monthly / annual), document type,
file upload, FOIA request status, FOIA response (redacted / released /
denied), residency status, agency assignment, program enrollment
(SNAP, Medicaid, etc.), intake date, application status,
WCAG conformance (A / AA / AAA), appeal status, deadlines, appointment
scheduling, audit log entries.

#### Education (`src/transformers/domains/education.ts`)

20 rules: letter grades (with optional subject context), GPA,
attendance rate and per-student status (present/absent/tardy/excused),
course enrollment, assignment status (submitted/graded/late/missing),
due dates, FERPA-protected records, transcripts (credit counts),
instructor/teacher/professor, term/semester/quarter, student ID,
class size, assignment submission, quiz/test/exam scores, course
availability, school/district, parent/guardian contact, grade
entry, classification (Freshman/Sophomore/Junior/Senior/Graduate).

#### Telecom (`src/transformers/domains/telecom.ts`)

20 rules: subscriber status (active/suspended/cancelled/churned),
plan tier, monthly price/bill, MSISDN/phone number, port-in status,
data usage (GB/MB/TB), data allowance, voice usage, SMS count,
billing amount, service status, signal strength, device IMEI,
SIM ICCID, call duration, SIM/device/line activation,
service suspend/cancel/reactivate/resume, roaming on/off, account
number, line addition.

### Fixtures + tests

- `tests/fixtures/v3.8.0/{retail,gov,education,telecom}/input.feature`
  — one fixture per domain, 15-18 representative steps each.
- `tests/unit/v380Fixtures.test.ts` — three assertions per domain
  (activated, not activated, all-four-together cross-cutting).

### Backward compatibility

Default empty `domains` keeps the registry byte-stable. Anyone
upgrading from 3.7.1 sees no behavior change unless they opt in.
The existing 3.4.0 packs (banking/healthcare/insurance) are
unchanged.

## [3.7.1] — 2026-05-24

### Fixed — TestForge regression report (2026-05-22)

Two regressions surfaced after TestForge upgraded from 2.2.7 → 3.7.0.
Both are emitter-side defects with the same one-line repro feature.
Patch bump from 3.6.0 directly to 3.7.1 to skip past the broken 3.7.0
version label TestForge already saw.

#### #R1 (P0) — variable-name shadow in generated specs

A caller passing `page: "repro"` (or any lowercase name) used to
produce:

    import { repro } from "../pages/repro.page";
    const repro = new repro(page);   // ← TDZ: shadows the import

Every test crashed at the first scenario line with
`ReferenceError: Cannot access 'repro' before initialization` —
the `const repro` declaration shadows the `import { repro }` binding
inside the test's block scope, and the not-yet-initialised local
binding wins.

**Fix:** `scaffold()` now PascalCases `opts.page` up-front into a
new `pageClassName` variable used everywhere the class identifier
is emitted (POM file, spec import, `new` expression, POM-resolver
decision message). `pageVar` is still camelCase, so PascalCase
className + camelCase pageVar are guaranteed to differ — the
shadow can never form.

Idempotent: `pascalCase("repro")` → `"Repro"`, `pascalCase("LoginPage")`
→ `"LoginPage"` (no change), `pascalCase("login_page")` →
`"LoginPage"`, `pascalCase("login-page")` → `"LoginPage"`.

#### #R2 (P0) — assertion that `test.step` wrapping survives

The TestForge report flagged emitted specs without `test.step(...)`
wrappers, which would silently break their v3.3.0 hook-API
integration (no `afterStep` → no per-step screenshots, no Visual
Regression manifest).

The current `bindingsToBody` IS still wrapping every step in
`test.step` (see `src/emitters/facade.ts:299`), so the regression
either lived in a different code path or the report's reproduction
was rendered with a different emitter version. Either way, the
contract matters too much to leave un-asserted.

**Defence:** new
`tests/unit/v371Regressions.test.ts` includes a hard assertion:
`#R2 — every Gherkin step is wrapped in 'await test.step(...)'`.
Any future emitter change that drops the wrapper (or any single
step that bypasses `bindingsToBody`) gets flagged immediately.
The same file also asserts that `testInfo` is part of the test
signature (the v3.1.0 contract TestForge worried might have
regressed).

### Tests

`tests/unit/v371Regressions.test.ts`:
- `pascalCase` normalises lowercase / snake / kebab / camel into
  PascalCase (idempotent on already-PascalCase input).
- Emitted spec uses PascalCase class for both import and
  `new ClassName(page)`, never `new repro(page)`.
- Every Gherkin step is wrapped in `await test.step(...)`.
- The test() signature carries `testInfo` as the second arg.

## [3.6.0] — 2026-05-22

### Added — rule-trace diagnostics in BDD_REVIEW.md (opt-in)

When `ScaffoldOptions.diagnostics: true`, every step that ended up
as a warning gets a "Rule trace" sub-section listing the top-3
nearest deterministic rules with their pattern source and whether
each declined because the regex didn't match or because the
build() callback returned null. Helps users see exactly what to
add as a new rule.

`diagnoseStep` and `RuleTraceEntry` are now exported from
`src/transformers/stepMatcher.ts` so external tooling (test
harnesses, the propose-rules pipeline, the VS Code extension) can
consume the trace directly.

`ReviewItem.details?: string[]` carries the rendered trace lines.
Off by default — the diagnostic pass is O(rules × warnings) and
the trace pollutes BDD_REVIEW.md for users who don't need it.

### Added — `bdd2pw propose-rules` CLI subcommand

Reads `<repo>/artefacts/candidate-rules.jsonl` (written on every
successful LLM fallback) and proposes new deterministic regex
rules by clustering similar step texts. Output goes to
`<repo>/artefacts/propose-rules.md`.

How it works:

1. Every step text is reduced to a structural FINGERPRINT — quoted
   literals collapse to `""`, currency to `<MONEY>`, dates to
   `<DATE>`, numbers to `<NUM>`. Steps that share a fingerprint
   share a shape.
2. Clusters of size >= `--min-cluster-size` (default 2) emit a
   proposal.
3. Per proposal: cluster size, draft regex with capture groups,
   representative binding (most-recent LLM output), sample step
   texts for human audit.

CLI:

    npx bdd2pw propose-rules <repo>
    npx bdd2pw propose-rules <repo> --out path/to/output.md
    npx bdd2pw propose-rules <repo> --min-cluster-size 5

Programmatic API (`src/llm/proposeRules.ts`):

    import { proposeRules, fingerprint, synthesiseRegex } from "@vijaypjavvadi/bdd2pw";
    const result = await proposeRules({ inputPath: "./my-repo" });
    console.log(`${result.proposalsWritten} proposals → ${result.outputPath}`);

Closes the loop on the long-standing TODO in
`src/llm/candidateRules.ts` — the JSONL is finally consumable
without a separate offline tool.

### Tests

- `tests/unit/v360Features.test.ts` — diagnoseStep returns the
  expected shape; fingerprint/synthesiseRegex handle the common
  variable shapes; proposeRules clusters multi-entry input,
  skips singletons, emits a "no proposals" message when nothing
  passes the minimum, and accepts either a JSONL file path or a
  repo root.

## [3.5.0] — 2026-05-22

### Added — per-scenario LLM batching

Each scenario with N unmatched steps used to fire N separate Anthropic
calls. Each call paid full round-trip latency plus the system prompt
and POM-context tokens. v3.5.0 folds all unmatched steps in a scenario
into a SINGLE provider call. Cost reduction is roughly proportional
to N when N > 1, and the round-trip latency drops from ~N×3s to ~3s
for a typical scenario.

**How it works.**

`AnthropicLLMClient.generateBatchBindings(inputs[])` now exists as a
peer to `generateBinding(input)`. Given N inputs:

1. Per-step cache lookup runs FIRST. Already-cached inputs short-
   circuit out of the prompt; only cache-misses are folded in.
2. Cache misses go into one prompt via `buildBatchUserPrompt` —
   the POM context block appears once, followed by N numbered
   step blocks.
3. The model returns a JSON array of N binding objects in the
   same order.
4. Per-slot `parseBindingJson` validation (the existing
   hallucination / empty-locator / bare-context defences continue
   to apply per binding).
5. Each successful slot is written to cache with its individual
   key.
6. Results are returned in the original input order so callers
   don't need to know batching happened.

The batch counts as ONE call against the budget. If every input is
a cache hit, no provider call is made at all.

**New orchestrator: `matchScenarioWithLLM`.**

`src/llm/llmStepMatcher.ts` gains a new function for the batched
path. `scaffold()` calls it once per scenario (also once for the
synthetic Background scenario, and once per Scenario Outline row).
The per-step `matchStepWithLLM` is unchanged and still used by
`analyze()` and anywhere a single-step path is more natural.

Soft-fail semantics match the per-step path:
- LLM client doesn't implement `generateBatchBindings`: falls back
  to per-step.
- Single-warning scenarios: routed through per-step (no benefit
  to batching one).
- Batch throws / sidecar unreachable / parse error: every warning
  slot gets an annotated `(LLM batch threw: …)` or
  `(LLM fallback also failed: …)` warning — same shape as the
  per-step path.
- One bad slot in an otherwise-good batch: only that slot
  becomes a warning; the rest succeed.

**Opt-out: `llmConfig.disableBatch: true`.**

Flip back to the pre-v3.5 per-step path if you hit a provider
per-prompt token limit on large batches or need strict 1:1 call
accounting. Default false — batching is on.

**Backwards compatibility.**

- `generateBinding` is unchanged. The per-step path is preserved.
- `LLMClient.generateBatchBindings` is OPTIONAL on the interface,
  so existing custom clients (and the v2.x MockLLMClient if a
  consumer is still using it directly) continue to work — the
  orchestrator falls back to per-step when the method is missing.
- Cache keys are identical to v3.4.x — running with v3.5 against a
  cache populated by v3.4 hits the cache exactly as before.
- `candidate-rules.jsonl` still gets one entry per LLM-generated
  binding, so the offline review pipeline notices no change.

## [3.4.0] — 2026-05-22

### Added — three opt-in domain rule packs

bdd2pw's deterministic rule registry now ships with three new
regulated-industry dialect packs. Each pack is opt-in via the new
`domains` config and adds ~20 patterns to the matcher. When
activated, the pack's rules run BEFORE the generic UI/URL rules so
domain-specific prose intercepts the ambiguous catch-alls first.

#### `ScaffoldOptions.domains?: ("banking" | "healthcare" | "insurance")[]`

Pass any combination — they're additive. Default empty array
keeps the registry byte-stable with v3.3.0 for callers who don't
opt in.

    await scaffold({
      feature: "features/login.feature",
      domains: ["banking", "healthcare"],
      // …
    });

#### Banking (`src/transformers/domains/banking.ts`)

20 rules covering: account balance (`the account balance is
"$1,234.56"`), comparators (`at least`, `at most`, `less than`,
`greater than`, `exactly`), transfers (`I transfer "$X" from "Y" to
"Z"`), transaction fees, statement transaction counts, daily
withdrawal/deposit/transfer limits, account opening/closing,
transaction dates, payment status, Reg E dispute filing windows,
Reg D savings withdrawal counts, KYC and AML statuses, account
number tails, routing numbers, deposits / withdrawals, available
credit, wire transfer status.

#### Healthcare (`src/transformers/domains/healthcare.ts`)

20 rules covering: patient name and MRN, appointment scheduling,
ICD-10 diagnosis codes, medications (prescribed / ordered /
administered), HIPAA consent forms, HL7 v2 message types
(`ADT^A01`), FHIR resource refs (`Patient/123`), encryption
status, vital signs (blood pressure, heart rate), allergies,
provider NPI and DEA, lab results, admit/discharge actions, audit
log entries.

#### Insurance (`src/transformers/domains/insurance.ts`)

20 rules covering: policy numbers, premium amounts, claim status,
deductibles (with comparators), policy effective and renewal
dates, claim filing windows, loss reserves, line of business,
NAIC codes, adjuster assignment, claim filing, coverage limits,
policy status (active / lapsed / cancelled), policyholder name,
cancel / renew actions, subrogation status, premium payment
indicator, claim payout.

### How the rules emit code

Every domain rule emits `customBody` (not pomCall/assertion) so
the spec doesn't depend on the user having a POM field for every
domain concept. Bodies reference standard locator hints
(`[data-testid='...']`, `[aria-label='...']`, `getByLabel(/...)`)
that match most well-built apps. Field shape uncertainty is
acknowledged with multiple selectors in the same `locator(...)`
call (e.g. `"[data-testid='kyc-complete'], [aria-label='KYC verified']"`).

### Fixtures + tests

- `tests/fixtures/v3.4.0/{banking,healthcare,insurance}/input.feature`
  — one fixture per domain, ~15-18 representative steps each.
- `tests/unit/v340Fixtures.test.ts` — three assertions per domain:
  1. Activated → every fixture step matches a rule.
  2. Not activated → most fixture steps fall through (proves
     opt-in is real).
  3. Cross-cutting: all three activated together → all three
     fixtures match cleanly.

### New module organization

`src/transformers/domains/` is the new home for domain rule packs.
Future v3.x releases can drop in additional packs (retail, gov,
education, etc.) without touching `stepMatcher.ts`.

### Cross-cutting

`stepMatcher` now exports `setActiveDomains(domains)` and a
`DomainName` type for callers that need to drive the matcher
directly (e.g. test harnesses). The active set is reset to empty
when `scaffold()` is called without `domains`, so leftover state
from a previous run can't pollute the next.

## [3.3.0] — 2026-05-22

### Changed — TestForge step-hook signature extension (follow-up to v3.1.0 Issue 4)

TestForge follow-up request: the v3.1.0 step hook only received
`(testInfo, title)` — enough for metadata-only consumers, but not
for the most common use case (per-step screenshots, DOM capture,
artefact attachment). All of those need access to `page` (or
`request` / `context` / `browser`).

When `stepHooks: true`, the emitted `test.step(...)` wrapper now
looks like this:

    await test.step("Given …", async () => {
      await (globalThis as any).__bdd2pwHooks?.beforeStep?.(
        testInfo,
        "Given …",
        { page },
      );
      let _bdd2pwStatus: "passed" | "failed" = "passed";
      try {
        // step body
      } catch (_bdd2pwErr) {
        _bdd2pwStatus = "failed";
        throw _bdd2pwErr;
      } finally {
        await (globalThis as any).__bdd2pwHooks?.afterStep?.(
          testInfo,
          "Given …",
          _bdd2pwStatus,
          { page },
        );
      }
    });

Three changes from v3.1.0:

1. **`fixtures` arg.** Both `beforeStep` and `afterStep` now receive
   a `{ page, request?, context?, browser? }` object containing
   whatever fixtures the surrounding `test()` callback
   destructures. Currently always `{ page }` — when bdd2pw starts
   threading multi-fixture signatures through `EmitTestFileInput`,
   the same literal forwards automatically.

2. **`status` arg on `afterStep`.** Reports `"passed"` or
   `"failed"` so consumers can attach failure-only artefacts
   (per-step screenshot only when the step failed, full DOM dump
   only on failure, etc.).

3. **try/catch/finally wrapping.** `afterStep` fires on the
   failure path too — `_bdd2pwStatus` is set to `"failed"`, the
   error is re-thrown, and `finally` runs the hook. Local
   variable, no cross-step shadowing.

### Backward compatibility

Consumers whose hook signature is `(testInfo, title)` /
`(testInfo, title, status)` continue to work — JavaScript silently
drops the extra positional args. Optional chaining throughout
means consumers who don't set `__bdd2pwHooks` see no behaviour
change at all.

### Tests

`tests/unit/v310Fixtures.test.ts` — updated the existing
"stepHooks: true emits …" assertion to also verify the v3.3.0
shape: fixtures arg on both hooks, status arg on afterStep,
try/catch/finally wrapping with `_bdd2pwStatus`. Same fixture file
(`tests/fixtures/v3.1.0/04-step-hooks/input.feature`) — no new
fixture needed; the contract change is in the rendered output, not
the input.

## [3.2.0] — 2026-05-22

### Added — TestForge handoff P2 backlog (Issues 6-10)

Five P2 items from the TestForge handoff. None are bug fixes;
they're feature additions and extension points that close out the
backlog. All five default to "off / existing behavior", so v3.2.0
is byte-stable against v3.1.0 for callers who don't opt in.

#### Issue 6 — `playwright.config.ts` collision marker

The emitted `playwright.config.ts` now ends with a stable
`// bdd2pw:config-end` marker line followed by guidance comments.
Downstream tooling can splice additional code after that line
without risking a duplicate `defineConfig(...)` import. Lives in
`pw-emit@1.3.0`'s `playwright.config.ts.tmpl`.

#### Issue 9 — pin emitted dependency versions

New `dependencyStrategy?: "caret" | "exact"` on `ScaffoldOptions`
(and on pw-emit's `EmitProjectOptions`). Default `"caret"` matches
existing behavior. `"exact"` strips the leading `^` from every
devDependency version in the emitted `package.json`, pinning the
consuming project to exact versions of Playwright et al.

#### Issue 10 — `*.spec.meta.json` sidecar

New `metaSidecar?: boolean` on `ScaffoldOptions`. When true,
`scaffold()` writes `<spec-stem>.spec.meta.json` alongside each
emitted `.spec.ts` describing every step semantically:

    {
      "version": "3.2.0",
      "source": "features/login.feature",
      "scenarios": [{
        "name": "...",
        "tags": ["@positive"],
        "steps": [
          { "id": "0001", "keyword": "Given", "text": "...",
            "intent": "navigation", "locator": "loginPage.goto",
            "assertion": "goto" },
          ...
        ]
      }]
    }

Intent ∈ { navigation | interaction | assertion | api | compound |
todo }, classified from the binding shape. Lets downstream tools
(visual regression, defect analysis, self-healing) consume bdd2pw's
semantic understanding without re-parsing TS.

New module `src/reports/metaSidecar.ts`. IDs match the optional
step-boundary markers (v3.1.0 Issue 5) so post-processors can
correlate the sidecar with in-source markers when both are on.

#### Issue 8 — structured JSON scenarios as input

`scaffold({ feature: "scenarios.json", ... })` now works. The
JSON converter accepts either a single object or an array of
objects with `{ name, kind, preconditions, actions, expected,
data, tags }`. Synthesised Gherkin steps follow standard BDD
convention (`Given` for preconditions, `When/And` for actions,
`Then/And` for expected). `<placeholder>` tokens in step text are
substituted from `data`. Tags can be set explicitly or derived
from `kind` (`"api"` → `@api`, `"mixed"` → `@ui @api`).

New module `src/parser/jsonScenarioParser.ts`. Detected by file
extension; `.feature` continues through `gherkinParser` unchanged.

#### Issue 7 — idempotent regen with user-block preservation

New `merge?: boolean` on `ScaffoldOptions`. When true:

- Each emitted spec gets a `// bdd2pw:generated v=<version>
  source=<feature>` header so a future regen can detect it.
- Users can wrap hand-edited code in
  `// bdd2pw:user-block id="<id>"` ...
  `// bdd2pw:end-user-block` markers anywhere in the spec.
- During regeneration, blocks with matching ids are spliced back
  into the new output. Orphaned blocks (id absent from the new
  output) are appended under a clearly-labeled
  `// ── bdd2pw:stale-user-blocks ──` footer so nothing is lost
  silently.

Without `merge`, the existing overwrite behavior is unchanged.

New module `src/reports/specMerge.ts`.

### pw-emit v1.3.0 (required peer)

- `playwright.config.ts.tmpl` ends with the `// bdd2pw:config-end`
  marker + guidance comments.
- `EmitProjectOptions.dependencyStrategy?: "caret" | "exact"`.

Both additions are additive and default-off. SemVer minor.

## [3.1.0] — 2026-05-22

### Fixed — TestForge handoff report

Five issues from the TestForge AI integration team's handoff report
(2026-05-22). The P0 set (Issues 1-3) unblocks the largest class of
false-positive failures in their cloud-job pipeline; the P1 set
(Issues 4-5) eliminates their fragile 200-line post-process patcher.

#### Issue 1 (P0) — visibility steps no longer slugified into URL regex

Prose like `"the user's name or profile indicator is visible in the UI"`
was falling through every existing visibility rule and ending up in the
URL-slug rules, where it was tokenised into a `toHaveURL(/.../)`
assertion that never matched anything in the real app. Result: silent
always-failing tests that looked like product bugs.

**Fix:**
- New `src/transformers/visibilityRules.ts` with 7 catch-all patterns
  (`<noun> is visible / displayed / shown / appears`,
  `<noun> should be visible / displayed / shown`,
  negative `<noun> is hidden / not visible`,
  enabled `<noun> is enabled / clickable`).
- Wired into the matcher BEFORE all URL-slug rules.
- When the captured noun phrase matches a POM field (fuzzy
  case-insensitive substring), emits `toBeVisible()` against the
  resolved locator. When it doesn't match, emits a clean `// TODO
  bdd2pw: ambiguous visibility step` warning — **never** a URL regex.
- `looksLikeProse` extended to flag any captured slug containing
  `is/are visible/displayed/shown/hidden/appears` so URL-slug rules
  decline these targets defensively even if visibility rules are
  bypassed in a future change.

#### Issue 2 (P0) — `:root` locator rejected

`page.locator(':root')` is syntactically valid CSS but matches
`<html>` — useless for every visibility / click / text assertion.
The LLM occasionally emitted it when it couldn't synthesise a
sensible selector.

**Fix:** `detectHallucinatedLocators` in
`src/llm/anthropicClient.ts` now also flags any
`locator(':root')` / `locator(":root")` reference. Bindings carrying
it are rejected at parse time and the step lands as a clean TODO.

#### Issue 3 (P0) — `testInfo` in every test() callback

Downstream tooling (visual-regression, custom reporters, artefact
uploads) needs `testInfo.titlePath` / `testInfo.attach()` /
`testInfo.testId`. The v3.0.0 generated signature
`async ({ page }) => {...}` forced consumers to regex-rewrite every
spec post-scaffold to inject `testInfo`.

**Fix:** pw-emit v1.2.0's `testEmitter` always emits
`async ({ page }, testInfo) => {...}`. Same for the `test.fixme`
variant. TypeScript allows unused destructured params, so this is
zero-impact for consumers who don't need testInfo.

#### Issue 4 (P1) — opt-in step hook callouts

TestForge maintains a 200-line `inject-vr.js` brace-counting state
machine to wrap every `test.step` body in a VR-capture call.

**Fix:** new `stepHooks?: boolean` on `ScaffoldOptions` and
`EmitTestFileInput`. When true, every emitted `test.step` body opens
with:

    await (globalThis as any).__bdd2pwHooks?.beforeStep?.(testInfo, "<title>");

and closes with:

    await (globalThis as any).__bdd2pwHooks?.afterStep?.(testInfo, "<title>");

Optional-chained throughout — consumers who don't set
`(globalThis as any).__bdd2pwHooks = {...}` see no behaviour change.
Off by default. The post-process patcher can be retired.

#### Issue 5 (P1) — opt-in step boundary markers

**Fix:** new `stepMarkers?: boolean`. When true, each emitted
`test.step` is bracketed by stable comment markers:

    // bdd2pw:step-open id="0001" title="Given I am on the login page"
    await test.step("Given I am on the login page", async () => { ... });
    // bdd2pw:step-close id="0001"

IDs are zero-padded 4 digits, sequential per test in source order.
Lets post-processors slice the source on stable strings instead of
brace counting. Off by default.

### pw-emit v1.2.0 (required peer)

Same release ships pw-emit v1.2.0 — adds `testInfo` to the test
signature in every generated spec. SemVer minor; the additional
destructured argument is harmless for consumers who don't reference it.

### Fixtures

- `tests/fixtures/v3.1.0/01-visibility-prose/` — TestForge's
  reproduction step. Asserts no `toHaveURL`, no `:root`, no URL regex.
- `tests/fixtures/v3.1.0/02-no-root-locator/`
- `tests/fixtures/v3.1.0/03-test-info/`
- `tests/fixtures/v3.1.0/04-step-hooks/`
- `tests/fixtures/v3.1.0/05-step-markers/`
- `tests/unit/v310Fixtures.test.ts` — 9 assertions covering all five
  issues plus `detectHallucinatedLocators` and `looksLikeProse`.

## [3.0.0] — 2026-05-12

### Added — native API testing step patterns (no LLM fallback)

bdd2pw now recognises ~17 API-shaped Gherkin step patterns natively
and emits Playwright `APIRequestContext` (`page.request.*`) code for
them. API-shaped steps NEVER reach the LLM fallback —
cache-effective, deterministic, no per-binding Anthropic cost for
the common patterns.

**Coverage (`src/transformers/apiRules.ts`):**

Setup: `Given the API base URL is "<URL>"`,
`Given the <X> API endpoint is reachable` (marker step).

Requests (verb ∈ {GET, POST, PUT, DELETE, PATCH}):
- `When I send a <VERB> request to "<path>"`
- ` ... with body:` + JSON docstring → embeds as `data:` with
  `content-type: application/json`.
- ` ... with header "<H>" set to "<V>"`.
- `When I send the previous request again with header "<H>" set to "<V>"` →
  re-issues using the in-test `_lastApiReq` record.

Status: `is <N>`, `is in [<list>]`, `is less than <N>`.

Body: `has a non-empty "<field>" field`,
`field "<f>" equals "<v>"` (string), `equals <N>` (numeric),
`field "<f>" matches /<regex>/`, `body contains "<text>"`,
`does NOT contain a "<field>" field`, `is JSON`.

Headers: `equals "<V>"`, `contains "<V>"`, `is set`. Names lowercased.

### Added — scenario-level API state injection

When at least one scenario in the feature has an API-flagged binding,
the emitter (`src/emitters/facade.ts`) automatically:

1. Adds `type APIResponse` to the `@playwright/test` import.
2. Declares describe-scoped state inside `test.describe(...)`:
   ```typescript
   let apiResponse: APIResponse | null = null;
   let baseUrl: string = process.env.CLOUD_JOB_APP_URL ?? "";
   let _lastApiReq: { method: string; path: string; data?: unknown;
                     headers?: Record<string, string> } =
       { method: "", path: "" };
   ```
3. Prepends `apiResponse = null;` to the body of every API-bearing
   test so a leftover from a previous test never bleeds into the next.

Pure-UI features in the same project remain entirely unchanged.

### Added — pw-emit v1.1.0 (required peer)

- `TestSpecIR.playwrightImports?: string[]` — extra named imports
  merged into the `@playwright/test` line.
- `TestSpecIR.describeBodyPrelude?: string` — pre-rendered TS lines
  emitted inside `test.describe(...)` before any hooks.

Both additions are optional and additive — pure-UI emission paths
are byte-stable across the 1.0 → 1.1 upgrade.

### Breaking — peer dependency bump + import line changes

- `@vijaypjavvadi/pw-emit` requirement is now `^1.1.0` (was `^1.0.0`).
- The `import { test, expect } from "@playwright/test";` line in
  emitted specs may now also include `type APIResponse` when the
  feature has any API step. Downstream tooling that grep-matches the
  import line on exact bytes should be updated.

Versioned 3.0.0 (semver-major) to flag the import-shape change,
even though pure-UI runtime behavior is unchanged.

### Tests

- `tests/fixtures/api/` — 9 .feature fixtures (simple-get,
  post-with-body, post-with-headers, chained-calls, status-list,
  body-field-equals, body-regex-match, headers, mixed-ui-api).
- `tests/unit/apiFixtures.test.ts` — drives each fixture through
  parseFeature + matchStep + emitTestFile and asserts byte-equality
  against `tests/expected-output/api/*.spec.ts`. Set
  `BDD2PW_UPDATE_SNAPSHOTS=1` to regenerate after intentional
  emitter changes.
- Same test also asserts that NO API fixture step produces a
  `warning` binding — every API step matches a deterministic rule,
  zero LLM fallback.

## [2.2.7-extension] — 2026-05-11

### Added — VS Code extension subdirectory (separate version line, 0.1.0)

`vscode-extension/` houses the new bdd2pw VS Code extension. Imports
the bdd2pw library in-process, exposes four entry points (Explorer
context menu, command palette, activity-bar sidebar, status bar),
and is intended for publishing to the VS Code Marketplace under the
`vijaypjavvadi` publisher.

The extension tracks its own version + CHANGELOG —
`vscode-extension/CHANGELOG.md` starts at 0.1.0. The bdd2pw library
SemVer remains unaffected; users who only use the CLI / library
should ignore the extension subdir entirely.

Publishing runbook: `vscode-extension/PUBLISH_VSCODE.md`.

## [2.2.7] — 2026-05-11

### Changed — BUG-10 polish: stronger framework-class handling + cleaner fallback names

Two follow-up improvements to the v2.2.6 BUG-10 fix. Each one
addresses a residual rough edge surfaced by the
`pickLocator({ tag: "input", cssSelector: ".ng-untouched.search-input" })`
case.

#### 1. Strip framework class tokens from mixed selectors

v2.2.6 rejected framework-ONLY selectors but left mixed ones intact,
so `.ng-untouched.search-input` still got rendered as
`page.locator('.ng-untouched.search-input')`. Playwright requires
BOTH classes to be present simultaneously, so when the user focuses
the input and Angular flips `.ng-untouched` → `.ng-touched`, the
locator stops matching and the test fails on a should-be-stable
user-named element.

**Fix:** new `stripFrameworkClasses(selector)` export in
`src/transformers/locatorPicker.ts`. Wired into `pickLocator`
step 6 so the emitted selector contains only user-named class
tokens. `.ng-untouched.search-input` → `.search-input`.
`input.ng-untouched[type="search"]` → `input[type="search"]`.
`form.ng-untouched .search-input` → `form .search-input`. Only bare
`.classname` tokens are stripped; element/attribute/id parts and
combinators are preserved.

If stripping leaves an empty / whitespace-only selector (e.g. the
input had a `.ng-untouched.ng-pristine` selector that the
isFrameworkOnlySelector gate happened to miss for some
edge-case reason), the renderer falls through to xpath then to
tag-only — same as the v2.2.6 framework-only path.

#### 2. Skip role-suffix when the base came from the `<tag>Element` fallback

After v2.2.6, an Angular input with `cssSelector: ".ng-untouched"`
and no other handles produced the field name `inputElementInput` —
clean of the framework class but ugly. The redundant suffix was
because the existing `endsWith` check didn't catch `inputElement`
(`"inputelement".endsWith("input")` is `false`).

**Fix:** `synthFieldName` now tracks a `haveExplicitBase` flag —
true when ANY explicit name source (name / label / placeholder /
testId / text / idDerived) was available, false when we fell
through to the `${role ?? tag}Element` last-resort base. The
role-suffix step is skipped on the fallback path. So the same
Angular input now produces `inputElement`. All other shapes
unchanged.

### Tests

`tests/unit/locatorPicker.test.ts`:
- New `stripFrameworkClasses` group — single-class, mixed, tag /
  attribute / descendant preservation, no-op when no framework
  class, and a documented edge-case (`:not(.ng-foo)` strips the
  inner token to `:not()` — acceptable, rare in practice).
- Updated the v2.2.6 BUG-10 tests to reflect v2.2.7 behaviour
  (`expect(c.args).toBe('".search-input"')` not just `.toContain`,
  field name `inputElement` not `inputElementInput`).

## [2.2.6] — 2026-05-11

### Fixed — BUG-10 (P2): locator extractor picks framework-internal CSS classes

Cloud-job report 2026-05-11 20:08 against `https://preview.owasp-juice.shop`:
Angular's runtime-managed form-state classes (`.ng-untouched`,
`.ng-pristine`, `.ng-dirty`) were being picked as both the POM
field-name source AND the locator CSS selector. The POM emitted
`ngUntouchedInput = page.locator('.ng-untouched')` and the LLM then
used `ngUntouchedInput` for "search field has not yet been
interacted with" preconditions. The assertion failed because:

1. `.ng-untouched` flips to `.ng-touched` the moment focus enters
   the input — locators built on it are flaky by construction.
2. Every Angular input shares the same state classes, so the
   selector also fails strict-mode uniqueness.
3. The field name itself is misleading — no test author would call
   the search box "ng untouched input".

Same class of bug applies to anything prefixed `mat-*` (Angular
Material), `cdk-*` (CDK overlays / focus traps), `mdc-*` (Material
Design Components), and `_ngcontent-*` / `_nghost-*` (Angular view
encapsulation markers).

**Fix (two layers in `src/transformers/locatorPicker.ts`):**

1. **Field-name source.** `cssSelectorToName` now skips
   framework-prefix classes when walking a multi-class selector and
   returns the first user-named class instead. For
   `.ng-untouched.search-input` it returns `"search input"`, not
   `"ng untouched"`. If EVERY class on the element is framework-only,
   it returns undefined and the caller falls through to
   `<role|tag>Element` — for an Angular input with no other handles,
   the synthesised field name becomes `inputElement` rather than
   `ngUntouchedInput`.

2. **CSS-fallback gate.** `pickLocator`'s step-6 CSS fallback now
   refuses framework-only selectors via `isFrameworkOnlySelector`.
   When the element has no role / label / placeholder / testId /
   text / xpath and the only CSS handle is something like
   `.ng-untouched.ng-pristine`, we emit a tag-only locator
   (`page.locator("input")`) and flag it `confidence: "fallback"`.
   Tag-only is non-ideal but at least matches a real DOM element
   instead of a transient state class.

New exports (both pure, easy to compose into future emitter rules):
- `isFrameworkClass(cls: string): boolean`
- `isFrameworkOnlySelector(selector: string | undefined): boolean`

Detection covered: `ng-*`, `mat-*`, `cdk-*`, `mdc-*`,
`_ngcontent-*`, `_nghost-*`. Hyphen-after-prefix is required so we
don't accidentally flag user-named classes like `nginx-banner` or
`ngo-button`.

### Tests

`tests/unit/locatorPicker.test.ts` — full coverage for BUG-10:
- `isFrameworkClass` matches every prefix, leaves user classes
  alone (including the deliberate near-misses `nginx-banner`,
  `ngo-button`, `material-card`).
- `isFrameworkOnlySelector` flags pure framework selectors,
  declines mixed selectors, declines `#id`-bearing selectors, declines
  non-class selectors.
- `pickLocator` drops a framework-only CSS selector and falls back
  to tag-only.
- `pickLocator` preserves selectors that have at least one
  user-named class.
- `synthFieldName` skips framework classes and falls through to
  `<role|tag>Element`.
- `synthFieldName` picks the user-named class in a mixed selector.

## [2.2.5] — 2026-05-11

### Fixed — BUG-9 (P0): POM field name starting with a digit broke entire spec

Cloud-job report 2026-05-11 19:46 against `https://preview.owasp-juice.shop`:
every test in `tests/r-0-c934-ddf-001.spec.ts` failed with a
**compile-time** `SyntaxError`, zero tests executed.

Root cause: juice-shop renders pagination labels like `"0 of 0"` and
`"1,500 of 0"` inside status regions. The locator-picker's field-name
synthesiser routed those through `camelCase`, which produced
`0Of0`, `1500Of0`, `0,0Of0`. JavaScript identifiers must start with
a letter / `$` / `_`, never a digit, and cannot contain commas.

The emitted POM and spec looked like:

    this.0Of0 = page.getByText("0 of 0");
    //   ^^^ SyntaxError
    await expect(r0c934ddf001.0Of0).toBeVisible();
    //                       ^^^ SyntaxError

This is worse than a runtime failure: there's no triage signal,
just a hard parse error, and the entire scenario set is skipped.

**Fix (defence in depth — three layers):**

1. **Identifier-safe naming helper.** New `toJsIdentifier(s)` in
   `src/utils/naming.ts`. Strips any character not in `[A-Za-z0-9_$]`,
   prefixes digit-leading identifiers with `_`, falls back to
   `_field` for empty input. Pure function, fully unit-tested.

2. **POM emitter.** `synthFieldName` in
   `src/transformers/locatorPicker.ts` runs the post-camelCase result
   through `toJsIdentifier`. Both the main path and the status-region
   special case are covered. So `"0 of 0"` now becomes `_0Of0`,
   `"1,500 of 0"` becomes `_1500Of0`. The POM declares
   `this._0Of0 = page.getByText("0 of 0")` — valid TS.

3. **Binding renderer safety net.** New `sanitizeLocatorReferences(s)`
   in `src/emitters/facade.ts` rewrites `.<digit-leading>` member
   access and `[<digit-leading>]` bracket access to be `_`-prefixed.
   Applied to `assertion.locator`, `pomCall.method`, every
   `pomCall.args` entry, and every line of `customBody`. This catches
   cached LLM bindings from v2.2.4 or earlier that reference the old
   unsanitized name shape, so users don't have to clear their cache
   to benefit from the fix.

### Tests

- `tests/unit/naming.test.ts`: full coverage for `toJsIdentifier` —
  pass-through of valid identifiers, digit-prefix path
  (`0Of0`/`1500Of0`/`123`), comma stripping (`0,0Of0`,
  `foo,bar`), arbitrary punctuation, empty-input fallback to
  `_field`.
- `tests/unit/locatorPicker.test.ts`: end-to-end reproduction of the
  juice-shop pagination case — `{ text: "0 of 0" }` element produces
  fieldName `_0Of0`; `{ text: "1,500 of 0" }` produces `_1500Of0`;
  valid inputs unchanged.
- `tests/unit/facade.test.ts`: helper coverage for
  `sanitizeLocatorReferences` plus three end-to-end render tests
  (assertion locator / pomCall args / customBody) confirming the
  rewriter fires correctly through the public `emitTestFile` entry
  point.

## [2.2.4] — 2026-05-11

### Fixed — BUG-7: empty `expect()` for URL assertions (regression from 2.2.3)

The 2.2.3 SYSTEM_PROMPT told the LLM, when asserting a URL, to "leave
`locator` as the page itself (omit it / use empty string)". The LLM
took that literally and started emitting

    { "assertion": { "locator": "", "matcher": "toHaveURL", ... } }

which the renderer dutifully turned into

    await expect().toHaveURL(new RegExp("..."));
    //      ^^ TypeError: expected at least one argument

at runtime. v2.2.2 worked because the prompt didn't have that
guidance and the LLM emitted `locator: "page"` naturally. The
regression hit 18+ scenarios in the cloud-jobs run.

**Fix (three layers):**

1. **Renderer (`src/emitters/facade.ts`).** `bindingsToBody` now
   substitutes the literal `page` (always in scope inside spec test
   bodies, because the Playwright fixture is `async ({ page }) =>`)
   whenever `assertion.locator` is empty or whitespace-only. Belt
   guarantee — even if a future cache entry or LLM response sneaks
   through with `locator: ""`, the rendered spec is still valid TS.

2. **Parser (`src/llm/anthropicClient.ts`).** `parseBindingJson`
   normalises empty/missing `assertion.locator` to `"page"` at parse
   time. Catches the bad shape upstream of the renderer (so unit
   tests at the parser layer can assert the binding is well-formed
   without needing to render).

3. **Prompt (`src/llm/prompt.ts`).** The v2.2.3 line that said "use
   empty string" is replaced with: "set `assertion.locator` to the
   literal string `\"page\"` — not an empty string, not a getByURL
   call". Includes an explicit example. Suspenders to the parser's
   belt.

### Tests

`tests/unit/llm.test.ts`:
- `parseBindingJson` normalises `locator: ""` to `"page"` for
  toHaveURL, not.toHaveURL, toHaveTitle, not.toHaveTitle.
- `parseBindingJson` normalises missing `locator` field (LLM
  literally omitted it) to `"page"`.
- `parseBindingJson` defaults any empty locator to `"page"` even for
  non-page matchers (defence — `expect()` is never legal).
- `parseBindingJson` leaves non-empty locators unchanged.

`tests/unit/facade.test.ts` (or whichever module exercises
`bindingsToBody`) — renderer substitutes `expect(page)` when an
assertion arrives with empty/whitespace locator, regardless of
matcher.

## [2.2.3] — 2026-05-11

### Fixed — BUG-6: hallucinated `page.getByURL` locators reach the spec

Cloud-job report `BDD2PW_BUGS_2026-05-11.md` BUG-6: scenario 2TC-008
crashed at the first assertion line with
`Cannot read properties of undefined (reading 'context')`. Root cause:
the LLM fallback emitted

    expect(page.getByURL(/dashboard/)).toBeVisible();

`page.getByURL` does not exist in the Playwright API. The Playwright
`page` exposes only seven `getBy*` factories — `getByAltText`,
`getByLabel`, `getByPlaceholder`, `getByRole`, `getByTestId`,
`getByText`, `getByTitle`. Anything else compiles (because TS doesn't
type-check the LLM-generated string until render time) but evaluates
to `undefined` at runtime, and the first method call against it
throws the now-infamous "context" error.

**Fix (defence in depth):**

1. **Post-parse validator.** New `detectHallucinatedLocators(s)` helper
   in `src/llm/anthropicClient.ts` scans for `page.getBy*` tokens and
   returns any whose method name is not in the allowlist. `parseBindingJson`
   now scans `assertion.locator`, `assertion.expected`, `customBody`,
   `pomCall.method`, and `pomCall.args`. If ANY field contains a
   hallucinated method, the entire binding is rejected (returns
   `undefined`) — the step lands as a clean `// TODO` instead of as
   broken-but-syntactically-valid TS.

2. **Prompt allowlist.** `SYSTEM_PROMPT` in `src/llm/prompt.ts` now
   explicitly enumerates the seven valid `page.getBy*` methods and
   calls out `page.getByURL` by name with "DOES NOT EXIST — for URL
   assertions use `toHaveURL` on the page". Also lists the two valid
   page-level locator factories (`page.locator`, `page.frameLocator`).

Rejecting + warning is strictly better than rendering broken code:
under the old behaviour a single hallucinated step would fail an
entire scenario at runtime with a misleading error. Under the new
behaviour the step shows up as a TODO that the user (or a future LLM
pass) can fix without touching the rest of the spec.

### Tests

`tests/unit/llm.test.ts`:
- `detectHallucinatedLocators` flags `getByURL`, `getByPath`,
  `getByHref`, `getByLink`; passes the seven valid methods unchanged;
  picks up multiple hits in one string; ignores `loginPage.foo.getByURL`
  (we only police `page.*`).
- `parseBindingJson` rejects bindings whose `assertion.locator`,
  `customBody`, or `pomCall.args` reference a hallucinated method.
- `parseBindingJson` still accepts bindings that only use real
  methods (regression-guard against an over-eager allowlist).

## [2.2.2] — 2026-05-09

### Fixed — four cloud-jobs production bugs

Four distinct emitter / LLM-output defects surfaced across
`r-4-f3-a50-d9-*.spec.ts` runs. None block the test suite from running;
each one silently produces wrong-but-passing or wrong-and-crashing code.

#### 1. Bare `context.clearCookies()` → `ReferenceError`

LLM occasionally emits `await context.clearCookies()` (and similar
`browser.*` calls) for "no session cookies" / "in a clean browser"
steps. The Playwright test fixture only injects `page`, so bare
`context`/`browser` is a `ReferenceError` at the first spec line.

**Fix (defence in depth):**
1. New `rewriteBareContext(s)` helper in `src/llm/anthropicClient.ts`
   that maps `\bcontext.X` → `page.context().X` and
   `\bbrowser.X` → `page.context().browser().X`. Applied to
   `customBody` and `assertion.locator` during JSON parse.
2. SYSTEM_PROMPT updated to instruct the LLM to use
   `page.context()` directly. Belt + suspenders.

Conservative rewriter — only matches word-boundary `context.` (so
`pageContext`, `setupContext`, field names with "context" substring
are left alone).

#### 2. English prose slugified into URL regex

Steps like `user remains on login page without any redirect`
were producing `new RegExp("login[-_/]?page[-_/]?without[-_/]?
any[-_/]?redirect")` which never matches a real URL, so the assertion
silently passed (timeout = false-positive pass when running against
the wrong URL).

**Fix:** new `looksLikeProse(target)` heuristic in
`src/transformers/stepNormalizer.ts`. Rules 10 / 11b / N4 / N5e now
call it on the captured page-name target and emit a `// TODO:` with a
clear warning instead of a wrong-but-silent regex when:
- More than 5 whitespace-separated tokens.
- Any of "without", "with", "any", "and", "or", "the", "after",
  "before", "while", "where", "when", "via" appears twice or more.
- Any "redirect" / "redirected" / "redirection" form appears
  anywhere.

The bias is intentionally conservative — when in doubt, abandon the
slug and force the user to supply a real path fragment.

#### 3. `URL contains a path segment 'X'` matched no rule

The LLM dialect "the current URL contains a path segment 'X'"
(verb form of `URL contains 'X'`) didn't match rule 11a's pattern,
which required the quoted value immediately after `contains`. Step
fell through to LLM, LLM then emitted
`page.getByText("X").first().toContainText("X")` — testing the URL
fragment against page TEXT content rather than the browser address
bar. Half-meaningful, totally wrong matcher.

**Fix:** rule 11a's regex extended to accept an optional
`(?:(?:a|the)\s+)?(?:path\s+|url\s+)?(?:segment\s+|fragment\s+|part\s+)?`
between `contains\s+` and the quoted value. All four forms now match:
- `URL contains "X"` (original)
- `Page URL contains the path "X"` (v2.2.2)
- `the current URL contains a path segment "X"` (v2.2.2)
- `URL contains a fragment "X"` (v2.2.2)

All resolve to `expect(page).toHaveURL(new RegExp("X"))`.

#### 4. LLM emitted assertion when the step described user input

Steps like `I enter "MySecret123" as the password` were being emitted
as `expect(...).toBeVisible(...)` instead of `passwordInput.fill(...)`.
Resulting spec asserts the value is visible before any fill happened →
test passes when the value happens to be a substring of any rendered
text on the page.

**Fix:** SYSTEM_PROMPT now explicitly instructs the LLM: when a step's
verb is `enter`, `type`, `fill`, `paste`, `set`, `use`, `supply`,
`provide`, or `login as`, emit a `pomCall` or `customBody` with a
`.fill()`/`.click()` call. Never an assertion.

#### Tests

- `tests/unit/stepMatcher.test.ts` — 6 new tests under
  `v2.2.2 — URL contains 'a path segment X' dialect` and
  `v2.2.2 — prose-as-URL-slug guard`.
- `tests/unit/llm.test.ts` — 2 new tests for `rewriteBareContext` and
  the parser-level `customBody` rewrite.

#### Known limitation (bug #5 from the report — deferred)

`getByText("Congratulations").first()` matched a help-text list item
on the LOGIN page mentioning "Congratulations" rather than the
post-login success banner. This is a locator-scoping problem that's
hard to solve at generation time without knowing the page-state at
runtime. Documented in BDD_REVIEW.md for now; v1.3 roadmap item is
locator scoping via container-aware picker (the locator picker would
prefer a parent scope like `page.locator("main").getByText(...)`
when the field is post-action).

#### Files

- Modified: `src/llm/prompt.ts` (SYSTEM_PROMPT additions),
  `src/llm/anthropicClient.ts` (rewriteBareContext + parser call site),
  `src/transformers/stepNormalizer.ts` (looksLikeProse),
  `src/transformers/stepMatcher.ts` (rule 11a regex extension + prose
  guard in rules 10/11b/N4/N5e),
  `tests/unit/stepMatcher.test.ts` (+6 tests),
  `tests/unit/llm.test.ts` (+2 tests).

#### Migration from 2.2.1

Pure bug fix — no API change. Bump the dep pin to `^2.2.2`.

## [2.2.1] — 2026-05-09

### Fixed — heal Proxy broke `expect(locator).toMatcher(...)` (HIGH, launch-blocker)

bdd2pw 2.2.0's action-time healing wrapped every POM-field Locator in a
`new Proxy(...)` for healable-method interception. Playwright's
`expect(loc).toBeVisible()` (and every other `LocatorMatchers`) does a
private-field probe (`#frame`, `Symbol.toStringTag`, etc.) that doesn't
survive a generic Proxy — so every spec that asserted against a POM
field died synchronously with:

```
Error: toBeVisible can be only used with Locator object
```

100 % test fail rate on any spec calling `expect()` on a POM field.

**Fix:** replaced the Proxy with **direct instance mutation** in
`templates/heal.ts.tmpl` (heal helper bumped to v1.2.1):

```ts
// Before (v1.2): wrap in Proxy → identity check fails
const proxy = new Proxy(original, { get(target, prop) {...} });
return proxy;

// After (v1.2.1): mutate own properties → identity preserved
for (const method of HEALABLE_METHODS) {
  const origFn = (original as any)[method];
  if (typeof origFn !== "function") continue;
  (original as any)[method] = async function (...args) {
    if (healedLocator) {
      return await (healedLocator as any)[method].apply(healedLocator, args);
    }
    try { return await origFn.apply(original, args); }
    catch (err) { /* heal-and-retry, identical to v1.2 */ }
  };
}
return original;
```

The healing logic (POST `/api/v1/heal`, retry with candidate, log
`heal_attempt` / `healed` / `heal_unavailable`) is byte-identical. Only
the wrapping mechanism changed.

#### What this preserves vs v1.2

| Property | v1.2 (Proxy) | v1.2.1 (mutation) |
|---|---|---|
| Action-time healing on `.click`/`.fill`/etc. | ✓ | ✓ |
| Once-cached candidate reused on subsequent calls | ✓ | ✓ |
| `await loc.click()` works | ✓ | ✓ |
| `await expect(loc).toBeVisible()` works | ❌ | ✓ |
| `loc instanceof Locator` | partially | ✓ |
| Private-field probes (`#frame`) | ❌ | ✓ |
| Non-healable methods (`.locator()`, `.first()`) untouched | ✓ | ✓ (prototype delegation) |

#### Files

- Modified: `templates/heal.ts.tmpl` (the `wrapLocatorForHealing`
  function + doc comments at top + version bump v1.2 → v1.2.1).

#### Migration from 2.2.0

Pure bug fix — no API change. Just bump the dep pin to `^2.2.1`.

Cloud-jobs-template runs that were failing 100% on
`expect.toBeVisible can be only used with Locator object` will now go
green (or fail honestly on real test logic). Action-time healing
continues to work the same way for failed `.click()` / `.fill()` /
etc.

## [2.2.0] — 2026-05-08

### Fixed — LLM fallback hung 8+ minutes in cloud-job containers (HIGH, launch-blocker)

A cloud-jobs run with `--llm anthropic` would emit one `scaffold start`
log line and then hang silently until the 8-minute container timeout
killed it. **No diagnostics, no governance hits, no Anthropic completions.**
Disabling `--llm` restored function but reverted every unmatched step to
silent `// TODO:` no-ops — defeating the entire 2.0+ feature.

**Four root causes, all fixed in this release:**

1. **Cache fallback was silent.** When `better-sqlite3`'s native binding
   couldn't load and we degraded to in-memory cache (the v2.0.2 fix
   path), the `error` log event was emitted but the LLM client's `log`
   callback was hard-coded to `() => {}` no-op. Operators couldn't see
   that the cache fell back. **Fix:** scaffold() now wires bdd2pw's
   pino logger into the LLM client's `log` callback. New
   `cache_fallback` LLMLogEvent kind fires once when the SQLite load
   fails. Plus every other event (sanitise start/done, provider call
   start/done, binding parsed, step deadline) now appears in the
   structured scaffold log.

2. **Governance `/sanitize` POST had no timeout.** A wedged sidecar
   would block the entire scaffold indefinitely. **Fix:** undici
   `bodyTimeout` + `headersTimeout` set to 15_000 ms (configurable via
   `--llm-governance-timeout-ms`). On expiry, governance throws and
   the LLM call is REFUSED (fail-closed); the step lands as TODO with
   "(LLM fallback also failed: governance unreachable)".

3. **Anthropic SDK call had no per-call timeout.** The SDK's default
   timeout is 10 minutes — far too long for a scaffold loop with
   dozens of steps. **Fix:** pass `{ timeout: 30_000 }` to
   `anthropic.messages.create(...)` (configurable via
   `--llm-provider-timeout-ms`).

4. **No step-level watchdog around the whole LLM fallback path.** Even
   with #2 and #3 in place, a hang anywhere else (cache lookup stalled
   on disk, governance fetch stalled below the SDK, JSON parse
   pathology) would still deadlock. **Fix:** `matchStepWithLLM` now
   wraps `llm.generateBinding()` in `Promise.race` against a 60_000 ms
   deadline (configurable via `--llm-step-timeout-ms`). On expiry, the
   step lands as TODO with "(LLM fallback also failed: step deadline
   exceeded after Nms)" and the scaffold proceeds to the next step.

#### Acceptance test (production scenario)

A scaffold of a 10-step feature where the governance sidecar deliberately
returns 200 OK after 5 minutes (or never) now finishes in ≤90 seconds
with all 10 steps marked TODO. No 8-minute hangs.

#### New CLI flags

| Flag | Default | Bug-report mapping |
|---|---|---|
| `--llm-step-timeout-ms <n>` | `60000` | Outer step-level watchdog (#4) |
| `--llm-provider-timeout-ms <n>` | `30000` | Anthropic SDK per-call timeout (#3) |
| `--llm-governance-timeout-ms <n>` | `15000` | Governance `/sanitize` timeout (#2) |

### Added — action-time self-healing (Proxy-wrapped Locator) — heal.ts.tmpl v1.2

`healOrThrow(page, opts)` now returns a `Proxy`-wrapped Playwright Locator
instead of the bare `opts.preferred`. The Proxy intercepts every
healable action method (click, fill, check, selectOption, hover, focus,
waitFor, textContent, isVisible, …) and on the FIRST failure for a
given Locator instance:

  1. Logs `heal_attempt` to `artefacts/heal-events.jsonl`.
  2. POSTs `/api/v1/heal` to the configured `SELF_HEALING_URL` with the
     original selector + truncated error message.
  3. If the service returns `{selector, confidence}`, retries the same
     action on `page.locator(selector)`.
  4. On success, logs `healed` and caches the candidate so subsequent
     calls on the SAME Locator instance use it transparently.
  5. On failure (no service, no candidate, or candidate fails too),
     logs `heal_unavailable` and re-throws the ORIGINAL error so the
     test fails honestly.

The proxy adds zero overhead on the happy path — every method call
forwards unchanged; the try/catch only fires when Playwright rejects.

### Added — `scenario_name` on every heal-event JSONL line (P2 Issue 3)

`healOrThrow` now records the current scenario via Playwright's
`test.info().title` whenever it's available (best-effort — falls back
to `null` outside the test lifecycle, e.g. fixture setup). Replaces
the previous "<unknown scenario>" buckets in the TestForge AI
Healings tab.

## [2.1.0] — 2026-05-08

### Changed — wrap every Gherkin step in `await test.step(...)`

bdd2pw used to render each Gherkin step as a leading `// keyword text`
comment followed by a single statement (POM call, assertion, or
`// TODO:` for unmatched). Playwright's JSON reporter could only see the
test as a whole, so the downstream Scenarios tab in TestForge AI showed
a single PASS/FAIL pill per scenario — and cheerfully reported PASS for
scenarios where 4 of 6 steps had silently degraded to TODO no-ops.

Starting with 2.1.0 every binding is emitted as

```ts
await test.step("Given user is on login page", async () => {
  await loginPage.goto();
});
```

Playwright's JSON reporter now emits one entry per step inside
`results[].steps[]`, with `error` populated on failure. This is the
foundation of the **Scenarios tab honesty** feature: the platform UI
can render an expandable per-step table with passed/failed/skipped
pills, and customers see truthful per-step outcomes.

### Added — `[SKIPPED]` prefix on unmatched steps

When no rule, snapshot match, or LLM provider produces a binding for a
Gherkin step (the classic `// TODO: no rule matched` case), the test.step
name is now prefixed with `[SKIPPED] ` and the body remains a no-op
`// TODO:` comment. Playwright sees the step run and pass (the body
does nothing); `pw-to-cucumber.js` detects the `[SKIPPED] ` prefix and
rewrites the cucumber.json status to `skipped` so the Scenarios tab
shows the step in grey instead of green.

### Migration notes

- POM instantiation (`const loginPage = new LoginPage(page);`) stays
  OUTSIDE any test.step wrapper — it's scaffolding, not part of the
  Gherkin scenario.
- Existing `// keyword text` comment lines are GONE. Tools/CI checks
  that grep for `// When user enter ...` should look for
  `await test.step("When user enter ..."` instead.
- Test rendering is otherwise byte-identical post-dedent: each
  binding's existing TS line(s) are now indented one extra level
  inside the `async () => { ... }` arrow.

## [2.0.2] — 2026-05-08

### Fixed — cache-load failure aborted entire LLM fallback (HIGH, launch-blocker)

When `better-sqlite3`'s native binding failed to load (the classic
`NODE_MODULE_VERSION` mismatch in cloud-jobs runs — Playwright base
image with Node 18 trying to use a Node 22-prebuilt binary), bdd2pw
2.0.0 / 2.0.1 silently aborted **the entire `--llm` feature**:

- LLM provider was never called.
- Counter showed `0 successful / 0 attempted`.
- Every unmatched step landed as a `// TODO:` with the cache-load
  error in the warning text.

**Root cause:** `openSqliteCache` only wrapped `require("better-sqlite3")`
in try/catch. The actual native binding loads when the SQLite
constructor runs (`sqlite(cachePath)`), and THAT call's failure escaped
the catch, propagated up through `ensureCache()` → `generateBinding()`
→ `matchStepWithLLM`, and was caught only by the outer "LLM fallback
threw" annotation. The fallback in-memory cache never got installed.

**Fix:** the try/catch in `src/llm/cache.ts` now wraps the FULL SQLite
setup — `require`, `ensureDir`, constructor call, pragma, schema, all
prepared statements. ANY failure falls back to `InMemoryCache`. The
function now returns `{ cache, persistent, fallbackReason }` so callers
can surface the degradation once per scaffold instead of once per step.

```ts
// Before (2.0.0/2.0.1):
let sqlite: any;
try { sqlite = require("better-sqlite3"); } catch { return new InMemoryCache(); }
const db = sqlite(cachePath);  // ← ESCAPED THE CATCH ON NATIVE BINDING FAILURE

// After (2.0.2):
try {
  const sqlite = require("better-sqlite3");
  await fs.ensureDir(...);
  const db = sqlite(cachePath);
  db.pragma(...); db.exec(...);
  // ... full setup ...
  return { cache: realCache, persistent: true };
} catch (err) {
  return { cache: new InMemoryCache(), persistent: false, fallbackReason: err.message };
}
```

### Added — cache-fallback warning surfaced in BDD_REVIEW.md

When the SQLite cache falls back to in-memory, scaffold() now adds a
`[warn]` review item with the underlying reason and a remediation
suggestion (`npm rebuild better-sqlite3 --build-from-source`).
Operators can see at a glance that the cache isn't durable for this
run, instead of silently re-paying full LLM cost on every retry.

```
[warn] LLM cache backend unavailable — fell back to in-memory cache
       for this run. Underlying reason: The module ... was compiled
       against a different Node.js version using NODE_MODULE_VERSION
       127. This version of Node.js requires NODE_MODULE_VERSION 115.
       Bindings won't persist across runs; every scaffold pays full
       LLM cost.
       [suggestion] Run `npm rebuild better-sqlite3 --build-from-source`
       in the consumer repo, OR ensure the prebuild matches the
       runtime Node version (NODE_MODULE_VERSION).
```

The warning fires ONCE per scaffold (not per LLM call) — `cachePersistent`
is cached on the AnthropicLLMClient after the first `ensureCache()` call.

### Added — `LLMClient.cacheBackendPersistent()` and `cacheBackendFallbackReason()`

Two new optional methods on the `LLMClient` interface. The scaffold
review-item generator uses them to drive the warning above. Mock LLM
clients in user tests don't need to implement them (optional).

### Tests

- New: `tests/unit/cacheGracefulDegradation.test.ts` — three cases:
  - `better-sqlite3` mocked to throw the exact NODE_MODULE_VERSION
    error from production. Asserts: openSqliteCache returns
    `persistent: false`, the cache is `InMemoryCache`, fallbackReason
    is populated and is a single line.
  - The fallback InMemoryCache supports get/set/size/close normally.
  - `:memory:` short-circuit still works (no SQLite load attempt).

### Files

- Modified: `src/llm/cache.ts` (try/catch broadened; new `OpenCacheResult`
  return shape), `src/llm/anthropicClient.ts` (cache fallback state
  tracking + new accessors), `src/llm/types.ts` (interface additions),
  `src/index.ts` (review-item warning).
- New: `tests/unit/cacheGracefulDegradation.test.ts`.

### Production impact

Before 2.0.2, any environment where `better-sqlite3` couldn't load the
native binding got **0% LLM coverage** despite paying for the API key,
the governance sidecar, and the deployment plumbing. After 2.0.2, the
LLM works in the same environment with bindings stored in-memory for
the duration of the scaffold run. Cache durability across runs is the
only thing lost; cost goes up but nothing breaks.

### Migration from 2.0.x

Pure bug fix — no API change. Just bump the dep pin.

After 2.0.2 lands, cloud-jobs-template can drop the `npm rebuild
better-sqlite3 --build-from-source` workaround (still useful for
performance — re-running the same .feature gets free cache hits — but
no longer required for correctness).

## [2.0.1] — 2026-05-08

### Fixed — multi-line LLM errors broke `.spec.ts` parse (HIGH)

A multi-line error message bubbling up from the LLM fallback was being
embedded into a `// TODO: ...` single-line comment without escaping, so
only the first line carried the `//` prefix and lines 2-N became parsed
as TypeScript. Result: `SyntaxError: Missing semicolon`, zero tests
collected.

**Reproduction (from cloud-jobs-template):**

1. Playwright base image with Node 18 (`NODE_MODULE_VERSION` 115).
2. `better-sqlite3@^11.0.0`'s npm-published prebuild targets Node 22
   (`NODE_MODULE_VERSION` 127) — incompatible.
3. The cache backend throws on load with a 5-line error.
4. That error string flows into a `// TODO:` comment.
5. The 4 trailing lines fall outside the comment → spec is unparseable.

**Fix:** new `flattenForComment(s: unknown): string` helper in
`src/utils/commentSafe.ts`. Collapses CR/LF runs into ` | ` separators,
trims, returns a single-line string safe for embedding inside a
`// ...` TS comment.

Applied at three sites:

1. `src/llm/llmStepMatcher.ts` — when LLM `result.error` is non-null.
2. `src/llm/llmStepMatcher.ts` — when `generateBinding()` itself throws.
3. `src/emitters/facade.ts` — defensively, before EVERY `// TODO:` line
   gets emitted. This is the belt-and-suspenders catch — any future code
   path that ever puts a multi-line warning into `StepBinding.warning`
   is also covered.

```ts
// Before:
out.push(`// TODO: ${b.warning ?? "no rule matched this step"}`);
// After:
const safeWarning = flattenForComment(b.warning ?? "no rule matched this step");
out.push(`// TODO: ${safeWarning}`);
```

### Fixed — LLM call counter only counted successes

`LLM fallback: 0 provider call(s) made` was being logged even when the
fallback attempted (and failed) on every step. Counter only incremented
on a parsed binding. Operators couldn't tell from the scaffold log
whether the LLM was being called at all.

**Fix:** new `attemptsCounter` increments BEFORE the `await` to provider.
Budget enforcement now runs against attempts (so a run hitting 50
consecutive failures stops, instead of looping forever). The scaffold
review-item line now reads:

```
LLM fallback: 7 successful / 9 attempted (2 failed), max 50. Cache hits counted as 0.
```

`LLMClient.callsAttempted()` is a new optional method on the interface;
older callers keep working unchanged.

### Tests

- New: `tests/unit/commentSafe.test.ts` — 8 cases including the exact
  better-sqlite3 mismatch error from the cloud-jobs report.
- Extended: `tests/unit/llm.test.ts` — two new cases that script
  multi-line errors through both the `result.error` path and the
  `throw` path; assert the resulting `StepBinding.warning` has zero
  newlines.

### Files

- New: `src/utils/commentSafe.ts`, `tests/unit/commentSafe.test.ts`.
- Modified: `src/llm/llmStepMatcher.ts`, `src/llm/anthropicClient.ts`,
  `src/llm/types.ts`, `src/emitters/facade.ts`, `src/index.ts`,
  `tests/unit/llm.test.ts`.

### Migration from 2.0.0

Pure bug fix — no API change. Just bump the dep pin.

## [2.0.0] — 2026-05-08

### Added — LLM fallback for unmatched steps

When a Gherkin step doesn't match any of bdd2pw's 30 deterministic rules,
v2.0 can defer to an LLM (Anthropic Claude) to produce the binding instead
of dropping to TODO. Off by default — opt in with `--llm anthropic`.

#### Why a major version bump

This is the largest feature shipped since v1.0.0. Existing flags and
emitter shapes are unchanged (no breaking API), but adding LLM coverage
fundamentally changes what bdd2pw is: a deterministic scaffolder with an
optional probabilistic safety net. The semver impact is more honest as a
major bump than as 1.2.0.

Existing rule-based behaviour is **identical** when `--llm` is off, so
upgrading from 1.1.7 → 2.0.0 without `--llm` is a true no-op.

#### How it works

```
                   matchStep (rules) ─┐
                                      ├─→ binding ✓ (no LLM call)
                                      │
unmatched step ────────────────────────┤
                                      │
                   matchStepWithLLM ──┴─→ cache lookup
                                              │
                                              ├─→ hit  → cached binding ✓
                                              │
                                              └─→ miss → governance /sanitize
                                                            │
                                                            ├─→ Anthropic API
                                                            │     (temp=0,
                                                            │      JSON output)
                                                            │
                                                            ├─→ parse → StepBinding ✓
                                                            │
                                                            ├─→ cache
                                                            │
                                                            └─→ append to
                                                                artefacts/
                                                                candidate-rules.jsonl
```

Every successful LLM-binding is logged to
`<repo>/artefacts/candidate-rules.jsonl` so a separate offline review
pipeline can propose new deterministic rules. **Auto-write back into
`stepMatcher.ts` is deferred to v2.1** — for v2.0 the LLM is a runtime
overlay, never a code generator for the matcher itself. The review queue
keeps a human in the loop on regex changes.

#### New CLI flags

| Flag | Purpose | Default |
|---|---|---|
| `--llm anthropic` | Enable LLM fallback (provider). v2.0 ships only Anthropic; OpenAI/Gemini in v2.1+. | off |
| `--governance-url <url>` | ai-governance sidecar — sanitises prompts before they leave the perimeter. Fail-closed. | http://localhost:4900 |
| `--llm-model <model>` | Override Anthropic model. | claude-sonnet-4-6 |
| `--llm-max-calls <n>` | Cost guardrail per scaffold. Cache hits don't count. | 50 |
| `--llm-cache <path>` | SQLite cache file. Pass `:memory:` for one-shot. | `<repo>/.bdd2pw/llm-cache.sqlite` |
| `--llm-skip-governance` | Test-only escape hatch. Production runs MUST keep this off. | false |

The `--governance-url` default changed from `http://localhost:8004` (the
SCOPE.md guess) to `http://localhost:4900` (the actual port the sidecar
runs on per `ai-governance/service/app.py`).

#### Cost / determinism guardrails (must-have)

- **SQLite cache** keyed by `hash(model + step text + POM signature)`. Same
  inputs across runs return the same binding — cost goes to zero on
  re-runs, plus determinism is restored despite the LLM being
  non-deterministic by nature.
- **Max-calls guard** stops a single scaffold from spending more than the
  configured budget. Default 50.
- **Temperature 0** at the provider call site — same input → same output
  within Anthropic's deterministic guarantee.
- **Soft-fail.** Any LLM error (rate limit, network, malformed JSON,
  governance unreachable) returns the original rule-matcher warning with
  the LLM error appended. The scaffold completes; the affected step lands
  as `// TODO` in the spec.

#### Governance integration

Per SCOPE FR-10, the `ai-governance` sidecar's `/sanitize` endpoint
scrubs every LLM prompt before it leaves the perimeter. v2.0
**fail-closed** — if the sidecar is unreachable, the LLM call is REFUSED
and the step falls back to TODO. We don't leak unsanitised payloads.

A test-only `--llm-skip-governance` flag exists for unit tests where the
prompt is synthetic and the sidecar isn't running. Production must NEVER
use it.

#### What `candidate-rules.jsonl` looks like

```jsonl
{"ts":"2026-05-08T11:42:00Z","scaffoldId":"scaffold-1715169720000-x7k2","stepText":"the user activates the boost mode","stepKeyword":"When","binding":{"step":{"keyword":"When","text":"the user activates the boost mode"},"pomCall":{"page":"loginPage","method":"boostButton.click","args":[]}},"pomSignature":{"className":"LoginPage","fieldNames":["usernameInput","passwordInput","boostButton"],"methodNames":[]},"provider":"anthropic","model":"claude-sonnet-4-6","fromCache":false}
```

The offline review pipeline (separate repo, not part of bdd2pw) consumes
these to propose new rules via PR.

#### What's NOT in v2.0

- **OpenAI / Gemini providers** — v2.1.
- **Auto-write rules back to `stepMatcher.ts`** — v2.1+. Risk of regex
  collisions with existing rules; needs a corpus and a regression-test
  framework first. Review queue is the safe interim.
- **LLM streaming responses** — bindings are tiny (a few hundred tokens),
  no need.
- **Multi-tenant key management** — single API key per process via
  `ANTHROPIC_API_KEY` env var.
- **Auto-promote frequently-cached entries to deterministic rules** —
  v2.1 stretch.

#### Files

- New: `src/llm/types.ts`, `src/llm/prompt.ts`, `src/llm/cache.ts`,
  `src/llm/candidateRules.ts`, `src/llm/governanceClient.ts` (replaces
  Phase-4 stub), `src/llm/anthropicClient.ts`,
  `src/llm/llmStepMatcher.ts`, `src/llm/index.ts`.
- New: `tests/unit/llm.test.ts` — MockLLMClient + parseBindingJson +
  matchStepWithLLM coverage.
- Modified: `src/types.ts` (`ScaffoldOptions.llmConfig`), `src/cli.ts`
  (5 new flags + actual wiring), `src/index.ts` (scaffold() now async-iterates
  steps when an LLM client is present).

#### Migration from 1.1.x

Upgrade is no-op when `--llm` is unset. The legacy top-level `llm` field
on `ScaffoldOptions` is kept for backwards compatibility — passing
`{ llm: "anthropic" }` to the programmatic API now wires up a real LLM
client (it was previously a no-op).

To enable in cloud-jobs-template:

```bash
bdd2pw scaffold ./feature.feature \
  --url https://app.example.com \
  --page LoginPage \
  --repo ./out \
  --llm anthropic \
  --governance-url http://localhost:4900
```

Make sure `ANTHROPIC_API_KEY` is set in the runner's environment.

## [1.1.7] — 2026-05-07

### Fixed — N5d 'is on page "URL"' (no 'at') fell through to TODO

LLM produces three variants of the same Background-style precondition:

```
Given the user is on the login page                                   ← matched (N5d, 1.1.4)
Given the user is on the login page at "https://example.com/login"    ← matched (N5d, 1.1.3)
Given the user is on the login page "https://example.com/login"       ← TODO (1.1.6)
```

The third form — quoted URL appended directly without the word "at" — was
dropping to TODO. No correctness impact in practice (cloud-jobs-template
injects a clean `Given I am on the login page` Background at the top of
every feature, which matched rule 1 → goto), but it filled
`BDD_REVIEW.md` with noise that obscured real issues.

Fix: inside N5d's optional URL group, the word "at" is now also optional:

- Before: `(?:\s+at\s+["']([^"']+)["'])?`
- After:  `(?:\s+(?:at\s+)?["']([^"']+)["'])?`

All three forms above resolve to `goto()`.

### Tests

- `tests/unit/stepMatcher.test.ts` +1 test:
  `the user is on the login page "URL"` → goto.
  Existing `at "URL"` and bare-page tests still pass (regression).

## [1.1.6] — 2026-05-07

### Fixed — subject-less 'Enter "X" in the field' fell through to TODO

Rule 2a (Input with explicit value + field) required a `${SUBJ}` prefix
(`I` / `User` / `the user`). Cloud-jobs-template runs against the LLM
stack with cache OFF surfaced subject-less variants like:

```
When Enter 'student' in the username field
And  Enter 'Password123' into the password field
```

These hit no rule and silently passed (no fill, no failure). Same fix
shape as v1.1.5 applied to rule 2b — wrap `${SUBJ}` in
`(?:${SUBJ}\s+)?` so all four shapes match equivalently.

| Form | Status before 1.1.6 | Status after 1.1.6 |
|---|---|---|
| `I enter "alice" into the username field`   | ✅ rule 2a | ✅ rule 2a |
| `User enters "alice" into the username field` | ✅ rule 2a | ✅ rule 2a |
| `Enter 'alice' in the username field`         | ❌ TODO    | ✅ rule 2a |
| `Enter "alice" into the password field`       | ❌ TODO    | ✅ rule 2a |

### Fixed — descriptive parentheticals leaked into URL slug regexes

Rules 10 (remains-on), 11b (redirected-to), N4 (URL doesn't change),
and N5e (NOT redirected away) all slugify a captured page-name
description into a URL regex. Production runs hit:

```
Then User is redirected to logged-in page (URL changes away from login page)
And  user remains on login page (URL does not change away from login page)
```

The end-anchor `(?: page)?$` in those rules doesn't fire when the string
ends in `)`, so the entire parenthetical was being captured as part of
the description. Slug became
`/logged-in[-_/]?page[-_/]?\(URL[-_/]?changes[-_/]?away.../`
which never matches a real URL — assertion silently failed in a way that
cucumber reported as pass-with-warning rather than actionable failure.

Added `stripParentheticals()` helper and `cleanSlugTarget()` combiner
that strips parentheticals + articles + trailing ` page`, applied to
all four affected rules. Rule 11a (`(URL contains 'X')`) still runs
first and still extracts authoritative URL fragments — only descriptive
parentheticals fall through to the cleaned slugifier.

### Tests

- `tests/unit/stepMatcher.test.ts` +7 new tests under
  `v1.1.6 — subject-less 'Enter ...'` and
  `v1.1.6 — parenthetical prose in URL slug rules`:
  - subject-less `Enter 'X' in the username field`
  - subject-less `Enter "X" into the password field`
  - regression: subject-prefixed `I enter "X" in ...` still matches
  - rule 11b: parenthetical stripped, slug = `logged-in`
  - rule 10: parenthetical stripped, slug = `login`
  - rule N5e: parenthetical stripped, slug = `login`
  - regression: rule 11a still wins for authoritative parentheticals

### Why this matters

Today's cloud-jobs-template runs went 14/14 → 2/8 between two
consecutive runs of the same job because the LLM picked different
phrasings (`in` vs `into`) and added descriptive parentheticals to
redirect assertions. Pairing this release with TCG temperature=0 and
re-enabled response cache should stabilise pass-rate run-to-run.

## [1.1.5] — 2026-05-05

### Fixed — subject-less compact 'enters password "X"' form

LLM produces compact verb-first input forms freely:
```
And enters password "Password123"
When enters username "alice"
And types the password "secret"
```

Rule 2b previously required a `${SUBJ}` prefix (`I` / `User` / `the user`).
The compact form was hitting TODO. Rule 2b's SUBJ is now optional via
`(?:${SUBJ}\s+)?`, so all four shapes match the same way:

| Form | Status before 1.1.5 | Status after 1.1.5 |
|---|---|---|
| `I enter username "alice"` | ✅ rule 2b | ✅ rule 2b |
| `User enters username "alice"` | ✅ rule 2b | ✅ rule 2b |
| `the user enters username "alice"` | ✅ rule 2b | ✅ rule 2b |
| `enters password "Password123"` | ❌ TODO | ✅ rule 2b |
| `And enters username "alice"` | ❌ TODO | ✅ rule 2b |

#### Why this is a one-line change

The fix is purely the regex prefix:
- Before: `^${SUBJ} (?:enter|enters|...) (?:the )?(.+?) ["']([^"']*)["']$`
- After:  `^(?:${SUBJ}\s+)?(?:enter|enters|...) (?:the )?(.+?) ["']([^"']*)["']$`

The build function is unchanged — same `fillFieldBinding(...)` flow.
Existing rule 2a (`I enter "X" into the field`) still claims its territory
because its pattern has `["']<value>["']` early; the subject-less compact
form ends with the value, which only matches rule 2b's structure.

#### Known limitation (deferred)

The vague form `user enters valid password` (no quoted value) is still a
TODO. Without a value, we can't generate a working `.fill()` call. A human
has to provide the credentials. This is a generation-input gap, not a rule
gap — adding a TODO with explanatory comment would be misleading.

#### Tests

- `tests/unit/stepMatcher.test.ts` +4 new tests under
  `v1.1.5 — subject-less 'enters <field> "V"'`:
  - subject-less `enters password "X"`
  - subject-less `enters username "X"`
  - regression: subject-prefixed `User enters username "X"` still matches
  - subject-less `types the password "X"` (alt verb + article)

#### Files

- Modified: `src/transformers/stepMatcher.ts` (rule 2b regex prefix only).
- Modified: `tests/unit/stepMatcher.test.ts` (+4 tests).

## [1.1.4] — 2026-05-05

### Fixed — article-leak in URL slugs + N5d without URL

A run of `R-5D89B426-001.feature` on bdd2pw 1.1.3 cut failures from 6 → 2,
but two real bugs remain:

#### 1. English articles leak into URL regex slugs

**Symptom:** `Then the user is redirected to a logged-in page` →
emitted regex `/a[-_/]?logged-in/` → fails against
`https://practicetestautomation.com/logged-in-successfully/` because the
URL has no "a" before "logged-in".

**Root cause:** rule 11b (and rules 10, N4, N5e) capture the page-name
description and slugify it. The capture preserves English articles
("a", "an", "the") if they're not stripped by the rule's `(?:the )?`
prefix — which only handles "the".

**Fix:** new `stripArticles(s)` helper removes leading/internal/trailing
"a"/"an"/"the" tokens before slugifying. Applied to rules 10, 11b, N4,
N5e — every rule that converts a description to a regex slug.

```ts
// Before:    "redirected to a logged-in page" → "a[-_/]?logged-in"
// After:     "redirected to a logged-in page" → "logged-in"  ✓ matches /logged-in-successfully/

// Before:    "remain on a login page" → "a[-_/]?login"
// After:     "remain on a login page" → "login"  ✓
```

#### 2. N5d required `at "URL"` suffix

**Symptom:** 6 TODOs for `Given the user is on the login page` (no URL).
N5d's pattern from 1.1.3 mandated `at "URL"`. LLM produces both forms.

**Fix:** extended N5d pattern — `at "URL"` is now optional. Both
`Given the user is on the login page` and
`Given the user is on the login page at "URL"` map to `goto()`.

#### Tests

- `tests/unit/stepMatcher.test.ts` +5 new tests across 2 describe blocks
  (3 article-stripping cases + 2 N5d optional-URL cases).

#### Production impact

The 2 remaining failures from R-5D89B426-001 (`toHaveURL` timeouts on
`/a[-_/]?logged-in/`) and the 6 TODOs (`Given the user is on the login
page`) are both eliminated. Repin cloud-jobs-template to 1.1.4 to verify.

#### Files

- Modified: `src/transformers/stepMatcher.ts` (+stripArticles helper,
  applied to rules 10/11b/N4/N5e; N5d pattern extended).
- Modified: `tests/unit/stepMatcher.test.ts` (+5 tests).

## [1.1.3] — 2026-05-05

### Fixed — production failure modes from cloud-jobs run on 1.1.2

A run of `R-5D89B426-001.feature` on bdd2pw 1.1.2 produced **6 test failures**
across 12 scenarios (Chromium + Firefox), with three distinct root causes —
all in synthesised locators when the POM lacked the field. 1.1.3 is a
correctness fix release: no new dialect coverage, but the assertions we
already emit now actually work against real pages.

#### 1. Cross-role synthesis (button-vs-link)

**Symptom:** `await expect(page.getByRole("button", { name: "Logout" })).toBeVisible()`
times out because the page has `<a>Log out</a>` (a link, not a button).

**Fix:** new helper `synthRoleNameLocator(pageVar, name)` emits
```ts
page.locator("a, button, [role='button'], [role='link']")
    .filter({ hasText: new RegExp("^L\\s*o\\s*g\\s*o\\s*u\\s*t$", "i") })
    .first()
```
This handles both:
- **Role mismatch** (LLM says "button", page uses `<a>` or vice versa).
- **Spelling variance** (LLM writes "Logout", page renders "Log out") via a
  flexible regex with `\s*` between every character.

Applied to N6 (visibility) and N7 (negative visibility) when synthesising.
POM-field references stay unchanged (the picker already produces correct
locators from the snapshot).

#### 2. Strict-mode violations everywhere

**Symptom:** `await expect(page.getByText("Your username is invalid")).toBeVisible()`
fails with `strict mode violation: ... resolved to 2 elements` because the
text appears in BOTH `<div id="error">` AND a `<b>` repeat highlight.

**Fix:** every synthesised text locator now ends in `.first()`:
- N5b page-level text → `getByText("X").first()`
- N5 / N5c severity-message fallback → `getByText("V").first()`
- N7 success / generic fallback → `getByText(desc).first()`
- N7 error fallback → `getByRole("alert").first()`

POM-field references untouched (POM fields are unique by construction).

#### 3. New rules N5d + N5e — `is on page at URL` / negative redirect

**Symptom:** 7 TODOs in BDD_REVIEW for `Given the user is on the login page
at "URL"` (Background-style precondition with embedded URL) and 1 TODO for
`And the user is NOT redirected away from the login page`.

**Fix:** two new rules.

| # | Pattern | Emits |
|---|---|---|
| N5d | `<subject> is/are/am on (the )? <X> page at 'URL'` | `goto()` (Background handles real navigation; this is narrative context) |
| N5e | `<subject> is/are/am NOT redirected (away from\|from) (the )? <X> page` | `toHaveURL(<slug>)` (URL still contains page name → still on page) |

#### Helpers (internal)

- `flexibleNameRegex(name)` — builds `new RegExp("^X\\s*Y\\s*Z$", "i")` from
  a descriptive name. Used by N6/N7 synthesis.
- `synthRoleNameLocator(pageVar, name)` — cross-role + flexible text filter.
- `synthFlexibleTextLocator(pageVar, text)` — `getByText("X").first()`.

#### Total rule count

26 → **30** (N5d, N5e new; N5b, N5c, N5, N6, N7 strict-mode-fixed).

#### Tests

Existing unit + e2e tests still pass — the synthesis changes don't affect
test pom fixtures (POM fields are present, so synthesis branches don't fire).
The fixes apply at runtime against real pages with non-trivial DOM.

#### Production impact

After 1.1.3 + repin, the same `R-5D89B426-001.feature` run that produced 6
failures on 1.1.2 should produce 0 failures (or surface real bugs in the
test design — neither the page nor the test was at fault for the 1.1.2
failures, they were synthesis bugs).

#### Files

- Modified: `src/transformers/stepMatcher.ts` (+3 helpers, +2 rules N5d/N5e,
  N5/N5b/N5c/N5e/N6/N7 fallbacks all updated to use helpers).

## [1.1.2] — 2026-05-05

### Fixed — second batch of LLM-narrative dialect gaps

A real cloud-jobs run of `R-5D89B426-001.feature` on bdd2pw 1.1.1 produced
**11 unmatched warnings** across 4 scenarios — six new patterns the LLM
service is generating that 1.1.1's 22 rules don't cover. All 12 tests
"passed" but most assertions were silent TODOs. Same false-positive issue
as before 1.1.1 fixed it for the first batch.

1.1.2 closes the second batch with **+4 new rules + extensions to N2/N6**.
Total rule count: **22 → 26**.

#### New / extended rules

| # | Pattern | Emits |
|---|---|---|
| N1.5 | `[Given\|And] the <X> page is (displayed\|loaded\|shown\|visible\|present)` | `goto()` (Background-style precondition that drops the navigation verb) |
| N2.5 | `<subject> leaves the <X> field empty (do not type anything)` | `// intentionally left empty: <X>` (subject-prefixed variant of N2) |
| N5b | `the page (displays\|contains\|shows) [the message] 'X'` | `page.getByText("X").toBeVisible()` (page-level text assertion) |
| N5c | `an <severity> message containing 'V' is displayed` | `toContainText("V")` against severity-aware field (error/success) |
| N6 ext | `a Logout button is visible` (unquoted role+name) | `toBeVisible` against POM field, synthesises `getByRole` fallback |

#### Why 4 rules + 2 extensions, not 6 fresh rules

- N2 already handled `Leave the X field empty`; adding subject prefix
  (`<subject> leaves`) was a small extension in front of the existing pattern.
- N6 already handled quoted `"X"` button visibility; adding a second
  capture branch for unquoted names reused the same build path.

Both extensions are fully backwards-compatible — every step that matched in
1.1.1 still matches the same way in 1.1.2.

#### Tests

- Extended `tests/unit/stepMatcher.test.ts` with 5 new describe blocks (~10
  test cases) covering each new pattern + edge cases (POM field present
  vs synthesised fallback, unquoted vs quoted, severity dispatch).

#### Production impact

The cloud-jobs run that surfaced these gaps was hitting:
- `Given the login page is displayed` (Background, every scenario × 4)
- `When the user leaves the username field empty` (TC-003)
- `And the page displays "Logged In Successfully"` (TC-001)
- `Then the page contains the message "X"` (Outline rows × 3)
- `Then an error message containing "X" is displayed` (TC-002)
- `And a Logout button is visible` (TC-001)

After 1.1.2 + repin, all six patterns produce real assertions instead of
silent TODOs. TC-001 → genuine end-to-end check; TC-002/3/4 → actual error
display assertions instead of silent passes.

#### Files

- Modified: `src/transformers/stepMatcher.ts` (+4 rules, N2 + N6 extended).
- Modified: `tests/unit/stepMatcher.test.ts` (+5 describe blocks).
- Doc bump 22 → 26 across `README.md`, `docs/SCOPE.md`, `docs/STATUS.md`.

## [1.1.1] — 2026-05-05

### Fixed — LLM-narrative Gherkin dialect

Real test-case-generation services (cloud-jobs-template) produce more
verbose, subject-less Gherkin than hand-authored suites. Before 1.1.1, six
out of nine steps in a typical TC-001 (Successful login) fell through to
`// TODO`. Result: forms didn't get filled, Submit clicked an empty form,
URL never changed, `toHaveURL` timed out — the test reported as failed
honestly. Worse, the negative scenarios (TC-002/3/4) reported as **passed**
because every assertion was a silent no-op TODO.

1.1.1 adds **7 new step-matcher rules** plus the
`examples/llm-narrative-login/` regression fixture (locked from a real
production run, `j-20f3defc3044f7ec`).

#### New rules

| # | Pattern | Emits |
|---|---|---|
| N1 | `Locate the X (input)? field and (enter\|type\|fill) 'V'` | `<field>.fill("V")` via stripUiSuffix + findField |
| N2 | `Leave the X field empty (do not type anything)` | `// intentionally left empty: <X>` (explicit comment) |
| N3 | `Observe ...` / `Note ...` | `// observation: <X>` |
| N4 | `URL does (not\|n't) change (to <description>)?` | `not.toHaveURL(new RegExp("<slug>"))` |
| N5 | `... such as 'V'` / `... (e.g., 'V')` / `... indicating 'V'` / `... like 'V'` | `toContainText("V")` against error/success field |
| N6 | `A 'X' (button\|link\|...)? is visible on the page` | `toBeVisible` against POM field, fallback to synthesised `getByRole(role, { name: 'X' })` |
| N7 | `No 'X' (button\|...)? appears` / `No <noun> are/is displayed` | `not.toBeVisible` against POM field, fallback to synthesised role/text locator |

`Navigate to <URL>` is already handled by rule 1 (the optional SUBJ prefix
accepts subject-less variants); `Click the 'X' button` is already handled
by rule 3. Both verified against the LLM fixture.

Total rule count: **15 → 22** deterministic patterns.

#### Helper: `findFieldByDescription`

New module-private helper in `stepMatcher.ts`. Strips trailing UI-element
words (`input field`, `field`, `box`, `element`, ...) from a description
then defers to `findField` with the appropriate suffix preferences. Used
by rules N1, N6, N7. Pure deterministic, no fuzzy matching.

#### Per design call (4): negative assertions never drop to TODO

For `No 'X' button appears` / `No error messages are displayed` / `A 'X' is
visible`, when the POM has no matching field, the rule **synthesises** a
`getByRole`/`getByText` locator from the description rather than emitting
`// TODO`. This turns false-positive passes (silent no-op TODOs) into
honest assertions that actually exercise the page.

Caveat: synthesised locators can be over-permissive (e.g.
`getByRole('button', { name: 'Log out' })` will match a logout link with
`role="button"` aria attribute even if the page layout differs from the
fixture). When this matters, hand-edit the spec — the rule report flags
none of these synthesises as warnings, so they're invisible to the report.

#### Tests

- New e2e: `tests/e2e/llmNarrativeLogin.test.ts` — locks the
  `examples/llm-narrative-login/` fixture as a regression. Asserts:
  - 0 warning-level review items (every step matches a rule).
  - All 4 scenarios produce real fills/clicks (no TODOs).
  - The new rules emit the expected matchers (`not.toHaveURL`,
    `toContainText`, `toBeVisible`, etc.) against the right locators.
- Extended unit tests: `tests/unit/stepMatcher.test.ts` — one `describe`
  block per new rule covering subject-less variants, edge cases, and
  POM-vs-synthesised-locator branching.

#### Files

- New: `examples/llm-narrative-login/{login.feature, snapshot.json, README.md}`.
- New: `tests/e2e/llmNarrativeLogin.test.ts`.
- Modified: `src/transformers/stepMatcher.ts` (+7 rules, +stripUiSuffix,
  +findFieldByDescription).
- Modified: `tests/unit/stepMatcher.test.ts` (+~16 tests across 7 describe blocks).

#### Migration notes

Pure additive — no existing rule changed semantics. Specs that already
matched 15 rules continue to match the same way. The 7 new rules **only**
fire on patterns that previously produced `// TODO` warnings, so existing
fixtures (`practice-test-login`, `cms-login`) regress to zero diff.

If you have a cloud-jobs-template pinned to 1.1.0, bump to 1.1.1 and
re-run any failing TC-001-style scenario — fills should now be real.

## [1.1.0] — 2026-05-05

### Added — `--self-healing` flag (scaffold-level integration)

Optional integration with the local `self_healing_stage_services` pipeline
([source](https://github.com/...)). When enabled, generated POMs register
every locator with the offline self-heal pipeline so the model knows which
locators each test references.

**Scope of v1.1.0** — registration + JSONL logging only. **Action-time
healing is v1.2** (see "Deferred" below).

#### What `--self-healing` does

- New CLI flag: `bdd2pw scaffold ... --self-healing` (off by default).
  Programmatic API: `scaffold({ ..., selfHealing: true })`.
- Plumbs `selfHealingShim: true` to `@vijaypjavvadi/pw-emit`'s
  `emitPageObject`. Emitted POMs now wrap every locator initialiser:

  ```ts
  // Before (default):
  this.usernameInput = page.getByLabel("Username");

  // With --self-healing:
  this.usernameInput = healOrThrow(page, {
    preferred: page.getByLabel("Username"),
    context: { page: "LoginPage", name: "usernameInput" },
  });
  ```
- New scaffolder branch generates **`lib/heal.ts`** in the target repo —
  a self-contained TypeScript helper that:
  - Exports `healOrThrow(page, { preferred, context })` matching pw-emit's
    contract.
  - Registers every locator creation event to
    **`artefacts/heal-events.jsonl`** for the offline self-heal pipeline
    (`E:\EB1A_Research\self_healing_stage_services`) to consume.
  - Optional fire-and-forget heartbeat to `${SELF_HEALING_URL}/api/v1/register`
    when the env var is set. Best-effort — failures are silent.
  - Honours `HEAL_DISABLE=1` for CI runs that don't want the artefact noise.
  - Honours `HEAL_EVENTS_PATH` to override the JSONL path.
- Patches the generated `tsconfig.json` with a path alias:
  ```jsonc
  "compilerOptions": {
    "baseUrl": ".",
    "paths": { "@platform/sdk-self-healing": ["./lib/heal"] }
  }
  ```
  so the POM's `import { healOrThrow } from "@platform/sdk-self-healing"`
  resolves to the local helper. No external SDK dependency.
- Creates `artefacts/.gitkeep` so the JSONL output directory exists on a
  fresh checkout.

#### What `--self-healing` does NOT do (v1.2 scope)

**Action-time healing.** When `await loginPage.usernameInput.click()` fails
because the locator no longer matches, this v1.1 helper will not catch the
failure, POST `/api/v1/heal`, and retry with the suggested locator. That
requires a Locator-wrapping proxy that intercepts every action method
(`.click`, `.fill`, `.check`, `.selectOption`, `.hover`, `.focus`,
`.textContent`, `.innerText`, `.getAttribute`, `.isVisible`,
`.waitForSelector`, ...).

The existing self-healing SDK (`self_healing_stage_services/sdk/playwright/self_healing_page.js`)
does this — but for *string-selector*-based test code (`page.fill('#username', ...)`).
pw-emit's POMs use Locator objects, so the v1.2 wrapper has a different
shape. Tracked for v1.2.

In the meantime, the JSONL feed gives the offline self-heal pipeline visibility
into what locators each test references, which is the v1 ranker's input
anyway — so v1.1 is functionally useful even without action-time recovery.

#### Files

- New: `templates/heal.ts.tmpl` — the heal helper template.
- Modified: `src/types.ts`, `src/cli.ts`, `src/index.ts`,
  `src/repo/projectScaffolder.ts`.

## [1.0.1] — 2026-05-04

### Fixed

- **New step-matcher rule 11a — `URL contains "X"`.** Steps like
  `Then user redirected to dashboard (URL contains "/dashboard")` or
  `Then URL contains "/foo?bar=baz"` now correctly emit
  `await expect(page).toHaveURL(new RegExp("..."))`. Previously these fell
  through to rule 11 (the greedy "redirected to ..." rule), which produced
  a wrong assertion or dropped the step to `BDD_REVIEW.md` as a TODO.
- The captured URL fragment is **regex-escaped** before being wrapped in
  `new RegExp(...)`, so metacharacters like `?`, `+`, `.`, `(`, `)`, `[`, `]`
  in URLs (query strings, encoded paths) match literally.
- Rule order matters: 11a is tried **before** 11b (the redirect rule) because
  11b's pattern is greedy and would otherwise swallow the parenthetical hint.

### Tests

- `tests/unit/stepMatcher.test.ts` — added two regression cases:
  - Plain URL fragment (`/dashboard`) → exact `new RegExp("/dashboard")`.
  - Fragment with regex metacharacter (`/search?q=test`) → `?` is escaped to
    `\?` so the literal `?` matches.

### Docs

- Bumped rule count from 14 to 15 across `README.md`, `docs/SCOPE.md`,
  `docs/STATUS.md`.

## [1.0.0] — 2026-05-03

First public npm release. Six phases shipped, two real-world fixtures locked,
101 / 101 tests green. See [`docs/STATUS.md`](./docs/STATUS.md) for the runtime
snapshot and [`docs/SCOPE.md`](./docs/SCOPE.md) §17 for the full
implementation-time decisions log.

### Headline

`feature in → ready-to-run Playwright tests out`. Rule-based
deterministic generation (no LLM in v1.0). CLI + HTTP service. Same code path
through both surfaces.

### Shipped in v1.0

- **Phase 0** — `@vijaypjavvadi/pw-emit@1.0.0` extracted; bdd2pw consumes it as
  a regular dep (`^1.0.0`).
- **Phase 1a** — Gherkin parser (`@cucumber/gherkin`), repo scanner (ts-morph),
  POM resolver (reuse / augment / create), file-snapshot discovery, locator
  picker (priority chain + status-region special case), 14-rule step matcher,
  emitter facade, end-to-end `scaffold()`. Locked against `practice-test-login`
  (7/7 mapped, 0 warnings).
- **Phase 1b** — Live browser discovery via direct `playwright.chromium.launch()`
  (chose direct Playwright over `@playwright/mcp` for simpler in-process control).
  Status-region visibility-filter bypass.
- **Phase 1c** — Second real fixture `cms-login` (third-person dialect),
  0 warnings first try. Subject-agnostic prefix locked.
- **Phase 2** — `analyze` (dry-run) + `update-pom` (append-only AST surgery via
  ts-morph; hard-fails on missing POM). `BDD_REVIEW.md` writer. `tsc --noEmit`
  validator (soft-fail).
- **Phase 3** — Express HTTP service `:4300`. Three async workers, ULID job
  IDs, Zod request validation, Pino structured logs, archiver-streamed zip
  artefacts. Per-job tmpdir contains blast radius for HTTP scaffold runs.

### CLI

```
bdd2pw scaffold   <feature> --url <url> --page <Name> --repo <dir> [opts]
bdd2pw analyze    <feature> --url <url> [opts]
bdd2pw update-pom --page <Name> --url <url> --repo <dir>
bdd2pw serve      [--port 4300]
```

### HTTP

`POST /scaffold | /analyze | /update-pom` → `202 + { jobId, links }`.
`GET /jobs/:id`, `GET /jobs/:id/artifact` (zip), `GET /jobs/:id/log`,
`GET /healthz`, `GET /readyz`, `GET /version`.

### Tests

101 / 101 across 10 Vitest files. Includes a full HTTP regression that asserts
the artefact response body starts with the ZIP magic bytes `PK\x03\x04`.

### Distribution

- npm: `@vijaypjavvadi/bdd2pw@1.0.0` (public, scoped, with provenance).
- GitHub: tag-triggered `release.yml` workflow auto-publishes on `vX.Y.Z` push.
- CI matrix: Ubuntu / macOS / Windows × Node 18 / 20 / 22.

### Deferred to v1.1+

- LLM fallback for vague steps (governance-routed). Real fixtures hit 100%
  rule coverage so this was off the critical path.
- SQLite-backed job persistence (currently in-memory `Map`).
- Built-in `auth.setup.ts` generator. Today: bring your own `--storage-state`.
- Multi-page navigation discovery, `playwright-bdd` runtime mode, API mocking
  scaffolds, visual regression — all post-v1.1.

### Earlier-phase notes (kept for history)

#### Phase 3 — HTTP service is real

The `POST /scaffold`, `POST /analyze`, `POST /update-pom` routes now actually do work. Same code path as the CLI; HTTP is a thin shell.

#### What landed

- **Workers in `src/http/routes.ts`** — three async `Promise` workers, one per `POST` endpoint. Each accepts the parsed Zod-validated body, calls the matching `scaffold()` / `analyze()` / `updatePom()` function from `src/index.ts`, and updates the in-memory job state through `running` → `completed` / `failed`.
- **Per-job artifact dir.** `POST /scaffold` overrides the caller-provided `repo` with `<os.tmpdir()>/bdd2pw-jobs/<jobId>/`. This contains the blast radius — the HTTP user can't write outside that sandbox even if they pass an unsafe path.
- **`streamArtifactZip()` in `src/http/artifacts.ts`** — uses `archiver` to zip the artifact dir on the fly, streaming directly to the response. Excludes `node_modules`, `.git`, `test-results`, `playwright-report`. Headers: `application/zip` + `Content-Disposition: attachment; filename="bdd2pw-<jobId>.zip"`.
- **`GET /jobs/:id/log`** — returns a plain-text dump of the job's warnings + errors. Real per-job pino log file tailing deferred to v1.1.
- **`GET /jobs/:id/artifact`** failure modes covered: `404 JobNotFound`, `409 ArtifactNotReady` (job still running or failed), `410 ArtifactExpired` (artifact dir already swept).

#### Tests

- `tests/e2e/httpWorker.test.ts` — spins up the real Express app on a random port, drives it via `fetch()`, polls for completion. 11 assertions across 4 describe blocks:
  - `/healthz`, `/version`, `/readyz` respond correctly.
  - `POST /scaffold` validates the body and returns 400 for malformed input (missing fields, bad URL).
  - End-to-end: POST `/scaffold` with the practice-test-login fixture → poll `/jobs/:id` → reaches `completed` with no warnings → `GET /jobs/:id/artifact` returns a real zip (verified by the ZIP magic bytes `PK\x03\x04` at the start of the response body).
  - `GET /jobs/:id/log` returns a text/plain dump containing the job ID and status.

#### Out of scope for v1.0 (deferred to v1.1+)

- **Multi-tenancy / auth** — handled at the gateway (`modern-automation-platform:3000`), bdd2pw HTTP is single-tenant per process. Same pattern as `sel2pw`.
- **Job queue + worker pool** — current model is one Promise per job, bounded by Node's event loop. SQLite-backed queue with `p-limit` on MCP browsers lands in v1.1.
- **Granular per-stage progress events** — workers emit `parsing` / `emitting` / `completed`, but not the full 9-stage progress chain from the architecture doc. Sufficient for the UI to show "running" → "done"; finer-grained progress is a polish task.
- **Real per-job log file** — `GET /jobs/:id/log` currently returns warnings/errors from the in-memory record. Pino multi-stream routing per job is v1.1.

### Phase 2 — `updatePom` ships, append-only by construction

Replaces the `NotImplementedError` stub. **The third CLI command is now real.** Re-scanning a page that already has a Page Object merges newly-discovered locators in — without ever touching what's already there.

#### Design choice: append-only over lock-blocks

The original SCOPE proposed `// __BDD2PW_LOCK__` markers around generated content. Switched to **append-only via AST surgery** because:

- No visible markers in user code (lock comments are noise in otherwise hand-readable files).
- Stronger guarantee: enforced by construction, not by comments the user could strip.
- No special-casing for hand-edits — if it's already there, it's preserved.
- Smaller blast radius: bugs in updatePom can only ADD wrong things, never destroy existing code.

Trade-off: stale fields (when the live page removes an element) are not auto-deleted. Intentional — staleness is recoverable, deletion is not.

#### Hard rules `updatePom` enforces

1. Never deletes any property, method, or import.
2. Never renames anything.
3. Never modifies any existing method body — hand-edits are preserved byte-identical.
4. Skips field-name collisions (existing field wins).
5. Method synthesis is opt-in and deferred to v1.1.
6. Hard-fails if the POM file doesn't exist (suggests `scaffold` first).
7. Hard-fails if the class name doesn't match `--page`.

#### Implementation

- **`updatePom()` in `src/index.ts`** — replaces the stub. Uses `ts-morph` to read the existing POM AST, computes the new-fields diff against the live scan, and uses `addProperty` + `addStatements` to splice new content into the existing class. Then `save()` writes back. No re-emit, no overwrite.
- **`renderLocatorExpr` imported from `@vijaypjavvadi/pw-emit`** so the appended constructor lines use the same locator format as `scaffold` would.
- Honours `--no-discovery` and `--snapshot-file` flags for offline/CI use, mirroring `scaffold`.
- Surfaces a `BDD_REVIEW.md` with diff stats: existing/discovered/new/skipped-collisions counts.

#### Tests

- `tests/e2e/updatePom.test.ts` — 11 assertions across 3 describe blocks. The critical cases:
  - **Hand-edits survive byte-identical** (the must-not-regress invariant): hand-written comments, `console.log` lines, and entire method bodies stay untouched.
  - **Custom helper methods survive** — anything outside the discovered IR is preserved.
  - **Existing field collisions are skipped** — if the user already declared `usernameInput` with a `#username` selector, updatePom does NOT overwrite with whatever the live snapshot would pick.
  - **Idempotent** — second invocation in a row adds zero fields.
  - **Hard-fail on missing class** — points at `scaffold`.

### Phase 1c — second real-world fixture clean (selenium14/LoginCMS)

**Validated against `selenium14/AutomationFrameworkCucumberTestNG/src/test/resources/features/LoginCMS.feature` — third-party Cucumber dialect from a real OSS Selenium codebase, against `https://cms.anhtester.com/login`.** 0 warnings, 0 errors, every step mapped.

This fixture exercises:
- `User navigate to Login Page for Admin "URL"` — third-person subject + bare-text + quoted URL → `goto()`
- `user enter email "admin@example.com" password "123456"` — **compound input step** (one Gherkin step, two field/value pairs) → two `.fill()` lines emitted
- `click Login button` — no subject prefix → `loginButton.click()`
- `user is redirected to the Dashboard page` — third-person `is redirected to` → `toHaveURL(/Dashboard/)`

#### Bugs fixed this round

- **Step matcher: subject-agnostic rules.** All 13 rules now accept `I | user | User | the user | the User` as the subject prefix (was hard-coded `I`). Verb forms also accept singular AND plural conjugation (`click | clicks`, `enter | enters`, etc.). For rule 3 (click) the subject is now optional entirely (`click Login button` works without any subject).
- **Rule 1 (navigate): handles `navigate to <text> "<URL>"`.** Previous pattern only accepted `navigate to <target>`. New pattern: `(?:.+?\s+)?["']?<target>["']?` — the optional `<text> ` prefix is consumed, the quoted URL becomes the target.
- **Rule 11 (redirect): accepts `is redirected`.** Was `(should be |am )?redirected`; now `(should be |am |is )?redirected`.
- **Compound input rule (2c).** New rule for `SUBJ verb FIELD1 "V1" FIELD2 "V2" [...]` — extracts every (field, value) pair via a global regex pass and emits one `.fill()` per pair. Falls back to `null` (TODO) if any field doesn't resolve, so partial matches don't produce wrong code.

#### Type addition (small)

- **`StepBinding.customBody?: string`** — for compound steps that produce multiple TS statements per Gherkin step. The emitter writes `customBody` verbatim instead of synthesising a single line from `pomCall`/`assertion`. Existing rules unchanged; only the new compound rule uses this path.

#### Orchestrator bug fix

- **Background warnings now flow into `BDD_REVIEW.md`.** Previously only scenario-step warnings were collected; Background-step warnings were silently dropped. Now surfaced under `[Background]`.

### Phase 1b milestone — live discovery 7/7 against the real site

**Same `practice-test-login` feature that needed a hand-authored snapshot in Phase 1a now passes 7/7 with `--url` only — bdd2pw scans the live page itself.** No snapshot file, no hand-tuning, real Chromium against `https://practicetestautomation.com/practice-test-login/`.

#### Iteration arc (live-scan rounds)

| Round | Pass / Fail | Root cause + fix |
|---|---|---|
| 1 | 4 / 3 | Scanner missed `<div id="error">` (no role/testid/aria-label) → broaden selector list to include `[id*=error i]`, `[class*=alert i]`, etc. |
| 2 | 3 / 4 | Scanner picked up error div but field name was text-derived (`yourUsernameIsInvalid`) → step matcher's `findField("error", [...])` couldn't match it. Fix: in `synthFieldName`, when CSS id matches `STATUS_REGION_RE`, prefer id-derived name → field becomes `error`. Plus `isLikelyStatusRegion` bypasses the visibility filter (status banners are intentionally hidden until triggered). Plus implicit roles for `<button>`/`<a>`/`<input type=submit>` so picker emits `getByRole`. Plus dedup-by-locator-value (collapse `username` + `usernameInput` into one). |
| 3 | 3 / 4 | Field name was right (`error`) but locator was wrong: picker emitted `getByText("Your username is invalid!")` not `locator("#error")`. Volatile text content was winning over the stable id. Fix: locator picker skips the `getByText` branch when element matches `STATUS_REGION_RE` — text changes per scenario, id is the stable handle. |
| 4 | **7 / 0** | — |

#### Bugs fixed this round

- **`src/discovery/mcpClient.ts`:** broader selector list (`[id*=error]`, `[class*=alert]`, …); `implicitRole()` for native HTML form controls; `isLikelyStatusRegion()` visibility-filter bypass; `isVisible()` zero-size + display:none filter; tsconfig `/// <reference lib="dom" />` so the `page.evaluate()` callback type-checks.
- **`src/transformers/locatorPicker.ts`:** new `STATUS_REGION_RE`; `synthFieldName` priority 0 = id-derived for status regions (so `<div id="error">` → `error`, not `yourUsernameIsInvalid`); `getByText` branch skipped for status regions; `dedupeLocators` now collapses by `(api, args)` identity, keeping the longer field name.

#### What this proves

Three of the original Phase 1a iteration rounds were **snapshot accuracy** bugs (fictional ARIA roles, fictional placeholders). With Phase 1b they're gone — the scanner sees what's actually there. The four Phase 1b rounds were rule/picker bugs surfaced by real DOM data, all fixed. Net result: a **single CLI invocation** with `--url` produces a runnable spec from a Cucumber `.feature` file with zero hand-edits, zero snapshot authoring.

### Phase 1b — real browser-based page discovery (initial implementation, earlier this round)

Replaces the file-snapshot-only discovery with a real Chromium-launching scanner. Hand-authoring `snapshot.json` is no longer required for the common case; pass `--url` and bdd2pw scans the live page itself.

#### What landed

- **`scanPageWithBrowser()`** in `src/discovery/mcpClient.ts` — uses `playwright.chromium.launch()` directly. Walks the DOM with a curated selector list (inputs, buttons, links, selects, headings, anything with `[role]` / `[data-testid]` / `[aria-label]`), extracts per-element role / accessible name / label / placeholder / testId / text / best CSS selector, and returns a flat `ElementIR[]`-shaped list. Snapshot parser handles it without changes.
- **`playwright`** added as an `optionalDependencies` entry. Dynamic-imported in the scanner with a clear install-hint error if missing (`"npm install -D playwright && npx playwright install chromium"`).
- **Storage state support** — pass `--storage-state <path.json>` to scan an authenticated page; passed through to `browser.newContext({ storageState })`.
- **Headed mode** — `--headed` shows the browser window, useful for debugging snapshot accuracy.
- **Network-idle wait with fallback** — first attempt waits 5s for network idle (catches SPAs that finish loading lazily); falls back to `domcontentloaded` if idle never settles.

#### Removed framing

- Dropped `@playwright/mcp` from optional dependencies. **AQ-2 resolved:** MCP is an LLM-control protocol, not a programmatic browser API. We just need one URL → one snapshot, so direct `playwright` is one fewer process and one fewer protocol layer. The file `src/discovery/mcpClient.ts` keeps its name for now (rename is cosmetic, deferred).

#### Backward compatibility

- `--snapshot-file <path>` still works exactly as before. The orchestrator dispatches: snapshot file present → file path; otherwise → real browser. CI runs that don't want network access keep using pinned snapshot files (e.g. `examples/practice-test-login/snapshot.json`).
- `practiceTestLogin.test.ts` still uses the file-snapshot path so the regression test runs without network.

#### What this fixes

The 3-of-6 iteration rounds in Phase 1a milestone that were "snapshot accuracy" bugs (fictional ARIA roles, fictional placeholders, etc.) — those scenarios should now Just Work because the scanner sees the actual DOM.

### Phase 1a milestone — first end-to-end green run (earlier this round)

**The full rule-based pipeline produced a runnable Playwright spec from a real-world Cucumber `.feature` file, with zero hand-edits.** Validated against `https://practicetestautomation.com/practice-test-login/` — `npx playwright test --project=chromium` reports **7 passed (4.2s)**.

#### Scope

- Source feature: `examples/practice-test-login/login.feature` — 5 scenarios + 1 Scenario Outline (2 example rows) + Background = 7 generated `test()` blocks
- Discovery source: hand-authored `examples/practice-test-login/snapshot.json` (Phase 1a fallback; real `@playwright/mcp` lands in Phase 1b)
- Output target: `pages/login.page.ts`, `tests/login.spec.ts`, `playwright.config.ts`, `package.json`, `tsconfig.json`, `.gitignore`, `BDD_REVIEW.md`

#### Iteration arc that got us there

| Round | Pass / Fail | Root cause |
|---|---|---|
| 1 | 0 / 7 | Undeclared `loginPage` (facade emitted POM calls without instantiation) |
| 2 | 4 / 3 | Rule 3 lost role hint; rule 8 required "the" not "an"; word-order mismatch in rule 2 |
| 3 | 2 / 5 | Snapshot fictional ARIA roles (`role: "alert"` not on page) |
| 4 | 1 / 6 | Snapshot fictional placeholders (`placeholder: "Username"` not on page) |
| 5 | 6 / 1 | Rule 9 emitted `toHaveText` (exact); step said "containing" |
| 6 | **7 / 0** | (none) |

3 of 6 rounds were rule/code bugs. 3 were snapshot accuracy — exactly what real `@playwright/mcp` integration will eliminate (Phase 1b).

#### Bugs fixed this round (rule + code)

- **`emitTestFile` facade (`src/emitters/facade.ts`):** prepend `const <pageVar> = new <Class>(page);` to every test body and every hook body. Previously the spec emitted `await loginPage.goto()` without ever declaring `loginPage`.
- **`scaffold()` orchestrator (`src/index.ts`):** synthesise a `goto(): Promise<void>` POM method that calls `await this.page.goto(<url>)` when no goto exists. Without it, rule 1 emitted `await loginPage.goto()` against a method with no body.
- **POM file naming (`src/index.ts`):** use `pageObjectFileName` from `@vijaypjavvadi/pw-emit` instead of `${camelCase(opts.page)}.page.ts`. Was emitting `loginPage.page.ts`; now emits `login.page.ts`.
- **Reserved field-name filter (`src/index.ts`):** `page`, `context`, `browser` are now excluded from the "missing fields" set. Previously `loginPage.page.toHaveURL(...)` made `page` look like a missing field.
- **Step matcher rule 2b (`src/transformers/stepMatcher.ts`):** new — handles reversed word order `I enter <field> "<value>"`. Original rule expected `I enter "<value>" into <field>`.
- **Step matcher rule 3:** captures the explicit role suffix (`button` / `link` / `icon` / `tab`) and passes only that to `findField` so "click the login button" doesn't match `testLoginHeading`.
- **Step matcher rule 8:** accepts `the | an | a error message`, prefers `Alert > Error > Message`-suffixed fields.
- **Step matcher rule 9a:** new — `toContainText` semantics for `containing | that contains | with text`. Must run before rule 9b (exact text equality) which now also accepts `the | an | a`.
- **Step matcher rules 11–13:** new — redirect (`toHaveURL` regex), attribute check (`toHaveAttribute`), URL prefix/contains (`toHaveURL` anchored regex).
- **`findField` resolution order (`src/transformers/stepMatcher.ts`):** added a suffix-constrained pass — when preferredSuffixes are provided, only consider fields with those suffixes; if exactly one matches, use it. Stops "login" from matching `testLoginHeading` when there's a `submitButton` on the same page.
- **`synthFieldName` (`src/transformers/locatorPicker.ts`):** added `cssSelectorToName()` fallback. When no name/label/placeholder/text is available, derive the field name from the CSS id (`#username` → `usernameInput`) instead of the ugly `inputElement` placeholder.

#### Added

- `examples/practice-test-login/` — pinned regression fixture (login.feature + snapshot.json + README)
- `tests/e2e/practiceTestLogin.test.ts` — 22-assertion regression test for the full pipeline. Calls `scaffold()`, reads back POM + spec, asserts every binding pattern that should have landed.
- `vitest.config.ts` — `hookTimeout: 30_000` for E2E test cold-start reads.

### Added — Phase 1a (initial implementation, earlier this round)
- **Real Gherkin parser** — `src/parser/gherkinParser.ts`. Uses `@cucumber/gherkin`. Handles Background, Scenario, Scenario Outline + Examples, doc strings, data tables.
- **Step matcher rules** — `src/transformers/stepMatcher.ts`. 10 rules covering navigation, input, click, select, check/uncheck, visibility (positive + negative), text equality, URL, error message. Falls through to a warning when no rule matches.
- **Locator picker** — `src/transformers/locatorPicker.ts`. Priority chain `getByRole > getByLabel > getByPlaceholder > getByTestId > getByText > css > xpath`. Ambiguity flagged when rivals exist. Field-name synthesis with role-based suffixes (`usernameInput`, `signInButton`).
- **POM resolver** — `src/transformers/pomResolver.ts`. Pure decision: REUSE / AUGMENT / CREATE based on existing fields vs referenced fields.
- **Repo scanner** — `src/repo/repoScanner.ts`. `ts-morph`-based AST scan of `pages/*.page.ts`. Extracts class name, locator fields, methods (preserves bodies for AUGMENT mode).
- **Project scaffolder** — `src/repo/projectScaffolder.ts`. Delegates to `@vijaypjavvadi/pw-emit`'s `emitProject()`. Idempotent.
- **Page discovery (file-snapshot fallback)** — `src/discovery/mcpClient.ts`. Phase 1a reads a pre-captured JSON snapshot via `--snapshot-file`. Real `@playwright/mcp` integration scheduled for Phase 1b.
- **Snapshot parser** — `src/discovery/snapshotParser.ts`. Accepts both flat-array and tree-shaped snapshots; flattens to `ElementIR[]`.
- **Review report** — `src/reports/reviewReport.ts`. Writes `BDD_REVIEW.md` with severity sections (Errors / Warnings / Info).
- **TSC validator** — `src/validate/tscRunner.ts`. Runs `tsc --noEmit` in the target repo, parses diagnostics into `ReviewItem`s. Soft-fails with a warning if `tsc` isn't installed.
- **`scaffold()` end-to-end wired** — `src/index.ts`. Orchestrates: parse → scan repo → scaffold → discover → pick locators → match steps (provisional) → resolve POM → re-match against final POM → expand Scenario Outlines → emit POM + spec → tsc validate → review report.
- **`analyze()` working** — same pipeline minus emit/validate. Returns the plan.
- **CLI `--snapshot-file` flag** for the file-based discovery path.
- **Example fixture** `examples/login-feature/snapshot.json` — hand-authored a11y tree for end-to-end testing.
- **3 new unit test files**: `stepMatcher.test.ts`, `locatorPicker.test.ts`, `pomResolver.test.ts`.

### Still stubbed (next phases)
- `updatePom()` — needs lock-block enforcement (Phase 2)
- Real Playwright MCP integration (Phase 1b)
- HTTP worker that calls `scaffold()` (Phase 3)
- LLM fallback in stepMatcher (Phase 4)

### Added — Phase 0 (previous round)
- Repository scaffold: package.json, tsconfig, ESLint, Prettier, Vitest, TypeDoc, MIT LICENSE
- CI workflow (Node 18/20/22 × Ubuntu/macOS/Windows), Release workflow (tag-triggered npm publish with provenance)
- `.changeset` config for versioning
- `src/` skeleton: `cli.ts`, `server.ts`, `index.ts`, `types.ts`, `utils/{naming,logger}.ts`
- Module stubs (now most replaced by Phase 1a implementations)
- Project templates: `package.json.tmpl`, `playwright.config.ts.tmpl`, `tsconfig.json.tmpl`, `gitignore.tmpl`
- Example fixture: `examples/login-feature/login.feature`
- First passing unit test: `tests/unit/naming.test.ts`
- `@vijaypjavvadi/pw-emit` consumed via `file:../pw-emit`
- `src/emitters/facade.ts` rewritten to delegate to `pw-emit`

### Documents
- `README.md` — project orientation, decisions log, phasing
- `docs/SCOPE.md` — v1.0 scope, FR/NFR, CLI + HTTP surface
- `docs/ARCHITECTURE.md` — component diagram, sequence flows, contracts, error model

## [0.1.0] — TBD

Initial published placeholder. **No runtime functionality yet.** Phase 0 (extracting `@vijaypjavvadi/pw-emit` from `sel2pw`) blocks Phase 1 of this package.
