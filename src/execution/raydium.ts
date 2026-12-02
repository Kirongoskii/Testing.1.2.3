import { Connection, PublicKey, LAMPORTS_PER_SOL } from "@solana/web3.js";
import {
  RAYDIUM_AMM_V4_PROGRAM_ID,
  RAYDIUM_CPMM_PROGRAM_ID,
} from "../launch/programs.js";
import type { LiquiditySample } from "../risk/gates.js";
import {
  evaluateLiquidityHealth,
  type GateResult,
} from "../risk/gates.js";
import type { RiskConfig } from "../types.js";
import type { SwapIntent } from "./types.js";

const WSOL_MINT = new PublicKey(
  "So11111111111111111111111111111111111111112",
);

/** Raydium AMM v4 `LIQUIDITY_STATE_LAYOUT_V4` pubkey block starts at byte 336. */
export const AMM_V4_PUBKEY_OFFSET = 336;
export const AMM_V4_MIN_LEN = 752;

export interface AmmV4PoolKeys {
  baseVault: PublicKey;
  quoteVault: PublicKey;
  baseMint: PublicKey;
  quoteMint: PublicKey;
  lpMint: PublicKey;
}

/** SPL token account: amount u64 @ offset 64. */
export function readTokenAccountAmount(data: Buffer): bigint {
  if (data.length < 72) {
    throw new Error(`token account too short (${data.length})`);
  }
  return data.readBigUInt64LE(64);
}

/** Decode Raydium AMM v4 pool vaults/mints (no full layout dependency). */
export function decodeAmmV4PoolKeys(data: Buffer): AmmV4PoolKeys {
  if (data.length < AMM_V4_MIN_LEN) {
    throw new Error(
      `raydium AMM v4 account too short (${data.length}; need ${AMM_V4_MIN_LEN})`,
    );
  }
  const o = AMM_V4_PUBKEY_OFFSET;
  return {
    baseVault: new PublicKey(data.subarray(o, o + 32)),
    quoteVault: new PublicKey(data.subarray(o + 32, o + 64)),
    baseMint: new PublicKey(data.subarray(o + 64, o + 96)),
    quoteMint: new PublicKey(data.subarray(o + 96, o + 128)),
    lpMint: new PublicKey(data.subarray(o + 128, o + 160)),
  };
}

/** Pick the vault that holds WSOL (quote or base — pools vary). */
export function solVaultFromPoolKeys(keys: AmmV4PoolKeys): PublicKey {
  if (keys.quoteMint.equals(WSOL_MINT)) return keys.quoteVault;
  if (keys.baseMint.equals(WSOL_MINT)) return keys.baseVault;
  throw new Error(
    `raydium pool is not SOL-paired (base=${keys.baseMint.toBase58()} quote=${keys.quoteMint.toBase58()})`,
  );
}

/**
 * Live SOL-side liquidity for a Raydium AMM v4 pool.
 * RPC: 1× getAccountInfo(pool) + 1× getAccountInfo(solVault) — prefetch before buy when possible.
 */
export async function fetchRaydiumAmmV4LiquiditySol(
  connection: Connection,
  poolId: PublicKey,
): Promise<LiquiditySample & { keys: AmmV4PoolKeys; solVault: PublicKey }> {
  const poolInfo = await connection.getAccountInfo(poolId, "confirmed");
  if (!poolInfo?.data) {
    throw new Error(`raydium pool account missing: ${poolId.toBase58()}`);
  }
  const owner = poolInfo.owner;
  // CPMM / CLMM use different layouts — only AMM v4 decode is supported here.
  if (!owner.equals(RAYDIUM_AMM_V4_PROGRAM_ID)) {
    const hint = owner.equals(RAYDIUM_CPMM_PROGRAM_ID) ? " (CPMM)" : "";
    throw new Error(
      `unsupported raydium program owner ${owner.toBase58()}${hint} for pool ${poolId.toBase58()} (AMM v4 decode only)`,
    );
  }

  const keys = decodeAmmV4PoolKeys(Buffer.from(poolInfo.data));
  const solVault = solVaultFromPoolKeys(keys);
  const vaultInfo = await connection.getAccountInfo(solVault, "confirmed");
  if (!vaultInfo?.data) {
    throw new Error(`raydium SOL vault missing: ${solVault.toBase58()}`);
  }
  const lamports = readTokenAccountAmount(Buffer.from(vaultInfo.data));
  return {
    liquiditySol: Number(lamports) / LAMPORTS_PER_SOL,
    lamports,
    keys,
    solVault,
  };
}

/**
 * Resolve pool id / vault hints from SwapIntent meta (detector / caller prefetch).
 */
export function raydiumHintsFromMeta(meta?: Record<string, unknown>): {
  poolId?: string;
  quoteVault?: string;
  baselineLiquiditySol?: number;
} {
  if (!meta) return {};
  const poolId =
    typeof meta.poolId === "string"
      ? meta.poolId
      : typeof meta.ammId === "string"
        ? meta.ammId
        : undefined;
  const quoteVault =
    typeof meta.quoteVault === "string"
      ? meta.quoteVault
      : typeof meta.solVault === "string"
        ? meta.solVault
        : undefined;
  const baselineLiquiditySol =
    typeof meta.liquiditySol === "number" ? meta.liquiditySol : undefined;
  return { poolId, quoteVault, baselineLiquiditySol };
}

/**
 * Live Raydium LP / reserve gate before Jupiter submit.
 * Prefers poolId decode; falls back to direct quoteVault token-account read.
 */
export async function evaluateRaydiumReserveGate(params: {
  connection: Connection;
  risk: RiskConfig;
  intent: SwapIntent;
}): Promise<GateResult> {
  const hints = raydiumHintsFromMeta(params.intent.meta);
  const baseline =
    hints.baselineLiquiditySol !== undefined
      ? { liquiditySol: hints.baselineLiquiditySol }
      : null;

  let current: LiquiditySample | null = null;

  try {
    if (hints.poolId) {
      const sample = await fetchRaydiumAmmV4LiquiditySol(
        params.connection,
        new PublicKey(hints.poolId),
      );
      current = { liquiditySol: sample.liquiditySol, lamports: sample.lamports };
    } else if (hints.quoteVault) {
      const vaultInfo = await params.connection.getAccountInfo(
        new PublicKey(hints.quoteVault),
        "confirmed",
      );
      if (!vaultInfo?.data) {
        return {
          ok: false,
          code: "raydium_vault_missing",
          detail: `raydium quoteVault missing: ${hints.quoteVault}`,
        };
      }
      const lamports = readTokenAccountAmount(Buffer.from(vaultInfo.data));
      current = {
        liquiditySol: Number(lamports) / LAMPORTS_PER_SOL,
        lamports,
      };
    }
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    // If we required a live check (pool/vault present) and RPC failed, fail closed.
    if (hints.poolId || hints.quoteVault) {
      return {
        ok: false,
        code: "raydium_reserve_rpc",
        detail: `raydium reserve fetch failed: ${detail}`,
      };
    }
  }

  return evaluateLiquidityHealth({
    minLiquiditySol: params.risk.minLiquiditySol,
    collapseBps: params.risk.liquidityCollapseBps,
    baseline,
    current,
    allowUnknown: params.risk.allowUnknownLiquidity,
  });
}
