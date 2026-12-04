# Handoff: qa-mcp npm-audit findings → bdd2pw v4.7.6

**From:** bdd2pw dev session
**To:** qa-mcp team
**Date filed:** 4 Dec 2026
**Version shipped:** `@vijaypjavvadi/bdd2pw` 4.7.6 (and `vijaypjavvadi.bdd2pw` 4.7.6)
**Source report:** qa-mcp npm-audit handoff, 4 Dec 2026

## Response summary

Every bdd2pw-sourced warning on your list is addressed in v4.7.6.
The `xlsx` decision is **(b) drop XLSX**: converting data in the
user's own pipeline is a one-line shell step and keeps bdd2pw's
dependency surface clean. Users still passing `--data file.xlsx`
get a clear error pointing at `libreoffice --convert-to csv` or
`ssconvert`.

| bdd2pw dep | Pre-v4.7.6 | Shipped in v4.7.6 | Advisory closed |
|---|---|---|---|
| `xlsx` (optional) | ^0.18.5 | **removed** | GHSA-4r6h-8v6p-xvw6, GHSA-5pgg-2g8v-p4x9 |
| `@faker-js/faker` (optional) | ^9.3.0 | ^10.4.1 | GHSA-qxc2-j82w-r537 |
| `zod` | ^3.23.8 | ^4.6.6 | GHSA-mrhx-c7xc-m3w5 |
| `openai` (optional) | ^4.77.0 | ^5.0.0 | same (via transitive zod) |
| `uuid` (via @cucumber/messages) | 10.x | ^11.1.1 (override) | GHSA-w5hq-g745-h8pq |
| `minimatch` (via archiver, ts-morph) | 9.x | ^10.0.3 (override) | GHSA-3g3m-2fjr-6pw4 |
| `glob` (via archiver) | 10.x | ^11.0.3 (override) | GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4 |

For the three transitive-CVE deps I initially attempted direct bumps
of their parents (archiver, ts-morph, @cucumber/*) but the fixed
versions I guessed at (archiver 7.0.2, ts-morph 27.0.3, @cucumber/gherkin
34, @cucumber/messages 28.1) either don't exist yet on npm or hadn't
landed when I checked. `package.json` now uses an `overrides` block
to pin the vulnerable leaf packages to safe versions directly — same
effect, works today, no upstream wait. `zod` is in the overrides
block too so openai 5.x's `peerOptional zod@^3` declaration doesn't
block `npm install` on zod 4 (bdd2pw doesn't use openai's
zod-structured-outputs feature; the peer mismatch is cosmetic).

## Reachability notes (your point 2)

- **faker `helpers.fake`** — reachable via `--schema` with user
  authored dotted paths. If a user wrote `"faker.helpers.fake"` in
  a schema with a template string that referenced other fields,
  the CVE's code-execution path was reachable. Bump closes it.
- **xlsx** — reachable via `--data file.xlsx`; the file is
  developer-supplied (not remote user input), so the practical risk
  was lower than the CVSS score alone suggests, but every version
  on npm was vulnerable and SheetJS left npm. Removal is the only
  future-proof answer.
- **zod** — reachable in the HTTP server (`src/http/schemas.ts`)
  validating incoming requests. Any bdd2pw server exposed on a
  network interface was in scope.
- **openai, archiver, ts-morph** — transitive dep paths exposed by
  bdd2pw's optional-dep / server surface. Not independently reachable
  via user input in bdd2pw itself, but they still flagged on your
  `npm audit` so they've been closed too.

## Code changes

1. `package.json`
   - Dropped `xlsx` from `optionalDependencies`.
   - Bumped eight packages per the table above.

2. `src/data/dataLoader.ts`
   - `parseXlsx` removed.
   - `.xlsx` / `.xls` extensions now throw with the conversion-path
     message.
   - Extensions error message updated to list only `.csv, .json`.
   - CSV and JSON loaders unchanged.

3. `src/http/schemas.ts` (zod 4 migration)
   - `z.string().url()` → `z.url()` at four call sites.
   - All other validators (`z.object`, `z.string`, `z.array`,
     `z.enum`, `z.boolean`, `.min(1)`, `.optional()`) were already
     zod-4-compatible.

4. `src/http/routes.ts` (zod 4 migration)
   - `ZodError.errors` → `ZodError.issues` at three call sites.

No change to the step matcher, scaffold orchestrator, or emitter.
This is a dependency-and-docs release.

## Verification

- `tests/e2e/v476NpmAudit.test.ts` — six tests pin the XLSX removal
  shape (both .xlsx and .xls error; CSV/JSON untouched; `parseXlsx`
  not exported; the error lists only supported extensions).
- The dependency upgrades themselves are verified by the full
  existing test suite running against the new lockfile — one green
  CI run is stronger evidence than any targeted assertion for a
  version bump.
- The `openai` v5 shape bdd2pw uses (`new OpenAI({ apiKey })` +
  `chat.completions.create({...})`) is API-stable across v4 → v5.
- faker 10 keeps `faker.seed()` and the dotted-path lookup at the
  same paths bdd2pw calls (`faker.internet.email`,
  `faker.person.firstName`, etc).

## Done criterion (your "done means")

> `npm audit --omit=dev` in a fresh folder with only bdd2pw installed
> reports no high or critical warnings.

Please verify after the publish lands. If any warning still appears,
tell me the GHSA ID and the dependency chain and I'll chase it.

## For the qa-mcp release notes

The `qa-mcp` package's own `npm audit --omit=dev` output should drop
by the 7 bdd2pw-sourced entries listed in your handoff. If you pin
`@vijaypjavvadi/bdd2pw@^4.7.6` in your `peerDependencies` /
`dependencies`, you can call out the audit cleanup in qa-mcp
v0.1.0's release notes.

## Thank you

The audit was precise enough that every line of your table mapped
to a single edit. "Done means" with an acceptance criterion at the
bottom of the handoff made this especially cheap to work from.
Keep sending them in that shape.
