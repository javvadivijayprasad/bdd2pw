/**
 * Zod request/response validators for the HTTP API.
 * See docs/SCOPE.md §8b and docs/ARCHITECTURE.md §6.
 *
 * v4.7.6 — migrated to zod 4 per qa-mcp npm-audit handoff
 * (GHSA-mrhx-c7xc-m3w5 memory exhaustion in zod <4.6.6). Zod 4
 * split the per-type refinement schemas (URL, email, uuid, …) into
 * standalone constructors (`z.url()`, `z.email()`, `z.uuid()`); the
 * string-chained `.url()` is being phased out. Every refinement that
 * uses one of the standalone forms is noted inline.
 */

import { z } from "zod";

export const ScaffoldRequestSchema = z.object({
  feature: z.string().min(1),
  url: z.url(),
  page: z.string().min(1),
  repo: z.string().min(1),
  options: z
    .object({
      pages: z.array(z.string()).optional(),
      storageState: z.string().optional(),
      headed: z.boolean().optional(),
      llm: z.enum(["anthropic", "openai", "gemini"]).optional(),
      governanceUrl: z.url().optional(),
      templates: z.string().optional(),
      telemetry: z.boolean().optional(),
      noValidate: z.boolean().optional(),
      force: z.boolean().optional(),
      snapshotFile: z.string().optional(),
      noDiscovery: z.boolean().optional(),
      // v4.5.2 — v4.5.1 added these to ScaffoldOptions but the HTTP
      // schema was never updated, so zod silently stripped them.
      allowEmptyDiscovery: z.boolean().optional(),
      forcePomOverwrite: z.boolean().optional(),
      // v4.6.0 — attestqa Request C + P1-1.
      browserChannel: z.enum(["chrome", "msedge", "chromium"]).optional(),
      rollbackOnTscErrors: z.boolean().optional(),
      // v4.6.4 — attestqa handoff 2026-10-19 (unbound steps).
      todoStepHandling: z.enum(["skip", "throw", "none"]).optional(),
    })
    .optional(),
});

export type ScaffoldRequest = z.infer<typeof ScaffoldRequestSchema>;

export const AnalyzeRequestSchema = z.object({
  feature: z.string().min(1),
  url: z.url(),
  options: z
    .object({
      storageState: z.string().optional(),
      headed: z.boolean().optional(),
    })
    .optional(),
});

export type AnalyzeRequest = z.infer<typeof AnalyzeRequestSchema>;

export const UpdatePomRequestSchema = z.object({
  page: z.string().min(1),
  url: z.url(),
  repo: z.string().min(1),
  options: z
    .object({
      storageState: z.string().optional(),
      headed: z.boolean().optional(),
      templates: z.string().optional(),
    })
    .optional(),
});

export type UpdatePomRequest = z.infer<typeof UpdatePomRequestSchema>;

export const JobAcceptedSchema = z.object({
  jobId: z.string(),
  links: z.object({
    self: z.string(),
    artifact: z.string(),
  }),
});

export type JobAccepted = z.infer<typeof JobAcceptedSchema>;
