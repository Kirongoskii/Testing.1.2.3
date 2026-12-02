import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { PublicKey } from "@solana/web3.js";
import {
  AMM_V4_MIN_LEN,
  AMM_V4_PUBKEY_OFFSET,
  decodeAmmV4PoolKeys,
  readTokenAccountAmount,
  raydiumHintsFromMeta,
  solVaultFromPoolKeys,
} from "./raydium.js";
import { evaluateLiquidityHealth } from "../risk/gates.js";

const WSOL = new PublicKey("So11111111111111111111111111111111111111112");

describe("decodeAmmV4PoolKeys", () => {
  it("reads vaults and mints from the pubkey block at offset 336", () => {
    const baseVault = PublicKey.unique();
    const quoteVault = PublicKey.unique();
    const baseMint = PublicKey.unique();
    const quoteMint = WSOL;
    const lpMint = PublicKey.unique();

    const data = Buffer.alloc(AMM_V4_MIN_LEN);
    let o = AMM_V4_PUBKEY_OFFSET;
    baseVault.toBuffer().copy(data, o);
    o += 32;
    quoteVault.toBuffer().copy(data, o);
    o += 32;
    baseMint.toBuffer().copy(data, o);
    o += 32;
    quoteMint.toBuffer().copy(data, o);
    o += 32;
    lpMint.toBuffer().copy(data, o);

    const keys = decodeAmmV4PoolKeys(data);
    assert.equal(keys.baseVault.toBase58(), baseVault.toBase58());
    assert.equal(keys.quoteVault.toBase58(), quoteVault.toBase58());
    assert.equal(keys.quoteMint.toBase58(), WSOL.toBase58());
    assert.equal(
      solVaultFromPoolKeys(keys).toBase58(),
      quoteVault.toBase58(),
    );
  });

  it("picks baseVault when base mint is WSOL", () => {
    const baseVault = PublicKey.unique();
    const quoteVault = PublicKey.unique();
    const data = Buffer.alloc(AMM_V4_MIN_LEN);
    let o = AMM_V4_PUBKEY_OFFSET;
    baseVault.toBuffer().copy(data, o);
    o += 32;
    quoteVault.toBuffer().copy(data, o);
    o += 32;
    WSOL.toBuffer().copy(data, o);
    o += 32;
    PublicKey.unique().toBuffer().copy(data, o);
    const keys = decodeAmmV4PoolKeys(data);
    assert.equal(solVaultFromPoolKeys(keys).toBase58(), baseVault.toBase58());
  });
});

describe("readTokenAccountAmount", () => {
  it("reads u64 amount at offset 64", () => {
    const data = Buffer.alloc(165);
    data.writeBigUInt64LE(42_000_000_000n, 64); // 42 SOL
    assert.equal(readTokenAccountAmount(data), 42_000_000_000n);
  });
});

describe("raydiumHintsFromMeta + collapse", () => {
  it("extracts poolId / quoteVault / baseline from intent meta", () => {
    const hints = raydiumHintsFromMeta({
      poolId: "Pool111111111111111111111111111111111111111",
      quoteVault: "Vault11111111111111111111111111111111111111",
      liquiditySol: 40,
    });
    assert.equal(hints.poolId?.startsWith("Pool"), true);
    assert.equal(hints.baselineLiquiditySol, 40);
  });

  it("flags LP withdrawal when live vault SOL collapses vs baseline", () => {
    const r = evaluateLiquidityHealth({
      minLiquiditySol: 0, // isolate collapse vs floor
      collapseBps: 5_000,
      baseline: { liquiditySol: 40 },
      current: { liquiditySol: 8 },
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "liquidity_collapse");
  });
});
