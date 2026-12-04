/**
 * Public programmatic API for `@vijaypjavvadi/bdd2pw`.
 *
 * The CLI (`src/cli.ts`) and HTTP service (`src/server.ts`) are thin shells
 * over these three functions. See docs/ARCHITECTURE.md §1.
 */

import * as fs from "fs-extra";
import * as path from "path";
// eslint-disable-next-line @typescript-eslint/no-var-requires
const PACKAGE_VERSION: string = (require("../package.json") as { version: string })
  .version;
import type {
  AnalyzeOptions,
  AnalyzeResult,
  PageObjectIR,
  ReviewItem,
  ScaffoldOptions,
  ScaffoldResult,
  StepBinding,
  UpdatePomOptions,
  UpdatePomResult,
} from "./types";
import { parseFeature, substituteOutlinePlaceholders } from "./parser/gherkinParser";
import { isJsonScenarioFile, parseJsonScenarios } from "./parser/jsonScenarioParser";
// v4.0.0 — data-driven scaffolds.
import { loadDataFile, DataLoaderError, type DataRow } from "./data/dataLoader";
import {
  generateSyntheticRows,
  loadSchema,
  SynthGeneratorError,
} from "./data/synthGenerator";
import { injectExamples, reportToReviewItems } from "./data/examplesInjector";
import { scanRepo } from "./repo/repoScanner";
import { scaffoldProject } from "./repo/projectScaffolder";
import { scanPage } from "./discovery/mcpClient";
import { parseSnapshot } from "./discovery/snapshotParser";
import { dedupeLocators, pickLocator } from "./transformers/locatorPicker";
import { resolvePom } from "./transformers/pomResolver";
import { diagnoseStep, matchStep, setActiveDomains } from "./transformers/stepMatcher";
import { emitPageObject, emitTestFile } from "./emitters/facade";
import {
  computeDomHash,
  buildDomHashHeader,
  extractDomHashFromPom,
  prependDomHashHeader,
} from "./discovery/domHash";
import { tscValidate } from "./validate/tscRunner";
import { writeReviewReport } from "./reports/reviewReport";
import { bindingsToMetaSteps, type MetaSidecar } from "./reports/metaSidecar";
import {
  extractUserBlocks,
  isMergeAnnotated,
  mergeUserBlocks,
  prependGeneratedHeader,
} from "./reports/specMerge";
import { camelCase, pascalCase } from "./utils/naming";
import { pageObjectFileName, renderLocatorExpr } from "@vijaypjavvadi/pw-emit";
import { logger } from "./utils/logger";
import {
  CandidateRulesWriter,
  LLMTelemetry,
  createLLMClient,
  matchScenarioWithLLM,
  type LLMClient,
} from "./llm";

/**
 * Field names we never count as "missing" on a POM, because they're
 * synthetic (provided by the Playwright test fixture or by the POM base
 * class) rather than discovered locators.
 */
const RESERVED_FIELD_NAMES = new Set(["page", "context", "browser"]);

export type {
  AnalyzeOptions,
  AnalyzeResult,
  ScaffoldOptions,
  ScaffoldResult,
  UpdatePomOptions,
  UpdatePomResult,
  FeatureIR,
  ScenarioIR,
  StepIR,
  ElementIR,
  LocatorChoice,
  PageObjectIR,
  PomMethodIR,
  StepBinding,
  ReviewItem,
} from "./types";

// Historical: NotImplementedError was used by the pre-v4.0 skeleton to
// mark stubs. Every entry point is implemented now; the class is kept
// here only in case a downstream caller imports it (unexported, so
// unused-vars gates would fire — the prefix below silences that).
class _NotImplementedError extends Error {
  constructor(fn: string, phase: string) {
    super(
      `bdd2pw.${fn}() is not implemented yet — landing in ${phase}. ` +
        `See docs/SCOPE.md §16 (Phasing) for the rollout plan.`,
    );
    this.name = "NotImplementedError";
  }
}

/**
 * Scaffold a Playwright TS test repo from a Gherkin .feature file.
 *
 * Pipeline (see docs/ARCHITECTURE.md §2):
 *   gherkin parse → repo scan → POM resolve → MCP discover →
 *   locator pick → step match → emit → tsc validate → review report.
 *
 * Phase 1a: MCP page discovery uses the file-snapshot fallback. Pass
 * `opts.snapshotFile` to bypass the (not-yet-implemented) real browser
 * scan. Real `@playwright/mcp` integration lands in Phase 1b.
 */
export async function scaffold(opts: ScaffoldOptions): Promise<ScaffoldResult> {
  const reviewItems: ReviewItem[] = [];
  logger.info(
    { feature: opts.feature, page: opts.page, repo: opts.repo },
    "scaffold start",
  );

  // v3.7.1 — normalise the POM class name to PascalCase up-front.
  // TestForge regression #1 from 2026-05-22: a caller passing
  // `page: "repro"` (lowercase) produced a spec like
  //   import { repro } from "../pages/repro.page";
  //   const repro = new repro(page);  // ← TDZ: shadows the import
  // The fix is to ALWAYS render the class name as PascalCase so the
  // camelCase pageVar can never collide. `pascalCase("repro")`
  // returns "Repro"; `pascalCase("LoginPage")` returns "LoginPage"
  // (already PascalCase passes through). pageVar uses camelCase as
  // before, so PascalCase + camelCase produce distinct identifiers.
  const pageClassName = pascalCase(opts.page) || "Page";

  // v3.4.0 — activate any requested domain rule packs. Set once per
  // scaffold() call; cleared by passing an empty/undefined list. The
  // matcher reads activeDomainRules on every matchStep call.
  setActiveDomains(opts.domains);
  if (opts.domains && opts.domains.length > 0) {
    reviewItems.push({
      severity: "info",
      message: `Domain rule packs active: ${opts.domains.join(", ")}.`,
    });
  }

  // 1) Parse Gherkin — or JSON scenarios (v3.2.0, TestForge Issue 8).
  //    The converter produces a FeatureIR with identical shape so the
  //    downstream pipeline is uniform.
  const feature = isJsonScenarioFile(opts.feature)
    ? await parseJsonScenarios(opts.feature)
    : await parseFeature(opts.feature);

  reviewItems.push({
    severity: "info",
    message: `Parsed feature "${feature.name}" — ${feature.scenarios.length} scenario(s)${feature.background ? " + Background" : ""}`,
  });

  // 2) Scaffold target repo if missing playwright.config.ts
  // v4.7.3 — qa-mcp retest finding A. scaffoldProject mutates disk:
  // it creates package.json / playwright.config.ts / tsconfig.json /
  // .gitignore when missing, and (critically since v4.7.1) PATCHES an
  // existing tsconfig.json's `module` and `moduleResolution`. Under
  // --dry-run the user expects nothing to change, so the call is
  // skipped entirely. The review picks up a single info line instead
  // of the usual per-file warnings. `scaffoldResult` is defaulted to
  // an empty-filesWritten shape so the downstream `filesWritten` seed
  // still compiles.
  let scaffoldResult: { filesWritten: string[]; warnings: ReviewItem[] } = {
    filesWritten: [],
    warnings: [],
  };
  if (!opts.dryRun) {
    scaffoldResult = await scaffoldProject({
      repoRoot: opts.repo,
      templatesDir: opts.templates,
      baseUrl: opts.url,
      projectName: feature.name.toLowerCase().replace(/\s+/g, "-"),
      selfHealing: opts.selfHealing,
      // v4.3.0 — pw-self-heal integration.
      selfHealingMode: opts.selfHealingMode,
      legacyHealing: opts.legacyHealing,
      dependencyStrategy: opts.dependencyStrategy,
      // v4.7.0 — POMWright target PoC
      target: opts.target,
    });
    reviewItems.push(...scaffoldResult.warnings);
  } else {
    reviewItems.push({
      severity: "info",
      message:
        "Project scaffolding (package.json / playwright.config.ts / tsconfig.json / .gitignore) skipped because --dry-run is set. A real run would create these if missing, and in v4.7.1+ would also patch an existing tsconfig.json's module+moduleResolution to esnext+bundler.",
    });
  }

  // 3) Scan target repo for existing POMs
  const repoState = await scanRepo(opts.repo);

  // v4.7.0 PoC gap #1 close-out. When --target=pomwright, also parse
  // every existing POMWright-shape POM in `pages/` and merge it into
  // `repoState.pageObjects`. Without this pass the classic scanner
  // sees no fields (POMWright doesn't use class-field locators),
  // every scan looks like CREATE, and AUGMENT re-overwrites the
  // existing registry. With the pass, the resolver's REUSE / AUGMENT
  // decision works against the POMWright path vocabulary, and the
  // attestqa v4.5.x safety nets (P0-1 REUSE no-op, P0-3 unparseable
  // → missing, P0-4 spec-reference guard) apply unchanged.
  if (opts.target === "pomwright") {
    const { parsePomwrightSource } = await import("./repo/pomwrightScanner");
    const pagesDir = path.join(opts.repo, "pages");
    if (await fs.pathExists(pagesDir)) {
      for (const entry of await fs.readdir(pagesDir)) {
        if (!entry.endsWith(".page.ts")) continue;
        const pomPath = path.join(pagesDir, entry);
        const raw = await fs.readFile(pomPath, "utf8").catch(() => undefined);
        if (!raw) continue;
        const parsed = parsePomwrightSource(raw, pomPath);
        if (!parsed) continue;
        // Replace or add the POM in repoState. The classic scanner may
        // have mis-parsed it as empty; overwrite with the POMWright view.
        repoState.pageObjects.set(parsed.pom.className, parsed.pom);
        if (parsed.unparseableFieldNames.length > 0) {
          repoState.unparseableFieldNames.set(
            parsed.pom.className,
            parsed.unparseableFieldNames,
          );
        }
      }
    }
  }

  // 4) Discover page elements
  //    Three modes:
  //      - --no-discovery → skip the scan, use empty list (rule-only probing)
  //      - --snapshot-file → read from disk (CI / regression test path)
  //      - default → real Chromium via @playwright/mcp / playwright
  //    Navigation errors are SOFT-FAILED — they get logged as a warning and
  //    we proceed with an empty element list. This way `BDD_REVIEW.md` still
  //    lands and rule-only steps (`I am on the page`, `should be redirected`)
  //    still produce useful output even when the URL isn't reachable.
  let elements: ReturnType<typeof parseSnapshot> = [];
  // v4.2.0 — DOM-hash tracking. Snapshot is hoisted here so the hash can
  // be embedded in the POM header (§8 below). undefined if discovery
  // failed or was skipped, which suppresses the header.
  let capturedSnapshot: Awaited<ReturnType<typeof scanPage>> | undefined;
  if (opts.noDiscovery) {
    reviewItems.push({
      severity: "info",
      message:
        "Page discovery skipped (--no-discovery). Field-referencing rules will fall to TODO.",
    });
  } else {
    try {
      capturedSnapshot = await scanPage({
        url: opts.url,
        storageState: opts.storageState,
        browserChannel: opts.browserChannel,
        headed: opts.headed,
        snapshotFile: opts.snapshotFile,
      });
      elements = parseSnapshot(capturedSnapshot);
    } catch (err) {
      // v4.5.1 — Bug B. By default a discovery failure is HARD: scaffold()
      // throws so no POM gets rewritten. Previously it warned, continued
      // with an empty element list, and overwrote `pages/*.page.ts` —
      // which blanked out hand-maintained real locators (attestqa run
      // 2026-10-11T21:55Z: 12 real locators replaced with empties).
      //
      // Users who want the pre-v4.5.1 soft-fail (e.g. CI jobs that
      // tolerate discovery outages and never re-scaffold important POMs)
      // can pass `allowEmptyDiscovery: true` / `--allow-empty-discovery`.
      const message = `Page discovery failed: ${(err as Error).message.split("\n")[0]}.`;
      if (opts.allowEmptyDiscovery === true) {
        reviewItems.push({
          severity: "warn",
          message:
            message +
            " Continuing with empty element list (--allow-empty-discovery was set). " +
            "The POM augment path still refuses to overwrite non-empty locators (v4.5.1 Bug B defence).",
          suggestion:
            "Pass --snapshot-file <path.json> to use a captured snapshot, or --no-discovery to skip discovery silently.",
        });
      } else {
        // Rethrow as a NotImplementedError-style typed throw so the CLI
        // layer can map to exit code 4 (same code `analyze` uses on
        // discovery failure). Attach the review items collected so far
        // so BDD_REVIEW.md still records the context.
        const e = new Error(
          message +
            " Scaffold aborted — refusing to overwrite the Page Object with an empty element list. " +
            "Install the browser (`npx playwright install chrome` or `chromium`), fix the URL, OR pass --allow-empty-discovery to restore the pre-v4.5.1 soft-warn behaviour.",
        );
        (e as Error & { exitCode?: number }).exitCode = 4;
        throw e;
      }
    }
  }
  // v4.5.1 — count unresolved locators (pickLocator returned undefined
  // because the element had no stable identifier) BEFORE dedup, so the
  // warning count reflects reality rather than deduped group size.
  const picked = elements.map((e) => pickLocator(e, elements));
  const unresolvedCount = picked.filter((p) => p === undefined).length;
  const candidateChoices = dedupeLocators(picked);
  reviewItems.push({
    severity: "info",
    message: `Discovered ${elements.length} element(s); picked ${candidateChoices.length} unique locator(s)`,
  });
  if (unresolvedCount > 0) {
    reviewItems.push({
      severity: "warn",
      message:
        `${unresolvedCount} of ${elements.length} discovered element(s) had no stable identifier ` +
        `(no role/label/placeholder/testId/text/cssSelector/xpath and no useful tag). ` +
        `These fields are omitted from the Page Object instead of being emitted as unparseable \`locator("")\`.`,
      suggestion:
        "Add a data-testid, role, or aria-label to the affected elements, then re-scaffold. See BDD_REVIEW.md for the per-field list.",
    });
    // Also echo to stdout so CI logs catch it even when BDD_REVIEW.md
    // isn't inspected.
    process.stdout.write(
      `[bdd2pw] ${unresolvedCount} of ${elements.length} fields unresolved — review BDD_REVIEW.md\n`,
    );
  }

  // 5) Resolve POM decision
  // Predict referenced fields by matching steps against a "POM with all candidates"
  // v3.7.1 — derive pageVar + pomFileName from the normalised
  // PascalCase className, not from raw opts.page. Otherwise an input
  // of "repro" would produce className: "Repro" but pageVar: "repro"
  // (correct), while inputs like "loginPage" (camelCase) used to
  // produce className: "loginPage" and pageVar: "loginPage" — collision.
  const pageVar = camelCase(pageClassName);
  const pomFileName = pageObjectFileName(pageClassName);
  const candidatePom: PageObjectIR = {
    className: pageClassName,
    filePath: path.join(opts.repo, "pages", pomFileName),
    fields: candidateChoices,
    methods: [],
    exists: false,
  };
  const provisionalBindings: StepBinding[] = [];
  for (const scenario of feature.scenarios) {
    for (const step of scenario.steps) {
      provisionalBindings.push(matchStep(step, candidatePom, pageVar));
    }
  }
  if (feature.background) {
    for (const step of feature.background) {
      provisionalBindings.push(matchStep(step, candidatePom, pageVar));
    }
  }
  const referencedFields = new Set<string>();
  for (const b of provisionalBindings) {
    if (b.pomCall) {
      const m = b.pomCall.method.match(/^(\w+)\./);
      if (m && !RESERVED_FIELD_NAMES.has(m[1])) referencedFields.add(m[1]);
    }
    if (b.assertion) {
      const m = b.assertion.locator.match(/^[a-zA-Z_$][\w$]*\.(\w+)/);
      if (m && !RESERVED_FIELD_NAMES.has(m[1])) referencedFields.add(m[1]);
    }
  }
  const decision = resolvePom({
    requestedName: pageClassName,
    existing: repoState.pageObjects,
    referencedFields: [...referencedFields],
  });
  reviewItems.push({
    severity: "info",
    message: `POM decision for ${opts.page}: ${decision.decision}${decision.missingFields.length ? ` (missing fields: ${decision.missingFields.join(", ")})` : ""}`,
  });

  // 6) Build the final POM IR (existing fields + only the new ones we need)
  const finalPomRaw: PageObjectIR = buildFinalPom(
    decision,
    pageClassName,
    candidatePom,
    candidateChoices,
  );
  // v4.5.1 — attestqa Bug B defence (part 2). Strip any field whose
  // confidence is "unparseable" BEFORE pw-emit sees the IR; pw-emit
  // would otherwise rebuild them as `page.locator("")`. The source
  // POM file retains these fields' original initialisers because the
  // emitter writes a FRESH file — v5.0 will teach pw-emit to merge
  // field blocks preserving unknown fields verbatim; for v4.5.1 we
  // print a review warning so the user sees them disappear and can
  // re-add them from git.
  const unparseableThisClass = repoState.unparseableFieldNames.get(pageClassName) ?? [];
  const finalPom: PageObjectIR = {
    ...finalPomRaw,
    fields: finalPomRaw.fields.filter((f) => f.confidence !== "unparseable"),
    // v4.7.5 — qa-mcp retest #3 finding D root cause. Previously this
    // kept `finalPomRaw.methods` by reference. On AUGMENT merges the
    // raw methods array is the SAME object as the existing POM's
    // methods array; step 6.5 below then does
    // `finalPom.methods.push({ name: "goto", ... })` which mutated
    // the existing POM's methods array too. That injected `goto` led
    // findNavMethod (NAV_SYNONYMS order: goto, open, ...) to pick
    // the synthesised goto over the real `open()`, producing a spec
    // that called `loginPage.goto()` on a POM that had no such
    // method. Clone the array so the synth push can't escape.
    methods: [...finalPomRaw.methods],
  };
  if (unparseableThisClass.length > 0 && !opts.dryRun) {
    reviewItems.push({
      severity: "warn",
      message:
        `${unparseableThisClass.length} field(s) on existing ${pageClassName} had initialisers bdd2pw's scanner can't parse ` +
        `(custom factory, multi-line, wrapper): ${unparseableThisClass.join(", ")}. ` +
        `These will NOT appear in the regenerated Page Object. Restore them from git if the re-scaffold overwrites your file.`,
      suggestion:
        "If these fields were intentionally wrapped (e.g. withSelfHealing, healOrThrow), either (a) drop the wrapper so bdd2pw can round-trip them, or (b) move the wrapper outside the field declaration. By default v4.5.1+ now SKIPS re-emitting the Page Object when any field is unparseable (the existing file is kept verbatim); pass --force-pom-overwrite to opt into the destructive re-emit.",
    });
  }

  // 6.5) Synthesise a `goto()` method so the spec's `await loginPage.goto()`
  //      actually navigates. Skipped if the POM already has one (e.g. on AUGMENT)
  //      or if no URL was provided.
  if (opts.url && !finalPom.methods.some((m) => m.name === "goto")) {
    finalPom.methods.push({
      name: "goto",
      params: [],
      body: `await this.page.goto(${JSON.stringify(opts.url)});`,
      origin: "generated",
    });
  }

  // v4.7.2 — qa-mcp handoff item 2. Decide NOW whether the write of
  // `finalPom` will be skipped, so step matching (below) can bind
  // against the POM that will actually be on disk rather than the
  // scanner's candidate.
  //
  // Pre-v4.7.2 the matcher always used `finalPom`, and the skip
  // decision happened after matching. When the scanner's candidate
  // carried invented field names (e.g. a <div> of help text picked up
  // as `acceptedUsernamesAreStandardUserlock`) and the POM write was
  // then skipped, the emitted spec called `loginPage.acceptedUsernamesAreStandardUserlock.fill(...)`
  // — a member that existed only on the discarded candidate. The
  // scaffolded project didn't compile; the qa-mcp Copilot session
  // silently rewrote the spec by hand and reported success.
  //
  // The skip condition is a pure function of inputs known here:
  // the resolver decision, the existing-POM unparseable field count,
  // and the --force-pom-overwrite opt-in. Keep this duplicated with
  // the later gate (around step 8) rather than threading a boolean
  // through the data-source / LLM setup sections above; the two
  // computations MUST stay identical.
  const existingUnparseableCountEarly =
    repoState.unparseableFieldNames.get(pageClassName)?.length ?? 0;
  const shouldSkipPomEmitEarly =
    (decision.decision === "AUGMENT" || decision.decision === "REUSE") &&
    existingUnparseableCountEarly > 0 &&
    opts.forcePomOverwrite !== true;
  const existingPomForBindings = repoState.pageObjects.get(pageClassName);
  // v4.7.3 — qa-mcp retest finding D (sub-bug of v4.7.2 finding 2).
  // v4.7.2 synthesised a `goto` method onto `pomForBindings` when the
  // kept POM didn't have one, so a "Given I am on the login page"
  // step would bind. But the sel2pw-generated LoginPage has `open()`,
  // not `goto()` — and the kept-POM path is EXACTLY the one where we
  // must not invent members the on-disk file lacks (same class of
  // bug as the one v4.7.2 was fixing). v4.7.3 does NOT synth `goto`
  // onto the kept POM. The matcher will bind the navigation step to
  // whatever navigation method the existing POM actually exposes
  // (`goto`, `open`, `visit`, `navigate`, `load`) via the normal
  // step-rule path, or fall to TODO with a review warning if none
  // match. A follow-up info item makes the choice visible.
  const pomForBindings: PageObjectIR =
    shouldSkipPomEmitEarly && existingPomForBindings ? existingPomForBindings : finalPom;
  if (shouldSkipPomEmitEarly && existingPomForBindings) {
    const navMethod = existingPomForBindings.methods.find((m) =>
      /^(goto|open|visit|navigate|load)$/i.test(m.name),
    );
    reviewItems.push({
      severity: "info",
      message:
        `Spec bindings will resolve against the existing ${pageClassName} on disk ` +
        `(${existingPomForBindings.fields.length} field(s), ${existingPomForBindings.methods.length} method(s)), not the scanner's candidate. ` +
        `v4.7.2 behaviour for the "spec references a POM that wasn't written" shape, with v4.7.3's refinement: ` +
        `no goto() is synthesised onto the kept POM, so a navigation step binds to the on-disk method name` +
        (navMethod
          ? ` (${pageClassName}.${navMethod.name}() detected)`
          : " — none detected; the step will fall to TODO") +
        `.`,
    });
  }

  // 7) Re-match steps now that the final POM is known.
  //    v2.0: when --llm is set, each step that no rule matched is offered
  //    to the LLM (see src/llm/llmStepMatcher.ts). Every LLM-generated
  //    binding lands in artefacts/candidate-rules.jsonl for offline review.
  // v2.2.0 — wire bdd2pw's pino logger into the LLM client so cache
  // fallbacks, governance latencies, provider call timings, and step
  // deadline expirations show up in the standard JSON-formatted scaffold
  // log. Without this, the LLM module's diagnostics were a no-op stream
  // and operators had to wait for review items at scaffold-end (or
  // 8 minutes of silence on a hang).
  // v3.9.0 — generate scaffoldId BEFORE the LLM client so the
  // telemetry collector can stamp it into the sidecar.
  const scaffoldId = `scaffold-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

  // v3.9.0 — opt-in telemetry collector. Subscribes to the same
  // LLMLogEvent stream pino consumes; aggregates per-call latency +
  // token counts + cache state + cost into a single sidecar JSON
  // written after scaffold completes.
  const telemetry = opts.llmStats
    ? new LLMTelemetry(scaffoldId, PACKAGE_VERSION)
    : undefined;

  const llm: LLMClient | undefined = createLLMClient(
    opts.llmConfig
      ? {
          ...opts.llmConfig,
          log: (event) => {
            // Map LLMLogEvent → pino log call. `error` events go to
            // logger.warn so they surface above the default level threshold
            // without breaking exit codes; everything else is `info`.
            const level = event.kind === "error" ? "warn" : "info";
            (logger as unknown as Record<string, (o: unknown, m: string) => void>)[level](
              { llm: event },
              `llm.${event.kind}`,
            );
            // v3.9.0 — fan the same event into telemetry when on.
            telemetry?.handleEvent(event);
          },
        }
      : undefined,
    opts.repo,
  );
  const candidates = llm ? new CandidateRulesWriter(opts.repo) : undefined;

  // v4.0.0 — data-driven Examples injection. If --data or --gen-data was
  // passed, swap every Scenario Outline's examples with externally-sourced
  // rows BEFORE step matching or emit runs. Failures fall back to inline
  // Examples and surface as ReviewItems (graceful degradation, same as
  // the LLM fallback failure mode).
  if (opts.dataSource) {
    const ds = opts.dataSource;
    let rows: DataRow[] = [];
    let sourceLabel = "";
    let dataLoadFailed = false;
    try {
      if (ds.type === "file" && ds.path) {
        rows = loadDataFile(ds.path);
        sourceLabel = ds.path;
      } else if (ds.type === "synthetic" && ds.schemaPath) {
        const schema = loadSchema(ds.schemaPath);
        rows = await generateSyntheticRows(schema, {
          rows: ds.rows ?? 20,
          seed: ds.seed ?? 42,
          llm: llm ?? undefined,
        });
        sourceLabel = `synthetic(${ds.schemaPath}, ${rows.length} rows)`;
      } else {
        throw new Error(
          `Invalid dataSource: type=${ds.type}, path=${ds.path}, schemaPath=${ds.schemaPath}`,
        );
      }
    } catch (err) {
      dataLoadFailed = true;
      const msg = err instanceof Error ? err.message : String(err);
      const kind =
        err instanceof DataLoaderError
          ? "Data file load"
          : err instanceof SynthGeneratorError
            ? "Synthetic data generation"
            : "Data source";
      reviewItems.push({
        severity: "warn",
        message: `${kind} failed; falling back to inline Examples. Reason: ${msg}`,
      });
    }
    if (!dataLoadFailed && rows.length > 0) {
      const report = injectExamples(feature, rows);
      reviewItems.push(...reportToReviewItems(report, sourceLabel));
    }
  }
  const llmCtx = {
    llm,
    candidates,
    scaffoldId,
    url: opts.url,
    stepDeadlineMs: opts.llmConfig?.stepTimeoutMs,
    // v3.5.0 — opt out of per-scenario batching when the consumer
    // wants strict 1:1 call accounting or has hit a provider token
    // limit on batches. Default false; per-scenario batching is on.
    disableBatch: opts.llmConfig?.disableBatch ?? false,
  };

  // v3.5.0 — switch the per-step LLM fallback to per-scenario batching.
  // When `llmConfig.disableBatch === true` (or no LLM client is set),
  // matchScenarioWithLLM still walks the rule path and falls back to
  // single-step matchStepWithLLM under the hood, so behavior is
  // identical for those configurations.
  const finalBindingsByScenario: { name: string; bindings: StepBinding[] }[] = [];
  for (const scenario of feature.scenarios) {
    const bindings = await matchScenarioWithLLM(
      scenario.steps,
      // v4.7.2 — qa-mcp handoff item 2. Bindings target the POM that
      // will actually be on disk after the scaffold, not the scanner's
      // candidate. See the `pomForBindings` block above.
      pomForBindings,
      pageVar,
      llmCtx,
    );
    finalBindingsByScenario.push({ name: scenario.name, bindings });
  }
  // Background steps are treated as a synthetic scenario for batching:
  // they share the same POM context and run together in beforeEach.
  const beforeEachBindings: StepBinding[] = feature.background?.length
    ? await matchScenarioWithLLM(feature.background, pomForBindings, pageVar, llmCtx)
    : [];

  // Outline scenarios — flatten Examples into one test per row.
  // v3.0.0 — also carry scenario.tags through so the emitter can detect
  // @api / @ui and inject the right scaffolding (APIResponse import,
  // describe-scoped state, per-test reset).
  const flattened: { name: string; bindings: StepBinding[]; tags?: string[] }[] = [];
  for (const scenario of feature.scenarios) {
    if (scenario.examples && scenario.examples.length > 0) {
      for (const row of scenario.examples) {
        // v3.5.0 — also batch the outline-expanded per-row steps. The
        // POM context is identical across rows, but the step text
        // differs after placeholder substitution — so the cache keys
        // are independent and the batch contains genuinely new
        // material per row.
        const expandedSteps = scenario.steps.map((step) => ({
          ...step,
          text: substituteOutlinePlaceholders(step.text, row),
        }));
        const expanded = await matchScenarioWithLLM(
          expandedSteps,
          // v4.7.2 — handoff item 2; see pomForBindings block above.
          pomForBindings,
          pageVar,
          llmCtx,
        );
        const labels = Object.entries(row)
          .map(([k, v]) => `${k}=${v}`)
          .join(", ");
        flattened.push({
          name: `${scenario.name} [${labels}]`,
          bindings: expanded,
          tags: scenario.tags,
        });
      }
    } else {
      const found = finalBindingsByScenario.find((s) => s.name === scenario.name)!;
      flattened.push({ ...found, tags: scenario.tags });
    }
  }

  // Log LLM usage stats so the operator sees what got LLM-matched.
  // v2.0.1: surface ATTEMPTS not just SUCCESSES — a run that "made 0
  // calls" but actually attempted 17 (all failing on a bad API key, a
  // dead governance sidecar, a missing better-sqlite3 native binding,
  // etc.) was previously invisible from the scaffold log.
  // v2.0.2: also surface cache-backend fallback once per scaffold so a
  // NODE_MODULE_VERSION mismatch (or any other cache-load failure) is
  // visible in BDD_REVIEW.md — not silently buried in heal-events or
  // missed entirely.
  if (llm) {
    const succeeded = llm.callsMade();
    const attempted = llm.callsAttempted ? llm.callsAttempted() : succeeded;
    const failed = attempted - succeeded;
    const max = opts.llmConfig?.maxCalls ?? 50;
    const failPart = failed > 0 ? ` (${failed} failed)` : "";
    reviewItems.push({
      severity: "info",
      message: `LLM fallback: ${succeeded} successful / ${attempted} attempted${failPart}, max ${max}. Cache hits counted as 0.`,
    });

    // v2.0.2 — cache backend status. We check `=== false` (not falsy) so
    // the null "not yet initialised" case (no LLM calls were made because
    // every step matched a rule) doesn't produce a noisy false alarm.
    const persistent = llm.cacheBackendPersistent ? llm.cacheBackendPersistent() : null;
    if (persistent === false) {
      const reason = llm.cacheBackendFallbackReason
        ? llm.cacheBackendFallbackReason()
        : undefined;
      reviewItems.push({
        severity: "warn",
        message:
          "LLM cache backend unavailable — fell back to in-memory cache for this run." +
          (reason ? ` Underlying reason: ${reason}.` : "") +
          " Bindings won't persist across runs; every scaffold pays full LLM cost.",
        suggestion:
          "Run `npm rebuild better-sqlite3 --build-from-source` in the consumer repo, OR ensure the prebuild matches the runtime Node version (NODE_MODULE_VERSION).",
      });
    }
  }

  // v3.6.0 — render a per-warning rule trace when opts.diagnostics is on.
  // Helper here keeps the inline loops below readable.
  const buildDetails = (b: StepBinding): string[] | undefined => {
    if (!opts.diagnostics) return undefined;
    // v4.7.2 — diagnose against the same POM the binding resolved
    // against. Prevents a false "rule declined — no field X" trace
    // when the kept-POM path is in effect.
    const trace = diagnoseStep(b.step, pomForBindings, pageVar);
    if (trace.length === 0) return undefined;
    return trace.map((t) => {
      const status = t.matchedButDeclined ? "matched-but-declined" : "no-match";
      const captureSuffix =
        t.captures && t.captures.length > 0
          ? ` · captures: ${t.captures.map((c) => JSON.stringify(c)).join(", ")}`
          : "";
      return `**${t.ruleId}** (${status}) — \`${t.patternSource}\`${captureSuffix}`;
    });
  };

  for (const sc of flattened) {
    for (const b of sc.bindings) {
      if (b.warning) {
        reviewItems.push({
          severity: "warn",
          message: `[${sc.name}] ${b.warning}`,
          suggestion:
            "Add a custom step rule, enable --llm fallback, or hand-edit the spec.",
          details: buildDetails(b),
        });
      }
    }
    // v4.4.0 — Slice 1 (LLM quarantine lane). Any scenario with at
    // least one LLM-produced binding earns the `@llm-generated` tag so
    // teams can filter runs with `--grep-invert @llm-generated` for a
    // trusted-only lane. The tag is idempotent — a re-scaffold that
    // finds every step now rule-bound drops it automatically.
    const hasLlmBinding = sc.bindings.some((b) => b.provenance?.source === "llm");
    if (hasLlmBinding) {
      const existing = sc.tags ?? [];
      if (!existing.includes("@llm-generated")) {
        sc.tags = [...existing, "@llm-generated"];
      }
    } else if (sc.tags) {
      // No LLM bindings in this scenario — strip the tag if it was
      // present from a previous re-scaffold with different inputs.
      sc.tags = sc.tags.filter((t) => t !== "@llm-generated");
    }
  }
  // Background bindings emit into beforeEach but their warnings were being
  // dropped from the review report. Surface them with a [Background] tag.
  for (const b of beforeEachBindings) {
    if (b.warning) {
      reviewItems.push({
        severity: "warn",
        message: `[Background] ${b.warning}`,
        suggestion:
          "Add a custom step rule, enable --llm fallback, or hand-edit the spec.",
        details: buildDetails(b),
      });
    }
  }

  const filesWritten: string[] = [...scaffoldResult.filesWritten];
  // v4.6.0 — attestqa P1-1 tsc-regression rollback. Keyed by abs path;
  // value is the pre-emit file contents, or null if the file didn't
  // exist before this scaffold run. Populated from the write sites
  // below, consumed after tsc validation.
  const preEmitSnapshots = new Map<string, string | null>();
  const snapshotBeforeWrite = async (filePath: string): Promise<void> => {
    if (preEmitSnapshots.has(filePath)) return; // first-write wins
    try {
      const prior = await fs.readFile(filePath, "utf8");
      preEmitSnapshots.set(filePath, prior);
    } catch {
      preEmitSnapshots.set(filePath, null);
    }
  };

  // v4.2.0 — drift detection. Runs BEFORE the emit so a warning lands
  // even if the emit itself fails partway through. `driftDetected` is
  // surfaced in the return value for --fail-on-drift CI behaviour.
  let driftDetected = false;
  const currentDomHash = capturedSnapshot ? computeDomHash(capturedSnapshot) : undefined;
  if (currentDomHash && decision.existing) {
    const existingPomContents = await fs
      .readFile(decision.existing.filePath, "utf8")
      .catch(() => undefined);
    if (existingPomContents) {
      const previousHash = extractDomHashFromPom(existingPomContents);
      if (previousHash && previousHash !== currentDomHash) {
        driftDetected = true;
        reviewItems.push({
          severity: "warn",
          message:
            "DOM DRIFT detected: the page's accessibility tree has changed since the last scaffold. " +
            "Previous hash " +
            previousHash.slice(0, 12) +
            "… → new hash " +
            currentDomHash.slice(0, 12) +
            "…. Any pinned locators may now point at moved or missing elements.",
          suggestion:
            "Review the diff between the last snapshot and the current one, then re-run the affected specs to confirm behaviour. Pass --fail-on-drift in CI to gate merges on this signal.",
          file: finalPom.filePath,
        });
      } else if (!previousHash) {
        reviewItems.push({
          severity: "info",
          message:
            "Existing POM predates v4.2 dom-hash tracking. First scaffold with v4.2+ will embed a baseline hash; future runs will detect drift.",
          file: finalPom.filePath,
        });
      }
    }
  }

  // v4.5.1 — attestqa Bug B defence (part 3). The repo scanner only reads
  // locators from field DECLARATIONS (`readonly foo: Locator = page.getBy...`),
  // not from constructor assignments (`this.foo = page.getBy...` — the shape
  // bdd2pw itself emits). On AUGMENT, pw-emit regenerates the whole file
  // from the IR, so any field whose initialiser lives in the constructor
  // would be re-emitted as `page.locator("")`.
  //
  // Rather than ship a destructive rewrite, v4.5.1 refuses to overwrite
  // an existing Page Object when the scanner found ANY unparseable
  // field on it. Users opt back in to the overwrite via
  // `--force-pom-overwrite` / `forcePomOverwrite: true`.
  //
  // v4.5.4 — attestqa 2026-10-16 reported the guard misfired for POMs
  // where EVERY field was unparseable (the common case for POMs bdd2pw
  // itself emitted — all locators live in the constructor). With no
  // *missing* fields, the resolver returned decision=REUSE rather than
  // AUGMENT, the AUGMENT-only guard didn't fire, and pw-emit regenerated
  // the file from the "unparseable"-filtered IR — which had zero fields
  // left — overwriting the POM with an empty class and breaking every
  // call site in the spec. The guard now triggers on REUSE too, because
  // REUSE in the "all fields unparseable" state is just AUGMENT with
  // missingFields=[] — same destructive outcome if we re-emit.
  // v4.7.2 — shouldSkipPomEmit was computed EARLIER (see
  // `shouldSkipPomEmitEarly` above) so step matching could bind
  // against the kept-POM interface. Alias the names here to keep the
  // downstream block untouched.
  const existingUnparseableCount = existingUnparseableCountEarly;
  const shouldSkipPomEmit = shouldSkipPomEmitEarly;
  if (shouldSkipPomEmit) {
    reviewItems.push({
      severity: "warn",
      message:
        `Skipped overwriting ${pageClassName} — the existing Page Object has ${existingUnparseableCount} ` +
        `field(s) whose initialiser bdd2pw's scanner can't round-trip (the common cause: locators ` +
        `assigned in the constructor rather than at the declaration). Re-emitting would destroy them.`,
      suggestion:
        "If you intended to rewrite the Page Object, pass --force-pom-overwrite. Otherwise leave the existing file as-is; the spec file is written against its public interface.",
    });
    process.stdout.write(
      `[bdd2pw] Skipped overwriting ${finalPom.filePath} to protect ${existingUnparseableCount} hand-maintained locator(s). Pass --force-pom-overwrite to override.\n`,
    );
  }

  // v4.5.5 — attestqa 2026-10-16 P0-1. REUSE means "the existing Page
  // Object is good as-is; no new fields to append". emitPageObject +
  // the file write below both become no-ops for REUSE: there's no new
  // content to merge in, and the unparseable-filter step was turning
  // an identity write into a destructive one when the existing file
  // was already-correct bdd2pw output. The spec emit downstream still
  // runs — it only reads the POM's public interface.
  const isReuseNoop = decision.decision === "REUSE";
  if (isReuseNoop) {
    reviewItems.push({
      severity: "info",
      message: `${pageClassName} reused as-is; not rewritten (REUSE decision).`,
    });
  }

  // v4.7.3 — qa-mcp retest finding B. Flipped to true in the
  // spec-refusal branch below so the CLI can exit non-zero.
  let specRefused = false;
  if (!opts.dryRun) {
    // 8) Emit Page Object
    const pomEmitMode = decision.decision === "CREATE" ? "create" : "augment";
    const pomEmit = emitPageObject({
      pom: finalPom,
      mode: pomEmitMode,
      existing: decision.existing
        ? await fs.readFile(decision.existing.filePath, "utf8").catch(() => undefined)
        : undefined,
      // v4.3.0 — the pw-emit healing shim (healOrThrow wrapping) is ONLY
      // emitted for --legacy-healing. New-mode healing is transparent —
      // the emitted spec imports `test` from a fixtures file that wraps
      // the base test with `withSelfHealing(...)`, so POM classes need
      // no changes and every field call heals through the wrapped page.
      selfHealingShim: opts.selfHealing === true && opts.legacyHealing === true,
    });
    reviewItems.push(...pomEmit.warnings.map((w) => ({ ...w, file: finalPom.filePath })));
    // v4.2.0 — prepend DOM-hash header if we have a snapshot. Header is
    // idempotent (replaces any prior header block from a previous
    // scaffold) so re-emitting doesn't stack duplicates.
    let pomContents = pomEmit.contents;
    if (currentDomHash) {
      pomContents = prependDomHashHeader(
        pomContents,
        buildDomHashHeader(currentDomHash, opts.url),
      );
    }
    // v4.5.1 — Bug B defence. Skip the write when the existing POM has
    // unparseable fields the scanner can't round-trip. The warning +
    // stdout notice were pushed above.
    // v4.5.5 — also skip unconditionally on REUSE (P0-1 above).
    // v4.6.0 — attestqa P0-4 spec-reference safety net. Even when the
    // other guards would allow the write, refuse it if the new POM
    // would drop a property name that any existing spec file still
    // uses. This is the general safety net — it catches the Bug B
    // class, the P0-1/P0-3 class, and any future "candidate POM lost
    // a method the specs rely on" shape, with one check regardless of
    // the resolver's decision.
    const specReferenceCheck =
      !isReuseNoop && !shouldSkipPomEmit
        ? await findMembersStillUsedInSpecs({
            repoDir: opts.repo,
            pageClassName,
            newMembers: new Set<string>([
              ...finalPom.fields.map((f) => f.fieldName),
              ...finalPom.methods.map((m) => m.name),
            ]),
          })
        : { stillUsed: [] as Array<{ member: string; file: string; line: number }> };

    const blockedByStillUsed =
      specReferenceCheck.stillUsed.length > 0 && opts.forcePomOverwrite !== true;
    if (specReferenceCheck.stillUsed.length > 0) {
      const summary = specReferenceCheck.stillUsed
        .slice(0, 10)
        .map((u) => `${u.member} (${path.relative(opts.repo, u.file)}:${u.line})`)
        .join("; ");
      const extra =
        specReferenceCheck.stillUsed.length > 10
          ? ` (+${specReferenceCheck.stillUsed.length - 10} more)`
          : "";
      reviewItems.push({
        severity: blockedByStillUsed ? "error" : "warn",
        message:
          `Refusing to overwrite ${pageClassName}: the new Page Object would remove ${specReferenceCheck.stillUsed.length} ` +
          `member(s) still referenced by existing specs — ${summary}${extra}.`,
        suggestion:
          "Add the missing members to the Page Object (either by annotating the page element so bdd2pw discovers it, or hand-authoring the field), " +
          "or pass --force-pom-overwrite to acknowledge the breaking change.",
      });
      if (blockedByStillUsed) {
        process.stdout.write(
          `[bdd2pw] Refused to overwrite ${finalPom.filePath}: ${specReferenceCheck.stillUsed.length} member(s) still used by specs. Pass --force-pom-overwrite to override.\n`,
        );
      }
    }

    if (!shouldSkipPomEmit && !isReuseNoop && !blockedByStillUsed) {
      await fs.ensureDir(path.dirname(finalPom.filePath));
      await snapshotBeforeWrite(finalPom.filePath);
      await fs.writeFile(finalPom.filePath, pomContents, "utf8");
      filesWritten.push(finalPom.filePath);
    }

    // 9) Emit spec file. pageObjectFileName returns "login.page.ts"; strip
    //    the trailing ".ts" for both the spec file stem and the import path.
    const pomStem = pomFileName.replace(/\.ts$/, ""); // "login.page"
    // v4.4.0 — spec stem resolution. When `opts.specName` is set, use it
    // verbatim for the spec file + its sidecar + merge-mode lookup.
    // Otherwise fall back to the historical POM-derived stem. The POM
    // filename, class name, and `../pages/<pomStem>` import path are
    // never touched — only the spec filename. See attestqa integration
    // note dated 2026-10-11 for the motivation.
    const resolvedSpecName =
      opts.specName && opts.specName.trim().length > 0
        ? opts.specName
            .trim()
            .replace(/\.spec\.ts$/, "")
            .replace(/\.spec$/, "")
        : undefined;
    const specStem = resolvedSpecName ?? pomStem.replace(/\.page$/, ""); // "login"
    const specPath = path.join(opts.repo, "tests", `${specStem}.spec.ts`);
    // v4.7.0 — POMWright target PoC (POMWright#63). When
    // --target=pomwright, re-emit BOTH the POM and the spec via
    // pomwrightEmitter and skip the classic paths below. The POM file
    // path is the same (pages/<name>.page.ts); the spec file path is
    // the same (tests/<name>.spec.ts). Everything else in the pipeline
    // (tsc validate, review report, rollback guard, etc.) still runs.
    let specEmit: { contents: string; warnings: ReviewItem[] };
    if (opts.target === "pomwright") {
      const { emitPomwrightPom, emitPomwrightSpec } =
        await import("./emitters/pomwrightEmitter");
      const urlObj = new URL(opts.url);
      // v4.7.0 PoC gap #1 — if the scanner parsed an existing POMWright
      // POM for this class, carry its registrations + @step() methods
      // forward so AUGMENT preserves hand-curated work.
      const existingPomwrightPom = repoState.pageObjects.get(pageClassName);
      const existingRegistrations = new Map<string, string>();
      const existingMethods: Array<{ name: string; body: string }> = [];
      if (existingPomwrightPom) {
        for (const f of existingPomwrightPom.fields) {
          if (f.confidence === "unparseable") continue;
          existingRegistrations.set(f.fieldName, `${f.api}(${f.args})`);
        }
        for (const m of existingPomwrightPom.methods) {
          if (m.origin === "existing") {
            existingMethods.push({ name: m.name, body: m.body });
          }
        }
      }
      // First pass: emit the POM to get pathByFieldName for the spec
      // rewriter. We pass methodsAppend later on the second pass only
      // if stepMethods was requested.
      const pomwrightPom1 = emitPomwrightPom({
        pom: finalPom,
        baseUrl: urlObj.origin,
        urlPath: urlObj.pathname + urlObj.search + urlObj.hash,
        existingRegistrations,
        existingMethods,
      });
      // Spec emission uses the path map; also returns pomMethodsAppend
      // when stepMethods is set (v4.7.0 PoC gap #2a close-out).
      specEmit = emitPomwrightSpec({
        describeName: feature.name,
        pomClassName: pageClassName,
        pomVar: pageVar,
        pomImportPath: `../pages/${pomStem}`,
        scenarios: flattened,
        pathByFieldName: pomwrightPom1.pathByFieldName,
        beforeEach: beforeEachBindings.length ? beforeEachBindings : undefined,
        stepMethods: opts.pomwrightStepMethods === true,
        // v4.7.0 — parity with the classic emitter's v4.6.4 default:
        // mark tests with any unbound step as test.fixme() so
        // Playwright reports them skipped rather than silently passed.
        todoStepHandling: opts.todoStepHandling ?? "skip",
      }) as typeof specEmit & { pomMethodsAppend?: string };
      // Second pass: re-emit the POM with the method block appended,
      // but only when the spec emitter actually produced one.
      const methodsAppend = (specEmit as { pomMethodsAppend?: string }).pomMethodsAppend;
      const pomwrightPomFinal = methodsAppend
        ? emitPomwrightPom({
            pom: finalPom,
            baseUrl: urlObj.origin,
            urlPath: urlObj.pathname + urlObj.search + urlObj.hash,
            methodsAppend,
            existingRegistrations,
            existingMethods,
          })
        : pomwrightPom1;
      // Overwrite the POM contents that would have been written by the
      // classic path above.
      if (!shouldSkipPomEmit && !isReuseNoop && !blockedByStillUsed) {
        await fs.writeFile(finalPom.filePath, pomwrightPomFinal.contents, "utf8");
        // filesWritten was already pushed by the classic write; don't double-count.
      }
      reviewItems.push(
        ...pomwrightPomFinal.warnings.map((w) => ({ ...w, file: finalPom.filePath })),
      );
    } else {
      specEmit = emitTestFile({
        describeName: feature.name,
        beforeEach: beforeEachBindings.length ? beforeEachBindings : undefined,
        scenarios: flattened,
        pomImports: [
          {
            // v3.7.1 — use the normalised PascalCase className so the
            // emitted `import { Repro } from ...` and `new Repro(page)`
            // don't shadow the camelCase `const repro = ...` variable.
            className: pageClassName,
            fromPath: `../pages/${pomStem}`,
          },
        ],
        // v3.1.0 — pass through the instrumentation flags so cloud-jobs /
        // TestForge can opt into per-step hooks + boundary markers.
        stepHooks: opts.stepHooks === true,
        stepMarkers: opts.stepMarkers === true,
        // v4.4.1 — provenance comments default ON. Users opt out via
        // --no-provenance-comments or `provenanceComments: false`.
        provenanceComments: opts.provenanceComments !== false,
        // v4.6.4 — attestqa handoff. Default "skip" marks tests with any
        // unbound step as test.fixme() so Playwright reports them skipped
        // rather than silently passed.
        todoStepHandling: opts.todoStepHandling ?? "skip",
      });
    }
    reviewItems.push(...specEmit.warnings.map((w) => ({ ...w, file: specPath })));
    await fs.ensureDir(path.dirname(specPath));
    // v3.2.0 — TestForge Issue 7: merge mode. Preserve user-edited
    // `// bdd2pw:user-block` sections from the existing spec, and
    // prepend a `// bdd2pw:generated v=… source=…` header so future
    // merges can recognise our own output.
    let finalSpec = specEmit.contents;

    // v4.3.0 — pw-self-heal integration. When --self-healing is on and
    // --legacy-healing is not set, redirect the emitted spec's `test` /
    // `expect` import from `@playwright/test` to the sibling `./fixtures`
    // file scaffoldProject wrote. The fixtures file re-exports the two
    // symbols with `withSelfHealing()` applied to `test`, so every
    // `page` fixture in the spec heals broken locators at runtime.
    // Only rewrites the exact top-of-file import — inline type-only
    // imports elsewhere in the spec are left untouched.
    if (opts.selfHealing === true && opts.legacyHealing !== true) {
      finalSpec = finalSpec.replace(
        /^import\s+\{\s*test\s*,\s*expect\s*\}\s+from\s+["']@playwright\/test["'];\s*$/m,
        'import { test, expect } from "./fixtures";',
      );
    }
    if (opts.merge) {
      finalSpec = prependGeneratedHeader(
        finalSpec,
        PACKAGE_VERSION,
        path.relative(opts.repo, opts.feature),
      );
      if (await fs.pathExists(specPath)) {
        const previous = await fs.readFile(specPath, "utf8");
        if (isMergeAnnotated(previous)) {
          const preserved = extractUserBlocks(previous);
          if (preserved.size > 0) {
            finalSpec = mergeUserBlocks(finalSpec, preserved);
            reviewItems.push({
              severity: "info",
              message: `[merge] preserved ${preserved.size} user-block section(s) in ${path.basename(specPath)}.`,
            });
          }
        }
      }
    }
    // v4.7.2 — qa-mcp handoff item 1 (silent spec overwrite). --force
    // is already documented as "Overwrite existing spec files" (cli.ts
    // line 141 since v3.x) but the write below never consulted it; any
    // pre-existing spec at this path was clobbered. Refuse the write
    // unless --force or --merge is in effect. Merge mode explicitly
    // preserves user-blocks above, so it does not need this guard.
    // v4.7.3 — qa-mcp retest finding B. Also track the refused state
    // at scaffold-result level so the CLI can exit non-zero.
    let specWasWritten = false;
    if (!opts.force && !opts.merge && !opts.dryRun && (await fs.pathExists(specPath))) {
      specRefused = true;
      reviewItems.push({
        severity: "error",
        file: specPath,
        message:
          `Refusing to overwrite ${path.relative(opts.repo, specPath)}: a spec file already exists at this path. ` +
          `bdd2pw would have replaced its contents; this is destructive when the existing file was authored by hand, by sel2pw, or by another tool.`,
        suggestion:
          "Pass --force to overwrite (any existing tests at this path will be lost), --merge to preserve `// bdd2pw:user-block` sections, or --spec-name to write to a different filename.",
      });
      process.stdout.write(
        `[bdd2pw] Refused to overwrite ${specPath}: spec file already exists. Pass --force to override, --merge to preserve user blocks, or --spec-name to write to a different name.\n`,
      );
    } else {
      await snapshotBeforeWrite(specPath);
      await fs.writeFile(specPath, finalSpec, "utf8");
      filesWritten.push(specPath);
      specWasWritten = true;
    }

    // v3.2.0 — TestForge Issue 10: emit a *.spec.meta.json sidecar
    // describing every step's intent / locator / assertion. Off by
    // default; consumers opt in via `opts.metaSidecar`.
    // v4.7.2 — gated on specWasWritten so the sidecar never describes
    // a spec file that disagrees with what's actually on disk.
    if (opts.metaSidecar && specWasWritten) {
      const sidecar: MetaSidecar = {
        version: PACKAGE_VERSION,
        source: path.relative(opts.repo, opts.feature),
        scenarios: flattened.map((s) => ({
          name: s.name,
          tags: s.tags,
          steps: bindingsToMetaSteps(s.bindings),
        })),
      };
      const metaPath = specPath.replace(/\.spec\.ts$/, ".spec.meta.json");
      await fs.writeFile(metaPath, JSON.stringify(sidecar, null, 2), "utf8");
      filesWritten.push(metaPath);
    }
  }

  // 10) Validate
  // v4.7.2 — qa-mcp handoff item 4. Thread through `tscSkipped` so
  // callers can tell "tsc ran and found 0 errors" (passed) apart from
  // "tsc never ran" (unknown). Pre-v4.7.2 collapsed both to
  // `tscErrorCount: 0` which read as a green type-check and caused the
  // qa-mcp Copilot session to report success on a repo that didn't
  // even have node_modules.
  let tscErrorCount = 0;
  let tscSkipped = true;
  if (!opts.dryRun && !opts.noValidate) {
    const tscResult = await tscValidate(opts.repo);
    tscErrorCount = tscResult.errorCount;
    tscSkipped = tscResult.skipped;
    reviewItems.push(...tscResult.items);
  }

  // 10b) v4.6.0 — attestqa P1-1 tsc-regression rollback. If opted in,
  // and tsc reported ANY error, restore every pre-emit snapshot for the
  // files we just wrote. Files that didn't exist before are deleted.
  // Reports what was rolled back so the caller can see what happened.
  const rolledBack: string[] = [];
  if (
    opts.rollbackOnTscErrors === true &&
    tscErrorCount > 0 &&
    !opts.dryRun &&
    !opts.noValidate
  ) {
    for (const [filePath, prior] of preEmitSnapshots.entries()) {
      try {
        if (prior === null) {
          await fs.remove(filePath);
        } else {
          await fs.writeFile(filePath, prior, "utf8");
        }
        rolledBack.push(filePath);
      } catch (err) {
        logger.error({ filePath, err }, "rollback failed for file");
      }
    }
    // Drop rolled-back entries from filesWritten so the caller's report
    // reflects what's actually on disk.
    const rolledSet = new Set(rolledBack);
    for (let i = filesWritten.length - 1; i >= 0; i--) {
      if (rolledSet.has(filesWritten[i])) filesWritten.splice(i, 1);
    }
    reviewItems.push({
      severity: "error",
      message:
        `Rolled back ${rolledBack.length} file(s) because tsc reported ${tscErrorCount} error(s) on the scaffold output. ` +
        `Rolled: ${rolledBack
          .slice(0, 5)
          .map((f) => path.relative(opts.repo, f))
          .join(
            ", ",
          )}${rolledBack.length > 5 ? ` (+${rolledBack.length - 5} more)` : ""}.`,
      suggestion:
        "Fix the tsc errors (either by annotating the page elements bdd2pw couldn't resolve, hand-authoring the missing locators, or dropping --rollback-on-tsc-errors to accept the partial output).",
    });
    process.stdout.write(
      `[bdd2pw] Rolled back ${rolledBack.length} file(s): tsc reported ${tscErrorCount} error(s). Original contents restored.\n`,
    );
  }

  // 11) Review report
  // v4.7.3 — qa-mcp retest finding A. Writing BDD_REVIEW.md under
  // --dry-run contradicts the flag's "Print plan, write nothing"
  // documentation. Skip the write; the pino "scaffold complete" log
  // at the bottom + the returned ScaffoldResult already carry the
  // plan the user needs. `reviewReportPath` is set to an empty string
  // in the dry-run path so callers can still destructure the field
  // without TypeScript complaining.
  let reviewReportPath = "";
  if (!opts.dryRun) {
    reviewReportPath = await writeReviewReport({
      repoRoot: opts.repo,
      items: reviewItems,
      feature: opts.feature,
      url: opts.url,
      // v4.7.2 — surface the skip so BDD_REVIEW.md's summary line reads
      // `... · tsc: SKIPPED (not checked)` instead of looking like a
      // passing type-check.
      tscSkipped,
    });
    filesWritten.push(reviewReportPath);
  }

  // v3.9.0 — write the LLM telemetry sidecar when opted in. Captures
  // batch sizes, cache hit rate, token usage, latency p50/p95, and
  // estimated cost so operators can measure the v3.5 batching ROI per
  // scaffold. JSON; safe to consume in CI dashboards.
  // v4.7.3 — also gated on dryRun now.
  if (telemetry && !opts.dryRun) {
    const summary = telemetry.toSummary();
    const sidecarPath = path.join(opts.repo, "artefacts", "llm-stats.json");
    await fs.ensureDir(path.dirname(sidecarPath));
    await fs.writeFile(sidecarPath, JSON.stringify(summary, null, 2), "utf8");
    filesWritten.push(sidecarPath);
    logger.info(
      {
        sidecarPath,
        callsAttempted: summary.totals.callsAttempted,
        cacheHitRate: summary.totals.cacheHitRate,
        estimatedCostUsd: summary.totals.estimatedCostUsd,
      },
      "llm telemetry sidecar written",
    );
  }

  logger.info(
    {
      filesWritten: filesWritten.length,
      reviewItems: reviewItems.length,
      tscErrorCount,
      tscSkipped,
    },
    "scaffold complete",
  );

  // Close the SQLite cache handle if we opened one.
  if (llm?.close) await llm.close().catch(() => undefined);

  return {
    filesWritten,
    reviewItems,
    tscErrorCount,
    tscSkipped,
    specRefused,
    reviewReportPath,
    driftDetected,
  };
}

/**
 * Construct the final POM IR based on the resolver decision.
 *
 *   CREATE  → the candidate POM as-is
 *   REUSE   → the existing POM as-is (no new fields)
 *   AUGMENT → existing fields + missing fields appended (existing kept verbatim)
 */
function buildFinalPom(
  decision: ReturnType<typeof resolvePom>,
  className: string,
  candidatePom: PageObjectIR,
  candidateChoices: PageObjectIR["fields"],
): PageObjectIR {
  if (decision.decision === "CREATE" || !decision.existing) {
    return { ...candidatePom, className };
  }
  if (decision.decision === "REUSE") {
    return decision.existing;
  }
  // AUGMENT: existing fields + only the new ones we need
  const presentNames = new Set(decision.existing.fields.map((f) => f.fieldName));
  const newFields = candidateChoices.filter((c) => !presentNames.has(c.fieldName));
  return {
    ...decision.existing,
    fields: [...decision.existing.fields, ...newFields],
  };
}

/**
 * Dry-run analyser. Parses the .feature, scans the URL (or snapshot file),
 * picks locators, matches steps — but writes nothing.
 */
export async function analyze(opts: AnalyzeOptions): Promise<AnalyzeResult> {
  const feature = await parseFeature(opts.feature);
  const snapshotFile = (opts as AnalyzeOptions & { snapshotFile?: string }).snapshotFile;
  const snapshot = await scanPage({
    url: opts.url,
    storageState: opts.storageState,
    headed: opts.headed,
    browserChannel: (
      opts as AnalyzeOptions & { browserChannel?: "chrome" | "msedge" | "chromium" }
    ).browserChannel,
    snapshotFile,
  });
  const elements = parseSnapshot(snapshot);
  const discoveredLocators = dedupeLocators(
    elements.map((e) => pickLocator(e, elements)),
  );
  const provisionalPom: PageObjectIR = {
    className: "AnalyzedPage",
    filePath: "",
    fields: discoveredLocators,
    methods: [],
    exists: false,
  };
  const bindings: StepBinding[] = [];
  for (const scenario of feature.scenarios) {
    for (const step of scenario.steps) {
      bindings.push(matchStep(step, provisionalPom, "analyzedPage"));
    }
  }
  const warnings: ReviewItem[] = bindings
    .filter((b) => b.warning)
    .map((b) => ({ severity: "warn" as const, message: b.warning! }));
  return { feature, discoveredLocators, bindings, warnings };
}

/**
 * Re-scan a URL and merge any newly-discovered locators into an existing
 * Page Object. **Append-only by construction:**
 *
 *   - Never deletes any property, method, or import.
 *   - Never renames anything.
 *   - Never modifies any existing method body — hand-edits are preserved
 *     byte-identical.
 *   - Skips field-name collisions (existing field wins).
 *   - Adds new locator fields + their constructor assignments only.
 *   - Method synthesis is opt-in and deferred to v1.1.
 *
 * Implementation: AST surgery via `ts-morph`. We read the existing file,
 * compute a diff against the freshly-scanned IR, and use `ts-morph`'s
 * `addProperty` / `addStatements` APIs to splice new content into the
 * existing class. Then `save()` writes back. No re-emit, no overwrite.
 *
 * Hard fails:
 *   - The POM file at `pages/<name>.page.ts` does not exist.
 *   - The class declared in the file doesn't match `--page <Name>`.
 *
 * See docs/ARCHITECTURE.md §4.
 */
export async function updatePom(opts: UpdatePomOptions): Promise<UpdatePomResult> {
  const reviewItems: ReviewItem[] = [];
  logger.info({ page: opts.page, repo: opts.repo, url: opts.url }, "updatePom start");

  // 1) Find the existing POM file.
  const repoState = await scanRepo(opts.repo);
  const existing = repoState.pageObjects.get(opts.page);
  if (!existing) {
    throw new Error(
      `Page Object "${opts.page}" not found in ${path.join(opts.repo, "pages")}. ` +
        `Use \`bdd2pw scaffold\` to create it first.`,
    );
  }

  // 2) Discover live elements.
  const noDiscovery = (opts as UpdatePomOptions & { noDiscovery?: boolean }).noDiscovery;
  const snapshotFile = (opts as UpdatePomOptions & { snapshotFile?: string })
    .snapshotFile;
  let elements: ReturnType<typeof parseSnapshot> = [];
  if (noDiscovery) {
    reviewItems.push({
      severity: "info",
      message: "Page discovery skipped (--no-discovery). updatePom will be a no-op.",
    });
  } else {
    try {
      const snapshot = await scanPage({
        url: opts.url,
        storageState: opts.storageState,
        browserChannel: opts.browserChannel,
        headed: opts.headed,
        snapshotFile,
      });
      elements = parseSnapshot(snapshot);
    } catch (err) {
      reviewItems.push({
        severity: "warn",
        message: `Page discovery failed: ${(err as Error).message.split("\n")[0]}. updatePom is a no-op.`,
        suggestion: "Pass --snapshot-file <path.json> for offline merging.",
      });
    }
  }
  const allChoices = dedupeLocators(elements.map((e) => pickLocator(e, elements)));

  // 3) Diff against the existing POM. New = not present by fieldName.
  const existingFieldNames = new Set(existing.fields.map((f) => f.fieldName));
  const newChoices = allChoices.filter((c) => !existingFieldNames.has(c.fieldName));

  reviewItems.push({
    severity: "info",
    message:
      `Existing fields: ${existing.fields.length}. ` +
      `Discovered: ${allChoices.length}. ` +
      `New (to append): ${newChoices.length}. ` +
      `Skipped collisions: ${allChoices.length - newChoices.length}.`,
  });

  // 4) If nothing new, no-op.
  if (newChoices.length === 0) {
    const reviewReportPath = await writeReviewReport({
      repoRoot: opts.repo,
      items: reviewItems,
      feature: "(updatePom — no feature file)",
      url: opts.url,
    });
    logger.info({ reviewReportPath }, "updatePom complete (no-op)");
    return {
      added: { fields: 0, methods: 0 },
      preserved: {
        fields: existing.fields.length,
        methods: existing.methods.length,
      },
      filePath: existing.filePath,
      reviewItems,
    };
  }

  // 5) AST surgery — append new properties + constructor lines.
  //    Using ts-morph against the same file the repoScanner already loaded
  //    would re-parse, but the API surface is fluent so this is fine.
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Project } = require("ts-morph");
  const project = new Project({
    skipAddingFilesFromTsConfig: true,
    compilerOptions: { allowJs: false, noEmit: true, target: 99 },
  });
  const sourceFile = project.addSourceFileAtPath(existing.filePath);
  const cls = sourceFile.getClass(opts.page);
  if (!cls) {
    throw new Error(
      `File ${existing.filePath} exists but does not declare class "${opts.page}". ` +
        `Found classes: ${
          sourceFile
            .getClasses()
            .map(
              (c: { getName: () => string | undefined }) => c.getName() ?? "(anonymous)",
            )
            .join(", ") || "(none)"
        }.`,
    );
  }

  // Append a new readonly Locator property per new choice.
  for (const choice of newChoices) {
    cls.addProperty({
      name: choice.fieldName,
      type: "Locator",
      isReadonly: true,
    });
  }

  // Append a constructor assignment per new choice.
  const ctor = cls.getConstructors()[0];
  if (ctor) {
    for (const choice of newChoices) {
      const expr = renderLocatorExpr(choice);
      ctor.addStatements(`this.${choice.fieldName} = ${expr};`);
    }
  } else {
    reviewItems.push({
      severity: "warn",
      message:
        `Class "${opts.page}" has no constructor. New properties were declared ` +
        `but their initialisers were skipped. Add the constructor manually.`,
    });
  }

  await sourceFile.save();
  logger.info(
    { filePath: existing.filePath, added: newChoices.length },
    "updatePom: AST surgery complete",
  );

  // 6) Review report.
  const reviewReportPath = await writeReviewReport({
    repoRoot: opts.repo,
    items: reviewItems,
    feature: "(updatePom — no feature file)",
    url: opts.url,
  });
  logger.info({ reviewReportPath }, "updatePom complete");

  return {
    added: { fields: newChoices.length, methods: 0 },
    preserved: {
      fields: existing.fields.length,
      methods: existing.methods.length,
    },
    filePath: existing.filePath,
    reviewItems,
  };
}

/**
 * v4.6.0 — attestqa P0-4 spec-reference safety net.
 *
 * Scan every `${repoDir}/tests/**\/*.spec.ts` for `<pomVar>.<member>`
 * references, where `<pomVar>` is `camelCase(pageClassName)` (the
 * convention bdd2pw itself emits — `new LoginPage(page)` → `loginPage`).
 * Any `.<member>` the spec reaches for that is NOT in `newMembers`
 * would break at run time; return the file+line of each such use so
 * the caller can refuse the write.
 *
 * Design notes:
 *   • Lexical scan with a comment+string skip (shares the same
 *     stance as `sanitizeLocatorReferences`): we don't want to count
 *     references that only appear in `//` comments or inside string
 *     literals (test descriptions, `getByText("loginPage.X")`).
 *   • Catches both direct member access (`loginPage.loginButton`)
 *     and method calls (`loginPage.goto()`). The two share one dot-
 *     identifier pattern.
 *   • Only looks at the one `pageClassName`; sibling POMs on the same
 *     spec are out of scope here (they'd each run through this check
 *     when they get scaffolded).
 */
async function findMembersStillUsedInSpecs(input: {
  repoDir: string;
  pageClassName: string;
  newMembers: Set<string>;
}): Promise<{ stillUsed: Array<{ member: string; file: string; line: number }> }> {
  const { repoDir, pageClassName, newMembers } = input;
  const testsDir = path.join(repoDir, "tests");
  if (!(await fs.pathExists(testsDir))) return { stillUsed: [] };

  const pomVar = camelCase(pageClassName);
  const stillUsed: Array<{ member: string; file: string; line: number }> = [];

  const walk = async (dir: string): Promise<string[]> => {
    const out: string[] = [];
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        out.push(...(await walk(full)));
      } else if (entry.isFile() && entry.name.endsWith(".spec.ts")) {
        out.push(full);
      }
    }
    return out;
  };

  const files = await walk(testsDir).catch(() => []);
  // Pattern: `<pomVar>.<member>` where `<member>` is a JS identifier.
  // Escape pomVar for regex (it's always a safe identifier but be
  // paranoid). Word-boundary before ensures `otherLoginPage.X` isn't
  // mistaken for `loginPage.X`.
  const escaped = pomVar.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const refRe = new RegExp(`\\b${escaped}\\.([A-Za-z_$][\\w$]*)`, "g");

  const stripNonCode = (src: string): string => {
    // Replace string/template/comment ranges with same-length spaces so
    // the final line numbers stay stable when we scan the result.
    const chars = src.split("");
    const space = (lo: number, hi: number) => {
      for (let k = lo; k < hi && k < chars.length; k++) {
        if (chars[k] !== "\n") chars[k] = " ";
      }
    };
    let i = 0;
    while (i < src.length) {
      const c = src[i];
      const next = src[i + 1];
      if (c === "/" && next === "/") {
        const eol = src.indexOf("\n", i);
        space(i, eol === -1 ? src.length : eol);
        i = eol === -1 ? src.length : eol;
        continue;
      }
      if (c === "/" && next === "*") {
        const end = src.indexOf("*/", i + 2);
        const stop = end === -1 ? src.length : end + 2;
        space(i, stop);
        i = stop;
        continue;
      }
      if (c === '"' || c === "'" || c === "`") {
        const quote = c;
        let j = i + 1;
        while (j < src.length) {
          const ch = src[j];
          if (ch === "\\") {
            j += 2;
            continue;
          }
          if (ch === quote) {
            j += 1;
            break;
          }
          j += 1;
        }
        space(i, j);
        i = j;
        continue;
      }
      i += 1;
    }
    return chars.join("");
  };

  for (const file of files) {
    const raw = await fs.readFile(file, "utf8").catch(() => "");
    if (!raw.includes(pomVar)) continue;
    const code = stripNonCode(raw);
    refRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = refRe.exec(code)) !== null) {
      const member = m[1];
      // Skip Playwright base-page helpers that live on every POM via
      // `this.page`: `loginPage.page.getByText(...)` is always fine.
      if (member === "page") continue;
      if (newMembers.has(member)) continue;
      const line = code.slice(0, m.index).split("\n").length;
      stillUsed.push({ member, file, line });
    }
  }

  return { stillUsed };
}
