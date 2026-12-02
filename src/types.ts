/** Shared config and mode interfaces for the sniper CLI. */

export type LaunchVenueConfig = "pumpfun" | "raydium";

export type LaunchSourceKind = "mock" | "logs";

/** Filters applied before a launch becomes a buy intent. */
export interface LaunchFiltersConfig {
  /** Reject if mint authority is still set. */
  requireNoMintAuthority: boolean;
  /** Reject if freeze authority is still set. */
  requireNoFreezeAuthority: boolean;
  /** Minimum observed liquidity in SOL; 0 disables. */
  minLiquiditySol: number;
  /** When minLiquiditySol > 0 and liquidity unknown, allow through. */
  allowUnknownLiquidity: boolean;
  /** When authority RPC lookup fails, allow through. */
  allowUnknownAuthorities: boolean;
  /** Max token name length (0 disables). */
  maxNameLength: number;
  /** Case-insensitive substrings blocked in name/symbol. */
  blockNameKeywords: string[];
}

export interface LaunchSourceConfig {
  kind: LaunchSourceKind;
  venues: LaunchVenueConfig[];
  /** Mock only: ms between fixture launches. */
  mockIntervalMs: number;
  /** Mock only: number of fixtures to emit then exit (0 = use fixture list length). */
  mockCount: number;
}

export interface LaunchConfig {
  source: LaunchSourceConfig;
  filters: LaunchFiltersConfig;
  /** Minimum ms between buys after a successful intent. */
  cooldownMs: number;
}

export type CopySourceKind = "mock" | "logs";

export type CopyConfirmCommitment = "processed" | "confirmed" | "finalized";

export interface CopySourceConfig {
  kind: CopySourceKind;
  /** Mock only: ms between fixture signals. */
  mockIntervalMs: number;
  /** Mock only: number of fixtures to emit then exit (0 = fixture list length). */
  mockCount: number;
}

/** Wallet copy-trading settings. */
export interface CopyTradeConfig {
  source: CopySourceConfig;
  /** Base58 wallets to watch. Mock mode uses fixtures even if empty. */
  wallets: string[];
  /** Cap mirrored spend in SOL (also capped by maxSolPerTrade). */
  maxSolPerCopy: number;
  /** Mirror at most this fraction of the source buy (0–1]. */
  maxSizeFraction: number;
  /** Delay after detection (and optional confirm) before mirroring. */
  lagMs: number;
  /** Wait for the source signature to reach this commitment before mirroring. */
  requireConfirmation: boolean;
  confirmCommitment: CopyConfirmCommitment;
  /** Mint allowlist (empty = all allowed unless blacklisted). */
  tokenAllowlist: string[];
  /** Mint blacklist. */
  tokenBlacklist: string[];
  /**
   * Swap program allowlist. Empty = default Pump.fun + Raydium (+ Jupiter when present).
   * Non-empty: only mirror txs that touch one of these programs.
   */
  programAllowlist: string[];
  /** Programs to ignore even if otherwise matched. */
  programBlacklist: string[];
  /** Minimum ms between successful mirrored buys. */
  cooldownMs: number;
}

/**
 * Fast risk gates for live buys. Prefer O(1) / cached checks on the hot path.
 * See `src/risk/gates.ts` for which checks are sync vs need prefetched RPC.
 */
export interface RiskConfig {
  /** Cap SOL spent across successful buys in the UTC day. */
  dailySolCap: number;
  /** Max concurrently open (unclosed) positions. */
  maxOpenPositions: number;
  /**
   * Minimum liquidity in SOL at buy time (from intent meta / prefetched cache).
   * 0 disables. Launch mode also has launch.filters.minLiquiditySol.
   */
  minLiquiditySol: number;
  /** When minLiquiditySol > 0 and liquidity unknown, allow through if true. */
  allowUnknownLiquidity: boolean;
  /** Stop live buys once recorded daily loss reaches this SOL amount. */
  dailyLossLimitSol: number;
  /** Refuse another buy of the same mint within this window (ms). 0 = forever while open. */
  duplicateBuyWindowMs: number;
  /**
   * Abort if current liquidity dropped by at least this many bps vs signal baseline
   * (10_000 = 100%). Applied when both baseline and current are known.
   */
  liquidityCollapseBps: number;
  /** Force-block all live submits (also set via EMERGENCY_STOP / --emergency-stop). */
  emergencyStop: boolean;
  /** If this file exists, live submits are blocked (O(1) existsSync, cached briefly). */
  emergencyStopPath: string;
  /** Local JSON journal for daily spend / positions (not secrets). Empty = memory only. */
  journalPath: string;
}

export interface SniperConfig {
  rpcUrl: string;
  walletKeyPath: string;
  maxSolPerTrade: number;
  slippageBps: number;
  /** When true, never broadcast transactions. Defaults to true. */
  dryRun: boolean;
  risk: RiskConfig;
  launch: LaunchConfig;
  copyTrade: CopyTradeConfig;
}

export interface RpcReadiness {
  ok: boolean;
  slot: number | null;
  health: string;
  detail?: string;
}

/**
 * New-launch sniping entrypoint.
 * Subscribe to Pump.fun / Raydium-class pool creation and filter before buy.
 */
export interface LaunchSniper {
  start(config: SniperConfig): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Wallet copy-trading entrypoint.
 * Watch configured wallets (or mock fixtures) and mirror swaps under size / lag rules.
 */
export interface CopyTrader {
  start(config: SniperConfig): Promise<void>;
  stop(): Promise<void>;
}
