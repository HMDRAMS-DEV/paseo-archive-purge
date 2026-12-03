import { type PluginSurfaceProps, useRpc, useSettings } from "@getpaseo/plugin/client";
import {
  SettingsAction,
  SettingsCard,
  SettingsRow,
  SettingsSection,
  SettingsSelect,
  SettingsSwitch,
} from "@getpaseo/plugin/client/ui";
import { useCallback, useEffect, useState } from "react";
import { Text, View } from "react-native";
import type { z } from "zod";
import { RETENTION_CHOICES, purgeSettings, runNowRpc, statusRpc, type RunSummary } from "../shared/purge";

type Status = z.infer<typeof statusRpc.output>;

function describe(run: RunSummary | null): string {
  if (!run) return "Not run yet";
  const when = new Date(run.at).toLocaleString();
  if (run.error) return `${when}: ${run.error}`;
  const failed = run.failures ? `, ${run.failures} failed` : "";
  return `${when}: ${run.deletedThreads} threads, ${run.deletedTranscriptFiles} transcript files${failed}`;
}

export function SettingsScreen({ theme }: PluginSurfaceProps) {
  const settings = useSettings(purgeSettings);
  const getStatus = useRpc(statusRpc);
  const runNow = useRpc(runNowRpc);
  const [status, setStatus] = useState<Status | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(() => {
    void getStatus({}).then(setStatus, (e: unknown) => setError(String(e)));
  }, [getStatus]);
  useEffect(refresh, [refresh, settings.status === "ready" ? settings.revision : null]);

  if (settings.status !== "ready") {
    const message = settings.status === "loading" ? "Loading…" : settings.error;
    return (
      <View style={{ padding: 16 }}>
        <Text style={{ color: theme.colors.foregroundMuted }}>{message}</Text>
      </View>
    );
  }

  const values = settings.values;
  const update = (patch: Partial<typeof values>) => void settings.save({ ...values, ...patch }, settings.revision);
  const hours = String(values.retentionHours);
  const options: { label: string; value: string }[] = RETENTION_CHOICES.map((c) => ({ label: c.label, value: String(c.hours) }));
  if (!options.some((o) => o.value === hours)) options.push({ label: `${hours} hours`, value: hours });

  const onRun = () => {
    setRunning(true);
    setError(null);
    runNow({}).then(refresh, (e: unknown) => setError(String(e))).finally(() => setRunning(false));
  };

  return (
    <View>
      <SettingsSection title="Automatic deletion">
        <SettingsCard>
          <SettingsSwitch
            label="Delete archived threads"
            hint="Permanently deletes threads once they have been archived longer than the time below."
            value={values.enabled}
            onValueChange={(enabled) => update({ enabled })}
            error={settings.saveError}
          />
          <SettingsSelect
            label="Delete after"
            hint="Time since the thread was archived."
            value={hours}
            options={options}
            onValueChange={(v) => update({ retentionHours: Number(v) })}
          />
          <SettingsSwitch
            label="Delete transcripts too"
            hint="Also removes the Claude, Codex, Pi, Muse and Antigravity session files for those threads."
            value={values.deleteTranscripts}
            onValueChange={(deleteTranscripts) => update({ deleteTranscripts })}
          />
        </SettingsCard>
      </SettingsSection>
      <SettingsSection title="Status">
        <SettingsCard>
          <SettingsRow
            label="Running"
            hint={
              !status
                ? "Loading…"
                : status.nextCheckAt
                  ? `Yes. Next check ${new Date(status.nextCheckAt).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}, then every 15 minutes`
                  : "Paused. Automatic deletion is off."
            }
          />
          <SettingsRow
            label="Archived threads"
            hint={status ? `${status.archivedThreads} archived, ${status.dueThreads} due for deletion` : "Loading…"}
          />
          <SettingsRow label="Last run" hint={describe(status?.lastRun ?? null)} error={error} />
          <SettingsAction
            label="Run now"
            hint="Deletes due threads immediately, even when automatic deletion is off."
            actionLabel={running ? "Running…" : "Run now"}
            disabled={running}
            onPress={onRun}
          />
        </SettingsCard>
      </SettingsSection>
    </View>
  );
}
