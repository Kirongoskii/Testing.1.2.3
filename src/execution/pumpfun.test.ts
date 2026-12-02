import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import { TOKEN_PROGRAM_ID } from "@solana/spl-token";
import {
  BUY_EXACT_SOL_IN_DISC,
  PUMP_GLOBAL_PDA,
  applySlippageMinOut,
  bondingCurvePda,
  buildPumpBuyExactSolInIxs,
  decodeBondingCurve,
  decodePumpGlobal,
  encodeBuyExactSolInData,
  feeConfigPda,
  quoteTokensOutForSolIn,
  u64le,
} from "./pumpfun.js";
import { PUMP_FUN_PROGRAM_ID } from "../launch/programs.js";

describe("pumpfun PDAs", () => {
  it("derives well-known global PDA", () => {
    assert.equal(
      PUMP_GLOBAL_PDA.toBase58(),
      "4wTV1YmiEkRvAtNtsSGPtUrqRYQMe5SKy2uB4Jjaxnjf",
    );
  });

  it("derives bonding-curve PDA from mint", () => {
    const mint = PublicKey.unique();
    const curve = bondingCurvePda(mint);
    const [expected] = PublicKey.findProgramAddressSync(
      [Buffer.from("bonding-curve"), mint.toBuffer()],
      PUMP_FUN_PROGRAM_ID,
    );
    assert.equal(curve.toBase58(), expected.toBase58());
  });

  it("derives fee_config on fee program with pump program id seed", () => {
    const pda = feeConfigPda();
    assert.ok(pda.toBase58().length > 30);
  });
});

describe("encodeBuyExactSolInData", () => {
  it("prefixes discriminator and packs u64 args + OptionBool", () => {
    const data = encodeBuyExactSolInData({
      spendableSolIn: 50_000_000n, // 0.05 SOL
      minTokensOut: 1_234_567n,
      trackVolume: false,
    });
    assert.equal(data.length, 8 + 8 + 8 + 1);
    assert.ok(data.subarray(0, 8).equals(BUY_EXACT_SOL_IN_DISC));
    assert.equal(data.readBigUInt64LE(8), 50_000_000n);
    assert.equal(data.readBigUInt64LE(16), 1_234_567n);
    assert.equal(data[24], 0);
  });

  it("sets track_volume byte when true", () => {
    const data = encodeBuyExactSolInData({
      spendableSolIn: 1n,
      minTokensOut: 1n,
      trackVolume: true,
    });
    assert.equal(data[24], 1);
  });
});

describe("quoteTokensOutForSolIn", () => {
  it("matches IDL integer formula on a fixture curve", () => {
    // Classic-ish virtual reserves: 1e9 SOL virtual, large token virtual.
    const virtualQuoteReserves = 30_000_000_000n; // 30 SOL
    const virtualTokenReserves = 1_073_000_000_000_000n;
    const spendableSolIn = 50_000_000n; // 0.05 SOL
    const protocolFeeBps = 100n;
    const creatorFeeBps = 0n;

    const out = quoteTokensOutForSolIn({
      spendableSolIn,
      virtualTokenReserves,
      virtualQuoteReserves,
      protocolFeeBps,
      creatorFeeBps,
    });

    // Manual: net = floor(5e7 * 10000 / 10100) = 49504950
    // tokens = floor((49504950-1) * vtok / (vsol + 49504950 - 1))
    const net = (spendableSolIn * 10_000n) / (10_000n + 100n);
    const expected =
      ((net - 1n) * virtualTokenReserves) / (virtualQuoteReserves + net - 1n);
    assert.equal(out, expected);
    assert.ok(out > 0n);
  });

  it("returns 0 for tiny spendable", () => {
    assert.equal(
      quoteTokensOutForSolIn({
        spendableSolIn: 1n,
        virtualTokenReserves: 1_000_000n,
        virtualQuoteReserves: 1_000_000n,
        protocolFeeBps: 100n,
        creatorFeeBps: 0n,
      }),
      0n,
    );
  });
});

describe("applySlippageMinOut", () => {
  it("reduces expected out by slippage bps", () => {
    assert.equal(applySlippageMinOut(10_000n, 100), 9_900n); // 1%
    assert.equal(applySlippageMinOut(10_000n, 0), 10_000n);
    assert.equal(applySlippageMinOut(0n, 100), 1n);
  });
});

describe("account decoders", () => {
  it("decodes a minimal BondingCurve fixture buffer", () => {
    const creator = PublicKey.unique();
    const buf = Buffer.alloc(8 + 8 * 5 + 1 + 32 + 2 + 32);
    let o = 8;
    buf.writeBigUInt64LE(1_000_000n, o);
    o += 8;
    buf.writeBigUInt64LE(2_000_000n, o);
    o += 8;
    buf.writeBigUInt64LE(900_000n, o);
    o += 8;
    buf.writeBigUInt64LE(100_000n, o);
    o += 8;
    buf.writeBigUInt64LE(1_000_000_000n, o);
    o += 8;
    buf[o++] = 0; // complete
    creator.toBuffer().copy(buf, o);
    o += 32;
    buf[o++] = 0; // mayhem
    buf[o++] = 0; // cashback
    PublicKey.default.toBuffer().copy(buf, o);

    const curve = decodeBondingCurve(buf);
    assert.equal(curve.virtualTokenReserves, 1_000_000n);
    assert.equal(curve.virtualQuoteReserves, 2_000_000n);
    assert.equal(curve.complete, false);
    assert.equal(curve.creator.toBase58(), creator.toBase58());
    assert.ok(curve.quoteMint.equals(PublicKey.default));
  });

  it("decodes fee_recipient from a Global fixture buffer", () => {
    const feeRecipient = PublicKey.unique();
    // Enough bytes through creator_fee_basis_points + fee_recipients padding.
    const buf = Buffer.alloc(8 + 1 + 32 + 32 + 8 * 4 + 8 + 32 + 1 + 8 + 8 + 7 * 32 + 32 + 32 + 1 + 32 + 32 + 1);
    let o = 8;
    buf[o++] = 1; // initialized
    PublicKey.unique().toBuffer().copy(buf, o); // authority
    o += 32;
    feeRecipient.toBuffer().copy(buf, o);
    o += 32;
    for (let i = 0; i < 4; i++) {
      buf.writeBigUInt64LE(0n, o);
      o += 8;
    }
    buf.writeBigUInt64LE(95n, o); // fee_basis_points
    o += 8;
    PublicKey.unique().toBuffer().copy(buf, o); // withdraw
    o += 32;
    buf[o++] = 1; // enable_migrate
    buf.writeBigUInt64LE(0n, o);
    o += 8;
    buf.writeBigUInt64LE(30n, o); // creator fee bps
    o += 8;
    o += 7 * 32;
    o += 32;
    o += 32;
    buf[o++] = 1;
    o += 32;
    const reserved = PublicKey.unique();
    reserved.toBuffer().copy(buf, o);

    const global = decodePumpGlobal(buf);
    assert.equal(global.feeRecipient.toBase58(), feeRecipient.toBase58());
    assert.equal(global.feeBasisPoints, 95n);
    assert.equal(global.creatorFeeBasisPoints, 30n);
  });
});

describe("buildPumpBuyExactSolInIxs", () => {
  it("emits ATA create + buy with 16 accounts and correct program", () => {
    const mint = PublicKey.unique();
    const user = PublicKey.unique();
    const feeRecipient = PublicKey.unique();
    const creator = PublicKey.unique();

    const ixs = buildPumpBuyExactSolInIxs({
      mint,
      user,
      feeRecipient,
      creator,
      tokenProgram: TOKEN_PROGRAM_ID,
      spendableSolIn: 10_000_000n,
      minTokensOut: 100n,
    });

    assert.equal(ixs.length, 2);
    const buy = ixs[1]!;
    assert.equal(buy.programId.toBase58(), PUMP_FUN_PROGRAM_ID.toBase58());
    assert.equal(buy.keys.length, 16);
    assert.ok(buy.data.subarray(0, 8).equals(BUY_EXACT_SOL_IN_DISC));
    assert.ok(u64le(10_000_000n).equals(buy.data.subarray(8, 16)));
  });
});
