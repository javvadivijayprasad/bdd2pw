/**
 * Locator picker — given an `ElementIR` and the full snapshot context,
 * choose the most stable Playwright locator API.
 *
 * Priority chain (FR-6):
 *   getByRole > getByLabel > getByPlaceholder > getByTestId > getByText
 *   > locator(css) > locator(xpath)
 *
 * The output `LocatorChoice` is then handed to `@vijaypjavvadi/pw-emit`
 * which renders it into TS. We never render here.
 */

import type { ElementIR, LocatorChoice } from "../types";
import { camelCase, toJsIdentifier } from "../utils/naming";

/**
 * Pick the highest-priority unique locator for `element`. Uniqueness is
 * checked against `allElements` — if multiple elements would match the
 * candidate locator, we fall down the chain.
 *
 * v4.5.1 — returns `undefined` when NO stable locator can be synthesised
 * (no role/label/placeholder/testId/text/cssSelector/xpath, AND an empty
 * or missing tag). Previously the final fallback emitted a `locator("")`
 * which Playwright can't parse. Call sites filter the undefineds and
 * emit a review warning + stdout count. See attestqa Bug A dated
 * 2026-10-11.
 */
export function pickLocator(
  element: ElementIR,
  allElements: ElementIR[],
): LocatorChoice | undefined {
  // v4.7.2 — qa-mcp handoff item 3. Reject elements that look like
  // static help-text, not interactive form controls. The specific
  // trigger: the SauceDemo login page's "Accepted usernames are: ...
  // standard_user, locked_out_user, ..." and "Password for all users:
  // secret_sauce" blocks are <div>s with no role/name/label/
  // placeholder/testId but a long text body, and the scanner nominated
  // them as field candidates. That produced field names like
  // `acceptedUsernamesAreStandardUserlock` and
  // `passwordForAllUsersHeading` — nothing a Gherkin step would ever
  // ask for, and worse, downstream heuristics sometimes bound
  // "I enter 'standard_user' in the username field" to them because
  // the text contained "username".
  //
  // Guard: no name, no label, no placeholder, no testId, text > 60
  // chars, and the role isn't one of the known-interactive ARIA roles
  // (input / button / link / combobox / checkbox / radio / textbox /
  // menuitem / tab / switch / option) → return undefined so the
  // scanner result is silently dropped from field candidates. Static
  // text used by assertion steps still works because
  // `I should see "<text>"` is matched by a different, text-anchored
  // rule that doesn't need a POM field.
  const INTERACTIVE_ROLES = new Set([
    "button",
    "link",
    "textbox",
    "combobox",
    "checkbox",
    "radio",
    "menuitem",
    "tab",
    "switch",
    "option",
    "searchbox",
    "spinbutton",
    "slider",
    "listbox",
    "menuitemcheckbox",
    "menuitemradio",
  ]);
  const hasAffordance =
    element.name !== undefined ||
    element.label !== undefined ||
    element.placeholder !== undefined ||
    element.testId !== undefined ||
    (element.role !== undefined && INTERACTIVE_ROLES.has(element.role));
  if (!hasAffordance && element.text !== undefined && element.text.trim().length > 60) {
    return undefined;
  }

  const fieldName = synthFieldName(element);

  // 1. getByRole + accessible name — most stable
  if (element.role && element.name) {
    const rivals = allElements.filter(
      (e) => e !== element && e.role === element.role && e.name === element.name,
    );
    return {
      api: "getByRole",
      args: `${JSON.stringify(element.role)}, { name: ${JSON.stringify(element.name)} }`,
      fieldName,
      source: element,
      confidence: rivals.length === 0 ? "unique" : "ambiguous",
    };
  }

  // 2. getByLabel — for form inputs with associated <label>
  if (element.label) {
    const rivals = allElements.filter((e) => e !== element && e.label === element.label);
    return {
      api: "getByLabel",
      args: JSON.stringify(element.label),
      fieldName,
      source: element,
      confidence: rivals.length === 0 ? "unique" : "ambiguous",
    };
  }

  // 3. getByPlaceholder
  if (element.placeholder) {
    const rivals = allElements.filter(
      (e) => e !== element && e.placeholder === element.placeholder,
    );
    return {
      api: "getByPlaceholder",
      args: JSON.stringify(element.placeholder),
      fieldName,
      source: element,
      confidence: rivals.length === 0 ? "unique" : "ambiguous",
    };
  }

  // 4. getByTestId — when the app uses data-testid (best stability across releases)
  if (element.testId) {
    const rivals = allElements.filter(
      (e) => e !== element && e.testId === element.testId,
    );
    return {
      api: "getByTestId",
      args: JSON.stringify(element.testId),
      fieldName,
      source: element,
      confidence: rivals.length === 0 ? "unique" : "ambiguous",
    };
  }

  // 5. getByText — last semantic choice.
  //    Skipped for status regions (error / alert / notification banners),
  //    where text content is volatile (changes per scenario) but the id
  //    is stable. Without this skip, `<div id="error">{current message}</div>`
  //    becomes `getByText("{current message}")` — which then breaks any
  //    assertion that expects a DIFFERENT error string.
  const isStatusRegion =
    element.cssSelector !== undefined && STATUS_REGION_RE.test(element.cssSelector);
  if (
    !isStatusRegion &&
    element.text &&
    element.text.trim().length > 0 &&
    element.text.length < 80
  ) {
    const rivals = allElements.filter((e) => e !== element && e.text === element.text);
    return {
      api: "getByText",
      args: JSON.stringify(element.text),
      fieldName,
      source: element,
      confidence: rivals.length === 0 ? "unique" : "ambiguous",
    };
  }

  // 6. CSS selector — but reject framework-only class selectors
  //    (Angular's `.ng-untouched`, Material's `.mat-form-field`, etc.).
  //    These are runtime state markers that change as the user
  //    interacts with the page, so locators built on them are flaky.
  //    See BUG-10 / v2.2.6.
  //
  //    v2.2.7 — for MIXED selectors like `.ng-untouched.search-input`,
  //    strip the framework tokens so we emit `.search-input` rather
  //    than the compound selector that requires the state class to
  //    still match. If stripping leaves an empty / whitespace-only
  //    string, fall through to xpath / tag-only.
  if (element.cssSelector && !isFrameworkOnlySelector(element.cssSelector)) {
    const stripped = stripFrameworkClasses(element.cssSelector);
    if (stripped.length > 0) {
      return {
        api: "locator",
        args: JSON.stringify(stripped),
        fieldName,
        source: element,
        confidence: "fallback",
      };
    }
  }

  // 7. xpath — last resort
  if (element.xpath) {
    return {
      api: "locator",
      args: JSON.stringify(`xpath=${element.xpath}`),
      fieldName,
      source: element,
      confidence: "fallback",
    };
  }

  // Nothing usable — emit a tag-only locator and flag as fallback.
  // v2.2.6 — if we got here because the only CSS selector was
  // framework-internal (and there was no role / label / placeholder /
  // testId / text / xpath), the tag-only fallback is the least-bad
  // option. It at least matches a visible DOM element rather than a
  // transient state class.
  //
  // v4.5.1 — but ONLY when `element.tag` itself resolves to a non-empty
  // string. Prior to v4.5.1, an element with no selector affordances
  // AND an empty/missing tag produced `locator("")` which Playwright
  // can't parse (`Unexpected token "" while parsing css selector ""`).
  // Return undefined so the caller can skip the field + emit a review
  // warning instead of shipping broken code.
  const tagLiteral = typeof element.tag === "string" ? element.tag.trim() : "";
  if (tagLiteral.length === 0) return undefined;
  return {
    api: "locator",
    args: JSON.stringify(tagLiteral),
    fieldName,
    source: element,
    confidence: "fallback",
  };
}

/**
 * Pattern for "status region" elements — error / alert / notification banners.
 * When the CSS id (or class) matches this, we prefer the id-derived field
 * name over the text-derived one, because:
 *   1. The text content is incidental — `<div id="error">` shows different
 *      copy depending on what failed, but it's still "the error region".
 *   2. Field names like `yourUsernameIsInvalid` (text-derived) defeat the
 *      step matcher's "I should see an error message" rule, which looks
 *      for fields with `Alert`/`Error`/`Message` suffixes.
 * Naming a status region after its id (`error`, `errorMessage`,
 * `notificationBanner`) is what a test author would write by hand.
 */
const STATUS_REGION_RE = /(error|alert|message|warning|success|notification|status)/i;

/**
 * v2.2.6 — BUG-10. CSS class prefixes that frameworks generate at runtime
 * for their own bookkeeping (form-state, view-encapsulation, theming,
 * etc.). These classes:
 *
 *   - Change at runtime (`.ng-untouched` → `.ng-touched` the moment the
 *     user types), so selecting by them gives flaky locators.
 *   - Are not user-facing — no test author would write
 *     `await expect(page.locator('.ng-untouched')).toBeVisible()` by hand.
 *   - Mass-collide across the DOM (every Angular input has the same
 *     state classes), so locator-by-class is non-unique anyway.
 *
 * Covered prefixes:
 *   - `ng-*`         Angular core (ng-untouched, ng-pristine, ng-dirty, …)
 *   - `mat-*`        Angular Material
 *   - `cdk-*`        Angular CDK (overlay, focus-trap, etc.)
 *   - `mdc-*`        Material Design Components (web)
 *   - `_ngcontent-*` Angular view encapsulation attribute-like classes
 *   - `_nghost-*`    Angular view encapsulation host markers
 *
 * Hyphen is required after the prefix so we don't accidentally exclude
 * legitimate classes like `ngo-button` (user-named) or `cdkit` (rare but
 * possible). The `_ngcontent-` / `_nghost-` patterns are handled with an
 * explicit underscore prefix.
 */
const FRAMEWORK_CLASS_RE = /^(?:ng-|mat-|cdk-|mdc-|_ngcontent-|_nghost-)/i;

/** True when `cls` looks like a framework-internal class. */
export function isFrameworkClass(cls: string): boolean {
  return FRAMEWORK_CLASS_RE.test(cls);
}

/**
 * Extract all bare class names from a CSS selector. Tolerant of compound
 * selectors like `div.foo.bar#main` (returns `["foo", "bar"]`).
 */
function extractClasses(selector: string): string[] {
  const out: string[] = [];
  const re = /\.([a-zA-Z_][\w-]*)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(selector)) !== null) out.push(m[1]);
  return out;
}

/**
 * True when `selector` reduces to *only* framework-internal classes
 * (e.g. `.ng-untouched.ng-pristine`). Such selectors are unstable
 * runtime markers and must not be used as Playwright locators.
 *
 * Selectors with at least one non-framework class
 * (`.ng-untouched.search-input`) are NOT flagged — the non-framework
 * class can still drive a useful locator.
 */
export function isFrameworkOnlySelector(selector: string | undefined): boolean {
  if (!selector) return false;
  // If there's an #id, we can't claim "framework only" — id is independent.
  if (/#[a-zA-Z][\w-]*/.test(selector)) return false;
  const classes = extractClasses(selector);
  if (classes.length === 0) return false; // not a class-based selector
  return classes.every(isFrameworkClass);
}

/**
 * v2.2.7 — BUG-10 follow-up. Strip framework-internal `.classname`
 * tokens from a CSS selector string, leaving everything else intact.
 *
 * The v2.2.6 fix prevented framework-ONLY selectors from being picked,
 * but a mixed selector like `.ng-untouched.search-input` still made it
 * through with the `.ng-untouched` token in place. Playwright's
 * `page.locator('.ng-untouched.search-input')` requires BOTH classes
 * simultaneously — so when the user types and Angular flips
 * `.ng-untouched` → `.ng-touched`, the locator stops matching. The
 * test fails on what should have been a stable user-named element.
 *
 * After stripping, callers should treat the result as the new selector
 * to emit. If stripping leaves nothing useful (`""` or just whitespace
 * combinators), the caller should fall through to the next priority
 * (xpath / tag-only).
 *
 * Implementation notes:
 *   - Only strips bare `.classname` tokens. `:not(.ng-foo)` and
 *     attribute selectors are left alone — they're rare and risky to
 *     rewrite.
 *   - Trims redundant whitespace introduced by the strip.
 */
export function stripFrameworkClasses(selector: string): string {
  // Replace `.ng-foo` (and the rest) with empty string. The class-token
  // regex matches `.` followed by an identifier, terminated by anything
  // that isn't a class-name char (so `.foo.bar` is two matches, not one).
  const out = selector.replace(/\.([a-zA-Z_][\w-]*)/g, (full, cls) =>
    isFrameworkClass(cls) ? "" : full,
  );
  // Collapse any whitespace produced by stripping.
  return out.replace(/\s+/g, " ").trim();
}

/**
 * Synthesise a camelCase TS field name for an element.
 *
 * Priority order for the *base name*:
 *   0. CSS id when it matches STATUS_REGION_RE — special case so error
 *      banners get stable names regardless of their current text content.
 *   1. element.name (accessible name)
 *   2. element.label
 *   3. element.placeholder
 *   4. element.testId
 *   5. element.text (first 40 chars)
 *   6. CSS id from element.cssSelector (`#username` → `username`)
 *   7. CSS class from element.cssSelector (`.foo-bar` → `fooBar`)
 *   8. `<role|tag>Element` last resort
 *
 * Then appends a role-derived suffix if it's not already there:
 *   "username" + role:textbox → "usernameInput"
 *   "submit"   + role:button  → "submitButton"
 */
function synthFieldName(element: ElementIR): string {
  // 0. Status region special case
  const idDerived = cssSelectorToName(element.cssSelector);
  if (idDerived && STATUS_REGION_RE.test(idDerived)) {
    const cleaned = idDerived.replace(/[^a-zA-Z0-9 ]/g, " ").trim();
    return toJsIdentifier(camelCase(cleaned) || "errorRegion");
  }

  // v2.2.7 — track whether we had to fall through to the
  // `<role|tag>Element` last-resort base. If so, the base ALREADY
  // carries `Element` and we don't want to also append the role-suffix
  // ("inputElement" + "Input" = "inputElementInput" — ugly and
  // redundant). The previous endsWith check missed this because
  // `"inputelement".endsWith("input")` is false.
  const haveExplicitBase =
    element.name !== undefined ||
    element.label !== undefined ||
    element.placeholder !== undefined ||
    element.testId !== undefined ||
    element.text !== undefined ||
    idDerived !== undefined;

  const baseName =
    element.name ??
    element.label ??
    element.placeholder ??
    element.testId ??
    element.text?.slice(0, 40) ??
    idDerived ??
    `${element.role ?? element.tag}Element`;

  const cleaned = baseName.replace(/[^a-zA-Z0-9 ]/g, " ").trim();
  let fieldName = camelCase(cleaned) || "element";

  if (haveExplicitBase) {
    const suffix = roleToSuffix(element.role, element.tag);
    if (suffix && !fieldName.toLowerCase().endsWith(suffix.toLowerCase())) {
      fieldName += suffix;
    }
  }
  // v2.2.5 — BUG-9 guard: ensure the name is a valid JS identifier.
  // `camelCase("0 of 0")` returns "0Of0", which is not a legal
  // identifier and breaks the .spec.ts parse. Prefix digit-leading
  // names with `_` and strip any stray punctuation that survived
  // upstream normalisation (commas, etc.).
  return toJsIdentifier(fieldName);
}

/**
 * Best-effort name extraction from a CSS selector. Handles common shapes:
 *   #username                       → "username"
 *   .foo-bar                        → "foo bar"
 *   div#main                        → "main"
 *   a.wp-block-btn                  → "wp block btn"
 *   input.ng-untouched.search-input → "search input"   (v2.2.6)
 *
 * v2.2.6 — BUG-10. When the selector has multiple classes, skip
 * framework-internal classes (`ng-*`, `mat-*`, `cdk-*`, `mdc-*`,
 * `_ngcontent-*`, `_nghost-*`) and pick the first user-named class.
 * Without this filter, juice-shop's `.ng-untouched.search-input` gets
 * named "ng untouched" → `ngUntouchedInput`, which is a flaky state
 * locator and a confusing field name.
 *
 * If EVERY class is framework-internal, returns undefined so the caller
 * falls through to `<role|tag>Element` rather than naming the field
 * after a transient state class.
 *
 * Returns undefined for selectors with no usable id/class.
 */
function cssSelectorToName(selector: string | undefined): string | undefined {
  if (!selector) return undefined;
  // Prefer #id over .class
  const idMatch = selector.match(/#([a-zA-Z][\w-]*)/);
  if (idMatch) return idMatch[1].replace(/-/g, " ");
  // Walk all classes, return the first non-framework one.
  const classes = extractClasses(selector);
  for (const cls of classes) {
    if (!isFrameworkClass(cls)) return cls.replace(/-/g, " ");
  }
  // All classes were framework-internal — fall through to the caller's
  // next priority (typically `<role|tag>Element`).
  return undefined;
}

function roleToSuffix(role?: string, tag?: string): string {
  switch (role) {
    case "button":
      return "Button";
    case "link":
      return "Link";
    case "textbox":
    case "searchbox":
      return "Input";
    case "checkbox":
      return "Checkbox";
    case "radio":
      return "Radio";
    case "combobox":
    case "listbox":
      return "Select";
    case "heading":
      return "Heading";
    case "alert":
      return "Alert";
    case "img":
      return "Image";
    default:
      break;
  }
  switch (tag) {
    case "input":
      return "Input";
    case "select":
      return "Select";
    case "textarea":
      return "Textarea";
    case "a":
      return "Link";
    case "button":
      return "Button";
    default:
      return "";
  }
}

/**
 * Dedupe a list of locator choices.
 *
 *   1. **By locator identity (api + args).** When two `LocatorChoice`s
 *      resolve to the same Playwright call (e.g. a `<label>` and the
 *      `<input>` it labels both produce `getByLabel('Username')`), keep
 *      only the FIRST. Without this, the live scanner emits
 *      `username = page.getByLabel('Username')` AND
 *      `usernameInput = page.getByLabel('Username')` — two fields, one
 *      element, confusing for tests and noisy in the POM.
 *      The kept entry uses the LONGER fieldName when names differ —
 *      `usernameInput` is more useful than `username` because the
 *      step-matcher's preferredSuffix logic looks for `*Input`.
 *
 *   2. **By field name collision.** If two elements legitimately deserve
 *      different `LocatorChoice`s but happen to synthesise the same
 *      fieldName, suffix the later one with `2`, `3`, … so emitted TS
 *      stays valid.
 *
 * Stable-sorted by input order otherwise.
 */
/**
 * v4.6.5 — pluralise a camelCase field name using a small English
 * rule set. Good enough for the common cases on test-ids:
 *   productName  → productNames
 *   productPrice → productPrices
 *   searchResult → searchResults
 *   address      → addresses       (ends in -ss)
 *   match        → matches         (ends in -ch)
 *   category     → categories      (consonant + -y)
 *   box          → boxes           (ends in -x)
 *   bus          → buses           (ends in -s)
 *   quiz         → quizzes         (ends in -z)
 * Already-plural (`items`, `products`, `addresses`) is a no-op — if the
 * caller already named it plural we don't double-pluralise.
 * Never produces an invalid identifier.
 */
function pluraliseFieldName(name: string): string {
  if (!name) return name;
  // Already plural? Common endings on test-ids. Keep as-is.
  if (/(?:s|xes|zes|ches|shes|ies|us|is)$/i.test(name)) {
    // Guard against ending exactly in "s" where the base word is
    // short/singular (`bus` → still "bus"). We're conservative: only
    // treat as plural if the preceding char is also a letter and the
    // whole thing isn't 3 chars or fewer.
    if (/s$/i.test(name) && name.length > 3 && !/[sxz]s$/i.test(name)) {
      return name;
    }
  }
  // consonant + y → ies
  if (/[^aeiou]y$/i.test(name)) return name.slice(0, -1) + "ies";
  // ends in s/x/z/ch/sh → es
  if (/(?:s|x|z|ch|sh)$/i.test(name)) return name + "es";
  // default → s
  return name + "s";
}

export function dedupeLocators(choices: (LocatorChoice | undefined)[]): LocatorChoice[] {
  // v4.5.1 — filter out undefineds (unresolved locators from pickLocator)
  // up front. Callers count the drops before this filter runs so the
  // review warning reports how many fields were skipped.
  const filtered = choices.filter((c): c is LocatorChoice => c !== undefined);
  // Pass 1: collapse by locator identity. Picks the better field name.
  // v4.6.5 — also count how many raw picks collapsed to each key. When
  // >1, the kept entry is a LIST locator (the same `getByTestId(X)` call
  // matches multiple elements on the live page), and we record the
  // multiplicity + pluralise the field name so the step-matcher's list
  // rules can bind "each X shows a Y" against it.
  const byLocator = new Map<string, LocatorChoice>();
  const counts = new Map<string, number>();
  for (const c of filtered) {
    const key = `${c.api}::${c.args}`;
    counts.set(key, (counts.get(key) ?? 0) + 1);
    const existing = byLocator.get(key);
    if (!existing) {
      byLocator.set(key, c);
      continue;
    }
    // Prefer the longer / more descriptive field name (usernameInput > username)
    if (c.fieldName.length > existing.fieldName.length) {
      byLocator.set(key, c);
    }
  }
  const collapsed = Array.from(byLocator.entries()).map(([key, c]) => {
    const n = counts.get(key) ?? 1;
    if (n <= 1) return c;
    return {
      ...c,
      fieldName: pluraliseFieldName(c.fieldName),
      multiplicity: n,
    };
  });

  // Pass 2: resolve any remaining fieldName collisions with a numeric suffix.
  const seen = new Map<string, number>();
  const out: LocatorChoice[] = [];
  for (const c of collapsed) {
    const count = seen.get(c.fieldName) ?? 0;
    seen.set(c.fieldName, count + 1);
    if (count === 0) {
      out.push(c);
    } else {
      out.push({ ...c, fieldName: `${c.fieldName}${count + 1}` });
    }
  }
  return out;
}
