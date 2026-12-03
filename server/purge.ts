/// <reference types="node" />
import { execCommand } from "@getpaseo/plugin/server";
import { lstat, mkdir, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RunSummary } from "../shared/purge";

const HOME = homedir();
const PASEO_HOME = process.env.PASEO_HOME || join(HOME, ".paseo");
const AGENTS_DIR = join(PASEO_HOME, "agents");
const STATE_FILE = join(PASEO_HOME, "plugin-data", "archive-purge", "state.json");
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const HOUR_MS = 3_600_000;

interface AgentRecord {
  id: string;
  file: string;
  archivedAt: string | null;
  sessionId: string | null;
}

/** Provider session id from the record's persistence block, unwrapping plugin providers' JSON handles. */
function sessionIdOf(persistence: unknown): string | null {
  const p = (persistence ?? {}) as { sessionId?: unknown; nativeHandle?: unknown };
  const raw = typeof p.sessionId === "string" ? p.sessionId : typeof p.nativeHandle === "string" ? p.nativeHandle : null;
  if (!raw) return null;
  if (raw.startsWith("plugin:")) {
    try {
      const data = JSON.parse(raw.slice(7))?.data ?? {};
      const id = data.sessionId ?? data.conversationId;
      return typeof id === "string" ? id : null;
    } catch {
      return null;
    }
  }
  return raw;
}

async function readAgents(): Promise<AgentRecord[]> {
  const out: AgentRecord[] = [];
  const dirs = await readdir(AGENTS_DIR).catch(() => [] as string[]);
  for (const dir of dirs) {
    const files = await readdir(join(AGENTS_DIR, dir)).catch(() => [] as string[]);
    for (const name of files) {
      if (!name.endsWith(".json")) continue;
      const file = join(AGENTS_DIR, dir, name);
      try {
        const d = JSON.parse(await readFile(file, "utf8"));
        if (typeof d.id !== "string") continue;
        out.push({ id: d.id, file, archivedAt: typeof d.archivedAt === "string" ? d.archivedAt : null, sessionId: sessionIdOf(d.persistence) });
      } catch {
        // Skip a record that is mid-write or unreadable.
      }
    }
  }
  return out;
}

export function isDue(agent: AgentRecord, retentionHours: number, now = Date.now()): boolean {
  if (!agent.archivedAt) return false;
  const at = Date.parse(agent.archivedAt);
  return Number.isFinite(at) && now - at >= retentionHours * HOUR_MS;
}

export async function counts(retentionHours: number) {
  const agents = await readAgents();
  return { archivedThreads: agents.filter((a) => a.archivedAt).length, dueThreads: agents.filter((a) => isDue(a, retentionHours)).length };
}

/** Folders where providers keep transcripts, keyed by session id in file or folder names. */
async function transcriptRoots(): Promise<string[]> {
  const claudeHomes = [join(HOME, ".claude")];
  const accounts = join(PASEO_HOME, "account-switcher", "accounts");
  for (const id of await readdir(accounts).catch(() => [] as string[])) claudeHomes.push(join(accounts, id, "claude"));
  if (process.env.CLAUDE_CONFIG_DIR) claudeHomes.push(process.env.CLAUDE_CONFIG_DIR);
  return [
    ...claudeHomes.flatMap((h) => [join(h, "projects"), join(h, "file-history"), join(h, "todos"), join(h, "session-env")]),
    join(HOME, ".codex", "sessions"),
    join(HOME, ".codex", "archived_sessions"),
    join(HOME, ".pi", "agent", "sessions"),
    join(HOME, ".local", "share", "muse", "sessions"),
    ...["conversations", "brain", "annotations", "presence"].map((d) => join(HOME, ".gemini", "antigravity-cli", d)),
  ];
}

/** Deletes every file or folder under the roots whose name contains one of the session ids. */
async function deleteTranscripts(sessionIds: Set<string>): Promise<number> {
  if (sessionIds.size === 0) return 0;
  let removed = 0;
  const walk = async (dir: string): Promise<void> => {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const hit = (entry.name.match(UUID) ?? []).some((id: string) => sessionIds.has(id));
      if (hit) {
        await rm(path, { recursive: true, force: true });
        removed++;
      } else if (entry.isDirectory() && !entry.isSymbolicLink()) {
        await walk(path);
      }
    }
  };
  for (const root of await transcriptRoots()) await walk(root);
  return removed;
}

async function exists(path: string) {
  return lstat(path).then(() => true, () => false);
}

/** The Paseo CLI: an override, then common install locations, then PATH. */
async function paseoCli(): Promise<string> {
  if (process.env.PASEO_CLI) return process.env.PASEO_CLI;
  const candidates = [
    join(HOME, ".local", "bin", "paseo"),
    "/Applications/Paseo.app/Contents/Resources/bin/paseo",
    join(HOME, "Applications", "Paseo.app", "Contents", "Resources", "bin", "paseo"),
    "/opt/homebrew/bin/paseo",
    "/usr/local/bin/paseo",
  ];
  for (const path of candidates) if (await exists(path)) return path;
  return "paseo";
}

export async function purge(opts: { retentionHours: number; deleteTranscripts: boolean }): Promise<RunSummary> {
  const agents = await readAgents();
  const due = agents.filter((a) => isDue(a, opts.retentionHours));
  // A provider session still used by a thread we keep must survive.
  const kept = new Set(agents.filter((a) => !isDue(a, opts.retentionHours)).map((a) => a.sessionId).filter(Boolean));
  const sessions = new Set<string>();
  let deleted = 0;
  let failures = 0;
  const cli = due.length ? await paseoCli() : "paseo";
  for (const agent of due) {
    try {
      await execCommand(cli, ["delete", agent.id], { timeout: 60_000 });
      if (await exists(agent.file)) throw new Error("record still present");
      deleted++;
      if (agent.sessionId && !kept.has(agent.sessionId)) sessions.add(agent.sessionId);
    } catch (error) {
      failures++;
      console.error(`archive-purge: couldn't delete ${agent.id}:`, error instanceof Error ? error.message : error);
    }
  }
  const files = opts.deleteTranscripts ? await deleteTranscripts(sessions) : 0;
  return { at: new Date().toISOString(), deletedThreads: deleted, deletedTranscriptFiles: files, failures, error: null };
}

export async function readLastRun(): Promise<RunSummary | null> {
  try {
    return JSON.parse(await readFile(STATE_FILE, "utf8"));
  } catch {
    return null;
  }
}

export async function writeLastRun(summary: RunSummary) {
  await mkdir(join(STATE_FILE, ".."), { recursive: true });
  await writeFile(STATE_FILE, JSON.stringify(summary, null, 2), { mode: 0o600 });
}
