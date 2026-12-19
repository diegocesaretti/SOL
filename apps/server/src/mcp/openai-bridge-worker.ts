import { createServer } from "node:net";
import { createHash } from "node:crypto";
import { mkdir, open, readFile, stat, unlink } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/client";
import { StdioClientTransport } from "@modelcontextprotocol/client/stdio";
import { config } from "../config.js";
import { listPluginMcpTools } from "../modules/plugins/mcp-registry.js";
import { authenticateMcpAccess } from "../modules/mcp/access.js";
import { readOpenAiBridgeState, writeOpenAiBridgeState, type OpenAiBridgeState } from "./openai-bridge-state.js";


const bridgeLockPath = resolve(config.dataDir, "openai-plugin-bridge.lock");
let bridgeLockOwned = false;

async function releaseBridgeLock(): Promise<void> {
  if (!bridgeLockOwned) return;
  bridgeLockOwned = false;
  await unlink(bridgeLockPath).catch(() => undefined);
}

async function acquireBridgeLock(): Promise<void> {
  // A PID may stay visible after Windows terminates a job or be reused
  // immediately. A named pipe is owned by the live process and closed by
  // the kernel on exit, even after a power loss. No messages are accepted.
  if (process.platform === "win32") {
    const key = createHash("sha256").update(bridgeLockPath.toLowerCase()).digest("hex");
    const lock = createServer(socket => socket.destroy());
    await new Promise<void>((resolve, reject) => {
      lock.once("error", (error: NodeJS.ErrnoException) => {
        reject(error.code === "EADDRINUSE" ? new Error("SOL OpenAI bridge already running") : error);
      });
      lock.listen({ path: "\\\\.\\pipe\\sol-bridge-" + key, exclusive: true }, resolve);
    });
    return; // Held until process exit. Never unlink another process's lock.
  }
  await mkdir(config.dataDir, { recursive: true });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const handle = await open(bridgeLockPath, "wx");
      try {
        await handle.writeFile(JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString() }), "utf8");
      } finally {
        await handle.close();
      }
      bridgeLockOwned = true;
      return;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST" || attempt > 0) throw error;
      let stale = true;
      try {
        const lock = JSON.parse(await readFile(bridgeLockPath, "utf8")) as { pid?: unknown };
        const pid = typeof lock.pid === "number" ? lock.pid : Number(lock.pid);
        if (Number.isInteger(pid) && pid > 0) {
          try {
            process.kill(pid, 0);
            stale = false;
          } catch (probe) {
            if ((probe as NodeJS.ErrnoException).code === "EPERM") stale = false;
          }
        }
      } catch {
        const info = await stat(bridgeLockPath).catch(() => undefined);
        if (info && Date.now() - info.mtimeMs < 30_000) {
          throw new Error("SOL OpenAI bridge is already starting");
        }
      }
      if (!stale) throw new Error("SOL OpenAI bridge already running");
      await unlink(bridgeLockPath).catch(() => undefined);
    }
  }
  throw new Error("SOL OpenAI bridge lock acquisition failed");
}

const CORE_READ = new Set([
  "sol_status",
  "nexo_status",
  "get_timeline",
  "search_life",
  "search_whatsapp",
  "get_attention_queue",
  "list_people",
  "list_projects",
  "memory_search",
]);
const CORE_SUBMIT = new Set([
  "save_observation",
  "remember_fact",
  "correct_memory",
  "forget_memory",
  "save_schedule",
]);
const NEXO_READ = new Set([
  "whatsapp_status",
  "get_whatsapp_nexo_settings",
  "list_nexo_identities",
  "get_codex_whatsapp_worker_status",
  "summarize_whatsapp",
  "list_whatsapp_accounts",
  "list_whatsapp_chats",
  "get_recent_whatsapp",
  "get_codex_whatsapp_replies",
  "get_codex_whatsapp_conversation",
]);
const NEXO_SUBMIT = new Set([
  "configure_nexo_identity",
  "configure_codex_whatsapp_worker",
  "configure_whatsapp_llm",
  "configure_codex_whatsapp_conversation",
  "acknowledge_codex_whatsapp_replies",
]);

async function loadMcpToken(): Promise<string> {
  const direct = process.env.SOL_MCP_TOKEN?.trim() || process.env.NEXO_MCP_TOKEN?.trim();
  if (direct) return direct;
  const file = process.env.SOL_MCP_TOKEN_FILE?.trim() || process.env.NEXO_MCP_TOKEN_FILE?.trim();
  if (file) return (await readFile(file, "utf8")).trim();
  throw new Error("SOL OpenAI bridge requires SOL_MCP_TOKEN or SOL_MCP_TOKEN_FILE");
}

function gatewayUrl(): string {
  const value = process.env.SOL_OPENAI_GATEWAY_URL?.trim().replace(/\/$/, "");
  if (!value) throw new Error("SOL_OPENAI_GATEWAY_URL is required");
  const url = new URL(value);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost"].includes(url.hostname))) {
    throw new Error("SOL_OPENAI_GATEWAY_URL must use HTTPS outside local development");
  }
  return url.toString().replace(/\/$/, "");
}

function bridgeScopes(): Array<"read" | "submit" | "actions"> {
  const raw = process.env.SOL_OPENAI_BRIDGE_SCOPES?.trim() || "read,submit,actions";
  const allowed = new Set(["read", "submit", "actions"]);
  const values = raw.split(/[\s,]+/).filter((value) => allowed.has(value));
  return [...new Set(["read", ...values])] as Array<"read" | "submit" | "actions">;
}

function inheritedEnv(token: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [name, value] of Object.entries(process.env)) {
    if (typeof value === "string") env[name] = value;
  }
  env.SOL_MCP_TOKEN = token;
  return env;
}

function stdioCommand(): { command: string; args: string[] } {
  const custom = process.env.SOL_MCP_BRIDGE_STDIO_COMMAND?.trim();
  const argsRaw = process.env.SOL_MCP_BRIDGE_STDIO_ARGS?.trim();
  if (custom) {
    let args: string[] = [];
    if (argsRaw) {
      const parsed = JSON.parse(argsRaw);
      if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) throw new Error("SOL_MCP_BRIDGE_STDIO_ARGS must be a JSON string array");
      args = parsed;
    }
    return { command: custom, args };
  }
  return {
    command: process.execPath,
    args: [fileURLToPath(new URL("./nexo-stdio.js", import.meta.url))],
  };
}

function nexoStdioCommand(): { command: string; args: string[] } {
  const custom = process.env.SOL_NEXO_MCP_STDIO_COMMAND?.trim();
  const argsRaw = process.env.SOL_NEXO_MCP_STDIO_ARGS?.trim();
  if (custom) {
    let args: string[] = [];
    if (argsRaw) {
      const parsed = JSON.parse(argsRaw);
      if (!Array.isArray(parsed) || !parsed.every((item) => typeof item === "string")) throw new Error("SOL_NEXO_MCP_STDIO_ARGS must be a JSON string array");
      args = parsed;
    }
    return { command: custom, args };
  }
  return {
    command: process.execPath,
    args: [resolve(config.dataDir, "plugins", "nexo-whatsapp", "dist", "mcp.js")],
  };
}

function title(name: string): string {
  return name.split("_").filter(Boolean).map((part) => part.charAt(0).toUpperCase() + part.slice(1)).join(" ");
}

function requiredScope(tool: any): "read" | "submit" | "actions" {
  if (CORE_READ.has(tool.name) || NEXO_READ.has(tool.name)) return "read";
  if (CORE_SUBMIT.has(tool.name) || NEXO_SUBMIT.has(tool.name)) return "submit";
  if (tool.annotations?.readOnlyHint === true) return "read";
  return "actions";
}

function parseTextResult(result: any): unknown {
  const part = Array.isArray(result?.content) ? result.content.find((item: any) => item?.type === "text" && typeof item.text === "string") : undefined;
  if (!part) return undefined;
  try { return JSON.parse(part.text); } catch { return part.text; }
}

async function main(): Promise<void> {
  await acquireBridgeLock();
  const token = await loadMcpToken();
  async function assertMcpAccessActive() {
    const access = await authenticateMcpAccess(token);
    if (!access) {
      throw new Error("SOL MCP access was revoked, expired or disabled; stopping the OpenAI bridge");
    }
    return access;
  }
  await assertMcpAccessActive();
  const gateway = gatewayUrl();
  const command = stdioCommand();
  const nexoCommand = nexoStdioCommand();
  let client: Client | undefined;
  const nexoClient = new Client({ name: "sol-openai-plugin-bridge-nexo", version: "1.0.0" });
  const nexoTransport = new StdioClientTransport({
    command: nexoCommand.command,
    args: nexoCommand.args,
    env: inheritedEnv(token),
  });
  await nexoClient.connect(nexoTransport);
  let stopping = false;
  nexoClient.onclose = () => { if (!stopping) process.exit(1); };

  let providers = new Map<string, "core" | "nexo">();
  let tools: Array<Record<string, unknown>> = [];
  let profile: Record<string, unknown> | undefined;

  async function refreshLocalCatalog(): Promise<void> {
    const nextClient = new Client({ name: "sol-openai-plugin-bridge", version: "1.0.0" });
    const nextTransport = new StdioClientTransport({
      command: command.command,
      args: command.args,
      env: inheritedEnv(token),
    });

    try {
      await nextClient.connect(nextTransport);
      const [listed, nexoListed]: any[] = await Promise.all([
        nextClient.listTools(),
        nexoClient.listTools(),
      ]);
      const nextProviders = new Map<string, "core" | "nexo">();
      const rawTools: any[] = [];
      for (const tool of listed.tools ?? []) {
        rawTools.push(tool);
        nextProviders.set(tool.name, "core");
      }
      for (const tool of nexoListed.tools ?? []) {
        if (nextProviders.has(tool.name)) continue;
        rawTools.push(tool);
        nextProviders.set(tool.name, "nexo");
      }
      const nextTools = rawTools.map((tool: any) => ({
        name: tool.name,
        title: tool.title || title(tool.name),
        description: tool.description || `SOL tool ${tool.name}`,
        inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
        annotations: tool.annotations ?? undefined,
        requiredScope: requiredScope(tool),
      }));

      const statusResult: any = await nextClient.callTool({ name: "sol_status", arguments: {} }).catch(() => undefined);
      const status = parseTextResult(statusResult) as any;
      const nextProfile = status && typeof status === "object" ? {
        displayName: status.member?.displayName,
        memberRole: status.member?.role,
        solVersion: process.env.SOL_VERSION,
      } : undefined;

      const previous = client;
      client = nextClient;
      nextClient.onclose = () => { if (!stopping && client === nextClient) process.exit(1); };
      providers = nextProviders;
      tools = nextTools;
      profile = nextProfile;
      if (previous) await previous.close().catch(() => undefined);

      console.log(`SOL OpenAI bridge catalog: ${listed.tools?.length ?? 0} core + ${nexoListed.tools?.length ?? 0} Nexo = ${tools.length} unique tools`);
    } catch (error) {
      await nextClient.close().catch(() => undefined);
      throw error;
    }
  }

  await refreshLocalCatalog();

  let state = await readOpenAiBridgeState();
  if (!state || state.gatewayUrl !== gateway) {
    state = {
      gatewayUrl: gateway,
      instanceId: "",
      bridgeToken: "",
    };
  }

  async function request(path: string, init: RequestInit = {}, retry = true): Promise<Response> {
    const headers = new Headers(init.headers);
    if (state?.bridgeToken) headers.set("authorization", `Bearer ${state.bridgeToken}`);
    if (init.body && !headers.has("content-type")) headers.set("content-type", "application/json");
    const response = await fetch(`${gateway}${path}`, {
      ...init,
      headers,
      signal: init.signal ?? AbortSignal.timeout(70_000),
    });
    if (response.status === 401 && retry) {
      await enroll(true);
      return await request(path, init, false);
    }
    return response;
  }

  async function enroll(force = false): Promise<void> {
    if (!force && state?.bridgeToken && state.instanceId) return;
    const response = await fetch(`${gateway}/bridge/enroll`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(15_000),
    });
    if (!response.ok) throw new Error(`Bridge enrollment failed: HTTP ${response.status}`);
    const body = await response.json() as { instanceId?: string; bridgeToken?: string };
    if (!body.instanceId || !body.bridgeToken) throw new Error("Bridge enrollment returned incomplete credentials");
    state = {
      ...(state ?? { gatewayUrl: gateway, instanceId: "", bridgeToken: "" }),
      gatewayUrl: gateway,
      instanceId: body.instanceId,
      bridgeToken: body.bridgeToken,
    };
    await writeOpenAiBridgeState(state);
  }

  let snapshot = "";
  async function publishCatalog(refreshLocal = true): Promise<void> {
    const access = await assertMcpAccessActive();
    if (refreshLocal) {
      const plugins = await listPluginMcpTools(access.principal, access.scopes);
      const current = JSON.stringify([access.scopes, plugins]);
      if (snapshot !== current || plugins.some(tool => !providers.has(tool.name))) {
        await refreshLocalCatalog();
        snapshot = current;
      }
    }
    await enroll();
    const response = await request("/bridge/catalog", {
      method: "POST",
      body: JSON.stringify({ tools, profile }),
    });
    if (!response.ok) throw new Error(`Catalog publish failed: HTTP ${response.status}`);
    state = {
      ...state!,
      lastCatalogAt: new Date().toISOString(),
      toolCount: tools.length,
      profile,
    };
    await writeOpenAiBridgeState(state);
  }

  async function refreshPairCode(): Promise<void> {
    const response = await request("/bridge/pair-code", {
      method: "POST",
      body: JSON.stringify({ scopes: bridgeScopes() }),
    });
    if (!response.ok) throw new Error(`Pair code request failed: HTTP ${response.status}`);
    const body = await response.json() as { code?: string; expiresAt?: string };
    if (!body.code || !body.expiresAt) throw new Error("Pair code response incomplete");
    state = {
      ...state!,
      pairCode: body.code,
      pairExpiresAt: body.expiresAt,
    };
    await writeOpenAiBridgeState(state);
    console.log("SOL bridge pairing code refreshed");
  }

  await enroll();
  await publishCatalog(false);

  // Plugins register their MCP tools shortly after Core becomes healthy.
  // Republish once after a brief settle window before requesting a pairing
  // code, because a cold Render request can take much longer than local
  // plugin registration and must not delay the complete tool catalog.
  await new Promise((resolve) => setTimeout(resolve, 5_000));
  await publishCatalog();
  await refreshPairCode().catch(() => console.error("Pairing code refresh unavailable"));

  let lastCatalog = Date.now();
  let lastPair = Date.now();

  const stop = new AbortController();
  const shutdown = async (signal: string) => {
    console.log(`Received ${signal}; stopping SOL OpenAI bridge`);
    stopping = true;
    stop.abort();
    await Promise.all([
      client?.close().catch(() => undefined),
      nexoClient.close().catch(() => undefined),
    ]);
    await releaseBridgeLock();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));

  while (!stop.signal.aborted) {
    const now = Date.now();
    if (now - lastCatalog >= 30_000) {
      await publishCatalog().catch((error) => console.error("Failed to refresh SOL tool catalog", error));
      lastCatalog = now;
    }
    if (now - lastPair >= 4 * 60_000) {
      await refreshPairCode().catch((error) => console.error("Failed to refresh pairing code", error));
      lastPair = now;
    }

    const response = await request("/bridge/jobs?wait=25000", {
      method: "GET",
      signal: AbortSignal.timeout(35_000),
    }).catch((error) => {
      console.error("Bridge poll failed", error);
      return undefined;
    });
    if (!response) {
      await new Promise((resolve) => setTimeout(resolve, 1500));
      continue;
    }
    if (response.status === 204) continue;
    if (!response.ok) {
      console.error(`Bridge poll returned HTTP ${response.status}`);
      await new Promise((resolve) => setTimeout(resolve, 1500));
      continue;
    }

    const job = await response.json() as { id?: string; tool?: string; arguments?: Record<string, unknown> };
    if (!job.id || !job.tool) continue;
    try {
      await assertMcpAccessActive();
    } catch (cause) {
      console.error(cause instanceof Error ? cause.message : String(cause));
      stopping = true;
      await Promise.all([
        client?.close().catch(() => undefined),
        nexoClient.close().catch(() => undefined),
      ]);
      await releaseBridgeLock();
      process.exit(2);
    }
    let result: unknown;
    let ok = true;
    let error: string | undefined;
    try {
      const provider = providers.get(job.tool);
      if (!provider) throw new Error(`Unknown SOL bridge tool: ${job.tool}`);
      const activeClient = provider === "nexo" ? nexoClient : client;
      if (!activeClient) throw new Error("SOL Core MCP client is not connected");
      result = await activeClient.callTool({ name: job.tool, arguments: job.arguments ?? {} });
    } catch (cause) {
      ok = false;
      error = cause instanceof Error ? cause.message : String(cause);
    }
    const submit = await request(`/bridge/jobs/${encodeURIComponent(job.id)}/result`, {
      method: "POST",
      body: JSON.stringify(ok ? { ok: true, result } : { ok: false, error }),
    }).catch(() => undefined);
    if (!submit?.ok) console.error(`Failed to submit result for ${job.id}`);
  }
}

process.on("disconnect", () => process.exit(0));
void main().catch(async (error) => {
  console.error(error instanceof Error ? error.message : String(error));
  await releaseBridgeLock();
  process.exit(error instanceof Error && /already running|revoked, expired or disabled/.test(error.message) ? 2 : 1);
});
