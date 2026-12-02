import {
  Connection,
  type Logs,
  type Context,
  PublicKey,
} from "@solana/web3.js";
import type { LaunchCandidate } from "../execution/types.js";
import type { LaunchSourceConfig, LaunchVenueConfig } from "../types.js";
import { log } from "../logger.js";
import {
  programIdsForVenues,
  venueForProgram,
  RAYDIUM_AMM_V4_PROGRAM_ID,
  type LaunchVenue,
} from "./programs.js";
import { fetchRaydiumAmmV4LiquiditySol } from "../execution/raydium.js";

export type LaunchHandler = (candidate: LaunchCandidate) => void | Promise<void>;

export interface LaunchDetector {
  /** Start emitting candidates. Resolves when the source finishes (mock) or on stop (logs). */
  start(onLaunch: LaunchHandler): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Create a launch detector from config.
 * - `mock`: fixture stream for dry-run / CI (no websocket required)
 * - `logs`: subscribe to Pump.fun / Raydium program logs via RPC websocket
 */
export function createLaunchDetector(
  connection: Connection,
  source: LaunchSourceConfig,
): LaunchDetector {
  if (source.kind === "mock") {
    return createMockDetector(source);
  }
  return createLogsDetector(connection, source);
}

/** Synthetic launches for dry-run demos and CI. */
function createMockDetector(source: LaunchSourceConfig): LaunchDetector {
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let resolveDone: (() => void) | null = null;

  return {
    async start(onLaunch: LaunchHandler): Promise<void> {
      stopped = false;
      const fixtures = buildFixtures(source.venues);
      let index = 0;
      const max = source.mockCount > 0 ? source.mockCount : fixtures.length;

      log.info("launch detector: mock/fixture mode", {
        intervalMs: source.mockIntervalMs,
        count: max,
        venues: source.venues,
      });

      await new Promise<void>((resolve) => {
        resolveDone = resolve;
        timer = setInterval(() => {
          if (stopped) return;
          if (index >= max) {
            void stopInternal().then(resolve);
            return;
          }
          const fixture = fixtures[index % fixtures.length]!;
          const candidate: LaunchCandidate = {
            ...fixture,
            signature: `mock-${Date.now()}-${index}`,
            slot: 100_000 + index,
          };
          index += 1;
          void Promise.resolve(onLaunch(candidate)).catch((err) => {
            log.error("launch handler failed", {
              detail: err instanceof Error ? err.message : String(err),
            });
          });
        }, source.mockIntervalMs);
      });
    },
    async stop(): Promise<void> {
      await stopInternal();
    },
  };

  async function stopInternal(): Promise<void> {
    stopped = true;
    if (timer) {
      clearInterval(timer);
      timer = null;
    }
    if (resolveDone) {
      const r = resolveDone;
      resolveDone = null;
      r();
    }
  }
}

function buildFixtures(venues: LaunchVenueConfig[]): LaunchCandidate[] {
  const all: LaunchCandidate[] = [
    {
      mint: "So11111111111111111111111111111111111111112",
      name: "Fixture Pump",
      symbol: "FPUMP",
      venue: "pumpfun",
      signature: "fixture-pump-0",
      liquiditySol: 25,
      raw: { mintAuthority: null, freezeAuthority: null, fixture: true },
    },
    {
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      name: "Fixture Raydium Pool",
      symbol: "FRAY",
      venue: "raydium",
      signature: "fixture-ray-0",
      liquiditySol: 30,
      raw: {
        mintAuthority: null,
        freezeAuthority: null,
        fixture: true,
        // Placeholder pool id for meta wiring demos (live gate needs a real AMM account).
        poolId: "RaydiumPoolFixture1111111111111111111111111",
      },
    },
    {
      mint: "Es9vMFrzaCERmJfrF4H2FYD4KCoNkY11McCe8BenwNYB",
      name: "rug demo blocked",
      symbol: "RUGX",
      venue: "pumpfun",
      signature: "fixture-blocked-0",
      liquiditySol: 0.01,
      raw: {
        mintAuthority: "BadMint1111111111111111111111111111111111111",
        freezeAuthority: null,
        fixture: true,
      },
    },
  ];

  const wanted = new Set(venues);
  const filtered = all.filter(
    (c) => c.venue === "unknown" || wanted.has(c.venue as LaunchVenueConfig),
  );
  return filtered.length > 0 ? filtered : all;
}

/**
 * Subscribe to program logs on the configured RPC websocket.
 * Public endpoints often rate-limit or drop WS; use mock mode for CI.
 *
 * Detection heuristic (no IDL decode yet):
 * - Pump.fun: log lines containing "Instruction: Create"
 * - Raydium: log lines containing "initialize2" / "InitPool" / "create_pool"
 * Mint extraction is best-effort from the confirmed transaction account keys.
 *
 * TODO(idl): decode Pump.fun Create instruction data for reliable mint/name/symbol.
 */
function createLogsDetector(
  connection: Connection,
  source: LaunchSourceConfig,
): LaunchDetector {
  const subs: number[] = [];
  let stopped = false;
  let resolveDone: (() => void) | null = null;
  const seen = new Set<string>();

  return {
    async start(onLaunch: LaunchHandler): Promise<void> {
      stopped = false;
      const venues = source.venues as LaunchVenue[];
      const programIds = programIdsForVenues(venues);

      log.info("launch detector: RPC logs subscription", {
        rpc: connection.rpcEndpoint,
        programs: programIds.map((p) => p.toBase58()),
        venues: source.venues,
      });
      log.warn(
        "public RPC websockets are unreliable; if no launches appear, use --source mock",
      );

      for (const programId of programIds) {
        const subId = connection.onLogs(
          programId,
          (logs: Logs, ctx: Context) => {
            if (stopped) return;
            void handleLogs(programId, logs, ctx, onLaunch).catch((err) => {
              log.debug("log handler error", {
                detail: err instanceof Error ? err.message : String(err),
              });
            });
          },
          "confirmed",
        );
        subs.push(subId);
      }

      await new Promise<void>((resolve) => {
        resolveDone = resolve;
      });
    },
    async stop(): Promise<void> {
      stopped = true;
      for (const id of subs.splice(0)) {
        try {
          await connection.removeOnLogsListener(id);
        } catch {
          // ignore teardown races
        }
      }
      if (resolveDone) {
        const r = resolveDone;
        resolveDone = null;
        r();
      }
    },
  };

  async function handleLogs(
    programId: PublicKey,
    logs: Logs,
    ctx: Context,
    onLaunch: LaunchHandler,
  ): Promise<void> {
    if (logs.err) return;
    const venue = venueForProgram(programId.toBase58());
    if (!isCreateLike(logs.logs, venue)) return;

    const sig = logs.signature;
    if (seen.has(sig)) return;
    seen.add(sig);
    // Bound memory for long-running listeners
    if (seen.size > 5_000) {
      const first = seen.values().next().value;
      if (first !== undefined) seen.delete(first);
    }

    const extracted = await extractLaunchAccounts(connection, sig, programId);
    const candidate: LaunchCandidate = {
      mint: extracted.mint ?? `unknown-${sig.slice(0, 8)}`,
      venue: venue === "unknown" ? "unknown" : venue,
      signature: sig,
      slot: ctx.slot,
      liquiditySol: extracted.liquiditySol,
      raw: {
        programId: programId.toBase58(),
        logPreview: logs.logs.slice(0, 8),
        mintResolved: Boolean(extracted.mint),
        poolId: extracted.poolId,
        quoteVault: extracted.quoteVault,
      },
    };

    log.info("launch signal", {
      venue: candidate.venue,
      signature: sig,
      slot: ctx.slot,
      mint: candidate.mint,
    });

    await onLaunch(candidate);
  }
}

function isCreateLike(lines: string[], venue: string): boolean {
  const joined = lines.join("\n").toLowerCase();
  if (venue === "pumpfun") {
    return (
      joined.includes("instruction: create") ||
      joined.includes("instruction: createv2")
    );
  }
  if (venue === "raydium") {
    return (
      joined.includes("initialize2") ||
      joined.includes("initpool") ||
      joined.includes("create_pool") ||
      joined.includes("instruction: initialize")
    );
  }
  return joined.includes("instruction: create");
}

interface ExtractedLaunchAccounts {
  mint: string | null;
  /** Raydium AMM account id when detectable (for live reserve gates). */
  poolId?: string;
  quoteVault?: string;
  liquiditySol?: number;
}

/**
 * Best-effort mint (+ Raydium pool) extraction without IDL.
 * Prefetches Raydium SOL vault liquidity when the AMM account is identifiable.
 */
async function extractLaunchAccounts(
  connection: Connection,
  signature: string,
  programId: PublicKey,
): Promise<ExtractedLaunchAccounts> {
  try {
    const tx = await connection.getParsedTransaction(signature, {
      maxSupportedTransactionVersion: 0,
      commitment: "confirmed",
    });
    if (!tx) return { mint: null };

    const accountKeys = tx.transaction.message.accountKeys.map((k) =>
      typeof k === "string" ? k : k.pubkey.toBase58(),
    );

    let mint: string | null = null;

    // Prefer mints appearing in token-program initializeMint / initializeMint2
    for (const ix of tx.transaction.message.instructions) {
      if ("parsed" in ix && ix.parsed && typeof ix.parsed === "object") {
        const parsed = ix.parsed as { type?: string; info?: { mint?: string } };
        if (
          (parsed.type === "initializeMint" || parsed.type === "initializeMint2") &&
          parsed.info?.mint
        ) {
          mint = parsed.info.mint;
          break;
        }
      }
    }

    // Inner instructions (common for Pump.fun CPI)
    if (!mint) {
      for (const group of tx.meta?.innerInstructions ?? []) {
        for (const ix of group.instructions) {
          if ("parsed" in ix && ix.parsed && typeof ix.parsed === "object") {
            const parsed = ix.parsed as { type?: string; info?: { mint?: string } };
            if (
              (parsed.type === "initializeMint" ||
                parsed.type === "initializeMint2") &&
              parsed.info?.mint
            ) {
              mint = parsed.info.mint;
              break;
            }
          }
        }
        if (mint) break;
      }
    }

    // Last resort: first non-program, non-system account key after the program
    if (!mint) {
      const programStr = programId.toBase58();
      const skip = new Set([
        programStr,
        "11111111111111111111111111111111",
        "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
        "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
        "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
        "ComputeBudget111111111111111111111111111111",
        "SysvarRent111111111111111111111111111111111",
      ]);
      for (const key of accountKeys) {
        if (!skip.has(key) && key.length >= 32) {
          mint = key;
          break;
        }
      }
    }

    const out: ExtractedLaunchAccounts = { mint };

    // Raydium AMM v4: probe a few tx accounts for a valid pool state and prefetch SOL vault liquidity.
    if (programId.equals(RAYDIUM_AMM_V4_PROGRAM_ID)) {
      const candidates = accountKeys
        .filter((k) => k !== programId.toBase58())
        .slice(0, 6);
      for (const key of candidates) {
        try {
          const sample = await fetchRaydiumAmmV4LiquiditySol(
            connection,
            new PublicKey(key),
          );
          out.poolId = key;
          out.quoteVault = sample.solVault.toBase58();
          out.liquiditySol = sample.liquiditySol;
          break;
        } catch {
          // not an AMM v4 pool account — keep scanning
        }
      }
      if (!out.poolId && candidates[0]) {
        out.poolId = candidates[0];
      }
    }

    return out;
  } catch (err) {
    log.debug("launch account extract failed", {
      signature,
      detail: err instanceof Error ? err.message : String(err),
    });
    return { mint: null };
  }
}
