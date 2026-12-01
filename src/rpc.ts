import { Connection } from "@solana/web3.js";
import type { RpcReadiness, SniperConfig } from "./types.js";
import { log } from "./logger.js";

export function createConnection(config: SniperConfig): Connection {
  return new Connection(config.rpcUrl, "confirmed");
}

async function rpcGetHealth(rpcUrl: string): Promise<string> {
  const res = await fetch(rpcUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getHealth" }),
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }
  const body = (await res.json()) as { result?: string; error?: { message?: string } };
  if (body.error) {
    throw new Error(body.error.message ?? "getHealth error");
  }
  return typeof body.result === "string" ? body.result : JSON.stringify(body.result);
}

/**
 * Probe RPC readiness: slot + getHealth (when supported).
 * Never sends transactions.
 */
export async function checkReadiness(
  connection: Connection,
  rpcUrl: string,
): Promise<RpcReadiness> {
  try {
    const slot = await connection.getSlot("confirmed");

    let health = "unknown";
    try {
      health = await rpcGetHealth(rpcUrl);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Some providers omit getHealth; slot success is still readiness enough
      health = `unavailable (${msg})`;
    }

    const ok = Number.isFinite(slot) && slot > 0;
    return { ok, slot, health };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    log.error("RPC readiness check failed", { detail });
    return { ok: false, slot: null, health: "unreachable", detail };
  }
}

export function formatReadiness(r: RpcReadiness, config: SniperConfig): string {
  const mode = config.dryRun ? "dry-run" : "LIVE";
  if (!r.ok) {
    return `NOT READY | mode=${mode} | health=${r.health}${r.detail ? ` | ${r.detail}` : ""}`;
  }
  return `READY | mode=${mode} | slot=${r.slot} | health=${r.health} | rpc=${config.rpcUrl} | maxSol=${config.maxSolPerTrade} | slippageBps=${config.slippageBps}`;
}
