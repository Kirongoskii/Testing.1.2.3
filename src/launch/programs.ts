import { PublicKey } from "@solana/web3.js";

/** Well-known Solana program IDs used for launch detection. */
export const PUMP_FUN_PROGRAM_ID = new PublicKey(
  "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
);

/** Raydium AMM V4 — pool creation / swaps. */
export const RAYDIUM_AMM_V4_PROGRAM_ID = new PublicKey(
  "675kPX9MHTjS2zt1qfr1NYHuzeLXfQM9H24wFSUt1Mp8",
);

/** Raydium CPMM. */
export const RAYDIUM_CPMM_PROGRAM_ID = new PublicKey(
  "CPMMoo8L3F4NbTegBCKVNunggL7H1ZpdTHKxQB5qKP1C",
);

export type LaunchVenue = "pumpfun" | "raydium";

export function programIdsForVenues(venues: LaunchVenue[]): PublicKey[] {
  const ids: PublicKey[] = [];
  if (venues.includes("pumpfun")) {
    ids.push(PUMP_FUN_PROGRAM_ID);
  }
  if (venues.includes("raydium")) {
    ids.push(RAYDIUM_AMM_V4_PROGRAM_ID, RAYDIUM_CPMM_PROGRAM_ID);
  }
  return ids;
}

export function venueForProgram(programId: string): LaunchVenue | "unknown" {
  if (programId === PUMP_FUN_PROGRAM_ID.toBase58()) return "pumpfun";
  if (
    programId === RAYDIUM_AMM_V4_PROGRAM_ID.toBase58() ||
    programId === RAYDIUM_CPMM_PROGRAM_ID.toBase58()
  ) {
    return "raydium";
  }
  return "unknown";
}
