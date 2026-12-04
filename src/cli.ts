#!/usr/bin/env node
/**
 * Commander CLI entry. Thin shell over `src/index.ts`.
 * See docs/SCOPE.md §8.
 */

import { Command } from "commander";
import * as path from "path";
import { scaffold, analyze, updatePom } from "./index";
import { proposeRules } from "./llm";
import { analyseHealStats } from "./reports/healStats";
import {
  analyseQuarantineStats,
  renderQuarantineStatsTable,
} from "./reports/quarantineStats";
import {
  analyseCoverage,
  renderCoverageTable,
  renderSuggestRetire,
} from "./reports/coverage";
import { listAllRuleIds, setActiveDomains } from "./transformers/stepMatcher";
import { logger } from "./utils/logger";

const program = new Command();

program
  .name("bdd2pw")
  .description(
    "Scaffold runnable Playwright TypeScript tests from Gherkin .feature files.",
  )
  .version(require("../package.json").version);

program
  .command("scaffold")
  .description(
    "Read a .feature file + URL, emit Page Objects + spec into a Playwright TS repo.",
  )
  .argument("<feature>", "Path to a Gherkin .feature file")
  .requiredOption("--url <url>", "URL of the page under test")
  .requiredOption("--page <Name>", "Page Object class name (PascalCase)")
  .requiredOption("--repo <dir>", "Target Playwright TS repo (created if missing)")
  .option("--pages <list>", "Comma-separated list of additional Page Object names")
  .option(
    "--spec-name <stem>",
    "v4.4.0 — override the emitted spec filename stem. Writes `tests/<stem>.spec.ts` instead of the default POM-derived name (e.g. `login.spec.ts` from `LoginPage`). Useful when one feature file maps to one spec regardless of which POM it targets (attestqa, epic-per-feature layouts).",
  )
  .option(
    "--no-provenance-comments",
    "v4.4.1 — suppress the per-step `// @bdd2pw lane=... [...]` provenance comments. Default: provenance comments are ON. Only disable for byte-stable pre-v4.4.1 output comparisons.",
  )
  .option(
    "--allow-empty-discovery",
    "v4.5.1 — restore pre-v4.5.1 behaviour: on page-discovery failure (bundled Chromium not installed, URL unreachable), warn and continue with an empty element list instead of aborting. By default, discovery failure exits with code 4 to prevent destructive overwrites of hand-maintained Page Objects (attestqa Bug B).",
    false,
  )
  .option(
    "--force-pom-overwrite",
    "v4.5.1 — overwrite an existing Page Object even when the scanner found hand-maintained fields it can't round-trip. By default the file is preserved and a review warning is logged (attestqa Bug B).",
    false,
  )
  .option("--storage-state <path>", "Pre-authenticated storage state JSON")
  .option("--headed", "Show browser during MCP scan", false)
  .option(
    "--browser-channel <channel>",
    "v4.6.0 — Playwright launch channel: 'chrome' (stable Google Chrome), 'msedge', or 'chromium' (bundled, default). Env fallback: BDD2PW_BROWSER_CHANNEL. attestqa Request C.",
  )
  .option(
    "--rollback-on-tsc-errors",
    "v4.6.0 — if tsc reports ANY error on the scaffold output, restore every file this run would overwrite (and delete new files it created). attestqa P1-1 safety net.",
    false,
  )
  .option(
    "--todo-step-handling <mode>",
    "v4.6.4 — what to emit for unbound steps: 'skip' (default — test.fixme so Playwright reports 'skipped'), 'throw' (test fails at the unbound step), or 'none' (pre-v4.6.4 silent-pass). attestqa handoff 2026-10-19.",
    "skip",
  )
  .option(
    "--target <output>",
    "v4.7.0 PoC — Page Object shape: 'classic' (default — readonly class fields + plain Playwright test) or 'pomwright' (LocatorRegistry paths + POMWright fixture). The emitted project needs `pomwright` as a runtime dep when 'pomwright' is set. PoC per POMWright#63.",
    "classic",
  )
  .option(
    "--pomwright-step-methods",
    "v4.7.0 — when --target=pomwright, emit each scenario as a @step()-decorated POM method; the test calls that method. One report row per scenario instead of one per Gherkin step. Ignored when target is classic.",
    false,
  )
  .option(
    "--snapshot-file <path>",
    "Read elements from a JSON file instead of launching a browser",
  )
  .option(
    "--no-discovery",
    "Skip page discovery entirely (rule-only probing). Field-referencing rules will fall to TODO.",
  )
  .option(
    "--llm <provider>",
    "Enable LLM fallback for unmatched steps. v3.12.0: 'anthropic', 'openai', or 'gemini'.",
  )
  .option(
    "--governance-url <url>",
    "ai-governance sidecar URL — every prompt is sanitised here before leaving the perimeter (fail-closed).",
    "http://localhost:4900",
  )
  .option(
    "--llm-model <model>",
    "Override the LLM model. Defaults: anthropic→claude-sonnet-4-6, openai→gpt-4o-mini, gemini→gemini-2.5-flash.",
  )
  .option(
    "--llm-max-calls <n>",
    "Max LLM provider calls per scaffold. Default 50. Cache hits don't count.",
    "50",
  )
  .option(
    "--llm-cache <path>",
    "SQLite cache path. Default <repo>/.bdd2pw/llm-cache.sqlite. Use ':memory:' for one-shot.",
  )
  .option(
    "--llm-skip-governance",
    "DO NOT USE in production — bypass the sidecar sanitisation step. Test-only escape hatch.",
    false,
  )
  .option(
    "--llm-step-timeout-ms <n>",
    "v2.2.0 — per-step deadline (ms). On expiry the step lands as TODO and the scaffold proceeds. Default 60000.",
    "60000",
  )
  .option(
    "--llm-provider-timeout-ms <n>",
    "v2.2.0 — Anthropic SDK per-call timeout (ms). Default 30000.",
    "30000",
  )
  .option(
    "--llm-governance-timeout-ms <n>",
    "v2.2.0 — governance /sanitize timeout (ms). Default 15000.",
    "15000",
  )
  .option("--templates <dir>", "Override default project template directory")
  .option("--dry-run", "Print plan, write nothing", false)
  .option("--no-validate", "Skip tsc --noEmit step")
  .option("--telemetry", "Enable local SQLite failure telemetry", false)
  .option("--force", "Overwrite existing spec files", false)
  .option(
    "--merge",
    'v4.7.3 — preserve `// bdd2pw:user-block id="..."` sections in the existing spec across re-scaffolds. Prepends a `// bdd2pw:generated v=... source=...` header to the new spec so later merges can recognise it. Added to --help in v4.7.3 (per qa-mcp retest finding C) — the feature itself has been available via the API since v3.2.0.',
    false,
  )
  .option(
    "--self-healing",
    "v4.3.0 — wire the emitted test suite to @vijaypjavvadi/pw-self-heal (in-process, trained ONNX ranker, no server). Writes tests/fixtures.ts + adds pw-self-heal to devDependencies. Combine with --legacy-healing to keep the v4.2 lib/heal.ts + external SELF_HEALING_URL service shim (deprecated).",
    false,
  )
  .option(
    "--self-healing-mode <mode>",
    "v4.3.0 — pw-self-heal ranker mode: heuristic (no native deps) | ml (ONNX only) | hybrid (default: 0.4·heuristic + 0.6·ml).",
    "hybrid",
  )
  .option(
    "--legacy-healing",
    "v4.3.0 — DEPRECATED. Keep emitting the v4.2 lib/heal.ts + external SELF_HEALING_URL service shim instead of the pw-self-heal integration. Removed in v5.0.",
    false,
  )
  .option(
    "--llm-stats",
    "v3.9.0 — write <repo>/artefacts/llm-stats.json with per-call latency, token counts, cache hit rate, and estimated cost.",
    false,
  )
  // v3.4.0 — domain rule packs. Comma-separated list of any of:
  // banking, healthcare, insurance, retail, gov, education, telecom.
  // Enables the corresponding deterministic rule packs for industry-
  // specific phrasings (currency, account numbers, NHS numbers, etc).
  .option(
    "--domains <list>",
    "v3.4.0 — comma-separated industry rule packs to enable. Any of: banking, healthcare, insurance, retail, gov, education, telecom.",
  )
  // v4.0.0 — data-driven Examples injection.
  .option(
    "--data <path>",
    "v4.0.0 — load CSV / JSON / XLSX file and inject rows into every Scenario Outline's Examples table. Inline Examples are overridden when this is set. Failures fall back to inline Examples + warn in BDD_REVIEW.md.",
  )
  .option(
    "--gen-data",
    "v4.0.0 — generate synthetic Examples rows via Faker + LLM. Requires --schema. Combine with --rows to set row count.",
    false,
  )
  .option(
    "--schema <path>",
    "v4.0.0 — JSON schema for --gen-data. Object of {column: source} where source is 'faker.X.Y', 'llm:<prompt>', or a literal string.",
  )
  .option("--rows <n>", "v4.0.0 — row count for --gen-data. Default 20.", "20")
  .option(
    "--seed <n>",
    "v4.0.0 — Faker RNG seed for --gen-data reproducibility. Default 42.",
    "42",
  )
  .option(
    "--fail-on-drift",
    "v4.2.0 — exit non-zero when the page's DOM has drifted since the previous scaffold (POM header dom-hash mismatch). Useful in CI to gate merges on silent UI regressions.",
    false,
  )
  .action(async (feature: string, opts) => {
    try {
      // v2.0 — wire the actual LLM config when --llm is passed. The legacy
      // top-level `llm` field stays for backwards compat; `llmConfig` is the
      // real one used by scaffold(). v3.11.0 — accept openai too.
      const llmProvider =
        opts.llm === "anthropic" || opts.llm === "openai" || opts.llm === "gemini"
          ? opts.llm
          : null;
      const llmConfig = llmProvider
        ? {
            provider: llmProvider as "anthropic" | "openai" | "gemini",
            model: opts.llmModel,
            governanceUrl: opts.governanceUrl,
            maxCalls: opts.llmMaxCalls ? Number(opts.llmMaxCalls) : undefined,
            cachePath: opts.llmCache,
            skipGovernance: opts.llmSkipGovernance,
            // v2.2.0 timeouts.
            stepTimeoutMs: opts.llmStepTimeoutMs
              ? Number(opts.llmStepTimeoutMs)
              : undefined,
            providerTimeoutMs: opts.llmProviderTimeoutMs
              ? Number(opts.llmProviderTimeoutMs)
              : undefined,
            governanceTimeoutMs: opts.llmGovernanceTimeoutMs
              ? Number(opts.llmGovernanceTimeoutMs)
              : undefined,
          }
        : undefined;
      // v4.0.0 — warn if user passed both data sources. --data wins.
      if (opts.data && opts.genData) {
        console.warn(
          "[bdd2pw] both --data and --gen-data passed; --data wins. --gen-data ignored.",
        );
      }
      // v4.0.0 — warn if --gen-data without --schema.
      if (opts.genData && !opts.schema) {
        console.warn(
          "[bdd2pw] --gen-data requires --schema <path>. Ignoring --gen-data.",
        );
      }
      const result = await scaffold({
        feature: path.resolve(feature),
        url: opts.url,
        page: opts.page,
        repo: path.resolve(opts.repo),
        pages: opts.pages?.split(",").map((s: string) => s.trim()),
        // v4.4.0 — attestqa integration: let the caller name the spec file.
        specName: typeof opts.specName === "string" ? opts.specName : undefined,
        // v4.4.1 — attestqa provenance contract. Commander negates
        // `--no-provenance-comments` into `opts.provenanceComments=false`.
        provenanceComments: opts.provenanceComments !== false,
        // v4.5.1 — attestqa Bug B defence.
        allowEmptyDiscovery: opts.allowEmptyDiscovery === true,
        forcePomOverwrite: opts.forcePomOverwrite === true,
        storageState: opts.storageState,
        headed: opts.headed,
        // v4.6.0 — attestqa Request C
        browserChannel:
          typeof opts.browserChannel === "string" ? opts.browserChannel : undefined,
        // v4.6.0 — attestqa P1-1
        rollbackOnTscErrors: opts.rollbackOnTscErrors === true,
        // v4.6.4 — attestqa 2026-10-19 handoff
        todoStepHandling:
          opts.todoStepHandling === "skip" ||
          opts.todoStepHandling === "throw" ||
          opts.todoStepHandling === "none"
            ? (opts.todoStepHandling as "skip" | "throw" | "none")
            : "skip",
        // v4.7.0 — POMWright target PoC
        target: opts.target === "pomwright" ? "pomwright" : "classic",
        pomwrightStepMethods: opts.pomwrightStepMethods === true,
        llm: opts.llm,
        llmConfig,
        governanceUrl: opts.governanceUrl,
        templates: opts.templates,
        dryRun: opts.dryRun,
        noValidate: opts.noValidate === false,
        telemetry: opts.telemetry,
        force: opts.force,
        // v4.7.3 — qa-mcp retest finding C.
        merge: opts.merge,
        snapshotFile: opts.snapshotFile,
        // Commander negates --no-discovery into opts.discovery=false
        noDiscovery: opts.discovery === false,
        selfHealing: opts.selfHealing,
        // v4.3.0 — pw-self-heal integration.
        selfHealingMode:
          opts.selfHealingMode === "heuristic" ||
          opts.selfHealingMode === "ml" ||
          opts.selfHealingMode === "hybrid"
            ? opts.selfHealingMode
            : "hybrid",
        legacyHealing: opts.legacyHealing === true,
        // v3.4.0 — domain rule packs. Empty array if --domains not passed.
        domains: opts.domains
          ? opts.domains
              .split(",")
              .map((s: string) => s.trim())
              .filter(Boolean)
          : undefined,
        // v3.9.0 — telemetry sidecar
        llmStats: opts.llmStats === true,
        // v4.0.0 — data-driven Examples injection. --data wins over
        // --gen-data when both are passed (and we warn in stderr so the
        // user sees what happened).
        dataSource: opts.data
          ? { type: "file" as const, path: path.resolve(opts.data) }
          : opts.genData
            ? {
                type: "synthetic" as const,
                schemaPath: opts.schema ? path.resolve(opts.schema) : undefined,
                rows: opts.rows ? Number(opts.rows) : undefined,
                seed: opts.seed ? Number(opts.seed) : undefined,
              }
            : undefined,
        // v4.2.0 — drift gate for CI.
        failOnDrift: opts.failOnDrift === true,
      });
      logger.info({ result }, "scaffold complete");
      // v4.2.0 — exit non-zero when the user asked to gate on drift
      // and drift was actually detected. Runs AFTER the scaffold has
      // fully written its output so users still see the drift warning
      // in BDD_REVIEW.md and can review the affected fields.
      if (opts.failOnDrift === true && result.driftDetected === true) {
        logger.warn("--fail-on-drift set and DOM drift detected; exiting with code 2");
        process.exit(2);
      }
      // v4.7.3 — qa-mcp retest finding B. Exit non-zero when the
      // scaffold refused to overwrite an existing spec. Pre-v4.7.3
      // returned 0, so wrapping MCP servers (qa-mcp, attestqa) saw
      // "success" on a run that didn't do the main thing it was
      // asked to do. Exit code 6 = "refused write" (new; slots next
      // to the existing name-based codes in `exitCodeFor`). The
      // review error + stdout refusal line (printed by scaffold())
      // still carry the actionable detail.
      if (result.specRefused === true) {
        logger.warn(
          "scaffold refused to overwrite an existing spec; exiting with code 6",
        );
        process.exit(6);
      }
    } catch (err) {
      reportAndExit(err, "scaffold failed");
    }
  });

program
  .command("analyze")
  .description("Dry-run: parse .feature, scan URL, print locator + binding preview.")
  .argument("<feature>", "Path to a Gherkin .feature file")
  .requiredOption("--url <url>", "URL to scan")
  .option("--storage-state <path>", "Pre-authenticated storage state JSON")
  .option("--headed", "Show browser during MCP scan", false)
  .action(async (feature: string, opts) => {
    try {
      const result = await analyze({
        feature: path.resolve(feature),
        url: opts.url,
        storageState: opts.storageState,
        headed: opts.headed,
      });
      console.log(JSON.stringify(result, null, 2));
    } catch (err) {
      reportAndExit(err, "analyze failed");
    }
  });

program
  .command("update-pom")
  .description("Re-scan a URL and merge new locators into an existing Page Object.")
  .requiredOption("--page <Name>", "Page Object class name")
  .requiredOption("--url <url>", "URL to re-scan")
  .requiredOption("--repo <dir>", "Existing Playwright TS repo")
  .option("--storage-state <path>", "Pre-authenticated storage state JSON")
  .option("--headed", "Show browser during MCP scan", false)
  .option("--templates <dir>", "Override default project template directory")
  .action(async (opts) => {
    try {
      const result = await updatePom({
        page: opts.page,
        url: opts.url,
        repo: path.resolve(opts.repo),
        storageState: opts.storageState,
        headed: opts.headed,
        templates: opts.templates,
      });
      logger.info({ result }, "update-pom complete");
    } catch (err) {
      reportAndExit(err, "update-pom failed");
    }
  });

program
  .command("serve")
  .description("Start the bdd2pw HTTP service.")
  .option("--port <port>", "Port to listen on", "4300")
  .action(async (opts) => {
    const { startServer } = await import("./server");
    await startServer({ port: Number(opts.port) });
  });

/**
 * v4.7.2 — qa-mcp handoff item 6. Produce one plain-English line on
 * stderr for known failure shapes BEFORE the pino structured log.
 * Readers (humans at the terminal, assistants wrapping the CLI) get
 * the actionable sentence without having to parse several hundred
 * characters of stack. The structured log still follows for operators.
 *
 * Returns null when nothing is recognised — callers then fall through
 * to the pino log unchanged, so behaviour on unknown errors is
 * unchanged from pre-v4.7.2.
 */
function humanErrorLine(err: unknown): string | null {
  const msg = (err as { message?: string })?.message ?? String(err);
  const name = (err as { name?: string })?.name ?? "";
  if (
    /Could not launch chromium|Executable doesn't exist|browserType\.launch/i.test(msg)
  ) {
    return "bdd2pw: couldn't launch chromium. Run `npx playwright install chromium`, then retry.";
  }
  if (
    /ENOENT.*\.feature/i.test(msg) ||
    (name === "FileSystemError" && /feature/i.test(msg))
  ) {
    return `bdd2pw: couldn't read the .feature file — check the path. (${msg})`;
  }
  if (/snapshot.*(?:not found|ENOENT|unreadable)|ENOENT.*snapshot/i.test(msg)) {
    return `bdd2pw: couldn't read the snapshot file passed to --snapshot-file. (${msg})`;
  }
  if (name === "GherkinParseError") {
    return `bdd2pw: the .feature file didn't parse as valid Gherkin. (${msg})`;
  }
  if (name === "GovernanceError") {
    return `bdd2pw: the ai-governance sidecar at --governance-url is unreachable or refused the request. Start the sidecar, or drop --llm, or (test-only) pass --llm-skip-governance. (${msg})`;
  }
  if (/ENOTDIR|is not a directory/i.test(msg) && /repo|--repo/i.test(msg)) {
    return `bdd2pw: --repo points at a file, not a directory. (${msg})`;
  }
  return null;
}

/**
 * v4.7.2 — convenience around the common catch pattern. Prints the
 * plain-English line when one is available, then the structured log,
 * then exits with the mapped code. One source of truth for every
 * command's error exit path.
 */
function reportAndExit(err: unknown, context: string): never {
  const line = humanErrorLine(err);
  if (line !== null) process.stderr.write(line + "\n");
  logger.error({ err }, context);
  process.exit(exitCodeFor(err));
}

/**
 * Map error → CLI exit code. See docs/ARCHITECTURE.md §7.
 */
function exitCodeFor(err: unknown): number {
  // v4.5.1 — honor an explicit exitCode on the error (used by the hard
  // discovery-failure throw from scaffold() when --allow-empty-discovery
  // is NOT set). Falls back to the historical name-based mapping.
  const explicit = (err as { exitCode?: number })?.exitCode;
  if (typeof explicit === "number" && explicit > 0) return explicit;
  const name = (err as { name?: string })?.name ?? "";
  switch (name) {
    case "GherkinParseError":
      return 2;
    case "FileSystemError":
      return 3;
    case "McpError":
    case "GovernanceError":
      return 4;
    case "EmitterConsistencyError":
      return 5;
    default:
      return 1;
  }
}

/**
 * v3.6.0 — propose-rules subcommand.
 *
 * Reads the candidate-rules.jsonl that the LLM fallback path writes on
 * every successful binding, clusters similar step texts by structural
 * fingerprint, and emits a Markdown file with draft regex rules
 * suggested for promotion to the deterministic registry.
 */
program
  .command("propose-rules")
  .description(
    "Cluster LLM-generated bindings in <repo>/artefacts/candidate-rules.jsonl and propose draft regex rules.",
  )
  .argument("<input>", "Path to candidate-rules.jsonl OR the scaffold repo containing it")
  .option(
    "--out <path>",
    "Where to write propose-rules.md. Defaults to next to the JSONL.",
  )
  .option(
    "--min-cluster-size <n>",
    "Minimum cluster size to emit a proposal. Default 2.",
    "2",
  )
  .action(async (input: string, raw: { out?: string; minClusterSize?: string }) => {
    const result = await proposeRules({
      inputPath: input,
      outputPath: raw.out,
      minClusterSize: raw.minClusterSize ? Number(raw.minClusterSize) : undefined,
    });
    logger.info(
      {
        outputPath: result.outputPath,
        proposalsWritten: result.proposalsWritten,
        totalCandidates: result.totalCandidates,
      },
      "propose-rules: complete",
    );
    process.stdout.write(
      `\n${result.proposalsWritten} proposal(s) written to ${result.outputPath} ` +
        `(from ${result.totalCandidates} candidate entries).\n`,
    );
  });

/**
 * v3.10.0 — heal-stats subcommand. Reads `<repo>/artefacts/heal-events.jsonl`
 * (produced by the runtime `healOrThrow` helper) and writes
 * `<repo>/artefacts/heal-stats.json` summarising heal attempts,
 * success rate, top failing fields, top error patterns, retry latency,
 * and the candidate selectors that got promoted. Run after
 * `npx playwright test` in CI to track self-healing ROI per test run.
 */
program
  .command("quarantine-stats")
  .description(
    "v4.4.0 Slice 1 — aggregate LLM-provenance data (spec.meta.json sidecars + candidate-rules.jsonl) into a per-feature quarantine-lane report. Writes <repo>/artefacts/quarantine-stats.json.",
  )
  .argument(
    "<repo>",
    "Path to the scaffolded test repo (contains tests/ and artefacts/).",
  )
  .option(
    "--out <path>",
    "Where to write quarantine-stats.json. Defaults to <repo>/artefacts/quarantine-stats.json.",
  )
  .option("--json", "Print the report as JSON to stdout instead of the table.", false)
  .action(async (repo: string, raw: { out?: string; json?: boolean }) => {
    try {
      const pkgVersion = (require("../package.json") as { version: string }).version;
      const { stats, outputPath } = await analyseQuarantineStats({
        repo: path.resolve(repo),
        version: pkgVersion,
        outputPath: raw.out,
      });
      if (raw.json === true) {
        process.stdout.write(JSON.stringify(stats, null, 2) + "\n");
      } else {
        process.stdout.write(renderQuarantineStatsTable(stats));
        process.stdout.write(`\nquarantine-stats: wrote ${outputPath}\n`);
      }
    } catch (err) {
      logger.error({ err }, "quarantine-stats: read error");
      process.exit(1);
    }
  });

program
  .command("coverage")
  .description(
    "v4.4.0 Slice 2 — rule + pack hit rate, dead rules, promotion trail, heal pressure. Reads spec.meta.json + candidate-rules.jsonl + heal-events.jsonl. Writes <repo>/artefacts/coverage.json.",
  )
  .argument(
    "<repo>",
    "Path to the scaffolded test repo (contains tests/ and artefacts/).",
  )
  .option(
    "--out <path>",
    "Where to write coverage.json. Defaults to <repo>/artefacts/coverage.json.",
  )
  .option("--json", "Print the report as JSON to stdout instead of the table.", false)
  .option(
    "--suggest-retire",
    "Print a copyable stanza listing dead packs + rules for this repo. Never edits anything.",
    false,
  )
  .option(
    "--domains <list>",
    "Comma-separated domain packs to consider active (matches the scaffold's --domains flag). Empty = core rules only. Affects the dead-rules calculation.",
  )
  .action(
    async (
      repo: string,
      raw: {
        out?: string;
        json?: boolean;
        suggestRetire?: boolean;
        domains?: string;
      },
    ) => {
      try {
        // Match the scaffold's --domains behaviour so the ruleId ↔ pack
        // mapping the coverage report uses agrees with what the sidecar
        // would have written.
        const domainList = raw.domains
          ? raw.domains
              .split(",")
              .map((s) => s.trim())
              .filter(Boolean)
          : undefined;
        if (domainList) {
          // Best-effort — invalid names are silently dropped by setActiveDomains.
          setActiveDomains(domainList as Parameters<typeof setActiveDomains>[0]);
        }
        const pkgVersion = (require("../package.json") as { version: string }).version;
        const { coverage, outputPath } = await analyseCoverage({
          repo: path.resolve(repo),
          version: pkgVersion,
          outputPath: raw.out,
          registryRuleIds: listAllRuleIds(),
        });
        if (raw.json === true) {
          process.stdout.write(JSON.stringify(coverage, null, 2) + "\n");
        } else if (raw.suggestRetire === true) {
          process.stdout.write(renderSuggestRetire(coverage));
        } else {
          process.stdout.write(renderCoverageTable(coverage));
          process.stdout.write(`\ncoverage: wrote ${outputPath}\n`);
        }
      } catch (err) {
        logger.error({ err }, "coverage: read error");
        process.exit(1);
      }
    },
  );

program
  .command("heal-stats")
  .description(
    "Aggregate <repo>/artefacts/heal-events.jsonl into a heal-stats.json sidecar.",
  )
  .argument(
    "<input>",
    "Path to heal-events.jsonl OR the test repo containing artefacts/heal-events.jsonl",
  )
  .option(
    "--out <path>",
    "Where to write heal-stats.json. Defaults to next to the events file.",
  )
  .option(
    "--top <n>",
    "How many entries to keep in each ranked list (failing fields, errors, candidates, scenarios). Default 10.",
    "10",
  )
  .action(async (input: string, raw: { out?: string; top?: string }) => {
    const result = await analyseHealStats({
      inputPath: input,
      outputPath: raw.out,
      topN: raw.top ? Number(raw.top) : undefined,
    });
    logger.info(
      {
        outputPath: result.outputPath,
        totalEvents: result.totalEvents,
      },
      "heal-stats: complete",
    );
    process.stdout.write(
      `\nheal-stats: wrote ${result.outputPath} (parsed ${result.totalEvents} event(s)).\n`,
    );
  });

program.parseAsync(process.argv).catch((err) => {
  logger.error({ err }, "fatal");
  process.exit(1);
});
