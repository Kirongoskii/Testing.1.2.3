import { Connection, PublicKey } from "@solana/web3.js";
import type { LaunchCandidate } from "../execution/types.js";
import type { LaunchFiltersConfig } from "../types.js";
import { log } from "../logger.js";

export interface FilterResult {
  pass: boolean;
  reasons: string[];
}

/**
 * Apply configurable heuristics to a launch candidate.
 * Mint/freeze authority checks hit RPC when require* flags are on;
 * mock/fixture candidates may already carry authority hints in `raw`.
 */
export async function applyLaunchFilters(
  connection: Connection,
  candidate: LaunchCandidate,
  filters: LaunchFiltersConfig,
): Promise<FilterResult> {
  const reasons: string[] = [];

  const name = (candidate.name ?? "").toLowerCase();
  const symbol = (candidate.symbol ?? "").toLowerCase();

  if (filters.maxNameLength > 0 && name.length > filters.maxNameLength) {
    reasons.push(`name length ${name.length} > maxNameLength ${filters.maxNameLength}`);
  }

  for (const kw of filters.blockNameKeywords) {
    const needle = kw.toLowerCase();
    if (!needle) continue;
    if (name.includes(needle) || symbol.includes(needle)) {
      reasons.push(`blocked keyword "${kw}" in name/symbol`);
    }
  }

  if (
    filters.minLiquiditySol > 0 &&
    candidate.liquiditySol !== undefined &&
    candidate.liquiditySol < filters.minLiquiditySol
  ) {
    reasons.push(
      `liquidity ${candidate.liquiditySol} SOL < minLiquiditySol ${filters.minLiquiditySol}`,
    );
  }

  // When liquidity is required but unknown, fail closed unless skipUnknownLiquidity.
  if (
    filters.minLiquiditySol > 0 &&
    candidate.liquiditySol === undefined &&
    !filters.allowUnknownLiquidity
  ) {
    reasons.push("liquidity unknown and allowUnknownLiquidity=false");
  }

  const needMintAuth = filters.requireNoMintAuthority;
  const needFreezeAuth = filters.requireNoFreezeAuthority;

  if (needMintAuth || needFreezeAuth) {
    const auth = await resolveAuthorities(connection, candidate);
    if (auth === null) {
      if (!filters.allowUnknownAuthorities) {
        reasons.push("mint/freeze authority unknown and allowUnknownAuthorities=false");
      }
    } else {
      if (needMintAuth && auth.mintAuthority !== null) {
        reasons.push(`mint authority still set (${auth.mintAuthority})`);
      }
      if (needFreezeAuth && auth.freezeAuthority !== null) {
        reasons.push(`freeze authority still set (${auth.freezeAuthority})`);
      }
    }
  }

  return { pass: reasons.length === 0, reasons };
}

interface Authorities {
  mintAuthority: string | null;
  freezeAuthority: string | null;
}

async function resolveAuthorities(
  connection: Connection,
  candidate: LaunchCandidate,
): Promise<Authorities | null> {
  const raw = candidate.raw;
  if (
    raw &&
    ("mintAuthority" in raw || "freezeAuthority" in raw)
  ) {
    return {
      mintAuthority:
        raw.mintAuthority === null || raw.mintAuthority === undefined
          ? null
          : String(raw.mintAuthority),
      freezeAuthority:
        raw.freezeAuthority === null || raw.freezeAuthority === undefined
          ? null
          : String(raw.freezeAuthority),
    };
  }

  try {
    const mint = new PublicKey(candidate.mint);
    const info = await connection.getParsedAccountInfo(mint, "confirmed");
    const data = info.value?.data;
    if (!data || typeof data === "string" || Buffer.isBuffer(data)) {
      return null;
    }
    const parsed = data as {
      parsed?: {
        info?: {
          mintAuthority?: string | null;
          freezeAuthority?: string | null;
        };
      };
    };
    const infoParsed = parsed.parsed?.info;
    if (!infoParsed) return null;
    return {
      mintAuthority: infoParsed.mintAuthority ?? null,
      freezeAuthority: infoParsed.freezeAuthority ?? null,
    };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    log.debug("authority lookup failed", { mint: candidate.mint, detail });
    return null;
  }
}
