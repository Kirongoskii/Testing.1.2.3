import type { LaunchSniper, SniperConfig } from "../types.js";
import { log } from "../logger.js";

/**
 * Phase 2 stub — new-launch sniping (Pump.fun / Raydium-class).
 * No subscriptions or buys yet.
 */
export function createLaunchSniper(): LaunchSniper {
  return {
    async start(config: SniperConfig): Promise<void> {
      // TODO(phase-2): subscribe to launch / pool-creation signals
      // TODO(phase-2): apply filters (liquidity, mint/freeze authority, age, heuristics)
      // TODO(phase-2): execute buy with slippage + maxSolPerTrade; respect config.dryRun
      log.info("launch-sniper stub: not implemented", {
        dryRun: config.dryRun,
        maxSolPerTrade: config.maxSolPerTrade,
      });
      throw new Error("launch-sniper is not implemented yet (phase 2)");
    },
    async stop(): Promise<void> {
      // TODO(phase-2): tear down subscriptions
    },
  };
}
