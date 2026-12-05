/**
 * v4.7.6 — qa-mcp npm-audit handoff (2026-12-04) regression tests.
 *
 * Covers the shape change that affects users (XLSX removed; CSV/JSON
 * still work). The dependency-upgrade effects (zod 4, faker 10, openai
 * 5, @cucumber/* 28+/34+, archiver, ts-morph 27) are verified by the
 * full existing test suite running green against the new lockfile —
 * no new test is more informative than that for a version bump.
 */

import { describe, it, expect } from "vitest";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  loadDataFile,
  DataLoaderError,
  parseCsv,
  parseJson,
} from "../../src/data/dataLoader";

describe("v4.7.6 — XLSX support removed (qa-mcp npm-audit)", () => {
  it("rejects .xlsx with an actionable error pointing at the conversion path", () => {
    // A file that doesn't need to be a real xlsx — loadDataFile checks
    // the extension before reading content.
    const tmp = path.join(os.tmpdir(), `bdd2pw-v476-${Date.now()}.xlsx`);
    fs.writeFileSync(tmp, "");
    try {
      expect(() => loadDataFile(tmp)).toThrow(DataLoaderError);
      try {
        loadDataFile(tmp);
      } catch (err) {
        const msg = (err as Error).message;
        expect(msg).toContain("XLSX support was removed in bdd2pw v4.7.6");
        expect(msg).toContain("CSV");
        expect(msg).toMatch(/libreoffice|ssconvert/);
      }
    } finally {
      fs.unlinkSync(tmp);
    }
  });

  it("also rejects .xls with the same error", () => {
    const tmp = path.join(os.tmpdir(), `bdd2pw-v476-${Date.now()}.xls`);
    fs.writeFileSync(tmp, "");
    try {
      expect(() => loadDataFile(tmp)).toThrow(/XLSX support was removed/);
    } finally {
      fs.unlinkSync(tmp);
    }
  });

  it("still accepts .csv unchanged", () => {
    const text = "username,password\nalice,secret\nbob,hunter2\n";
    const rows = parseCsv(text);
    expect(rows).toEqual([
      { username: "alice", password: "secret" },
      { username: "bob", password: "hunter2" },
    ]);
  });

  it("still accepts .json unchanged", () => {
    const text = JSON.stringify([
      { username: "alice", password: "secret" },
      { username: "bob", password: "hunter2" },
    ]);
    const rows = parseJson(text);
    expect(rows).toEqual([
      { username: "alice", password: "secret" },
      { username: "bob", password: "hunter2" },
    ]);
  });

  it("parseXlsx is no longer exported", async () => {
    // Explicit runtime check so a future accidental re-export fails a
    // pinned test rather than quietly reintroducing the dep surface.
    // Vitest runs tests under ESM; use dynamic import rather than
    // require() (which can't resolve relative TS paths in this harness).
    const mod = await import("../../src/data/dataLoader");
    expect((mod as Record<string, unknown>).parseXlsx).toBeUndefined();
  });

  it("the extensions error lists CSV and JSON (no XLSX) as supported", () => {
    const tmp = path.join(os.tmpdir(), `bdd2pw-v476-${Date.now()}.xyz`);
    fs.writeFileSync(tmp, "");
    try {
      try {
        loadDataFile(tmp);
        throw new Error("should have thrown");
      } catch (err) {
        const msg = (err as Error).message;
        expect(msg).toContain(".csv");
        expect(msg).toContain(".json");
        expect(msg).not.toContain(".xlsx");
      }
    } finally {
      fs.unlinkSync(tmp);
    }
  });
});
