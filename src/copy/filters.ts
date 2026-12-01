import type { CopySignal } from "../execution/types.js";
import type { CopyTradeConfig, SniperConfig } from "../types.js";
import { defaultSwapProgramIdStrings } from "./programs.js";

export interface CopyFilterResult {
  pass: boolean;
  reasons: string[];
}

/**
 * Apply wallet/token/program filters to a detected copy signal.
 * Size capping is separate — see {@link computeMirrorAmountSol}.
 */
export function applyCopyFilters(
  signal: CopySignal,
  copy: CopyTradeConfig,
): CopyFilterResult {
  const reasons: string[] = [];

  const wallets = new Set(copy.wallets.map((w) => w.trim()).filter(Boolean));
  // Mock fixtures may use synthetic wallets; only enforce allowlist when configured.
  if (wallets.size > 0 && !wallets.has(signal.sourceWallet)) {
    reasons.push(`source wallet ${signal.sourceWallet} not in allowlist`);
  }

  const mint = signal.mint.trim();
  if (!mint || mint.startsWith("unknown-")) {
    reasons.push("mint unresolved");
  }

  const blacklist = new Set(copy.tokenBlacklist.map((m) => m.trim()).filter(Boolean));
  if (blacklist.has(mint)) {
    reasons.push(`mint ${mint} is blacklisted`);
  }

  const allowlist = copy.tokenAllowlist.map((m) => m.trim()).filter(Boolean);
  if (allowlist.length > 0 && !allowlist.includes(mint)) {
    reasons.push(`mint ${mint} not in token allowlist`);
  }

  const programBlacklist = new Set(
    copy.programBlacklist.map((p) => p.trim()).filter(Boolean),
  );
  if (signal.programId && programBlacklist.has(signal.programId)) {
    reasons.push(`program ${signal.programId} is blacklisted`);
  }

  const programAllow = copy.programAllowlist.map((p) => p.trim()).filter(Boolean);
  const effectiveAllow =
    programAllow.length > 0 ? programAllow : defaultSwapProgramIdStrings();
  if (signal.programId && !effectiveAllow.includes(signal.programId)) {
    reasons.push(`program ${signal.programId} not in program allowlist`);
  }

  if (!(signal.sourceAmountSol > 0)) {
    reasons.push(`sourceAmountSol must be > 0 (got ${signal.sourceAmountSol})`);
  }

  return { pass: reasons.length === 0, reasons };
}

/**
 * Cap mirrored size: min(maxSolPerTrade, maxSolPerCopy, source * fraction).
 */
export function computeMirrorAmountSol(
  signal: CopySignal,
  config: SniperConfig,
): number {
  const fraction = Math.min(Math.max(config.copyTrade.maxSizeFraction, 0), 1);
  const fromSource = signal.sourceAmountSol * fraction;
  const capped = Math.min(
    config.maxSolPerTrade,
    config.copyTrade.maxSolPerCopy,
    fromSource,
  );
  // Guard floating noise
  return Math.max(0, Number(capped.toFixed(9)));
}
