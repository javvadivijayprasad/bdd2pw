/**
 * v4.7.3 — qa-mcp retest handoff (2026-12-04) regression tests.
 *
 * Covers the three findings qa-mcp raised against v4.7.2 plus the
 * sub-bug of finding 2 they flagged in the footnote:
 *
 *   A. --dry-run must not mutate disk (scaffoldProject skipped; no
 *      tsconfig patch; no BDD_REVIEW.md written)
 *   B. Non-zero exit (CLI level; checked via the ScaffoldResult flag
 *      `specRefused` the CLI keys off)
 *   D. No synth `goto()` onto the kept POM. When the existing POM
 *      has `open()` instead, the navigation step binds to `open()`.
 *      When neither `goto` / `open` / `visit` / `navigate` / `load`
 *      exists, the step falls to TODO rather than emitting a broken
 *      `.goto()` call.
 *
 * Finding C (missing --merge in --help) is a commander registration
 * — easiest to verify by running `bdd2pw scaffold --help` in a shell,
 * not in Vitest. Left to manual smoke.
 */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { scaffold } from "../../src";
import { matchStep } from "../../src/transformers/stepMatcher";
import type { PageObjectIR, StepIR } from "../../src/types";

const fixtureDir = path.resolve(__dirname, "..", "..", "examples", "practice-test-login");
const featurePath = path.join(fixtureDir, "login.feature");
const snapshotPath = path.join(fixtureDir, "snapshot.json");

const tmpDirs: string[] = [];
async function makeOut(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "bdd2pw-v473-"));
  tmpDirs.push(d);
  return d;
}
afterEach(async () => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    await fs.remove(d).catch(() => {});
  }
});

describe("v4.7.3 — qa-mcp retest finding A (--dry-run writes nothing)", () => {
  it("does not create any files in an empty --repo", async () => {
    const outDir = await makeOut();
    await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      dryRun: true,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });
    const after = await fs.readdir(outDir);
    expect(after).toEqual([]);
  });

  it("does not patch an existing tsconfig.json", async () => {
    const outDir = await makeOut();
    const tsconfigPath = path.join(outDir, "tsconfig.json");
    const originalTsconfig = JSON.stringify(
      { compilerOptions: { module: "commonjs", moduleResolution: "node" } },
      null,
      2,
    );
    await fs.writeFile(tsconfigPath, originalTsconfig, "utf8");

    await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      dryRun: true,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });

    expect(await fs.readFile(tsconfigPath, "utf8")).toBe(originalTsconfig);
  });

  it("does not write BDD_REVIEW.md on a dry run", async () => {
    const outDir = await makeOut();
    const result = await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      dryRun: true,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });
    expect(await fs.pathExists(path.join(outDir, "BDD_REVIEW.md"))).toBe(false);
    expect(result.reviewReportPath).toBe("");
  });
});

describe("v4.7.3 — qa-mcp retest finding B (specRefused on ScaffoldResult)", () => {
  it("sets specRefused=true when the spec file already exists", async () => {
    const outDir = await makeOut();
    await fs.ensureDir(path.join(outDir, "tests"));
    await fs.writeFile(
      path.join(outDir, "tests", "login.spec.ts"),
      "// SENTINEL\n",
      "utf8",
    );
    const result = await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      noValidate: true,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });
    expect(result.specRefused).toBe(true);
  });

  it("sets specRefused=false on a normal run", async () => {
    const outDir = await makeOut();
    const result = await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      noValidate: true,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });
    expect(result.specRefused).toBe(false);
  });
});

describe("v4.7.3 — qa-mcp retest finding D (navigation binds to existing method, not synth)", () => {
  const navStep: StepIR = { keyword: "Given", text: "I am on the login page" };

  it("binds to open() when the existing POM has open() but no goto()", () => {
    const pom: PageObjectIR = {
      className: "LoginPage",
      filePath: "/tmp/login.page.ts",
      fields: [],
      methods: [
        {
          name: "open",
          params: [],
          body: "await this.page.goto('/login');",
          origin: "existing",
        },
      ],
    };
    const binding = matchStep(navStep, pom, "loginPage");
    expect(binding.pomCall?.method).toBe("open");
    expect(binding.warning).toBeUndefined();
  });

  it("binds to goto() when goto exists (priority order)", () => {
    const pom: PageObjectIR = {
      className: "LoginPage",
      filePath: "/tmp/login.page.ts",
      fields: [],
      methods: [
        { name: "open", params: [], body: "", origin: "existing" },
        { name: "goto", params: [], body: "", origin: "generated" },
      ],
    };
    const binding = matchStep(navStep, pom, "loginPage");
    expect(binding.pomCall?.method).toBe("goto");
  });

  it("falls to TODO with a clear warning when no navigation method exists", () => {
    const pom: PageObjectIR = {
      className: "LoginPage",
      filePath: "/tmp/login.page.ts",
      fields: [],
      methods: [],
    };
    const binding = matchStep(navStep, pom, "loginPage");
    expect(binding.pomCall).toBeUndefined();
    expect(binding.warning).toContain("has no matching helper");
    expect(binding.warning).toContain("LoginPage");
  });

  it("binds to visit() / navigate() / load() as alternatives", () => {
    for (const name of ["visit", "navigate", "load"]) {
      const pom: PageObjectIR = {
        className: "LoginPage",
        filePath: "/tmp/login.page.ts",
        fields: [],
        methods: [{ name, params: [], body: "", origin: "existing" }],
      };
      const binding = matchStep(navStep, pom, "loginPage");
      expect(binding.pomCall?.method).toBe(name);
    }
  });
});
