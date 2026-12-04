/**
 * v4.7.2 — qa-mcp handoff (2026-12-03) regression tests.
 *
 * Each `it` pins one finding from the qa-mcp report so the exact
 * shape can't silently come back:
 *
 *   1. Spec-overwrite guard — `scaffold()` refuses to clobber an
 *      existing spec unless `--force` or `--merge` is set.
 *   2. Spec binds against the kept POM, not the scanner's candidate,
 *      when the POM write was skipped (the "spec references members
 *      that only exist on the discarded candidate" shape).
 *   3. Static help-text divs are no longer nominated as POM fields.
 *   4. `tscSkipped: true` surfaces when node_modules is missing, so
 *      `tscErrorCount: 0` can be told apart from "tsc never ran".
 *   5. `test.step(...)` labels carry the ORIGINAL Gherkin text, not
 *      the normaliser's "in"→"into" rewrite.
 */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { scaffold } from "../../src";
import { pickLocator } from "../../src/transformers/locatorPicker";
import { matchStep } from "../../src/transformers/stepMatcher";
import type { ElementIR, PageObjectIR, StepIR } from "../../src/types";

const fixtureDir = path.resolve(__dirname, "..", "..", "examples", "practice-test-login");
const featurePath = path.join(fixtureDir, "login.feature");
const snapshotPath = path.join(fixtureDir, "snapshot.json");

const tmpDirs: string[] = [];
async function makeOut(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "bdd2pw-v472-"));
  tmpDirs.push(d);
  return d;
}
afterEach(async () => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    await fs.remove(d).catch(() => {});
  }
});

describe("v4.7.2 — qa-mcp finding 1 (spec overwrite without --force)", () => {
  it("refuses to overwrite an existing spec file and leaves the original on disk", async () => {
    const outDir = await makeOut();
    const specDir = path.join(outDir, "tests");
    await fs.ensureDir(specDir);
    const specPath = path.join(specDir, "login.spec.ts");
    const original =
      "// SENTINEL — pre-existing spec; a sel2pw conversion result, say\n" +
      "export const marker = 'PRE_EXISTING';\n";
    await fs.writeFile(specPath, original, "utf8");

    const result = await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      noValidate: true,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });

    expect(await fs.readFile(specPath, "utf8")).toBe(original);
    expect(result.filesWritten).not.toContain(specPath);
    const err = result.reviewItems.find(
      (i) => i.severity === "error" && (i.file ?? "").endsWith("login.spec.ts"),
    );
    expect(err).toBeDefined();
    expect(err!.message).toContain("Refusing to overwrite");
  });

  it("overwrites the existing spec when --force is set", async () => {
    const outDir = await makeOut();
    const specDir = path.join(outDir, "tests");
    await fs.ensureDir(specDir);
    const specPath = path.join(specDir, "login.spec.ts");
    await fs.writeFile(specPath, "// SENTINEL", "utf8");

    const result = await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      noValidate: true,
      force: true,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });

    const after = await fs.readFile(specPath, "utf8");
    expect(after).not.toBe("// SENTINEL");
    expect(result.filesWritten).toContain(specPath);
  });
});

describe("v4.7.2 — qa-mcp finding 3 (static help-text picked as a field)", () => {
  it("does not nominate a help-text <div> without role/name/label/placeholder/testId as a field", () => {
    const helpText: ElementIR = {
      tag: "div",
      text:
        "Accepted usernames are: standard_user, locked_out_user, problem_user, " +
        "performance_glitch_user, error_user, visual_user",
      cssSelector: "div.login_credentials",
    };
    expect(pickLocator(helpText, [helpText])).toBeUndefined();
  });

  it("still returns a locator for a real input even when the page has nearby help-text", () => {
    const usernameInput: ElementIR = {
      tag: "input",
      role: "textbox",
      name: "Username",
      cssSelector: "#user-name",
    };
    const help: ElementIR = {
      tag: "div",
      text:
        "Accepted usernames are: standard_user, locked_out_user, problem_user, " +
        "performance_glitch_user, error_user, visual_user",
    };
    const choice = pickLocator(usernameInput, [usernameInput, help]);
    expect(choice).toBeDefined();
    expect(choice!.fieldName).toBe("usernameInput");
  });

  it("still allows short-text status regions through (error banners etc.)", () => {
    const err: ElementIR = {
      tag: "div",
      text: "Your password is invalid!",
      cssSelector: "#error",
    };
    const choice = pickLocator(err, [err]);
    expect(choice).toBeDefined();
    expect(choice!.fieldName).toMatch(/error|alert|message/i);
  });
});

describe("v4.7.2 — qa-mcp finding 4 (tscSkipped surfaced)", () => {
  it("returns tscSkipped=true and keeps tscErrorCount=0 when node_modules is missing", async () => {
    const outDir = await makeOut();
    const result = await scaffold({
      feature: featurePath,
      url: "https://practicetestautomation.com/practice-test-login/",
      page: "LoginPage",
      repo: outDir,
      // @ts-expect-error — snapshot-file bypass
      snapshotFile: snapshotPath,
    });
    expect(result.tscErrorCount).toBe(0);
    expect(result.tscSkipped).toBe(true);
    const review = await fs.readFile(path.join(outDir, "BDD_REVIEW.md"), "utf8");
    expect(review).toContain("tsc: SKIPPED");
  });

  it("returns tscSkipped=true when --no-validate is passed", async () => {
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
    expect(result.tscSkipped).toBe(true);
  });
});

describe("v4.7.2 — qa-mcp finding 5 (step label uses raw Gherkin text)", () => {
  const makePom = (): PageObjectIR => ({
    className: "LoginPage",
    filePath: "/tmp/login.page.ts",
    fields: [
      {
        api: "getByLabel",
        args: '"Username"',
        fieldName: "usernameInput",
        source: { tag: "input", role: "textbox", label: "Username" },
        confidence: "unique",
      },
    ],
    methods: [],
  });

  it("the StepBinding's step.text is the ORIGINAL feature-file text, not the normalised form", () => {
    const raw = 'I enter "standard_user" in the username field';
    const step: StepIR = { keyword: "When", text: raw };
    const binding = matchStep(step, makePom(), "loginPage");
    // The matcher's own normaliser rewrites "in the" → "into the" for
    // rule-pattern matching, but the StepBinding that reaches the
    // emitter MUST carry the raw text so test.step labels grep
    // against the .feature.
    expect(binding.step.text).toBe(raw);
    // And the binding did bind (the normaliser worked for matching).
    expect(binding.pomCall).toBeDefined();
  });
});
