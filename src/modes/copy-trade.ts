import type { CopyTrader, SniperConfig } from "../types.js";
import { createConnection } from "../rpc.js";
import { createCopyWatcher } from "../copy/watch.js";
import {
  applyCopyFilters,
  computeMirrorAmountSol,
} from "../copy/filters.js";
import { createBuyExecutor } from "../execution/buy.js";
import type { CopySignal, SwapIntent } from "../execution/types.js";
import { log } from "../logger.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Wallet copy-trading: watch configured wallets (or mock fixtures), filter,
 * size-cap, then mirror via the shared BuyExecutor.
 * Default path is dry-run + mock fixtures so demos/CI work without paid RPC.
 */
export function createCopyTrader(): CopyTrader {
  let watcherStop: (() => Promise<void>) | null = null;
  let lastBuyAt = 0;

  return {
    async start(config: SniperConfig): Promise<void> {
      const connection = createConnection(config);
      const watcher = createCopyWatcher(connection, config.copyTrade);
      const executor = createBuyExecutor({ connection, config });
      watcherStop = () => watcher.stop();

      log.info("copy-trade starting", {
        dryRun: config.dryRun,
        source: config.copyTrade.source.kind,
        wallets: config.copyTrade.wallets,
        maxSolPerCopy: config.copyTrade.maxSolPerCopy,
        maxSizeFraction: config.copyTrade.maxSizeFraction,
        lagMs: config.copyTrade.lagMs,
        requireConfirmation: config.copyTrade.requireConfirmation,
        confirmCommitment: config.copyTrade.confirmCommitment,
        tokenAllowlist: config.copyTrade.tokenAllowlist,
        tokenBlacklist: config.copyTrade.tokenBlacklist,
        programAllowlist: config.copyTrade.programAllowlist,
        programBlacklist: config.copyTrade.programBlacklist,
        cooldownMs: config.copyTrade.cooldownMs,
      });

      if (!config.dryRun) {
        log.warn(
          "live mode enabled — mirrored buys will encode/sign/send (Pump.fun or Jupiter); ensure wallet has SOL",
        );
      }

      if (
        config.copyTrade.source.kind === "logs" &&
        config.copyTrade.wallets.length === 0
      ) {
        throw new Error(
          "copyTrade.wallets must list at least one pubkey when source is logs",
        );
      }

      const onCopy = async (signal: CopySignal): Promise<void> => {
        log.info("copy candidate", {
          sourceWallet: signal.sourceWallet,
          mint: signal.mint,
          sourceAmountSol: signal.sourceAmountSol,
          venue: signal.venue,
          programId: signal.programId,
          signature: signal.signature,
        });

        const filtered = applyCopyFilters(signal, config.copyTrade);
        if (!filtered.pass) {
          log.info("copy filtered out", {
            mint: signal.mint,
            reasons: filtered.reasons,
          });
          return;
        }

        const amountSol = computeMirrorAmountSol(signal, config);
        if (!(amountSol > 0)) {
          log.info("copy skipped — mirror amount capped to 0", {
            mint: signal.mint,
            sourceAmountSol: signal.sourceAmountSol,
          });
          return;
        }

        const now = Date.now();
        if (
          config.copyTrade.cooldownMs > 0 &&
          lastBuyAt > 0 &&
          now - lastBuyAt < config.copyTrade.cooldownMs
        ) {
          log.info("copy cooldown — skipping", {
            mint: signal.mint,
            remainingMs: config.copyTrade.cooldownMs - (now - lastBuyAt),
          });
          return;
        }

        const isMockSig =
          signal.signature.startsWith("mock-") ||
          signal.signature.startsWith("fixture-");

        if (config.copyTrade.requireConfirmation && !isMockSig) {
          try {
            log.info("waiting for source confirmation", {
              signature: signal.signature,
              commitment: config.copyTrade.confirmCommitment,
            });
            await connection.confirmTransaction(
              signal.signature,
              config.copyTrade.confirmCommitment,
            );
          } catch (err) {
            log.warn("source confirmation failed — skipping mirror", {
              signature: signal.signature,
              detail: err instanceof Error ? err.message : String(err),
            });
            return;
          }
        }

        if (config.copyTrade.lagMs > 0) {
          log.info("copy lag", { lagMs: config.copyTrade.lagMs });
          await sleep(config.copyTrade.lagMs);
        }

        const intent: SwapIntent = {
          source: "copy",
          mint: signal.mint,
          amountSol,
          slippageBps: config.slippageBps,
          venue: signal.venue,
          triggerSignature: signal.signature,
          dryRun: config.dryRun,
          meta: {
            sourceWallet: signal.sourceWallet,
            sourceAmountSol: signal.sourceAmountSol,
            programId: signal.programId,
            maxSizeFraction: config.copyTrade.maxSizeFraction,
            slot: signal.slot,
          },
        };

        const result = await executor.execute(intent);
        if (result.ok) {
          lastBuyAt = Date.now();
          log.info("copy buy result", {
            detail: result.detail,
            signature: result.signature,
          });
        } else {
          log.warn("copy buy result", { detail: result.detail });
        }
      };

      const onSignal = (): void => {
        log.info("shutdown signal — stopping copy-trade");
        void watcher.stop();
      };
      process.once("SIGINT", onSignal);
      process.once("SIGTERM", onSignal);

      try {
        await watcher.start(onCopy);
        log.info("copy-trade finished");
      } finally {
        process.removeListener("SIGINT", onSignal);
        process.removeListener("SIGTERM", onSignal);
        watcherStop = null;
      }
    },

    async stop(): Promise<void> {
      if (watcherStop) {
        await watcherStop();
        watcherStop = null;
      }
    },
  };
}
