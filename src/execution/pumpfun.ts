import {
  PublicKey,
  SystemProgram,
  TransactionInstruction,
} from "@solana/web3.js";
import {
  ASSOCIATED_TOKEN_PROGRAM_ID,
  TOKEN_2022_PROGRAM_ID,
  TOKEN_PROGRAM_ID,
  createAssociatedTokenAccountIdempotentInstruction,
  getAssociatedTokenAddressSync,
} from "@solana/spl-token";
import { PUMP_FUN_PROGRAM_ID } from "../launch/programs.js";

/** Pump Fees program used by modern buy / buy_exact_sol_in accounts. */
export const PUMP_FEE_PROGRAM_ID = new PublicKey(
  "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ",
);

/** Well-known global PDA (seeds ["global"]). */
export const PUMP_GLOBAL_PDA = PublicKey.findProgramAddressSync(
  [Buffer.from("global")],
  PUMP_FUN_PROGRAM_ID,
)[0];

/** buy_exact_sol_in discriminator (sha256("global:buy_exact_sol_in")[0..8]). */
export const BUY_EXACT_SOL_IN_DISC = Buffer.from([
  56, 252, 116, 8, 158, 223, 205, 95,
]);

const WSOL_MINT = new PublicKey(
  "So11111111111111111111111111111111111111112",
);

export interface PumpGlobal {
  feeRecipient: PublicKey;
  feeBasisPoints: bigint;
  creatorFeeBasisPoints: bigint;
  reservedFeeRecipient: PublicKey;
  mayhemModeEnabled: boolean;
}

export interface PumpBondingCurve {
  virtualTokenReserves: bigint;
  virtualQuoteReserves: bigint;
  realTokenReserves: bigint;
  realQuoteReserves: bigint;
  tokenTotalSupply: bigint;
  complete: boolean;
  creator: PublicKey;
  isMayhemMode: boolean;
  isCashbackCoin: boolean;
  /** Pubkey.default means native SOL-paired (legacy). */
  quoteMint: PublicKey;
}

export function u64le(n: bigint | number): Buffer {
  const b = Buffer.alloc(8);
  b.writeBigUInt64LE(typeof n === "bigint" ? n : BigInt(n));
  return b;
}

export function readU64LE(buf: Buffer, offset: number): bigint {
  return buf.readBigUInt64LE(offset);
}

export function bondingCurvePda(mint: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("bonding-curve"), mint.toBuffer()],
    PUMP_FUN_PROGRAM_ID,
  )[0];
}

export function eventAuthorityPda(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("__event_authority")],
    PUMP_FUN_PROGRAM_ID,
  )[0];
}

export function creatorVaultPda(creator: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("creator-vault"), creator.toBuffer()],
    PUMP_FUN_PROGRAM_ID,
  )[0];
}

export function globalVolumeAccumulatorPda(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("global_volume_accumulator")],
    PUMP_FUN_PROGRAM_ID,
  )[0];
}

export function userVolumeAccumulatorPda(user: PublicKey): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("user_volume_accumulator"), user.toBuffer()],
    PUMP_FUN_PROGRAM_ID,
  )[0];
}

export function feeConfigPda(): PublicKey {
  return PublicKey.findProgramAddressSync(
    [Buffer.from("fee_config"), PUMP_FUN_PROGRAM_ID.toBuffer()],
    PUMP_FEE_PROGRAM_ID,
  )[0];
}

/**
 * Decode Pump Global account (after 8-byte Anchor discriminator).
 * Layout matches pump-public-docs IDL `Global`.
 */
export function decodePumpGlobal(data: Buffer): PumpGlobal {
  if (data.length < 162) {
    throw new Error(`pump global account too short (${data.length} bytes)`);
  }
  let o = 8; // skip discriminator
  o += 1; // initialized
  o += 32; // authority
  const feeRecipient = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  o += 8; // initial_virtual_token_reserves
  o += 8; // initial_virtual_sol_reserves
  o += 8; // initial_real_token_reserves
  o += 8; // token_total_supply
  const feeBasisPoints = readU64LE(data, o);
  o += 8;
  o += 32; // withdraw_authority
  o += 1; // enable_migrate
  o += 8; // pool_migration_fee
  const creatorFeeBasisPoints = readU64LE(data, o);
  o += 8;
  o += 7 * 32; // fee_recipients[7]
  o += 32; // set_creator_authority
  o += 32; // admin_set_creator_authority
  o += 1; // create_v2_enabled
  o += 32; // whitelist_pda
  const reservedFeeRecipient =
    data.length >= o + 32
      ? new PublicKey(data.subarray(o, o + 32))
      : feeRecipient;
  o += 32;
  const mayhemModeEnabled = data.length > o ? data[o] === 1 : false;

  return {
    feeRecipient,
    feeBasisPoints,
    creatorFeeBasisPoints,
    reservedFeeRecipient,
    mayhemModeEnabled,
  };
}

/**
 * Decode BondingCurve account (after discriminator).
 * Supports legacy short accounts (through creator) and newer fields.
 */
export function decodeBondingCurve(data: Buffer): PumpBondingCurve {
  if (data.length < 81) {
    throw new Error(`bonding curve account too short (${data.length} bytes)`);
  }
  let o = 8;
  const virtualTokenReserves = readU64LE(data, o);
  o += 8;
  const virtualQuoteReserves = readU64LE(data, o);
  o += 8;
  const realTokenReserves = readU64LE(data, o);
  o += 8;
  const realQuoteReserves = readU64LE(data, o);
  o += 8;
  const tokenTotalSupply = readU64LE(data, o);
  o += 8;
  const complete = data[o] === 1;
  o += 1;
  const creator = new PublicKey(data.subarray(o, o + 32));
  o += 32;
  const isMayhemMode = data.length > o ? data[o] === 1 : false;
  o += 1;
  const isCashbackCoin = data.length > o ? data[o] === 1 : false;
  o += 1;
  const quoteMint =
    data.length >= o + 32
      ? new PublicKey(data.subarray(o, o + 32))
      : PublicKey.default;

  return {
    virtualTokenReserves,
    virtualQuoteReserves,
    realTokenReserves,
    realQuoteReserves,
    tokenTotalSupply,
    complete,
    creator,
    isMayhemMode,
    isCashbackCoin,
    quoteMint,
  };
}

function ceilDiv(a: bigint, b: bigint): bigint {
  if (b <= 0n) throw new Error("division by zero");
  return (a + b - 1n) / b;
}

/**
 * Quote tokens out for a spendable SOL budget (lamports), matching Pump IDL docs.
 */
export function quoteTokensOutForSolIn(params: {
  spendableSolIn: bigint;
  virtualTokenReserves: bigint;
  virtualQuoteReserves: bigint;
  protocolFeeBps: bigint;
  creatorFeeBps: bigint;
}): bigint {
  const {
    spendableSolIn,
    virtualTokenReserves,
    virtualQuoteReserves,
    protocolFeeBps,
    creatorFeeBps,
  } = params;

  if (spendableSolIn <= 1n) return 0n;
  if (virtualTokenReserves <= 0n || virtualQuoteReserves <= 0n) return 0n;

  const totalFeeBps = protocolFeeBps + creatorFeeBps;
  let netSol = (spendableSolIn * 10_000n) / (10_000n + totalFeeBps);
  const fees =
    ceilDiv(netSol * protocolFeeBps, 10_000n) +
    ceilDiv(netSol * creatorFeeBps, 10_000n);
  if (netSol + fees > spendableSolIn) {
    netSol = netSol - (netSol + fees - spendableSolIn);
  }
  if (netSol <= 1n) return 0n;

  return (
    ((netSol - 1n) * virtualTokenReserves) /
    (virtualQuoteReserves + netSol - 1n)
  );
}

export function applySlippageMinOut(
  expectedOut: bigint,
  slippageBps: number,
): bigint {
  if (expectedOut <= 0n) return 1n;
  if (!(slippageBps >= 0)) return 1n;
  const kept = 10_000n - BigInt(Math.min(10_000, Math.floor(slippageBps)));
  const minOut = (expectedOut * kept) / 10_000n;
  return minOut > 0n ? minOut : 1n;
}

/** Encode buy_exact_sol_in instruction data (discriminator + args). */
export function encodeBuyExactSolInData(params: {
  spendableSolIn: bigint;
  minTokensOut: bigint;
  trackVolume?: boolean;
}): Buffer {
  return Buffer.concat([
    BUY_EXACT_SOL_IN_DISC,
    u64le(params.spendableSolIn),
    u64le(params.minTokensOut),
    // OptionBool is a Borsh struct { bool } → single byte
    Buffer.from([params.trackVolume ? 1 : 0]),
  ]);
}

export function isSolPairedCurve(curve: PumpBondingCurve): boolean {
  return (
    curve.quoteMint.equals(PublicKey.default) ||
    curve.quoteMint.equals(WSOL_MINT)
  );
}

export function pickFeeRecipient(
  global: PumpGlobal,
  curve: PumpBondingCurve,
): PublicKey {
  if (curve.isMayhemMode || global.mayhemModeEnabled) {
    return global.reservedFeeRecipient;
  }
  return global.feeRecipient;
}

export function resolveTokenProgram(mintOwner: PublicKey): PublicKey {
  if (mintOwner.equals(TOKEN_2022_PROGRAM_ID)) return TOKEN_2022_PROGRAM_ID;
  return TOKEN_PROGRAM_ID;
}

export interface BuildPumpBuyExactSolInParams {
  mint: PublicKey;
  user: PublicKey;
  feeRecipient: PublicKey;
  creator: PublicKey;
  tokenProgram: PublicKey;
  spendableSolIn: bigint;
  minTokensOut: bigint;
  trackVolume?: boolean;
  /** When false, skip create-ATA ix (caller already knows ATA exists). */
  createAtaIfMissing?: boolean;
}

/**
 * Build [optional ATA create] + buy_exact_sol_in instructions for a SOL-paired curve.
 */
export function buildPumpBuyExactSolInIxs(
  params: BuildPumpBuyExactSolInParams,
): TransactionInstruction[] {
  const {
    mint,
    user,
    feeRecipient,
    creator,
    tokenProgram,
    spendableSolIn,
    minTokensOut,
    trackVolume = false,
    createAtaIfMissing = true,
  } = params;

  const bondingCurve = bondingCurvePda(mint);
  const associatedBondingCurve = getAssociatedTokenAddressSync(
    mint,
    bondingCurve,
    true,
    tokenProgram,
  );
  const associatedUser = getAssociatedTokenAddressSync(
    mint,
    user,
    false,
    tokenProgram,
  );

  const ixs: TransactionInstruction[] = [];
  if (createAtaIfMissing) {
    ixs.push(
      createAssociatedTokenAccountIdempotentInstruction(
        user,
        associatedUser,
        user,
        mint,
        tokenProgram,
        ASSOCIATED_TOKEN_PROGRAM_ID,
      ),
    );
  }

  const data = encodeBuyExactSolInData({
    spendableSolIn,
    minTokensOut,
    trackVolume,
  });

  ixs.push(
    new TransactionInstruction({
      programId: PUMP_FUN_PROGRAM_ID,
      keys: [
        { pubkey: PUMP_GLOBAL_PDA, isSigner: false, isWritable: false },
        { pubkey: feeRecipient, isSigner: false, isWritable: true },
        { pubkey: mint, isSigner: false, isWritable: false },
        { pubkey: bondingCurve, isSigner: false, isWritable: true },
        { pubkey: associatedBondingCurve, isSigner: false, isWritable: true },
        { pubkey: associatedUser, isSigner: false, isWritable: true },
        { pubkey: user, isSigner: true, isWritable: true },
        { pubkey: SystemProgram.programId, isSigner: false, isWritable: false },
        { pubkey: tokenProgram, isSigner: false, isWritable: false },
        { pubkey: creatorVaultPda(creator), isSigner: false, isWritable: true },
        { pubkey: eventAuthorityPda(), isSigner: false, isWritable: false },
        { pubkey: PUMP_FUN_PROGRAM_ID, isSigner: false, isWritable: false },
        {
          pubkey: globalVolumeAccumulatorPda(),
          isSigner: false,
          isWritable: false,
        },
        {
          pubkey: userVolumeAccumulatorPda(user),
          isSigner: false,
          isWritable: true,
        },
        { pubkey: feeConfigPda(), isSigner: false, isWritable: false },
        { pubkey: PUMP_FEE_PROGRAM_ID, isSigner: false, isWritable: false },
      ],
      data,
    }),
  );

  return ixs;
}
