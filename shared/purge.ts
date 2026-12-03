import { defineRpc, defineSettings } from "@getpaseo/plugin";
import { z } from "zod";

/** Hours a thread stays archived before deletion. */
export const RETENTION_CHOICES = [
  { hours: 1, label: "1 hour" },
  { hours: 6, label: "6 hours" },
  { hours: 24, label: "1 day" },
  { hours: 72, label: "3 days" },
  { hours: 168, label: "7 days" },
  { hours: 336, label: "14 days" },
  { hours: 720, label: "30 days" },
  { hours: 2160, label: "90 days" },
] as const;

export const CHECK_INTERVAL_MS = 15 * 60_000;

export const purgeSettings = defineSettings({
  id: "purge",
  scope: "host",
  version: 1,
  schema: z.object({
    enabled: z.boolean().default(true),
    retentionHours: z.number().int().min(1).max(8760).default(168),
    deleteTranscripts: z.boolean().default(true),
  }),
});

export const runSummary = z.object({
  at: z.string(),
  deletedThreads: z.number(),
  deletedTranscriptFiles: z.number(),
  failures: z.number(),
  error: z.string().nullable(),
});
export type RunSummary = z.infer<typeof runSummary>;

export const statusRpc = defineRpc({
  name: "purge.status",
  input: z.object({}),
  output: z.object({
    lastRun: runSummary.nullable(),
    running: z.boolean(),
    enabled: z.boolean(),
    nextCheckAt: z.string().nullable(),
    archivedThreads: z.number(),
    dueThreads: z.number(),
  }),
});

export const runNowRpc = defineRpc({
  name: "purge.run",
  input: z.object({}),
  output: runSummary,
});
