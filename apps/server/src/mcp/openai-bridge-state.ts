import { mkdir, readFile, rename, unlink, open } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { dirname, resolve } from "node:path";
import { config } from "../config.js";

export interface OpenAiBridgeState {
  gatewayUrl: string;
  instanceId: string;
  bridgeToken: string;
  pairCode?: string;
  pairExpiresAt?: string;
  lastCatalogAt?: string;
  toolCount?: number;
  profile?: Record<string, unknown>;
}

const statePath = resolve(config.dataDir, "openai-plugin-bridge.json");


function valid(state: OpenAiBridgeState | null): state is OpenAiBridgeState {
  return !!state && [state.gatewayUrl, state.instanceId, state.bridgeToken]
    .every(value => typeof value === "string" && value.trim().length > 0);
}

async function load(path: string): Promise<OpenAiBridgeState | null> {
  try {
    const parsed = JSON.parse(await readFile(path, "utf8"));
    return valid(parsed) ? parsed : null;
  } catch (error) {
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
}

export async function readOpenAiBridgeState(path = statePath): Promise<OpenAiBridgeState | null> {
  const primary = await load(path);
  if (primary) return primary;
  const backup = await load(path + ".bak");
  if (backup) console.warn("SOL bridge using last valid backup");
  return backup;
}

// The single bridge writer repairs the primary on catalog publication.
// Status readers never race it by rewriting credentials.
async function persist(path: string, state: OpenAiBridgeState): Promise<void> {
  const tempPath = path + "." + randomUUID() + ".tmp";
  try {
    const file = await open(tempPath, "wx", 0o600);
    try {
      await file.writeFile(JSON.stringify(state, null, 2), "utf8");
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(tempPath, path);
  } finally {
    await unlink(tempPath).catch(() => undefined);
  }
}

export async function writeOpenAiBridgeState(state: OpenAiBridgeState, path = statePath): Promise<void> {
  if (!valid(state)) throw new Error("Invalid SOL bridge state");
  await mkdir(dirname(path), { recursive: true });
  await persist(path, state);
  // Keep a separate durable copy of the identity. Avoid rewriting it on
  // each heartbeat and never back up short-lived pairing codes.
  const backup = await load(path + ".bak");
  const { gatewayUrl, instanceId, bridgeToken } = state;
  if (backup?.instanceId !== instanceId || backup.gatewayUrl !== gatewayUrl || backup.bridgeToken !== bridgeToken || backup.pairCode) {
    await persist(path + ".bak", { gatewayUrl, instanceId, bridgeToken });
  }
}

export async function publicOpenAiBridgeState(): Promise<Record<string, unknown>> {
  const state = await readOpenAiBridgeState();
  if (!state) return { configured: false };
  return {
    configured: true,
    gatewayUrl: state.gatewayUrl,
    instanceId: state.instanceId,
    pairCode: state.pairCode,
    pairExpiresAt: state.pairExpiresAt,
    lastCatalogAt: state.lastCatalogAt,
    toolCount: state.toolCount ?? 0,
    profile: state.profile ?? null,
  };
}
