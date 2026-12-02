import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { Connection, Keypair } from "@solana/web3.js";
import { createSellExecutor } from "./sell.js";
import { RiskJournal } from "../risk/journal.js";
import type { SniperConfig } from "../types.js";

function baseConfig(): SniperConfig {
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
      source: { kind: "mock", venues: ["pumpfun"], mockIntervalMs: 400, mockCount: 1 },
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
  };
}

describe("createSellExecutor", () => {
  it("dry-run succeeds and mentions open cost basis", async () => {
    const journal = new RiskJournal({ journalPath: "" });
    const mint = Keypair.generate().publicKey.toBase58();
    journal.recordBuy({
      mint,
      amountSol: 0.05,
      signature: "buy",
      source: "launch",
      tokenAmountRaw: "999",
    });

    const seller = createSellExecutor({
      connection: new Connection("https://api.mainnet-beta.solana.com"),
      config: baseConfig(),
      journal,
    });

    const result = await seller.execute({
      mint,
      slippageBps: 100,
      dryRun: true,
    });
    assert.equal(result.ok, true);
    assert.match(result.detail, /dry-run/);
    assert.match(result.detail, /0\.05/);
  });

  it("live path refuses under emergency stop before RPC", async () => {
    const config = baseConfig();
    config.dryRun = false;
    config.risk = { ...config.risk, emergencyStop: true, journalPath: "" };
    const seller = createSellExecutor({
      connection: new Connection("https://api.mainnet-beta.solana.com"),
      config,
      keypair: Keypair.generate(),
      journal: new RiskJournal({ journalPath: "" }),
    });
    const result = await seller.execute({
      mint: Keypair.generate().publicKey.toBase58(),
      slippageBps: 100,
      dryRun: false,
    });
    assert.equal(result.ok, false);
    assert.match(result.detail, /emergency stop/i);
  });
});
