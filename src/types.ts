/**
 * Intermediate representation (IR) shared across parser, transformers, and emitters.
 * See docs/SCOPE.md §13 for the canonical shape.
 */

// --- Gherkin source --------------------------------------------------------

export interface FeatureIR {
  name: string;
  description?: string;
  background?: StepIR[];
  scenarios: ScenarioIR[];
  tags: string[];
  sourceFile: string;
}

export interface ScenarioIR {
  name: string;
  steps: StepIR[];
  /** Populated for `Scenario Outline` — one row per `Examples:` entry. */
  examples?: Record<string, string>[];
  tags: string[];
}

export interface StepIR {
  keyword: "Given" | "When" | "Then" | "And" | "But";
  text: string;
  /** Doc string or data table argument when present. */
  argument?: string | string[][];
}

// --- Page / element discovery ---------------------------------------------

export interface ElementIR {
  role?: string;
  name?: string;
  label?: string;
  placeholder?: string;
  testId?: string;
  text?: string;
  cssSelector?: string;
  xpath?: string;
  tag: string;
  bounds?: { x: number; y: number; w: number; h: number };
}

export interface LocatorChoice {
  api:
    | "getByRole"
    | "getByLabel"
    | "getByPlaceholder"
    | "getByTestId"
    | "getByText"
    | "locator";
  args: string;
  /** camelCase TS field name (e.g. `submitButton`). */
  fieldName: string;
  source: ElementIR;
  /**
   * v4.5.1 — `"unparseable"` is a sentinel used by the repo scanner for
   * existing POM fields whose initialiser didn't match the expected
   * `page.<api>(...)` shape. The resolver treats these as "present"
   * (so AUGMENT doesn't synthesise a new field), but the emitter MUST
   * NOT regenerate them from the IR — pw-emit would turn them into
   * `page.locator("")`. The emit pipeline filters them before handing
   * the IR to pw-emit. See attestqa Bug B.
   */
  confidence: "unique" | "ambiguous" | "fallback" | "unparseable";
  /**
   * v4.6.5 — attestqa handoff 2026-10-19 "repeated elements never become
   * fields". When >1 element in the scanned snapshot collapsed to the
   * same `(api, args)` pair (e.g. 9 product cards each with
   * `data-test="product-name"`), `dedupeLocators` records the count
   * here. The emitter renders the field with a plural name (`productName`
   * → `productNames`) and step rules can treat it as a Playwright
   * multi-match locator (`.first()`, `.count()`, `.all()`, `.nth(n)`).
   * `undefined` or `1` means a singleton field.
   */
  multiplicity?: number;
}

// --- Page Object IR --------------------------------------------------------

export interface PageObjectIR {
  className: string;
  filePath: string;
  url?: string;
  fields: LocatorChoice[];
  methods: PomMethodIR[];
  /** True when the file already exists on disk and we're augmenting. */
  exists: boolean;
}

export interface PomMethodIR {
  name: string;
  params: { name: string; type: string }[];
  /** Pre-rendered TS body. */
  body: string;
  origin: "existing" | "generated";
}

// --- Step → POM binding ----------------------------------------------------

export interface StepBinding {
  step: StepIR;
  pomCall?: { page: string; method: string; args: string[] };
  assertion?: { locator: string; matcher: string; expected?: string };
  /**
   * Pre-rendered body for compound steps (one Gherkin step → multiple TS
   * statements). When present, the emitter writes `customBody` verbatim
   * instead of synthesising lines from `pomCall` / `assertion`.
   * Example: `When user enter email "x" password "y"` → two `.fill()` lines.
   */
  customBody?: string;
  /** Populated when no clean mapping was found. */
  warning?: string;
  /**
   * v3.0.0 — flag set by API-pattern rules (page.request.*). When ANY
   * binding in a scenario is API-flagged, the renderer:
   *   1. Adds `type APIResponse` to the @playwright/test import.
   *   2. Injects `let apiResponse: APIResponse | null = null;` and
   *      `let baseUrl: string = process.env.CLOUD_JOB_APP_URL ?? "";`
   *      inside the describe block.
   *   3. Prepends `apiResponse = null;` to the test body (per-test reset).
   *
   * UI-only scenarios in the same feature don't get any of that — the
   * flag is per-binding, the emitter aggregates per-scenario.
   */
  apiContext?: true;
  /**
   * v4.4.0 — provenance. Records whether this binding was produced by
   * the deterministic rule table or by the LLM fallback. Set by the
   * step-match orchestrator (llmStepMatcher). The emitter uses the
   * presence of any `provenance.source === "llm"` binding in a
   * scenario to add the `@llm-generated` tag; the meta-sidecar
   * writer copies the full record into `step.llm`.
   *
   * When absent, the binding is treated as rule-produced — the
   * default for every step emitted without --llm.
   */
  provenance?: {
    source: "rule" | "llm";
    /**
     * v4.4.0 Slice 2 — rule attribution. Populated when
     * `source === "rule"`. `ruleId` matches `ruleIdFor(rule, idx)`
     * in `stepMatcher.ts` (e.g. `"rule-14"`, `"domain-03"`, etc.).
     * `pack` names the domain rule pack when the rule is domain-scoped;
     * `undefined` for the built-in registry.
     */
    ruleId?: string;
    pack?:
      | "banking"
      | "healthcare"
      | "insurance"
      | "retail"
      | "gov"
      | "education"
      | "telecom";
    /** Populated when `source === "llm"`. */
    llm?: {
      provider: "anthropic" | "openai" | "gemini";
      model: string;
      /** sha256 hash of the prompt actually sent to the provider. */
      promptHash?: string;
      /** True when the binding came from the LLM cache instead of a live provider call. */
      cached: boolean;
      /**
       * Whether the governance sidecar sanitised the prompt.
       * `"skipped"` when --llm-skip-governance was passed for this run.
       */
      governance: "sanitised" | "skipped";
      /** ISO timestamp of when the binding was recorded. */
      at: string;
    };
  };
}

// --- Reporting -------------------------------------------------------------

export interface ReviewItem {
  severity: "info" | "warn" | "error";
  file?: string;
  line?: number;
  message: string;
  suggestion?: string;
  /**
   * v3.6.0 — optional multi-line diagnostic block. When set, the review
   * report renders each line as an indented bullet under the item.
   * Used by the rule-trace diagnostics (`ScaffoldOptions.diagnostics`)
   * to show, per unmatched step, which deterministic rules were checked
   * and why they declined.
   */
  details?: string[];
}

// --- Top-level results -----------------------------------------------------

export interface ScaffoldOptions {
  feature: string;
  url: string;
  page: string;
  repo: string;
  pages?: string[];
  /**
   * v4.4.0 — override the emitted spec filename stem. When omitted,
   * bdd2pw derives the stem from the Page Object name
   * (`LoginPage` → `tests/login.spec.ts`). When set, the spec file
   * is written to `tests/<specName>.spec.ts` instead. The POM
   * filename, class name, and import path are unaffected.
   *
   * Added for upstream consumers (attestqa, custom orchestrators)
   * that keep one feature file per epic and expect
   * `tests/<feature-stem>.spec.ts` regardless of which POM the
   * feature targets. Passing `--spec-name` from the CLI sets this.
   */
  specName?: string;
  /**
   * v4.4.1 — emit a `// @bdd2pw lane=... [...]` provenance comment
   * above every binding statement inside each `test.step` body. The
   * grammar is documented in `docs/PROVENANCE_CONTRACT.md` and
   * SemVer-covered. Default: true. Opt-out by passing false here or
   * `--no-provenance-comments` at the CLI.
   */
  provenanceComments?: boolean;
  /**
   * v4.5.1 — when true, a page-discovery failure (bundled Chromium not
   * installed, URL unreachable, browser launch rejected) is NON-FATAL.
   * The scaffold proceeds with an empty element list; the POM is
   * emitted with the synthesised `goto()` only; field-referencing
   * steps fall to TODO.
   *
   * Default: false (hard fail — the scaffold exits with code 4, same
   * as `analyze`). The hard fail is the attestqa Bug B defence: it
   * prevents destructive overwrites of hand-maintained Page Objects
   * when a developer's local browser is temporarily unavailable.
   */
  allowEmptyDiscovery?: boolean;
  /**
   * v4.5.1 — opt in to overwriting a Page Object even when the scanner
   * found fields whose initialisers it can't round-trip (typically
   * because they live in the constructor, not at the declaration).
   * By default such a POM is left on disk unchanged and a review
   * warning is logged.
   *
   * Default: false (preserve existing POM when any unparseable field
   * is present). The spec file is still written against the existing
   * POM's interface.
   */
  forcePomOverwrite?: boolean;
  storageState?: string;
  headed?: boolean;
  /**
   * v4.6.0 — attestqa Request C. Playwright launch channel for page
   * discovery. "chrome" = stable Google Chrome, "msedge" = Microsoft
   * Edge, "chromium" = bundled Chromium (default). When undefined,
   * BDD2PW_BROWSER_CHANNEL env is consulted; if that's also unset,
   * Playwright's bundled Chromium is launched.
   */
  browserChannel?: "chrome" | "msedge" | "chromium";
  /**
   * v4.6.0 — attestqa P1-1 tsc-regression rollback. When set, bdd2pw
   * snapshots every file it's about to overwrite BEFORE emit, runs tsc
   * after emit, and if tsc reports ANY error on a newly-written file,
   * restores all pre-emit snapshots (deleting files that didn't exist
   * before) and exits non-zero. The scaffold log reports what was
   * rolled back. Default: false (preserve pre-v4.6.0 behaviour — files
   * stay on disk even on tsc errors so CI tooling that inspects the
   * output still runs).
   */
  rollbackOnTscErrors?: boolean;
  /**
   * v4.6.4 — attestqa 2026-10-19 empty-step bug. What to emit for a
   * step the matcher couldn't bind:
   *   - "skip" (default): emit `test.fixme(true, "<reason>")` at the
   *     top of any test with ≥1 unbound step. Playwright reports it
   *     as *skipped* with the reason.
   *   - "throw": each unbound step throws
   *     `Error("TODO (bdd2pw): <warning>")`. Test fails at the first
   *     unbound step. Louder.
   *   - "none": pre-v4.6.4 silent-pass behaviour — the step body is a
   *     bare `// TODO:` comment, no runtime signal. Not recommended.
   */
  todoStepHandling?: "skip" | "throw" | "none";
  /**
   * v4.7.0 — alternative output shape (POMWright integration PoC, per
   * DyHex design discussion on POMWright#63). `"classic"` (default)
   * keeps byte-identical behaviour: Page Object classes with
   * `readonly fieldName = page.getBy...` properties. `"pomwright"`
   * emits `class LoginPage extends PageObject<Paths>` with locators
   * registered under hierarchical dotted paths
   * (`main.form@login.input@username`) via `this.add(path).method()`.
   * The companion spec uses POMWright's own `test` fixture so
   * `getNestedLocator(path)` works.
   *
   * POMWright is a runtime dep of the emitted project when this is
   * set; add `pomwright` to the scaffolded repo's package.json.
   *
   * New POMs only in the PoC — updating existing POMWright POMs is
   * deferred until the LocatorRegistry round-trip is figured out.
   */
  target?: "classic" | "pomwright";
  /**
   * v4.7.0 PoC gap #2a close-out. When `target === "pomwright"` and
   * this is true, each scenario's bindings become a `@step()`-decorated
   * method on the POM, and the test calls that method instead of
   * inlining `test.step(...)` per Gherkin step. The Playwright report
   * then shows one row per scenario — matching how a hand-written
   * POMWright suite reads. Ignored when `target !== "pomwright"`.
   * Default: false.
   */
  pomwrightStepMethods?: boolean;
  llm?: "anthropic" | "openai" | "gemini";
  governanceUrl?: string;
  templates?: string;
  dryRun?: boolean;
  noValidate?: boolean;
  telemetry?: boolean;
  force?: boolean;
  /**
   * Skip page discovery entirely — use an empty element list. Useful for
   * rule-only probing (CI, offline analysis, "what does the matcher do
   * with this feature?" investigations). Synthesised goto() still works
   * because it uses `--url` directly. Field-referencing rules will fall
   * to TODO since the POM has no fields.
   */
  noDiscovery?: boolean;
  /**
   * If set, read snapshot from this JSON file instead of launching a
   * browser. Phase 1a fallback; also used by regression tests for
   * offline runs.
   */
  snapshotFile?: string;
  /**
   * LLM fallback (v2.0+) — when a Gherkin step doesn't match any
   * deterministic rule, defer to an LLM to produce the binding. Off by
   * default. Every successful binding is appended to
   * `<repo>/artefacts/candidate-rules.jsonl` for offline review (v2.0)
   * or auto-rule-write (v2.1+, deferred).
   *
   * - `provider`: "anthropic" (only provider in v2.0). v2.1+ will add
   *   "openai" and "gemini". The legacy `llm` flag in scaffold options
   *   already accepts these strings; pass it through.
   * - `model`: override the default model. Default for Anthropic is
   *   claude-sonnet-4-6.
   * - `apiKey`: API key for the provider. Defaults to
   *   `process.env.ANTHROPIC_API_KEY` when omitted.
   * - `governanceUrl`: ai-governance sidecar URL. Default
   *   http://localhost:4900. The sidecar's /sanitize endpoint scrubs
   *   every prompt before it leaves the perimeter (fail-closed).
   * - `maxCalls`: max LLM calls per scaffold. Default 50.
   * - `cachePath`: SQLite cache file. Default
   *   `<repo>/.bdd2pw/llm-cache.sqlite`. Pass ":memory:" for tests.
   * - `skipGovernance`: ONLY for tests. When true, prompts skip the
   *   sidecar. Production runs MUST keep this off.
   */
  llmConfig?: {
    /** v3.12.0 — three-provider parity: anthropic, openai, gemini. */
    provider: "anthropic" | "openai" | "gemini";
    model?: string;
    apiKey?: string;
    governanceUrl?: string;
    maxCalls?: number;
    cachePath?: string;
    skipGovernance?: boolean;
    /** v2.2.0 — per-step deadline (ms). Default 60_000. */
    stepTimeoutMs?: number;
    /** v2.2.0 — Anthropic SDK per-call timeout (ms). Default 30_000. */
    providerTimeoutMs?: number;
    /** v2.2.0 — governance /sanitize timeout (ms). Default 15_000. */
    governanceTimeoutMs?: number;
    /**
     * v3.5.0 — disable per-scenario LLM batching. When false (default),
     * a scenario with N unmatched steps fires ONE provider call
     * (cache-misses only). When true, each unmatched step fires its
     * own call (pre-v3.5 behavior). Flip this only if you've hit a
     * provider per-prompt token limit on large batches or need
     * strict 1:1 call accounting for audit reasons.
     */
    disableBatch?: boolean;
  };
  /**
   * Enable self-healing locator integration (v1.1+).
   *
   * When true:
   *   1. Emitted POM imports `healOrThrow` from `@platform/sdk-self-healing`
   *      and wraps every locator initialiser in it.
   *   2. The scaffolder generates `lib/heal.ts` (a local TypeScript helper
   *      providing `healOrThrow`) and a `tsconfig.json` path alias mapping
   *      `@platform/sdk-self-healing` -> `./lib/heal`. Result: generated
   *      repo compiles + runs without any external SDK dependency.
   *   3. At runtime, `lib/heal.ts` registers every locator creation event
   *      to `artefacts/heal-events.jsonl` for the offline self-heal
   *      pipeline (`E:\EB1A_Research\self_healing_stage_services`) to
   *      consume.
   *
   * v1.1 scope: registration + JSONL logging only. Action-time healing
   * (catch failed `.click()` / `.fill()`, POST to /api/v1/heal, retry
   * with suggested locator) is deferred to v1.2 — pw-emit's POM uses
   * Locator objects rather than string selectors, so the existing
   * Playwright SDK's wrap-the-page approach doesn't compose; the v1.2
   * adapter wraps Locator action methods instead.
   *
   * Default: false (purely additive minor bump).
   */
  selfHealing?: boolean;
  /**
   * v4.3.0 — self-healing ranker mode passed through to
   * `withSelfHealing({mode})` in the emitted `tests/fixtures.ts`.
   * Ignored when `legacyHealing: true` or `selfHealing: false`.
   * Default `hybrid` — the production default per pw-self-heal docs
   * (0.4·heuristic + 0.6·ml, 68.63% HSR on their bench).
   */
  selfHealingMode?: "heuristic" | "ml" | "hybrid";
  /**
   * v4.3.0 — keep emitting the v4.2 lib/heal.ts + external service
   * shim instead of the pw-self-heal integration. Deprecated —
   * removed in v5.0. Prints a warning in BDD_REVIEW.md.
   */
  legacyHealing?: boolean;
  /**
   * v3.1.0 — opt-in instrumentation. See TestForge handoff Issue 4 and
   * Issue 5.
   *
   * - `stepHooks`: every emitted `test.step` body calls
   *   `(globalThis as any).__bdd2pwHooks?.beforeStep?.(testInfo, title)`
   *   and `?.afterStep?.(...)`. Consumers wire the hook to do per-step
   *   screenshots, custom reporters, artefact uploads, etc.
   * - `stepMarkers`: each `test.step` is bracketed by stable
   *   `// bdd2pw:step-open id="NNNN" title="..."` /
   *   `// bdd2pw:step-close id="NNNN"` comments. Lets post-processors
   *   slice the source without brace counting.
   *
   * Both default to false. Existing UI / API emission paths are
   * byte-stable when these are off.
   */
  stepHooks?: boolean;
  stepMarkers?: boolean;
  /**
   * v3.2.0 — TestForge handoff Issue 9. Pin emitted devDependency
   * versions when set to `"exact"`. Default `"caret"` matches existing
   * behavior (`^1.45.0` style ranges).
   */
  dependencyStrategy?: "caret" | "exact";
  /**
   * v3.2.0 — TestForge handoff Issue 10. When true, scaffold() writes
   * `<spec-stem>.spec.meta.json` alongside each emitted spec, describing
   * every scenario's steps as { id, text, intent, locator, assertion }.
   * Lets downstream tools (visual regression, defect analysis,
   * self-healing) consume bdd2pw's semantic understanding of each step
   * without re-parsing the TS output. Off by default.
   */
  metaSidecar?: boolean;
  /**
   * v3.2.0 — TestForge handoff Issue 7. When true, scaffold() preserves
   * `// bdd2pw:user-block id="..."` ... `// bdd2pw:end-user-block`
   * sections from any existing target spec. Without merge: existing
   * specs are overwritten unconditionally (existing behavior). With
   * merge: user edits inside the named blocks survive regeneration.
   * Useful for iterative locator refinement workflows.
   */
  merge?: boolean;
  /**
   * v3.4.0 — opt-in domain rule packs. When provided, additional
   * regex rules covering domain-specific dialects are spliced into
   * the matcher BEFORE the generic UI/URL rules. Domains are additive
   * — `["banking", "healthcare"]` activates both. Each pack adds
   * ~20 patterns. See `src/transformers/domains/*.ts`.
   *
   * Default empty array — byte-stable behavior for callers that don't
   * opt in.
   */
  domains?: readonly (
    | "banking"
    | "healthcare"
    | "insurance"
    | "retail"
    | "gov"
    | "education"
    | "telecom"
  )[];
  /**
   * v3.6.0 — opt-in rule-trace diagnostics. When true, every step
   * that ends up as a warning (no rule matched + LLM either declined
   * or wasn't configured) gets a "Rule trace" block in BDD_REVIEW.md
   * listing the top-3 nearest rules with their pattern source and
   * whether each declined because it didn't match or because build()
   * declined. Helps users figure out exactly what to add as a rule.
   *
   * Default false — diagnostics are O(rules × warnings) work and
   * pollute BDD_REVIEW.md for users who don't need it.
   */
  diagnostics?: boolean;
  /**
   * v3.9.0 — opt-in LLM telemetry sidecar. When true, scaffold()
   * writes `<repo>/artefacts/llm-stats.json` with per-call detail
   * (batch size, latency, token counts, cache state) and aggregates
   * (cache hit rate, latency p50/p95, estimated cost). Makes the
   * v3.5 batching ROI measurable per scaffold.
   *
   * Off by default — operators opt in when they want to track spend
   * or debug latency issues.
   */
  llmStats?: boolean;

  /**
   * v4.0.0 — data-driven Examples injection.
   *
   * When set, every Scenario Outline in the .feature gets its Examples
   * table SWAPPED with externally-sourced rows. Inline Examples become
   * a fallback for runs without this option set.
   *
   * Two source modes:
   *
   *   - `{type: "file", path: "data/users.csv"}`
   *       Loads a CSV / JSON / XLSX file via DataLoader.
   *
   *   - `{type: "synthetic", schemaPath: "data/users.schema.json",
   *       rows: 50, seed: 42}`
   *       Generates `rows` rows from a schema describing each column's
   *       source (Faker path, "llm:..." prompt, or literal). The LLM
   *       client (if configured via llmConfig) handles "llm:..." fields.
   *
   * Failures (file missing, schema invalid, LLM down, Faker not
   * installed) fall back to inline Examples and surface as `ReviewItem`s
   * in BDD_REVIEW.md. Same graceful-degradation pattern as the v2.0
   * LLM fallback failure mode.
   *
   * Scenarios without `<placeholder>` syntax are skipped (vanilla
   * Scenario doesn't need data). Scenarios whose placeholders reference
   * columns NOT in the data file are left with their inline Examples
   * and a warning ReviewItem is emitted.
   */
  dataSource?: {
    type: "file" | "synthetic";
    /** Required when type === "file". CSV / JSON / XLSX. */
    path?: string;
    /** Required when type === "synthetic". JSON file with {column: source}. */
    schemaPath?: string;
    /** type === "synthetic" only. Default 20. */
    rows?: number;
    /** type === "synthetic" only. Faker seed for reproducibility. Default 42. */
    seed?: number;
  };
  /**
   * v4.2.0 — treat DOM drift as an error. When true and re-scaffold
   * detects that the accessibility tree of the target URL has changed
   * since the previous run (POM header dom-hash mismatch), `scaffold()`
   * returns `driftDetected: true` and the CLI exits with a non-zero
   * code. Useful in CI to gate merges on silent UI regressions.
   */
  failOnDrift?: boolean;
}

export interface ScaffoldResult {
  filesWritten: string[];
  reviewItems: ReviewItem[];
  tscErrorCount: number;
  /**
   * v4.7.2 — qa-mcp handoff item 4. True when tscValidate returned
   * early because the scaffolded repo had no `node_modules` directory.
   * In that case `tscErrorCount` is 0 not because the output compiled,
   * but because nothing was checked. Callers (and the review report)
   * MUST treat `tscErrorCount: 0 && tscSkipped: true` as "unknown",
   * not as "passed". Also true when `opts.noValidate` or `opts.dryRun`
   * caused the validate step itself to be skipped.
   */
  tscSkipped: boolean;
  /**
   * v4.7.3 — qa-mcp retest finding B. True when the scaffold refused
   * to overwrite an existing spec because neither `--force` nor
   * `--merge` was set. Distinct from tsc errors, drift, and other
   * review-error shapes: the scaffold didn't do the main thing it was
   * asked to do (write the spec), so CLI callers want a non-zero exit.
   * The CLI maps this to exit code 6 ("refused write"). Programmatic
   * callers can read the flag and decide for themselves.
   */
  specRefused: boolean;
  reviewReportPath: string;
  /**
   * v4.2.0 — true iff the DOM snapshot hash differs from the one
   * embedded in the existing POM. Independent of `failOnDrift` — the
   * flag is always populated so callers can inspect drift status even
   * without triggering an exit.
   */
  driftDetected?: boolean;
}

export interface AnalyzeOptions {
  feature: string;
  url: string;
  storageState?: string;
  headed?: boolean;
  browserChannel?: "chrome" | "msedge" | "chromium";
}

export interface AnalyzeResult {
  feature: FeatureIR;
  discoveredLocators: LocatorChoice[];
  bindings: StepBinding[];
  warnings: ReviewItem[];
}

export interface UpdatePomOptions {
  page: string;
  url: string;
  repo: string;
  storageState?: string;
  headed?: boolean;
  browserChannel?: "chrome" | "msedge" | "chromium";
  templates?: string;
}

export interface UpdatePomResult {
  added: { fields: number; methods: number };
  preserved: { fields: number; methods: number };
  filePath: string;
  reviewItems: ReviewItem[];
}
