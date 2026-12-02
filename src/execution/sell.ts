import {
  Connection,
  Keypair,
  PublicKey,
  LAMPORTS_PER_SOL,
} from "@solana/web3.js";
import {
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import type { SniperConfig } from "../types.js";
import { loadKeypair } from "../wallet.js";
import { log } from "../logger.js";
import { RiskJournal } from "../risk/journal.js";
import { isEmergencyStopActive } from "../risk/gates.js";
import { buildSignedJupiterSell } from "./jupiter.js";
import { readTokenAccountAmount } from "./raydium.js";

export interface SellIntent {
  mint: string;
  /**
   * Raw token amount to sell. When omitted, sells the full ATA balance
   * (or journal.tokenAmountRaw when present).
   */
  amountRaw?: bigint;
  slippageBps: number;
  dryRun: boolean;
}

export interface SellResult {
  ok: boolean;
  signature?: string;
  detail: string;
  proceedsSol?: number;
  lossSol?: number;
  dailyLossSol?: number;
}

export interface SellExecutor {
  execute(intent: SellIntent): Promise<SellResult>;
}

export interface SellExecutorDeps {
  connection: Connection;
  config: SniperConfig;
  keypair?: Keypair;
  journal?: RiskJournal;
}

async function sendAndConfirm(
  connection: Connection,
  rawTransaction: Buffer | Uint8Array,
): Promise<string> {
  const signature = await connection.sendRawTransaction(rawTransaction, {
    skipPreflight: false,
    preflightCommitment: "confirmed",
    maxRetries: 3,
  });
  log.info("sell tx submitted — awaiting confirmation", { signature });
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
      `sell tx confirmed with error: ${JSON.stringify(conf.value.err)} sig=${signature}`,
    );
  }
  return signature;
}

async function resolveTokenProgramAndBalance(
  connection: Connection,
  mint: PublicKey,
  owner: PublicKey,
): Promise<{ tokenProgram: PublicKey; amountRaw: bigint; ata: PublicKey }> {
  const mintInfo = await connection.getAccountInfo(mint, "confirmed");
  if (!mintInfo) {
    throw new Error(`mint account not found: ${mint.toBase58()}`);
  }
  const tokenProgram = mintInfo.owner.equals(TOKEN_2022_PROGRAM_ID)
    ? TOKEN_2022_PROGRAM_ID
    : TOKEN_PROGRAM_ID;
  const ata = getAssociatedTokenAddressSync(mint, owner, false, tokenProgram);
  const ataInfo = await connection.getAccountInfo(ata, "confirmed");
  if (!ataInfo?.data) {
    throw new Error(`token ATA missing for mint ${mint.toBase58()}`);
  }
  const amountRaw = readTokenAccountAmount(Buffer.from(ataInfo.data));
  return { tokenProgram, amountRaw, ata };
}

/**
 * Sell executor: Jupiter ExactIn token → SOL, then journal.recordSell so
 * dailyLossLimitSol reflects realized losses automatically.
 */
export function createSellExecutor(deps: SellExecutorDeps): SellExecutor {
  const { connection, config } = deps;
  const journal = deps.journal ?? RiskJournal.fromConfig(config.risk);

  return {
    async execute(intent: SellIntent): Promise<SellResult> {
      if (intent.dryRun) {
        const open = journal.getOpenPosition(intent.mint);
        log.info("DRY-RUN sell — would sell tokens for SOL", {
          mint: intent.mint,
          amountRaw: intent.amountRaw?.toString(),
          openCostBasisSol: open?.amountSol,
          slippageBps: intent.slippageBps,
        });
        return {
          ok: true,
          detail: `dry-run: would sell ${intent.mint}${open ? ` (costBasis ${open.amountSol} SOL)` : ""}`,
        };
      }

      if (isEmergencyStopActive(config.risk)) {
        return {
          ok: false,
          detail: `live sell refused: emergency stop active (${config.risk.emergencyStopPath})`,
        };
      }

      if (config.risk.dailyLossLimitSol > 0 &&
        journal.dailyLossSol >= config.risk.dailyLossLimitSol) {
        return {
          ok: false,
          detail: `live sell refused: daily loss ${journal.dailyLossSol} SOL already at/above limit ${config.risk.dailyLossLimitSol}`,
        };
      }

      let mint: PublicKey;
      try {
        mint = new PublicKey(intent.mint);
      } catch {
        return { ok: false, detail: `live sell refused: invalid mint ${intent.mint}` };
      }

      let payer: Keypair;
      try {
        payer = deps.keypair ?? loadKeypair(config.walletKeyPath);
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        return { ok: false, detail: `live sell refused: ${detail}` };
      }

      try {
        const { amountRaw: bal } = await resolveTokenProgramAndBalance(
          connection,
          mint,
          payer.publicKey,
        );
        const open = journal.getOpenPosition(intent.mint);
        let amountRaw = intent.amountRaw;
        if (amountRaw === undefined && open?.tokenAmountRaw) {
          amountRaw = BigInt(open.tokenAmountRaw);
        }
        if (amountRaw === undefined) {
          amountRaw = bal;
        }
        if (amountRaw <= 0n) {
          return { ok: false, detail: "live sell refused: token amount is 0" };
        }
        if (amountRaw > bal) {
          amountRaw = bal;
        }

        log.info("LIVE sell starting", {
          mint: intent.mint,
          amountRaw: amountRaw.toString(),
          costBasisSol: open?.amountSol,
          dailyLossSol: journal.dailyLossSol,
        });

        const built = await buildSignedJupiterSell({
          connection,
          payer,
          inputMint: intent.mint,
          amountRaw,
          slippageBps: intent.slippageBps,
        });

        const proceedsSol =
          Number(BigInt(built.quote.outAmount)) / LAMPORTS_PER_SOL;

        const signature = await sendAndConfirm(
          connection,
          built.rawTransaction,
        );

        const closed = journal.recordSell({
          mint: intent.mint,
          proceedsSol,
        });

        log.info("LIVE sell confirmed — journal updated", {
          mint: intent.mint,
          signature,
          proceedsSol,
          lossSol: closed.lossSol,
          dailyLossSol: closed.dailyLossSol,
          closed: closed.closed,
        });

        return {
          ok: true,
          signature,
          proceedsSol,
          lossSol: closed.lossSol,
          dailyLossSol: closed.dailyLossSol,
          detail: `live sell submitted: mint=${intent.mint} proceeds≈${proceedsSol} SOL loss=${closed.lossSol} sig=${signature}`,
        };
      } catch (err) {
        const detail = err instanceof Error ? err.message : String(err);
        log.error("LIVE sell failed", { mint: intent.mint, detail });
        return { ok: false, detail: `live sell failed: ${detail}` };
      }
    },
  };
}
