import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair } from "@solana/web3.js";
import { createBuyExecutor } from "./buy.js";
import type { SniperConfig } from "../types.js";
import type { SwapIntent } from "./types.js";

function baseConfig(overrides: Partial<SniperConfig> = {}): SniperConfig {
  return {
    rpcUrl: "https://api.mainnet-beta.solana.com",
    walletKeyPath: "./wallet.json",
    maxSolPerTrade: 0.05,
    slippageBps: 100,
    dryRun: true,
    risk: {
      dailySolCap: 0.25,
      maxOpenPositions: 3,
      minLiquiditySol: 20,
      allowUnknownLiquidity: true,
      dailyLossLimitSol: 0.1,
      duplicateBuyWindowMs: 86_400_000,
      liquidityCollapseBps: 5_000,
      emergencyStop: false,
      emergencyStopPath: "./EMERGENCY_STOP",
      journalPath: "",
    },
    launch: {
      source: {
        kind: "mock",
        venues: ["pumpfun"],
        mockIntervalMs: 400,
        mockCount: 1,
      },
      filters: {
        requireNoMintAuthority: true,
        requireNoFreezeAuthority: true,
        minLiquiditySol: 20,
        allowUnknownLiquidity: true,
        allowUnknownAuthorities: true,
        maxNameLength: 32,
        blockNameKeywords: [],
      },
      cooldownMs: 0,
    },
    copyTrade: {
      source: { kind: "mock", mockIntervalMs: 400, mockCount: 1 },
      wallets: [],
      maxSolPerCopy: 0.05,
      maxSizeFraction: 1,
      lagMs: 0,
      requireConfirmation: false,
      confirmCommitment: "confirmed",
      tokenAllowlist: [],
      tokenBlacklist: [],
      programAllowlist: [],
      programBlacklist: [],
      cooldownMs: 0,
    },
    ...overrides,
  };
}

describe("createBuyExecutor dry-run", () => {
  it("logs success without needing a wallet or RPC send", async () => {
    const connection = new Connection("https://api.mainnet-beta.solana.com");
    const executor = createBuyExecutor({
      connection,
      config: baseConfig({ dryRun: true }),
    });

    const intent: SwapIntent = {
      source: "launch",
      mint: Keypair.generate().publicKey.toBase58(),
      amountSol: 0.01,
      slippageBps: 100,
      venue: "pumpfun",
      triggerSignature: "mock-sig",
      dryRun: true,
    };

    const result = await executor.execute(intent);
    assert.equal(result.ok, true);
    assert.match(result.detail, /dry-run/);
    assert.equal(result.signature, undefined);
  });
});

describe("createBuyExecutor live gates", () => {
  it("refuses live when wallet file is missing", async () => {
    const connection = new Connection("https://api.mainnet-beta.solana.com");
    const executor = createBuyExecutor({
      connection,
      config: baseConfig({
        dryRun: false,
        walletKeyPath: "./definitely-missing-wallet-ef8c.json",
      }),
    });

    const intent: SwapIntent = {
      source: "copy",
      mint: Keypair.generate().publicKey.toBase58(),
      amountSol: 0.01,
      slippageBps: 100,
      venue: "pumpfun",
      triggerSignature: "live-gate",
      dryRun: false,
    };

    const result = await executor.execute(intent);
    assert.equal(result.ok, false);
    assert.match(result.detail, /wallet key file not found/);
  });

  it("refuses invalid / fixture mint strings", async () => {
    const connection = new Connection("https://api.mainnet-beta.solana.com");
    const executor = createBuyExecutor({
      connection,
      config: baseConfig({ dryRun: false }),
      keypair: Keypair.generate(),
    });

    const result = await executor.execute({
      source: "launch",
      mint: "unknown-mint-fixture",
      amountSol: 0.01,
      slippageBps: 50,
      venue: "pumpfun",
      triggerSignature: "x",
      dryRun: false,
    });
    assert.equal(result.ok, false);
    assert.match(result.detail, /not a valid pubkey/);
  });

  it("refuses amount above maxSolPerTrade", async () => {
    const connection = new Connection("https://api.mainnet-beta.solana.com");
    const executor = createBuyExecutor({
      connection,
      config: baseConfig({ dryRun: false, maxSolPerTrade: 0.05 }),
      keypair: Keypair.generate(),
    });

    const result = await executor.execute({
      source: "launch",
      mint: Keypair.generate().publicKey.toBase58(),
      amountSol: 1,
      slippageBps: 50,
      venue: "raydium",
      triggerSignature: "x",
      dryRun: false,
      meta: { liquiditySol: 50 },
    });
    assert.equal(result.ok, false);
    assert.match(result.detail, /exceeds maxSolPerTrade/);
  });

  it("refuses when emergency stop is armed", async () => {
    const connection = new Connection("https://api.mainnet-beta.solana.com");
    const executor = createBuyExecutor({
      connection,
      config: baseConfig({
        dryRun: false,
        risk: {
          ...baseConfig().risk,
          emergencyStop: true,
          journalPath: "",
        },
      }),
      keypair: Keypair.generate(),
    });

    const result = await executor.execute({
      source: "launch",
      mint: Keypair.generate().publicKey.toBase58(),
      amountSol: 0.01,
      slippageBps: 50,
      venue: "pumpfun",
      triggerSignature: "x",
      dryRun: false,
      meta: { liquiditySol: 50 },
    });
    assert.equal(result.ok, false);
    assert.match(result.detail, /emergency stop/i);
  });
});
