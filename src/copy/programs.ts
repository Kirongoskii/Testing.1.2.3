import { PublicKey } from "@solana/web3.js";
import {
  PUMP_FUN_PROGRAM_ID,
  RAYDIUM_AMM_V4_PROGRAM_ID,
  RAYDIUM_CPMM_PROGRAM_ID,
  venueForProgram,
  type LaunchVenue,
} from "../launch/programs.js";

/** Jupiter Aggregator v6 — common in copy-trade targets. */
export const JUPITER_V6_PROGRAM_ID = new PublicKey(
  "JUP6LkbZbjS1jKKwapdHNy74zcZ3tLUZoi5QNyVTaV4",
);

const DEFAULT_SWAP_PROGRAMS: PublicKey[] = [
  PUMP_FUN_PROGRAM_ID,
  RAYDIUM_AMM_V4_PROGRAM_ID,
  RAYDIUM_CPMM_PROGRAM_ID,
  JUPITER_V6_PROGRAM_ID,
];

export function defaultSwapProgramIds(): PublicKey[] {
  return [...DEFAULT_SWAP_PROGRAMS];
}

export function defaultSwapProgramIdStrings(): string[] {
  return DEFAULT_SWAP_PROGRAMS.map((p) => p.toBase58());
}

/**
 * Map a program id to a venue label for journaling.
 * Jupiter (and anything else) maps to "unknown" venue but is still copyable.
 */
export function copyVenueForProgram(programId: string): LaunchVenue | "unknown" {
  if (programId === JUPITER_V6_PROGRAM_ID.toBase58()) return "unknown";
  return venueForProgram(programId);
}
