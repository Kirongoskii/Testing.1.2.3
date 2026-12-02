import { existsSync } from "node:fs";
import { resolve } from "node:path";
import type { RiskConfig } from "../types.js";
import type { SwapIntent } from "../execution/types.js";
import type { RiskJournal } from "./journal.js";

export interface GateResult {
  ok: boolean;
  /** Stable machine-ish reason code for tests/logs. */
  code?: string;
  detail: string;
}

export interface LiquiditySample {
  /** Liquidity in SOL (quote reserves / 1e9 for Pump). */
  liquiditySol: number;
  /** Optional raw lamports for logging. */
  lamports?: bigint;
}

/** Brief cache so existsSync isn't hammered every ms; still near-instant. */
const EMERGENCY_CACHE_MS = 250;
let emergencyCache: { path: string; at: number; active: boolean } | null = null;

/**
 * O(1) emergency stop check.
 * Active if config.emergencyStop, EMERGENCY_STOP env, or stop-file exists.
 */
export function isEmergencyStopActive(risk: RiskConfig): boolean {
  if (risk.emergencyStop) return true;
  const env = process.env.EMERGENCY_STOP?.trim().toLowerCase();
  if (env && ["1", "true", "yes", "on"].includes(env)) return true;

  const path = resolve(risk.emergencyStopPath || "./EMERGENCY_STOP");
  const now = Date.now();
  if (
    emergencyCache &&
    emergencyCache.path === path &&
    now - emergencyCache.at < EMERGENCY_CACHE_MS
  ) {
    return emergencyCache.active;
  }
  const active = existsSync(path);
  emergencyCache = { path, at: now, active };
  return active;
}

/** Test helper to clear the emergency-file cache. */
export function clearEmergencyStopCache(): void {
  emergencyCache = null;
}

/**
 * Pure O(1) liquidity collapse / floor check when both sides are known.
 * No RPC — callers pass prefetched / cached samples.
 */
export function evaluateLiquidityHealth(params: {
  minLiquiditySol: number;
  collapseBps: number;
  baseline?: LiquiditySample | null;
  current?: LiquiditySample | null;
  allowUnknown?: boolean;
}): GateResult {
  const {
    minLiquiditySol,
    collapseBps,
    baseline,
    current,
    allowUnknown = true,
  } = params;

  if (minLiquiditySol > 0) {
    if (current) {
      if (current.liquiditySol < minLiquiditySol) {
        return {
          ok: false,
          code: "min_liquidity",
          detail: `liquidity ${current.liquiditySol} SOL < minLiquiditySol ${minLiquiditySol}`,
        };
      }
    } else if (baseline) {
      if (baseline.liquiditySol < minLiquiditySol) {
        return {
          ok: false,
          code: "min_liquidity",
          detail: `baseline liquidity ${baseline.liquiditySol} SOL < minLiquiditySol ${minLiquiditySol}`,
        };
      }
    } else if (!allowUnknown) {
      return {
        ok: false,
        code: "liquidity_unknown",
        detail: "liquidity unknown and allowUnknownLiquidity=false",
      };
    }
  }

  if (
    baseline &&
    current &&
    collapseBps > 0 &&
    baseline.liquiditySol > 0
  ) {
    const drop =
      ((baseline.liquiditySol - current.liquiditySol) / baseline.liquiditySol) *
      10_000;
    if (drop >= collapseBps) {
      return {
        ok: false,
        code: "liquidity_collapse",
        detail: `liquidity collapsed ${drop.toFixed(0)} bps (limit ${collapseBps}); baseline=${baseline.liquiditySol} current=${current.liquiditySol}`,
      };
    }
  }

  return { ok: true, detail: "liquidity ok" };
}

function liquidityFromMeta(intent: SwapIntent): LiquiditySample | null {
  const raw = intent.meta?.liquiditySol;
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return { liquiditySol: raw };
  }
  return null;
}

/**
 * Fast live-buy risk gates (no network I/O).
 *
 * Sync / O(1) or O(open positions):
 * - emergency stop (env + cached existsSync)
 * - maxSolPerTrade (caller also checks; included for completeness when amount passed)
 * - daily SOL cap / daily loss / max open positions / duplicate mint (journal maps)
 * - min liquidity from intent.meta (prefetched at detect/filter time)
 *
 * Async / RPC (NOT here — document for callers):
 * - Pump bonding-curve `getAccountInfo` for live reserve collapse (reuse encode fetch)
 * - Authority / mint lookups in launch filters
 * - Wallet balance check before send
 */
export function evaluateFastRiskGates(params: {
  risk: RiskConfig;
  journal: RiskJournal;
  intent: SwapIntent;
  /** Global max SOL / trade (config.maxSolPerTrade). */
  maxSolPerTrade: number;
  now?: number;
}): GateResult {
  const { risk, journal, intent, maxSolPerTrade } = params;
  const now = params.now ?? Date.now();

  if (isEmergencyStopActive(risk)) {
    return {
      ok: false,
      code: "emergency_stop",
      detail: `emergency stop active (flag/env/file ${risk.emergencyStopPath}) — live submits blocked`,
    };
  }

  if (!(intent.amountSol > 0)) {
    return { ok: false, code: "amount", detail: "amountSol must be > 0" };
  }

  if (intent.amountSol > maxSolPerTrade + 1e-12) {
    return {
      ok: false,
      code: "max_sol_per_trade",
      detail: `amountSol ${intent.amountSol} exceeds maxSolPerTrade ${maxSolPerTrade}`,
    };
  }

  if (risk.dailyLossLimitSol > 0 && journal.dailyLossSol >= risk.dailyLossLimitSol) {
    return {
      ok: false,
      code: "daily_loss_limit",
      detail: `daily loss ${journal.dailyLossSol} SOL >= dailyLossLimitSol ${risk.dailyLossLimitSol}`,
    };
  }

  if (
    risk.dailySolCap > 0 &&
    journal.dailySpentSol + intent.amountSol > risk.dailySolCap + 1e-12
  ) {
    return {
      ok: false,
      code: "daily_sol_cap",
      detail: `daily spend ${journal.dailySpentSol} + ${intent.amountSol} would exceed dailySolCap ${risk.dailySolCap}`,
    };
  }

  if (risk.maxOpenPositions > 0 && journal.openPositionCount >= risk.maxOpenPositions) {
    return {
      ok: false,
      code: "max_open_positions",
      detail: `open positions ${journal.openPositionCount} >= maxOpenPositions ${risk.maxOpenPositions}`,
    };
  }

  // Duplicate: same mint still open, or recent buy inside window.
  if (journal.hasOpenMint(intent.mint)) {
    return {
      ok: false,
      code: "duplicate_buy",
      detail: `duplicate buy refused — open position already exists for mint ${intent.mint}`,
    };
  }
  const lastAt = journal.lastBuyAt(intent.mint);
  if (lastAt !== undefined) {
    if (risk.duplicateBuyWindowMs <= 0) {
      return {
        ok: false,
        code: "duplicate_buy",
        detail: `duplicate buy refused — mint ${intent.mint} already bought (window=forever)`,
      };
    }
    const age = now - lastAt;
    if (age < risk.duplicateBuyWindowMs) {
      return {
        ok: false,
        code: "duplicate_buy",
        detail: `duplicate buy refused — mint ${intent.mint} bought ${age}ms ago (window ${risk.duplicateBuyWindowMs}ms)`,
      };
    }
  }

  const baseline = liquidityFromMeta(intent);
  const liq = evaluateLiquidityHealth({
    minLiquiditySol: risk.minLiquiditySol,
    collapseBps: 0, // collapse needs a current sample (see evaluateLiquidityHealth at encode)
    baseline,
    current: baseline,
    allowUnknown: risk.allowUnknownLiquidity,
  });
  if (!liq.ok) return liq;

  return { ok: true, detail: "risk gates passed" };
}

/**
 * Hot-path companion after Pump curve account is already fetched for encode.
 * Compares live reserves to signal baseline / min floor — no extra RPC.
 */
export function evaluatePumpReserveGate(params: {
  risk: RiskConfig;
  intent: SwapIntent;
  realQuoteReservesLamports: bigint;
  complete: boolean;
}): GateResult {
  if (params.complete) {
    return {
      ok: false,
      code: "curve_complete",
      detail: "bonding curve complete / migrated — aborting buy",
    };
  }

  const currentSol = Number(params.realQuoteReservesLamports) / 1e9;
  const current: LiquiditySample = {
    liquiditySol: currentSol,
    lamports: params.realQuoteReservesLamports,
  };
  const baseline = liquidityFromMeta(params.intent);

  return evaluateLiquidityHealth({
    minLiquiditySol: params.risk.minLiquiditySol,
    collapseBps: params.risk.liquidityCollapseBps,
    baseline,
    current,
    allowUnknown: params.risk.allowUnknownLiquidity,
  });
}
