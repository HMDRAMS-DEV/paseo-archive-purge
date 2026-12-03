import type { PluginServerContext } from "@getpaseo/plugin/server";
import { counts, purge, readLastRun, writeLastRun } from "./server/purge";
import { CHECK_INTERVAL_MS, purgeSettings, runNowRpc, statusRpc, type RunSummary } from "./shared/purge";

const FIRST_RUN_MS = 60_000;

export default function contribute(server: PluginServerContext) {
  const settings = server.registerSettings(purgeSettings);
  let running: Promise<RunSummary> | null = null;
  let nextCheckAt = Date.now() + FIRST_RUN_MS;

  const values = async () => {
    const state = await settings.read();
    return state.status === "ready" ? state.values : null;
  };

  const run = (force: boolean): Promise<RunSummary> => {
    running ??= (async () => {
      const v = await values();
      if (!v || (!v.enabled && !force)) {
        return { at: new Date().toISOString(), deletedThreads: 0, deletedTranscriptFiles: 0, failures: 0, error: v ? "Automatic deletion is off." : "Settings are invalid." };
      }
      let summary: RunSummary;
      try {
        summary = await purge(v);
      } catch (error) {
        summary = { at: new Date().toISOString(), deletedThreads: 0, deletedTranscriptFiles: 0, failures: 0, error: error instanceof Error ? error.message : String(error) };
      }
      await writeLastRun(summary);
      console.log(`archive-purge: deleted ${summary.deletedThreads} threads, ${summary.deletedTranscriptFiles} transcript files, ${summary.failures} failures`);
      return summary;
    })().finally(() => {
      running = null;
    });
    return running;
  };

  const tick = () => {
    nextCheckAt = Date.now() + CHECK_INTERVAL_MS;
    void run(false).catch((error) => console.error("archive-purge:", error));
  };
  let timer: ReturnType<typeof setInterval> | null = null;
  const first = setTimeout(() => {
    tick();
    timer = setInterval(tick, CHECK_INTERVAL_MS);
  }, FIRST_RUN_MS);

  server.handle(statusRpc, async () => {
    const v = await values();
    return {
      lastRun: await readLastRun(),
      running: running !== null,
      enabled: v?.enabled ?? false,
      nextCheckAt: v?.enabled ? new Date(nextCheckAt).toISOString() : null,
      ...(await counts(v?.retentionHours ?? 168)),
    };
  });
  server.handle(runNowRpc, () => run(true));

  return () => {
    clearTimeout(first);
    if (timer) clearInterval(timer);
  };
}
