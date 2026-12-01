import type { CopyTrader, SniperConfig } from "../types.js";
import { log } from "../logger.js";

/**
 * Phase 3 stub — wallet copy-trading.
 * No watchers or mirrored swaps yet.
 */
export function createCopyTrader(): CopyTrader {
  return {
    async start(config: SniperConfig): Promise<void> {
      // TODO(phase-3): watch configured wallets for swaps
      // TODO(phase-3): mirror buys with size caps and lag / confirmation rules
      // TODO(phase-3): blacklist / allowlist tokens and programs; respect config.dryRun
      log.info("copy-trade stub: not implemented", {
        dryRun: config.dryRun,
        maxSolPerTrade: config.maxSolPerTrade,
      });
      throw new Error("copy-trade is not implemented yet (phase 3)");
    },
    async stop(): Promise<void> {
      // TODO(phase-3): tear down wallet watchers
    },
  };
}
