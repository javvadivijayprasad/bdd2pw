/**
 * Project scaffolder — when the target repo lacks `playwright.config.ts`,
 * delegates to `@vijaypjavvadi/pw-emit`'s `emitProject()` to copy templates
 * into place so the emitted spec has a runnable home.
 *
 * `emitProject()` is itself idempotent — files that already exist are
 * left untouched. So calling this on a repo that already has a config
 * is a no-op + warnings.
 *
 * When `selfHealing` is enabled, additionally:
 *   - Copies `templates/heal.ts.tmpl` to `<repo>/lib/heal.ts`.
 *   - Patches `<repo>/tsconfig.json` to add a `paths` mapping
 *     `"@platform/sdk-self-healing": ["./lib/heal"]` so the POM's
 *     `import { healOrThrow } from "@platform/sdk-self-healing"` resolves
 *     to the local helper at compile and run time.
 *   - Ensures `<repo>/artefacts/.gitkeep` exists so the JSONL output
 *     directory is committable as an empty placeholder.
 */

import * as fs from "fs-extra";
import * as path from "path";
import { emitProject, emitFixtures } from "@vijaypjavvadi/pw-emit";
import type { ReviewItem } from "../types";

export interface ScaffoldProjectOptions {
  repoRoot: string;
  templatesDir?: string;
  /** Injected as `baseURL` in playwright.config.ts. */
  baseUrl?: string;
  /** Injected as `name` in package.json. */
  projectName?: string;
  /**
   * When true, wire runtime locator healing into the emitted repo.
   * v4.3.0+: default emission uses `@vijaypjavvadi/pw-self-heal` —
   * a `tests/fixtures.ts` is written that wraps `@playwright/test`
   * with `withSelfHealing(...)` and the emitted spec files import
   * `test` and `expect` from `../fixtures` instead of directly from
   * `@playwright/test`. No `lib/heal.ts` template, no tsconfig path
   * alias, no external service.
   *
   * When combined with `legacyHealing: true`, the v4.2 behaviour
   * (bundled `lib/heal.ts` template + tsconfig alias + external
   * `SELF_HEALING_URL` service) is emitted instead. Deprecated —
   * removed in v5.0.
   */
  selfHealing?: boolean;
  /**
   * v4.3.0 — ranker mode passed to `withSelfHealing({mode})` in the
   * emitted fixtures. Ignored when `legacyHealing: true`.
   */
  selfHealingMode?: "heuristic" | "ml" | "hybrid";
  /**
   * v4.3.0 — keep emitting the v4.2 `lib/heal.ts` + external service
   * shim. One-release deprecation window; will be removed in v5.0.
   */
  legacyHealing?: boolean;
  /**
   * v3.2.0 — pin emitted devDependency versions when set to `exact`.
   * Default `caret` matches existing behavior. See TestForge handoff
   * Issue 9 and pw-emit v1.3.0.
   */
  dependencyStrategy?: "caret" | "exact";
  /**
   * v4.7.0 — when set to "pomwright", append the `pomwright` package to
   * the scaffolded repo's `devDependencies`. Default `"classic"` emits
   * the pre-v4.7.0 package.json.
   */
  target?: "classic" | "pomwright";
}

export interface ScaffoldProjectResult {
  filesWritten: string[];
  alreadyExisted: boolean;
  warnings: ReviewItem[];
}

export async function scaffoldProject(
  opts: ScaffoldProjectOptions,
): Promise<ScaffoldProjectResult> {
  const configPath = path.join(opts.repoRoot, "playwright.config.ts");
  const alreadyExisted = await fs.pathExists(configPath);

  const result = await emitProject({
    outDir: opts.repoRoot,
    templatesDir: opts.templatesDir,
    baseUrl: opts.baseUrl,
    projectName: opts.projectName,
    dependencyStrategy: opts.dependencyStrategy,
  });

  const filesWritten = [...result.filesWritten];
  const warnings = [...result.warnings];

  // v4.7.1 audit fix — pw-emit's bundled tsconfig.json.tmpl writes
  // `"module": "commonjs"` + `"moduleResolution": "node"`. TypeScript
  // 5.5+ treats `moduleResolution: "node"` as the removed `node10`
  // alias and errors. The valid replacement pairs are:
  //   - module=node16 + moduleResolution=node16 (but requires `.js`
  //     extensions on relative imports — breaks our `../pages/login.page`)
  //   - module=esnext + moduleResolution=bundler (ESM-flavoured; lenient
  //     on extensions; works with Playwright's test runner, which
  //     accepts both module systems transparently)
  //
  // Patching both keys to the bundler pair is the clean fix. The emitted
  // imports (`import { PageObject } from "pomwright"`) are already
  // ESM-style, so no spec changes needed. Type-check-only; actual
  // runtime goes through `npx playwright test` which handles both.
  // Idempotent: skips if already patched. Follow-up: fix at the pw-emit
  // template level.
  // v4.7.4 — qa-mcp retest #2 finding E. Pre-v4.7.4 we patched ANY
  // existing tsconfig with moduleResolution=node, whether bdd2pw just
  // wrote it or the user owned it from before. The patch ran silently
  // and the review said "tsconfig.json already exists — left
  // untouched", which was a lie. Now we only patch a tsconfig bdd2pw
  // itself just wrote (listed in pw-emit's result.filesWritten). For
  // a pre-existing user-owned tsconfig we emit a warning instead and
  // leave the file alone — it's the user's config to update.
  const emittedTsconfig = path.join(opts.repoRoot, "tsconfig.json");
  const bdd2pwWroteTsconfig = result.filesWritten.some(
    (f) => path.resolve(f) === path.resolve(emittedTsconfig),
  );
  if (await fs.pathExists(emittedTsconfig)) {
    try {
      const raw = await fs.readFile(emittedTsconfig, "utf8");
      const needsPatch = /"moduleResolution"\s*:\s*"node"(?!(?:16|next))/.test(raw);
      if (needsPatch && bdd2pwWroteTsconfig) {
        const patched = raw
          .replace(/("module"\s*:\s*)"commonjs"/, '$1"esnext"')
          .replace(/("moduleResolution"\s*:\s*)"node"(?!(?:16|next))/, '$1"bundler"');
        await fs.writeFile(emittedTsconfig, patched, "utf8");
      } else if (needsPatch && !bdd2pwWroteTsconfig) {
        warnings.push({
          severity: "warn",
          file: emittedTsconfig,
          message:
            `Existing tsconfig.json has moduleResolution=\"node\", which TypeScript 5.5+ treats ` +
            `as the removed node10 alias and errors on. bdd2pw did NOT modify your tsconfig — ` +
            `that's your config to own.`,
          suggestion:
            `Update tsconfig.json manually: change \"module\" to \"esnext\" and \"moduleResolution\" ` +
            `to \"bundler\" (TS-recommended modern pair; lenient on relative-import extensions). ` +
            `Alternatively use the node16 pair if you prefer explicit .js extensions on relative imports.`,
        });
      }
    } catch {
      // Non-fatal — leave the tsconfig as emitted.
    }
  }

  if (opts.selfHealing) {
    if (opts.legacyHealing) {
      warnings.push({
        severity: "warn",
        message:
          "--legacy-healing emits the v4.2 bundled lib/heal.ts + external SELF_HEALING_URL service shim. This mode is deprecated and will be removed in v5.0.",
        suggestion:
          "Drop --legacy-healing to use the v4.3+ in-process @vijaypjavvadi/pw-self-heal integration (trained ONNX ranker, no server, no API key).",
      });
      await emitLegacyHealingScaffold(opts.repoRoot, filesWritten, warnings);
    } else {
      await emitPwSelfHealScaffold(
        opts.repoRoot,
        opts.selfHealingMode ?? "hybrid",
        filesWritten,
        warnings,
      );
    }
  }

  // v4.7.0 — POMWright target PoC. When the scaffolder is emitting
  // POMWright-shape POMs (opts.target === "pomwright"), the emitted
  // project needs `pomwright` as a dev-dependency; otherwise the POM's
  // `import { PageObject } from "pomwright"` line doesn't resolve on
  // the first `npm install` in the output repo. Idempotent — re-scaffold
  // with the same target doesn't produce a duplicate entry.
  if (opts.target === "pomwright") {
    const pkgPath = path.join(opts.repoRoot, "package.json");
    if (await fs.pathExists(pkgPath)) {
      try {
        const pkgRaw = await fs.readFile(pkgPath, "utf8");
        const pkg = JSON.parse(pkgRaw);
        pkg.devDependencies ??= {};
        if (!pkg.devDependencies["pomwright"]) {
          pkg.devDependencies["pomwright"] = "^3.0.0";
          const trailer = pkgRaw.endsWith("\n") ? "\n" : "";
          await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + trailer, "utf8");
        }
      } catch {
        warnings.push({
          severity: "warn",
          message:
            "Could not append `pomwright` to package.json — file was malformed. Add it manually: `npm i -D pomwright`.",
        });
      }
    }
  }

  return {
    filesWritten,
    alreadyExisted,
    warnings,
  };
}

/**
 * v4.3.0+ — emit the pw-self-heal fixture wiring:
 *  - `tests/fixtures.ts` — re-exports `test`/`expect` with
 *    `withSelfHealing()` applied to the base test.
 *  - `.pwheal/.gitkeep` — placeholder so the telemetry directory exists
 *    on fresh clones (heal-events.jsonl is gitignored).
 *  - Append `@vijaypjavvadi/pw-self-heal` + optional `onnxruntime-node`
 *    to the emitted `package.json` devDependencies.
 *
 * All operations are idempotent — re-scaffold rewrites the fixture with
 * the currently-selected mode but never appends duplicates to
 * package.json. Existing `tests/fixtures.ts` is overwritten so mode
 * changes propagate. Downstream consumers that need a custom fixture
 * (extra beforeEach, storage state, etc.) can copy the emitted file
 * to a different path and update spec imports accordingly.
 */
async function emitPwSelfHealScaffold(
  repoRoot: string,
  mode: "heuristic" | "ml" | "hybrid",
  filesWritten: string[],
  warnings: ReviewItem[],
): Promise<void> {
  // 1) tests/fixtures.ts — the minimal wrapper.
  const testsDir = path.join(repoRoot, "tests");
  await fs.ensureDir(testsDir);
  const fixturesPath = path.join(testsDir, "fixtures.ts");
  // v4.5.0 — routed through pw-emit v1.4.0's shared emitter so every
  // consumer (bdd2pw, sel2pw, future scaffolders) gets identical
  // fixtures. The emitted contents are byte-identical to the v4.3.0
  // inline renderer; verified by scripts/smoke-v440-coverage.mjs and
  // the pre-existing e2e tests.
  const fixturesContent = emitFixtures({ selfHealing: mode }).contents;
  await fs.writeFile(fixturesPath, fixturesContent, "utf8");
  if (!filesWritten.includes(fixturesPath)) filesWritten.push(fixturesPath);

  // 2) .pwheal/.gitkeep so telemetry directory is committable.
  const pwhealDir = path.join(repoRoot, ".pwheal");
  await fs.ensureDir(pwhealDir);
  const gitkeep = path.join(pwhealDir, ".gitkeep");
  if (!(await fs.pathExists(gitkeep))) {
    await fs.writeFile(
      gitkeep,
      "# @vijaypjavvadi/pw-self-heal writes heal-events.jsonl here at test\n" +
        "# runtime. Files in this directory are intentionally excluded from\n" +
        "# version control via the project's .gitignore — only this\n" +
        "# placeholder is tracked so the directory exists on a fresh checkout.\n",
      "utf8",
    );
    filesWritten.push(gitkeep);
  }

  // 3) Append pw-self-heal + optional onnxruntime-node to package.json.
  const pkgPath = path.join(repoRoot, "package.json");
  if (await fs.pathExists(pkgPath)) {
    try {
      const pkgRaw = await fs.readFile(pkgPath, "utf8");
      const pkg = JSON.parse(pkgRaw);
      pkg.devDependencies ??= {};
      let mutated = false;
      if (!pkg.devDependencies["@vijaypjavvadi/pw-self-heal"]) {
        pkg.devDependencies["@vijaypjavvadi/pw-self-heal"] = "^1.1.2";
        mutated = true;
      }
      // onnxruntime-node is required only for `ml` and `hybrid` modes.
      // Emit it as optional so `mode: heuristic` users can drop it.
      if (
        (mode === "ml" || mode === "hybrid") &&
        !pkg.devDependencies["onnxruntime-node"]
      ) {
        pkg.devDependencies["onnxruntime-node"] = "^1.18.0";
        mutated = true;
      }
      if (mutated) {
        // Preserve trailing newline convention.
        const trailer = pkgRaw.endsWith("\n") ? "\n" : "";
        await fs.writeFile(pkgPath, JSON.stringify(pkg, null, 2) + trailer, "utf8");
      }
    } catch {
      warnings.push({
        severity: "warn",
        message:
          "Could not append @vijaypjavvadi/pw-self-heal to package.json — file was malformed. Add it manually: `npm i -D @vijaypjavvadi/pw-self-heal onnxruntime-node`.",
      });
    }
  }
}

// v4.5.0 — renderPwSelfHealFixtures() removed. Its body lived here
// from v4.3.0 through v4.4.1 as inline string concatenation; v4.5.0
// routes the emission through `emitFixtures()` in
// `@vijaypjavvadi/pw-emit` so there is one place to look for the
// fixture shape and one place to update when the healer's public API
// changes. See the attestqa integration reply dated 2026-10-11,
// ask #4, and the pw-emit v1.4.0 CHANGELOG.

/**
 * v4.2 — legacy healing scaffold. Deprecated in v4.3, removed in v5.0.
 *
 * Add lib/heal.ts + tsconfig path alias + artefacts/.gitkeep when the
 * scaffold is run with --self-healing --legacy-healing. All three
 * operations are idempotent.
 */
async function emitLegacyHealingScaffold(
  repoRoot: string,
  filesWritten: string[],
  warnings: ReviewItem[],
): Promise<void> {
  // 1) Copy heal.ts template -> lib/heal.ts
  // We resolve the template relative to this compiled module so it works
  // both in dev (src/repo/projectScaffolder.ts -> ../../templates) and in
  // the published package (dist/repo/projectScaffolder.js -> ../../templates).
  const candidates = [
    path.resolve(__dirname, "..", "..", "templates", "heal.ts.tmpl"),
    path.resolve(__dirname, "..", "..", "..", "templates", "heal.ts.tmpl"),
  ];
  let templatePath: string | undefined;
  for (const c of candidates) {
    if (await fs.pathExists(c)) {
      templatePath = c;
      break;
    }
  }
  const libDir = path.join(repoRoot, "lib");
  const healPath = path.join(libDir, "heal.ts");
  await fs.ensureDir(libDir);
  if (templatePath) {
    const contents = await fs.readFile(templatePath, "utf8");
    await fs.writeFile(healPath, contents, "utf8");
    filesWritten.push(healPath);
  } else {
    warnings.push({
      severity: "warn",
      message:
        "Could not locate heal.ts.tmpl in the package. " +
        "Generated POMs will fail to compile until lib/heal.ts is provided manually.",
      suggestion:
        "Reinstall @vijaypjavvadi/bdd2pw or copy templates/heal.ts.tmpl from the source repo.",
    });
  }

  // 2) Patch tsconfig.json — add paths mapping for @platform/sdk-self-healing
  const tsconfigPath = path.join(repoRoot, "tsconfig.json");
  if (await fs.pathExists(tsconfigPath)) {
    try {
      const raw = await fs.readFile(tsconfigPath, "utf8");
      // Naive JSON parse — the template doesn't use comments. If users have
      // hand-edited their tsconfig with comments, this loses them; for v1.1
      // that's an acceptable tradeoff (we only run on freshly-scaffolded
      // projects in the canonical flow).
      const tsconfig = JSON.parse(raw);
      tsconfig.compilerOptions = tsconfig.compilerOptions ?? {};
      tsconfig.compilerOptions.baseUrl = tsconfig.compilerOptions.baseUrl ?? ".";
      tsconfig.compilerOptions.paths = tsconfig.compilerOptions.paths ?? {};
      const existingMapping =
        tsconfig.compilerOptions.paths["@platform/sdk-self-healing"];
      if (
        !existingMapping ||
        !Array.isArray(existingMapping) ||
        !existingMapping.includes("./lib/heal")
      ) {
        tsconfig.compilerOptions.paths["@platform/sdk-self-healing"] = ["./lib/heal"];
        // Make sure lib/ is included in compilation
        if (Array.isArray(tsconfig.include)) {
          if (!tsconfig.include.some((p: string) => p.startsWith("lib/"))) {
            tsconfig.include.push("lib/**/*.ts");
          }
        }
        await fs.writeFile(
          tsconfigPath,
          JSON.stringify(tsconfig, null, 2) + "\n",
          "utf8",
        );
      }
    } catch (err) {
      warnings.push({
        severity: "warn",
        message: `Failed to patch tsconfig.json with @platform/sdk-self-healing path alias: ${(err as Error).message}.`,
        suggestion:
          'Add "paths": { "@platform/sdk-self-healing": ["./lib/heal"] } to tsconfig.compilerOptions manually.',
      });
    }
  }

  // 3) artefacts/.gitkeep — so JSONL output dir lands as committable empty
  const artefactsDir = path.join(repoRoot, "artefacts");
  const gitkeep = path.join(artefactsDir, ".gitkeep");
  await fs.ensureDir(artefactsDir);
  if (!(await fs.pathExists(gitkeep))) {
    await fs.writeFile(
      gitkeep,
      "# This directory holds heal-events.jsonl, written by lib/heal.ts at\n" +
        "# test runtime. Files in this directory are intentionally excluded\n" +
        "# from version control via the project's .gitignore — only this\n" +
        "# placeholder is tracked so the directory exists on a fresh checkout.\n",
      "utf8",
    );
    filesWritten.push(gitkeep);
  }
}
