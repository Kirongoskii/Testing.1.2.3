import {
  Connection,
  PublicKey,
  type Context,
  type Logs,
  type ParsedTransactionWithMeta,
} from "@solana/web3.js";
import type { CopySignal } from "../execution/types.js";
import type { CopySourceConfig, CopyTradeConfig } from "../types.js";
import { log } from "../logger.js";
import {
  copyVenueForProgram,
  defaultSwapProgramIdStrings,
  JUPITER_V6_PROGRAM_ID,
} from "./programs.js";
import {
  PUMP_FUN_PROGRAM_ID,
  RAYDIUM_AMM_V4_PROGRAM_ID,
  RAYDIUM_CPMM_PROGRAM_ID,
} from "../launch/programs.js";

export type CopyHandler = (signal: CopySignal) => void | Promise<void>;

export interface CopyWatcher {
  /** Start emitting signals. Resolves when mock finishes or on stop (logs). */
  start(onSignal: CopyHandler): Promise<void>;
  stop(): Promise<void>;
}

const WSOL_MINT = "So11111111111111111111111111111111111111112";
const LAMPORTS_PER_SOL = 1_000_000_000;

/** Fixture wallets — valid-looking base58; used when config.wallets is empty in mock. */
export const MOCK_SOURCE_WALLETS = [
  "CopyWallet111111111111111111111111111111111",
  "CopyWallet222222222222222222222222222222222",
] as const;

/**
 * Create a copy-trade watcher from config.
 * - `mock`: fixture stream for dry-run / CI (no websocket required)
 * - `logs`: subscribe to watched-wallet logs via RPC websocket
 *
 * Public RPC limitations (logs mode):
 * - Websocket subscriptions are rate-limited / dropped on public endpoints
 * - `onLogs(wallet)` needs a reliable WS; prefer a private RPC for live watching
 * - Parsed tx fetch after each log adds HTTP load and can lag under rate limits
 * - Buy detection is heuristic (balance deltas + known program ids); no IDL decode
 */
export function createCopyWatcher(
  connection: Connection,
  copy: CopyTradeConfig,
): CopyWatcher {
  if (copy.source.kind === "mock") {
    return createMockWatcher(copy.source, copy);
  }
  return createLogsWatcher(connection, copy);
}

function createMockWatcher(
  source: CopySourceConfig,
  copy: CopyTradeConfig,
): CopyWatcher {
  let timer: ReturnType<typeof setInterval> | null = null;
  let stopped = false;
  let resolveDone: (() => void) | null = null;

  return {
    async start(onSignal: CopyHandler): Promise<void> {
      stopped = false;
      const fixtures = buildFixtures(copy);
      let index = 0;
      const max = source.mockCount > 0 ? source.mockCount : fixtures.length;

      log.info("copy watcher: mock/fixture mode", {
        intervalMs: source.mockIntervalMs,
        count: max,
        wallets: copy.wallets.length > 0 ? copy.wallets : [...MOCK_SOURCE_WALLETS],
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
          const signal: CopySignal = {
            ...fixture,
            signature: `mock-copy-${Date.now()}-${index}`,
            slot: 200_000 + index,
          };
          index += 1;
          void Promise.resolve(onSignal(signal)).catch((err) => {
            log.error("copy handler failed", {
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

function buildFixtures(copy: CopyTradeConfig): CopySignal[] {
  const walletA = copy.wallets[0] ?? MOCK_SOURCE_WALLETS[0];
  const walletB = copy.wallets[1] ?? copy.wallets[0] ?? MOCK_SOURCE_WALLETS[1];
  const pump = PUMP_FUN_PROGRAM_ID.toBase58();
  const ray = RAYDIUM_AMM_V4_PROGRAM_ID.toBase58();

  return [
    {
      sourceWallet: walletA,
      mint: "So11111111111111111111111111111111111111112",
      sourceAmountSol: 0.2,
      venue: "pumpfun",
      programId: pump,
      signature: "fixture-copy-pump-0",
      raw: { fixture: true, note: "passes filters; size capped by maxSol" },
    },
    {
      sourceWallet: walletB,
      mint: "EPjFWdd5AufqSSqeM2qN1xzybapC8G4wEGGkZwyTDt1v",
      sourceAmountSol: 0.5,
      venue: "raydium",
      programId: ray,
      signature: "fixture-copy-ray-0",
      raw: { fixture: true },
    },
    {
      sourceWallet: walletA,
      mint: "BlacklistedMint11111111111111111111111111111",
      sourceAmountSol: 0.1,
      venue: "pumpfun",
      programId: pump,
      signature: "fixture-copy-blocked-0",
      raw: { fixture: true, note: "token blacklist demo" },
    },
  ];
}

/**
 * Watch configured wallets via `connection.onLogs(pubkey)`.
 * On each log batch, fetch the parsed transaction and heuristic-detect a buy.
 */
function createLogsWatcher(
  connection: Connection,
  copy: CopyTradeConfig,
): CopyWatcher {
  const subs: number[] = [];
  let stopped = false;
  let resolveDone: (() => void) | null = null;
  const seen = new Set<string>();

  return {
    async start(onSignal: CopyHandler): Promise<void> {
      stopped = false;
      const wallets = copy.wallets.map((w) => w.trim()).filter(Boolean);
      if (wallets.length === 0) {
        throw new Error(
          "copyTrade.wallets is empty — set at least one wallet for --source logs",
        );
      }

      const programAllow =
        copy.programAllowlist.length > 0
          ? copy.programAllowlist
          : defaultSwapProgramIdStrings();

      log.info("copy watcher: RPC wallet logs subscription", {
        rpc: connection.rpcEndpoint,
        wallets,
        programs: programAllow,
        commitment: copy.confirmCommitment,
      });
      log.warn(
        "public RPC websockets are unreliable for wallet onLogs; prefer a private RPC or --source mock",
      );

      for (const wallet of wallets) {
        let pubkey: PublicKey;
        try {
          pubkey = new PublicKey(wallet);
        } catch {
          throw new Error(`invalid copyTrade wallet pubkey: ${wallet}`);
        }

        const subId = connection.onLogs(
          pubkey,
          (logs: Logs, ctx: Context) => {
            if (stopped) return;
            void handleWalletLogs(wallet, logs, ctx, onSignal).catch((err) => {
              log.debug("copy log handler error", {
                detail: err instanceof Error ? err.message : String(err),
              });
            });
          },
          copy.confirmCommitment,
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

  async function handleWalletLogs(
    wallet: string,
    logs: Logs,
    ctx: Context,
    onSignal: CopyHandler,
  ): Promise<void> {
    if (logs.err) return;
    const sig = logs.signature;
    if (seen.has(sig)) return;
    seen.add(sig);
    if (seen.size > 5_000) {
      const first = seen.values().next().value;
      if (first !== undefined) seen.delete(first);
    }

    // getParsedTransaction only accepts Finality (confirmed|finalized)
    const txCommitment =
      copy.confirmCommitment === "processed" ? "confirmed" : copy.confirmCommitment;
    const tx = await connection.getParsedTransaction(sig, {
      maxSupportedTransactionVersion: 0,
      commitment: txCommitment,
    });
    if (!tx || tx.meta?.err) return;

    const detected = detectBuyFromTx(wallet, sig, ctx.slot, tx, copy);
    if (!detected) return;

    log.info("copy signal", {
      wallet,
      mint: detected.mint,
      sourceAmountSol: detected.sourceAmountSol,
      venue: detected.venue,
      signature: sig,
      slot: ctx.slot,
    });

    await onSignal(detected);
  }
}

/**
 * Heuristic buy detection from a parsed transaction:
 * - Mentions a known (or allowlisted) swap program
 * - Source wallet SOL balance decreased
 * - Source wallet gained a non-WSOL token balance
 */
export function detectBuyFromTx(
  sourceWallet: string,
  signature: string,
  slot: number | undefined,
  tx: ParsedTransactionWithMeta,
  copy: CopyTradeConfig,
): CopySignal | null {
  const programIds = collectProgramIds(tx);
  const programBlacklist = new Set(
    copy.programBlacklist.map((p) => p.trim()).filter(Boolean),
  );
  const programAllow =
    copy.programAllowlist.length > 0
      ? copy.programAllowlist
      : defaultSwapProgramIdStrings();

  const matchedProgram = programIds.find(
    (id) => programAllow.includes(id) && !programBlacklist.has(id),
  );
  if (!matchedProgram) return null;
  const programId = matchedProgram;

  const solSpent = estimateSolSpent(tx, sourceWallet);
  if (solSpent === null || solSpent <= 0) return null;

  const mint = findAcquiredMint(tx, sourceWallet);
  if (!mint) return null;

  return {
    sourceWallet,
    mint,
    sourceAmountSol: solSpent,
    venue: copyVenueForProgram(programId),
    programId,
    signature,
    slot,
    raw: {
      programs: programIds.slice(0, 12),
      logPreview: (tx.meta?.logMessages ?? []).slice(0, 6),
    },
  };
}

function collectProgramIds(tx: ParsedTransactionWithMeta): string[] {
  const ids = new Set<string>();
  for (const ix of tx.transaction.message.instructions) {
    if ("programId" in ix) {
      ids.add(
        typeof ix.programId === "string"
          ? ix.programId
          : ix.programId.toBase58(),
      );
    }
  }
  for (const group of tx.meta?.innerInstructions ?? []) {
    for (const ix of group.instructions) {
      if ("programId" in ix) {
        ids.add(
          typeof ix.programId === "string"
            ? ix.programId
            : ix.programId.toBase58(),
        );
      }
    }
  }
  // Ensure well-known ids show up even when only in account keys
  const keys = tx.transaction.message.accountKeys.map((k) =>
    typeof k === "string" ? k : k.pubkey.toBase58(),
  );
  for (const known of [
    PUMP_FUN_PROGRAM_ID.toBase58(),
    RAYDIUM_AMM_V4_PROGRAM_ID.toBase58(),
    RAYDIUM_CPMM_PROGRAM_ID.toBase58(),
    JUPITER_V6_PROGRAM_ID.toBase58(),
  ]) {
    if (keys.includes(known)) ids.add(known);
  }
  return [...ids];
}

function estimateSolSpent(
  tx: ParsedTransactionWithMeta,
  sourceWallet: string,
): number | null {
  const keys = tx.transaction.message.accountKeys.map((k) =>
    typeof k === "string" ? k : k.pubkey.toBase58(),
  );
  const idx = keys.indexOf(sourceWallet);
  if (idx < 0) return null;
  const pre = tx.meta?.preBalances?.[idx];
  const post = tx.meta?.postBalances?.[idx];
  if (pre === undefined || post === undefined) return null;
  const deltaLamports = pre - post;
  if (deltaLamports <= 0) return null;
  // Rough: treat full SOL delta as spend (includes fees/rent — acceptable for sizing).
  return deltaLamports / LAMPORTS_PER_SOL;
}

interface TokenBal {
  mint: string;
  owner: string;
  uiAmount: number | null;
}

function tokenBalances(
  entries: NonNullable<ParsedTransactionWithMeta["meta"]>["preTokenBalances"],
): TokenBal[] {
  if (!entries) return [];
  return entries.map((e) => ({
    mint: e.mint,
    owner: e.owner ?? "",
    uiAmount: e.uiTokenAmount.uiAmount,
  }));
}

function findAcquiredMint(
  tx: ParsedTransactionWithMeta,
  sourceWallet: string,
): string | null {
  const pre = tokenBalances(tx.meta?.preTokenBalances);
  const post = tokenBalances(tx.meta?.postTokenBalances);

  const preByMint = new Map<string, number>();
  for (const b of pre) {
    if (b.owner !== sourceWallet) continue;
    preByMint.set(b.mint, (preByMint.get(b.mint) ?? 0) + (b.uiAmount ?? 0));
  }

  let bestMint: string | null = null;
  let bestDelta = 0;
  for (const b of post) {
    if (b.owner !== sourceWallet) continue;
    if (b.mint === WSOL_MINT) continue;
    const before = preByMint.get(b.mint) ?? 0;
    const after = b.uiAmount ?? 0;
    const delta = after - before;
    if (delta > bestDelta) {
      bestDelta = delta;
      bestMint = b.mint;
    }
  }

  // New ATA with no pre balance still shows in post
  if (!bestMint) {
    for (const b of post) {
      if (b.owner !== sourceWallet) continue;
      if (b.mint === WSOL_MINT) continue;
      if ((b.uiAmount ?? 0) > 0 && !preByMint.has(b.mint)) {
        return b.mint;
      }
    }
  }

  return bestMint;
}
