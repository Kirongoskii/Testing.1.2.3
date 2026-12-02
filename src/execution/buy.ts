import {
  Connection,
  Keypair,
  PublicKey,
  ComputeBudgetProgram,
  TransactionMessage,
  VersionedTransaction,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import type { SniperConfig } from "../types.js";
import { loadKeypair } from "../wallet.js";
import { log } from "../logger.js";
import type { BuyExecutor, BuyResult, SwapIntent } from "./types.js";
import {
  buildPumpBuyExactSolInIxs,
  decodeBondingCurve,
  decodePumpGlobal,
  applySlippageMinOut,
  isSolPairedCurve,
  pickFeeRecipient,
  quoteTokensOutForSolIn,
  resolveTokenProgram,
  bondingCurvePda,
  PUMP_GLOBAL_PDA,
} from "./pumpfun.js";
import { buildSignedJupiterBuy } from "./jupiter.js";
import { evaluateRaydiumReserveGate } from "./raydium.js";
import { RiskJournal } from "../risk/journal.js";
import {
  evaluateFastRiskGates,
  evaluatePumpReserveGate,
} from "../risk/gates.js";

export interface BuyExecutorDeps {
  connection: Connection;
  config: SniperConfig;
  /** Optional override for tests (avoids reading a key file). */
  keypair?: Keypair;
  /** Optional shared journal (tests / multi-mode). */
  journal?: RiskJournal;
}

function solToLamports(amountSol: number): bigint {
  if (!(amountSol > 0) || !Number.isFinite(amountSol)) {
    throw new Error(`amountSol must be > 0 (got ${amountSol})`);
  }
  // Round to nearest lamport; avoid float drift on typical 0.0x sizes.
  return BigInt(Math.round(amountSol * LAMPORTS_PER_SOL));
}

function isValidMintString(mint: string): boolean {
  try {
    // Reject mock fixture placeholders early.
    if (mint.startsWith("unknown-") || mint.startsWith("Blacklisted")) {
      return false;
    }
    // Validates base58 + length; mints need not be on-curve.
    new PublicKey(mint);
    return true;
  } catch {
    return false;
  }
}

async function sendAndConfirm(
  connection: Connection,
  rawTransaction: Buffer | Uint8Array,
  label: string,
): Promise<string> {
  const signature = await connection.sendRawTransaction(rawTransaction, {
    skipPreflight: false,
    preflightCommitment: "confirmed",
    maxRetries: 3,
  });
  log.info("tx submitted — awaiting confirmation", { signature, label });

  const latest = await connection.getLatestBlockhash("confirmed");
  const conf = await connection.confirmTransaction(
    {
      signature,
      blockhash: latest.blockhash,
      lastValidBlockHeight: latest.lastValidBlockHeight,
    },
    "confirmed",
  );
  if (conf.value.err) {
    throw new Error(
      `tx confirmed with error: ${JSON.stringify(conf.value.err)} sig=${signature}`,
    );
  }
  return signature;
}

async function executePumpBuy(
  connection: Connection,
  payer: Keypair,
  intent: SwapIntent,
  spendableLamports: bigint,
  riskConfig: SniperConfig["risk"],
): Promise<BuyResult> {
  const mint = new PublicKey(intent.mint);
  const curvePk = bondingCurvePda(mint);

  // Prefetched RPC for encode — also feeds liquidity-collapse gate (no extra round-trip).
  const [globalInfo, curveInfo, mintInfo] = await Promise.all([
    connection.getAccountInfo(PUMP_GLOBAL_PDA, "confirmed"),
    connection.getAccountInfo(curvePk, "confirmed"),
    connection.getAccountInfo(mint, "confirmed"),
  ]);

  if (!globalInfo?.data) {
    throw new Error("pump global account missing on this cluster");
  }
  if (!curveInfo?.data) {
    throw new Error(
      `no pump bonding curve for mint ${intent.mint} (graduated or wrong venue?)`,
    );
  }
  if (!mintInfo?.data) {
    throw new Error(`mint account not found: ${intent.mint}`);
  }

  const global = decodePumpGlobal(Buffer.from(globalInfo.data));
  const curve = decodeBondingCurve(Buffer.from(curveInfo.data));

  const reserveGate = evaluatePumpReserveGate({
    risk: riskConfig,
    intent,
    realQuoteReservesLamports: curve.realQuoteReserves,
    complete: curve.complete,
  });
  if (!reserveGate.ok) {
    throw new Error(`liquidity gate: ${reserveGate.detail}`);
  }

  if (curve.complete) {
    throw new Error(
      "pump bonding curve complete (migrated) — use Jupiter / Raydium path",
    );
  }
  if (!isSolPairedCurve(curve)) {
    throw new Error(
      `pump curve quote mint ${curve.quoteMint.toBase58()} is not SOL-paired; native encode supports SOL only`,
    );
  }
  // TODO(cashback/token-2022): cashback coins need extra remaining accounts on
  // buy_exact_sol_in / buy_v2 that we do not yet assemble. Fail over to Jupiter
  // rather than submitting a likely-to-fail native ix. Token-2022 mint owner is
  // already handled via resolveTokenProgram + ATA program id.
  if (curve.isCashbackCoin) {
    throw new Error(
      "TODO(cashback): native Pump encode skips cashback coins — falling back to Jupiter",
    );
  }

  const protocolFeeBps = global.feeBasisPoints;
  const creatorFeeBps =
    curve.creator.equals(PublicKey.default) ? 0n : global.creatorFeeBasisPoints;

  const expectedTokens = quoteTokensOutForSolIn({
    spendableSolIn: spendableLamports,
    virtualTokenReserves: curve.virtualTokenReserves,
    virtualQuoteReserves: curve.virtualQuoteReserves,
    protocolFeeBps,
    creatorFeeBps,
  });
  const minTokensOut = applySlippageMinOut(expectedTokens, intent.slippageBps);
  const feeRecipient = pickFeeRecipient(global, curve);
  const tokenProgram = resolveTokenProgram(mintInfo.owner);

  const buyIxs = buildPumpBuyExactSolInIxs({
    mint,
    user: payer.publicKey,
    feeRecipient,
    creator: curve.creator,
    tokenProgram,
    spendableSolIn: spendableLamports,
    minTokensOut,
    trackVolume: false,
    createAtaIfMissing: true,
  });

  const modifyCu = ComputeBudgetProgram.setComputeUnitLimit({
    units: 400_000,
  });
  const modifyFee = ComputeBudgetProgram.setComputeUnitPrice({
    microLamports: 50_000,
  });

  const { blockhash, lastValidBlockHeight } =
    await connection.getLatestBlockhash("confirmed");
  const message = new TransactionMessage({
    payerKey: payer.publicKey,
    recentBlockhash: blockhash,
    instructions: [modifyCu, modifyFee, ...buyIxs],
  }).compileToV0Message();

  const tx = new VersionedTransaction(message);
  tx.sign([payer]);

  log.info("LIVE pump buy — encoded buy_exact_sol_in", {
    mint: intent.mint,
    amountSol: intent.amountSol,
    spendableLamports: spendableLamports.toString(),
    expectedTokens: expectedTokens.toString(),
    minTokensOut: minTokensOut.toString(),
    slippageBps: intent.slippageBps,
    feeRecipient: feeRecipient.toBase58(),
    tokenProgram: tokenProgram.toBase58(),
    source: intent.source,
  });

  const signature = await sendAndConfirm(
    connection,
    Buffer.from(tx.serialize()),
    "pumpfun",
  );

  // Silence unused var lint if compilers complain — lastValidBlockHeight used via confirm path above.
  void lastValidBlockHeight;

  return {
    ok: true,
    signature,
    tokenAmountRaw: expectedTokens.toString(),
    detail: `live pump buy submitted: mint=${intent.mint} sol=${intent.amountSol} sig=${signature}`,
  };
}

async function executeJupiterBuy(
  connection: Connection,
  payer: Keypair,
  intent: SwapIntent,
  spendableLamports: bigint,
  riskConfig: SniperConfig["risk"],
): Promise<BuyResult> {
  // Live Raydium LP / reserve check (poolId or quoteVault in meta) before submit.
  if (intent.venue === "raydium") {
    const rayGate = await evaluateRaydiumReserveGate({
      connection,
      risk: riskConfig,
      intent,
    });
    if (!rayGate.ok) {
      throw new Error(`liquidity gate: ${rayGate.detail}`);
    }
  }

  log.info("LIVE jupiter buy — quoting", {
    mint: intent.mint,
    amountSol: intent.amountSol,
    spendableLamports: spendableLamports.toString(),
    slippageBps: intent.slippageBps,
    venue: intent.venue,
    source: intent.source,
  });

  const built = await buildSignedJupiterBuy({
    connection,
    payer,
    outputMint: intent.mint,
    amountLamports: spendableLamports,
    slippageBps: intent.slippageBps,
  });

  log.info("LIVE jupiter buy — encoded swap", {
    mint: intent.mint,
    inAmount: built.quote.inAmount,
    outAmount: built.quote.outAmount,
    otherAmountThreshold: built.quote.otherAmountThreshold,
  });

  const signature = await sendAndConfirm(
    connection,
    built.rawTransaction,
    "jupiter",
  );

  return {
    ok: true,
    signature,
    tokenAmountRaw: built.quote.outAmount,
    detail: `live jupiter buy submitted: mint=${intent.mint} sol=${intent.amountSol} out≈${built.quote.outAmount} sig=${signature}`,
  };
}

/**
 * Shared buy executor for launch + copy modes.
 * Dry-run: log only. Live (`--no-dry-run`): encode + sign + send.
 * - pumpfun → native buy_exact_sol_in (falls back to Jupiter if curve missing/complete)
 * - raydium / unknown → Jupiter Swap API
 */
export function createBuyExecutor(deps: BuyExecutorDeps): BuyExecutor {
  const { connection, config } = deps;
  const journal = deps.journal ?? RiskJournal.fromConfig(config.risk);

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

      // --- Live fast risk gates (O(1) / cached; no RPC) ---
      const fast = evaluateFastRiskGates({
        risk: config.risk,
        journal,
        intent,
        maxSolPerTrade: config.maxSolPerTrade,
      });
      if (!fast.ok) {
        log.warn("LIVE buy refused — risk gate", {
          code: fast.code,
          detail: fast.detail,
          mint: intent.mint,
        });
        return { ok: false, detail: `live buy refused: ${fast.detail}` };
      }

      if (!(intent.slippageBps >= 0)) {
        return {
          ok: false,
          detail: `live buy refused: invalid slippageBps ${intent.slippageBps}`,
        };
      }
      if (!isValidMintString(intent.mint)) {
        return {
          ok: false,
          detail: `live buy refused: mint is not a valid pubkey (${intent.mint})`,
        };
      }

      let payer: Keypair;
      try {
        payer = deps.keypair ?? loadKeypair(config.walletKeyPath);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log.warn("LIVE buy refused — wallet unavailable", { detail });
        return { ok: false, detail: `live buy refused: ${detail}` };
      }

      const spendableLamports = solToLamports(intent.amountSol);
      if (spendableLamports <= 0n) {
        return {
          ok: false,
          detail: "live buy refused: amount rounds to 0 lamports",
        };
      }

      // Async RPC: wallet balance (required before send; not cacheable across wallets).
      const balance = await connection.getBalance(payer.publicKey, "confirmed");
      // Leave headroom for ATA rent + fees (~0.01 SOL).
      const headroom = 10_000_000;
      if (balance < Number(spendableLamports) + headroom) {
        return {
          ok: false,
          detail: `live buy refused: insufficient SOL balance (${balance} lamports) for spend ${spendableLamports} + fees; wallet=${payer.publicKey.toBase58()}`,
        };
      }

      log.info("LIVE buy starting", {
        wallet: payer.publicKey.toBase58(),
        mint: intent.mint,
        amountSol: intent.amountSol,
        venue: intent.venue,
        source: intent.source,
        dailySpentSol: journal.dailySpentSol,
        openPositions: journal.openPositionCount,
      });

      try {
        let result: BuyResult;
        if (intent.venue === "pumpfun") {
          try {
            result = await executePumpBuy(
              connection,
              payer,
              intent,
              spendableLamports,
              config.risk,
            );
          } catch (pumpErr) {
            const pumpDetail =
              pumpErr instanceof Error ? pumpErr.message : String(pumpErr);
            // Liquidity / LP-pull aborts must not fall through to Jupiter.
            if (
              pumpDetail.includes("liquidity gate:") ||
              pumpDetail.includes("liquidity collapsed")
            ) {
              throw pumpErr;
            }
            log.warn("pump encode/submit failed — trying Jupiter fallback", {
              mint: intent.mint,
              detail: pumpDetail,
            });
            result = await executeJupiterBuy(
              connection,
              payer,
              intent,
              spendableLamports,
              config.risk,
            );
          }
        } else {
          // Raydium + unknown (incl. Jupiter-routed copy signals): Jupiter swap.
          result = await executeJupiterBuy(
            connection,
            payer,
            intent,
            spendableLamports,
            config.risk,
          );
        }

        if (result.ok && result.signature) {
          journal.recordBuy({
            mint: intent.mint,
            amountSol: intent.amountSol,
            signature: result.signature,
            source: intent.source,
            tokenAmountRaw: result.tokenAmountRaw,
            venue: intent.venue,
          });
        }
        return result;
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log.error("LIVE buy failed", {
          mint: intent.mint,
          amountSol: intent.amountSol,
          venue: intent.venue,
          detail,
        });
        return { ok: false, detail: `live buy failed: ${detail}` };
      }
    },
  };
}
