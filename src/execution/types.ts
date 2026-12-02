/**
 * Shared swap / buy execution types.
 * Launch sniping and copy-trading both produce SwapIntent and hand it to a
 * BuyExecutor — keep venue encode/sign/send details behind this boundary.
 */

/** Where a buy signal originated. */
export type SignalSource = "launch" | "copy";

/** A candidate token / pool the bot might buy. */
export interface LaunchCandidate {
  /** Token mint address (base58), when known. */
  mint: string;
  /** Human-readable name/symbol if available. */
  name?: string;
  symbol?: string;
  /** Detected venue: pumpfun | raydium | unknown. */
  venue: "pumpfun" | "raydium" | "unknown";
  /** Signature or synthetic id of the detection event. */
  signature: string;
  /** Slot at detection time, if known. */
  slot?: number;
  /** Rough initial liquidity in SOL when observable; undefined if unknown. */
  liquiditySol?: number;
  /** Raw hints from logs / fixtures for debugging. */
  raw?: Record<string, unknown>;
}

/**
 * A detected buy from a watched wallet that may be mirrored.
 * Produced by the copy-trade watcher (mock fixtures or RPC logs).
 */
export interface CopySignal {
  sourceWallet: string;
  /** Token mint purchased by the source wallet. */
  mint: string;
  /** Estimated SOL the source spent (for size-fraction capping). */
  sourceAmountSol: number;
  venue: LaunchCandidate["venue"];
  /** Primary swap program id when known. */
  programId: string;
  signature: string;
  slot?: number;
  raw?: Record<string, unknown>;
}

/** Normalized buy request shared across modes. */
export interface SwapIntent {
  source: SignalSource;
  mint: string;
  /** SOL to spend (already capped by maxSolPerTrade). */
  amountSol: number;
  slippageBps: number;
  venue: LaunchCandidate["venue"];
  /** Detection / mirrored-tx signature for journaling. */
  triggerSignature: string;
  dryRun: boolean;
  meta?: Record<string, unknown>;
}

export interface BuyResult {
  ok: boolean;
  /** Present when a live tx was submitted. */
  signature?: string;
  /** Dry-run or refusal reason. */
  detail: string;
  /** Raw token amount out when known (for journal / later sells). */
  tokenAmountRaw?: string;
}

/**
 * Executes (or simulates) a swap. Copy-trading should reuse the same
 * interface once its watcher produces SwapIntent values.
 */
export interface BuyExecutor {
  execute(intent: SwapIntent): Promise<BuyResult>;
}
