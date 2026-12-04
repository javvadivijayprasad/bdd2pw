/**
 * v4.7.4 — qa-mcp retest handoff #2 (2026-12-04 PM) regression tests.
 *
 * Covers the two findings qa-mcp raised against v4.7.3:
 *
 *   D (recurrence). Nav-shaped rules N1.5 and N5d were missed by
 *      v4.7.3's findNavMethod patch. "I am on the login page" hit
 *      N5d (rule-26) and still emitted `.goto()` on a POM that only
 *      had `open()`.
 *   E. scaffoldProject silently rewrote an EXISTING tsconfig.json
 *      (moduleResolution node → bundler, module commonjs → esnext).
 */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { scaffold } from "../../src";
import { matchStep, findNavMethod } from "../../src/transformers/stepMatcher";
import type { PageObjectIR, StepIR } from "../../src/types";

const fixtureDir = path.resolve(__dirname, "..", "..", "examples", "practice-test-login");
const featurePath = path.join(fixtureDir, "login.feature");
const snapshotPath = path.join(fixtureDir, "snapshot.json");

const tmpDirs: string[] = [];
async function makeOut(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "bdd2pw-v474-"));
  tmpDirs.push(d);
  return d;
}
afterEach(async () => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    await fs.remove(d).catch(() => {});
  }
});

describe("v4.7.4 — findNavMethod helper (shared across nav rules)", () => {
  it("prefers goto when the POM has both goto and open", () => {
    const pom: PageObjectIR = {
      className: "P",
      filePath: "/t.ts",
      fields: [],
      methods: [
        { name: "open", params: [], body: "", origin: "existing" },
        { name: "goto", params: [], body: "", origin: "generated" },
      ],
    };
    expect(findNavMethod(pom)).toBe("goto");
  });

  it("returns open when the POM only has open", () => {
    const pom: PageObjectIR = {
      className: "P",
      filePath: "/t.ts",
      fields: [],
      methods: [{ name: "open", params: [], body: "", origin: "existing" }],
    };
    expect(findNavMethod(pom)).toBe("open");
  });

  it("returns undefined when none of the synonyms exist", () => {
    const pom: PageObjectIR = {
      className: "P",
      filePath: "/t.ts",
      fields: [],
      methods: [],
    };
    expect(findNavMethod(pom)).toBeUndefined();
  });
});

describe("v4.7.4 — qa-mcp retest #2 finding D (N5d + N1.5 route through findNavMethod)", () => {
  const pomWithOpen: PageObjectIR = {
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

  it("N5d: 'I am on the login page' binds to open() when the POM has open() but no goto()", () => {
    const step: StepIR = { keyword: "Given", text: "I am on the login page" };
    const b = matchStep(step, pomWithOpen, "loginPage");
    expect(b.pomCall?.method).toBe("open");
    expect(b.warning).toBeUndefined();
  });

  it("N1.5: 'the login page is displayed' binds to open() when the POM has open() but no goto()", () => {
    const step: StepIR = { keyword: "Given", text: "the login page is displayed" };
    const b = matchStep(step, pomWithOpen, "loginPage");
    expect(b.pomCall?.method).toBe("open");
    expect(b.warning).toBeUndefined();
  });

  it("N5d: falls to a clear warning when no navigation helper exists", () => {
    const empty: PageObjectIR = {
      className: "LoginPage",
      filePath: "/t.ts",
      fields: [],
      methods: [],
    };
    const step: StepIR = { keyword: "Given", text: "I am on the login page" };
    const b = matchStep(step, empty, "loginPage");
    expect(b.pomCall).toBeUndefined();
    // rule-01 phrases it as "has no matching helper on <ClassName>";
    // N1.5 / N5d say "no matching navigation helper". "I am on" hits
    // rule-01 first, so match on the common substring.
    expect(b.warning).toContain("no matching helper");
  });
});

describe("v4.7.4 — qa-mcp retest #2 finding E (scaffoldProject preserves user tsconfig)", () => {
  it("does not patch a pre-existing tsconfig.json; warns instead", async () => {
    const outDir = await makeOut();
    const tsconfigPath = path.join(outDir, "tsconfig.json");
    const original = JSON.stringify(
      { compilerOptions: { module: "commonjs", moduleResolution: "node" } },
      null,
      2,
    );
    await fs.writeFile(tsconfigPath, original, "utf8");

    const result = await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      noValidate: true,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });

    expect(await fs.readFile(tsconfigPath, "utf8")).toBe(original);
    const warn = result.reviewItems.find(
      (i) =>
        i.severity === "warn" &&
        typeof i.message === "string" &&
        i.message.includes("tsconfig.json has moduleResolution"),
    );
    expect(warn).toBeDefined();
  });
});
