/** Shared config and mode interfaces for the sniper CLI. */

export interface SniperConfig {
  rpcUrl: string;
  walletKeyPath: string;
  maxSolPerTrade: number;
  slippageBps: number;
  /** When true, never broadcast transactions. Defaults to true. */
  dryRun: boolean;
}

export interface RpcReadiness {
  ok: boolean;
  slot: number | null;
  health: string;
  detail?: string;
}

/**
 * Phase 2: new-launch sniping entrypoint.
 * Subscribe to Pump.fun / Raydium-class pool creation and filter before buy.
 */
export interface LaunchSniper {
  start(config: SniperConfig): Promise<void>;
  stop(): Promise<void>;
}

/**
 * Phase 3: wallet copy-trading entrypoint.
 * Watch configured wallets and mirror swaps under size / lag rules.
 */
export interface CopyTrader {
  start(config: SniperConfig): Promise<void>;
  stop(): Promise<void>;
}
