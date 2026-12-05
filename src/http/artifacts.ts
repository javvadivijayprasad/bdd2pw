/**
 * Zip + stream a job's artefact directory to the client via `archiver`.
 * Excludes `node_modules`, `.git`, `test-results`, `playwright-report`.
 *
 * Headers set:
 *   Content-Type: application/zip
 *   Content-Disposition: attachment; filename="bdd2pw-<jobId>.zip"
 *
 * Streamed (not buffered), so very large outputs don't blow worker memory.
 * Caller is responsible for catching errors and falling back gracefully
 * if headers haven't been sent yet.
 */

import type { Response } from "express";
import * as fs from "fs";
import * as path from "path";
// v4.7.6 — archiver 8 removed the default-callable export. The old
// `archiver("zip", ...)` factory is gone; the shape is now
// `{ Archiver, ZipArchive, TarArchive, JsonArchive }` with
// `new ZipArchive({...})` the replacement. @types/archiver 6.x
// hasn't caught up (it still types the v7 default-callable export),
// so we require() at runtime with a minimal local type for the
// instance methods we use. The runtime shape itself is identical to
// archiver 7's `archive` object.
/* eslint-disable @typescript-eslint/no-var-requires */
interface ArchiverLike {
  on(event: "error" | "warning", listener: (err: Error) => void): this;
  on(event: "end", listener: () => void): this;
  pipe(dest: NodeJS.WritableStream): this;
  file(src: string, options: { name: string }): this;
  finalize(): Promise<void>;
}
interface ArchiverModule {
  ZipArchive: new (options?: { zlib?: { level?: number } }) => ArchiverLike;
}
const { ZipArchive } = require("archiver") as ArchiverModule;
/* eslint-enable @typescript-eslint/no-var-requires */

const IGNORE_DIRS = new Set([
  "node_modules",
  ".git",
  "test-results",
  "playwright-report",
]);

/**
 * v4.7.6 — Walk the directory ourselves and append each file via
 * `archive.file(...)`. Previously we used `archive.glob()` (archiver 7)
 * and then `archive.directory(..., filter)` (first v4.7.6 attempt);
 * archiver 8 changed the async plumbing under both and the filter
 * callback shape, so each version broke differently. `.file(src, { name })`
 * has been stable since archiver 4.x. No glob matcher needed — we
 * exclude by top-level directory name.
 */
function collectFiles(
  root: string,
  out: Array<{ abs: string; rel: string }> = [],
): Array<{
  abs: string;
  rel: string;
}> {
  const stack: Array<{ dir: string; rel: string }> = [{ dir: root, rel: "" }];
  while (stack.length > 0) {
    const { dir, rel } = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const abs = path.join(dir, entry.name);
      const nextRel = rel ? `${rel}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.has(entry.name)) continue;
        stack.push({ dir: abs, rel: nextRel });
      } else if (entry.isFile()) {
        out.push({ abs, rel: nextRel });
      }
    }
  }
  return out;
}

export async function streamArtifactZip(
  res: Response,
  artifactDir: string,
  jobId: string,
): Promise<void> {
  res.setHeader("Content-Type", "application/zip");
  res.setHeader("Content-Disposition", `attachment; filename="bdd2pw-${jobId}.zip"`);

  return new Promise((resolve, reject) => {
    const archive = new ZipArchive({ zlib: { level: 6 } });
    archive.on("error", (err) => reject(err));
    archive.on("warning", (err) => {
      // archiver escalates some non-fatal conditions here.
      // eslint-disable-next-line no-console
      console.error("[streamArtifactZip] archiver warning:", err);
    });
    archive.on("end", () => resolve());
    archive.pipe(res);
    for (const { abs, rel } of collectFiles(artifactDir)) {
      archive.file(abs, { name: rel });
    }
    void archive.finalize();
  });
}
