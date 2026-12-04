/**
 * v4.7.5 — qa-mcp retest #3 (2026-12-04 PM, 3rd note) regression test.
 *
 * Root-causes finding D's recurrence through v4.7.3 and v4.7.4.
 *
 * The qa-mcp team traced it:
 *   1. buildFinalPom on AUGMENT reuses the existing POM's `methods`
 *      array by reference inside `finalPomRaw`.
 *   2. src/index.ts step 6.5 does `finalPom.methods.push({ name:
 *      "goto", ... })` to make the goto rule bind.
 *   3. Before v4.7.5 that push also added `goto` to the existing POM
 *      object held in `repoState.pageObjects`, because the two
 *      objects shared the same array.
 *   4. `pomForBindings` (v4.7.2 fix) pointed the matcher at the
 *      existing POM — but the existing POM had been mutated to
 *      include the fake `goto`.
 *   5. `findNavMethod` walks NAV_SYNONYMS in priority order (`goto`
 *      first), returned the injected method, and the emitted spec
 *      called `loginPage.goto()` on a POM where `goto` did not exist.
 *
 * v4.7.5 clones the methods array when constructing `finalPom` so
 * the synth push cannot escape. The existing POM stays untouched.
 */

import { afterEach, describe, expect, it } from "vitest";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { scaffold } from "../../src";

const tmpDirs: string[] = [];
async function makeOut(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), "bdd2pw-v475-"));
  tmpDirs.push(d);
  return d;
}
afterEach(async () => {
  while (tmpDirs.length > 0) {
    const d = tmpDirs.pop()!;
    await fs.remove(d).catch(() => {});
  }
});

/**
 * Mirrors the sel2pw 2.2.0 output: locators assigned in the
 * constructor (scanner classifies them as "unparseable" so AUGMENT
 * takes the preserve path), and `open()` not `goto()` as the
 * navigation helper.
 */
const SEL2PW_LOGIN_PAGE = `
import { expect, type Locator, type Page } from "@playwright/test";

export class LoginPage {
  readonly page: Page;
  readonly usernameInput: Locator;
  readonly passwordInput: Locator;
  readonly loginButton: Locator;
  readonly errorMessage: Locator;

  constructor(page: Page) {
    this.page = page;
    this.usernameInput = page.locator("#user-name");
    this.passwordInput = page.locator("#password");
    this.loginButton = page.locator("#login-button");
    this.errorMessage = page.locator("[data-test='error']");
  }

  async open(): Promise<void> {
    await this.page.goto("/");
  }

  async enterUsername(value: string): Promise<void> {
    await this.usernameInput.fill(value);
  }

  async enterPassword(value: string): Promise<void> {
    await this.passwordInput.fill(value);
  }

  async clickLogin(): Promise<void> {
    await this.loginButton.click();
  }

  async getErrorMessage(): Promise<string> {
    return (await this.errorMessage.textContent()) ?? "";
  }

  async loginAs(username: string, password: string): Promise<void> {
    await this.enterUsername(username);
    await this.enterPassword(password);
    await this.clickLogin();
  }
}
`.trimStart();

const FEATURE = `
Feature: Login

  Scenario: Standard user signs in
    Given I am on the login page
    When I enter "standard_user" in the username field
    And I enter "secret_sauce" in the password field
    And I click the login button
    Then I should see "Products"
`.trimStart();

describe("v4.7.5 — step 6.5 mutation (qa-mcp retest #3 finding D)", () => {
  it("emits open() not goto() when the existing POM has open() and no goto()", async () => {
    const outDir = await makeOut();
    await fs.ensureDir(path.join(outDir, "pages"));
    await fs.writeFile(
      path.join(outDir, "pages", "login.page.ts"),
      SEL2PW_LOGIN_PAGE,
      "utf8",
    );
    const featurePath = path.join(outDir, "login.feature");
    await fs.writeFile(featurePath, FEATURE, "utf8");

    await scaffold({
      feature: featurePath,
      url: "https://www.saucedemo.com/",
      page: "LoginPage",
      repo: outDir,
      specName: "login-bdd",
      noValidate: true,
      noDiscovery: true,
    });

    const spec = await fs.readFile(
      path.join(outDir, "tests", "login-bdd.spec.ts"),
      "utf8",
    );
    expect(spec).toContain("loginPage.open()");
    // The original symptom of the bug.
    expect(spec).not.toContain("loginPage.goto()");
  });

  it("does not add a 7th method to the on-disk LoginPage's reported method count", async () => {
    const outDir = await makeOut();
    await fs.ensureDir(path.join(outDir, "pages"));
    await fs.writeFile(
      path.join(outDir, "pages", "login.page.ts"),
      SEL2PW_LOGIN_PAGE,
      "utf8",
    );
    const featurePath = path.join(outDir, "login.feature");
    await fs.writeFile(featurePath, FEATURE, "utf8");

    const result = await scaffold({
      feature: featurePath,
      url: "https://www.saucedemo.com/",
      page: "LoginPage",
      repo: outDir,
      specName: "login-bdd",
      noValidate: true,
      noDiscovery: true,
    });

    // The sel2pw fixture has exactly 6 methods: open, enterUsername,
    // enterPassword, clickLogin, getErrorMessage, loginAs. Pre-v4.7.5
    // the "Spec bindings will resolve against the existing LoginPage"
    // info line said "7 method(s)" because step 6.5 mutated the kept
    // POM via a shared array reference. v4.7.5 clones the array, so
    // the count must be 6.
    const info = result.reviewItems.find(
      (i) =>
        i.severity === "info" &&
        (i.message ?? "").includes("will resolve against the existing"),
    );
    expect(info).toBeDefined();
    expect(info!.message).toContain("6 method(s)");
    expect(info!.message).not.toContain("7 method(s)");
    // And the "detected" line reports open, not goto.
    expect(info!.message).toContain("LoginPage.open() detected");
  });
});
