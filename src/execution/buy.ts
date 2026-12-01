import type { BuyExecutor, BuyResult, SwapIntent } from "./types.js";
import { log } from "../logger.js";

/**
 * Default buy executor.
 * Dry-run: log the intent and return success without broadcasting.
 * Live: gated — Pump.fun / Raydium swap encoding is not implemented yet.
 *
 * TODO(live-swap): encode Pump.fun buy (bonding-curve) and/or Jupiter /
 * Raydium swap instructions, sign with the configured keypair, and send.
 */
export function createBuyExecutor(): BuyExecutor {
  return {
    async execute(intent: SwapIntent): Promise<BuyResult> {
      if (intent.dryRun) {
        log.info("DRY-RUN buy — would execute swap", {
          source: intent.source,
          mint: intent.mint,
          amountSol: intent.amountSol,
          slippageBps: intent.slippageBps,
          venue: intent.venue,
          triggerSignature: intent.triggerSignature,
          meta: intent.meta,
        });
        return {
          ok: true,
          detail: `dry-run: would buy ${intent.amountSol} SOL of ${intent.mint} via ${intent.venue}`,
        };
      }

      // Safety gate: refuse live until swap encoding lands.
      log.warn("LIVE buy refused — swap encoding not implemented", {
        mint: intent.mint,
        amountSol: intent.amountSol,
        venue: intent.venue,
      });
      return {
        ok: false,
        detail:
          "live swap encoding not implemented (TODO: Pump.fun / Raydium instruction build + sign/send)",
      };
    },
  };
}
