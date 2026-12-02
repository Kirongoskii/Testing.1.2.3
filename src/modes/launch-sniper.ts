import type { LaunchSniper, SniperConfig } from "../types.js";
import { createConnection } from "../rpc.js";
import { createLaunchDetector } from "../launch/detect.js";
import { applyLaunchFilters } from "../launch/filters.js";
import { createBuyExecutor } from "../execution/buy.js";
import type { LaunchCandidate, SwapIntent } from "../execution/types.js";
import { log } from "../logger.js";

/**
 * New-launch sniping: detect Pump.fun / Raydium-class creates, filter, buy.
 * Default path is dry-run + mock fixtures so demos/CI work without paid RPC.
 */
export function createLaunchSniper(): LaunchSniper {
  let detectorStop: (() => Promise<void>) | null = null;
  let lastBuyAt = 0;

  return {
    async start(config: SniperConfig): Promise<void> {
      const connection = createConnection(config);
      const detector = createLaunchDetector(connection, config.launch.source);
      const executor = createBuyExecutor({ connection, config });
      detectorStop = () => detector.stop();

      log.info("launch-sniper starting", {
        dryRun: config.dryRun,
        source: config.launch.source.kind,
        venues: config.launch.source.venues,
        maxSolPerTrade: config.maxSolPerTrade,
        cooldownMs: config.launch.cooldownMs,
        filters: {
          requireNoMintAuthority: config.launch.filters.requireNoMintAuthority,
          requireNoFreezeAuthority: config.launch.filters.requireNoFreezeAuthority,
          minLiquiditySol: config.launch.filters.minLiquiditySol,
          blockNameKeywords: config.launch.filters.blockNameKeywords,
        },
      });

      if (!config.dryRun) {
        log.warn(
          "live mode enabled — buys will encode/sign/send (Pump.fun buy_exact_sol_in or Jupiter); ensure wallet has SOL",
        );
      }

      const onLaunch = async (candidate: LaunchCandidate): Promise<void> => {
        log.info("candidate", {
          mint: candidate.mint,
          venue: candidate.venue,
          name: candidate.name,
          symbol: candidate.symbol,
          liquiditySol: candidate.liquiditySol,
          signature: candidate.signature,
        });

        const filtered = await applyLaunchFilters(
          connection,
          candidate,
          config.launch.filters,
        );
        if (!filtered.pass) {
          log.info("filtered out", {
            mint: candidate.mint,
            reasons: filtered.reasons,
          });
          return;
        }

        const now = Date.now();
        if (
          config.launch.cooldownMs > 0 &&
          lastBuyAt > 0 &&
          now - lastBuyAt < config.launch.cooldownMs
        ) {
          log.info("cooldown — skipping buy", {
            mint: candidate.mint,
            remainingMs: config.launch.cooldownMs - (now - lastBuyAt),
          });
          return;
        }

        if (candidate.mint.startsWith("unknown-")) {
          log.warn("skipping buy — mint not resolved from logs", {
            signature: candidate.signature,
          });
          return;
        }

        const intent: SwapIntent = {
          source: "launch",
          mint: candidate.mint,
          amountSol: config.maxSolPerTrade,
          slippageBps: config.slippageBps,
          venue: candidate.venue,
          triggerSignature: candidate.signature,
          dryRun: config.dryRun,
          meta: {
            name: candidate.name,
            symbol: candidate.symbol,
            liquiditySol: candidate.liquiditySol,
            slot: candidate.slot,
            // Prefetch hints for Raydium live reserve gate (from detector).
            poolId:
              typeof candidate.raw?.poolId === "string"
                ? candidate.raw.poolId
                : undefined,
            quoteVault:
              typeof candidate.raw?.quoteVault === "string"
                ? candidate.raw.quoteVault
                : undefined,
          },
        };

        const result = await executor.execute(intent);
        if (result.ok) {
          lastBuyAt = Date.now();
          log.info("buy result", { detail: result.detail, signature: result.signature });
        } else {
          log.warn("buy result", { detail: result.detail });
        }
      };

      const onSignal = (): void => {
        log.info("shutdown signal — stopping launch-sniper");
        void detector.stop();
      };
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);

      try {
        await detector.start(onLaunch);
        log.info("launch-sniper finished");
      } finally {
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        detectorStop = null;
      }
    },

    async stop(): Promise<void> {
      if (detectorStop) {
        await detectorStop();
        detectorStop = null;
      }
    },
  };
}
