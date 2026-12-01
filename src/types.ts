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

export interface SniperConfig {
  rpcUrl: string;
  walletKeyPath: string;
  maxSolPerTrade: number;
  slippageBps: number;
  /** When true, never broadcast transactions. Defaults to true. */
  dryRun: boolean;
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
