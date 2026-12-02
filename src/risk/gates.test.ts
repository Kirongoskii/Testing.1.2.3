import { describe, it, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RiskConfig } from "../types.js";
import type { SwapIntent } from "../execution/types.js";
import { RiskJournal } from "./journal.js";
import {
  clearEmergencyStopCache,
  evaluateFastRiskGates,
  evaluateLiquidityHealth,
  evaluatePumpReserveGate,
  isEmergencyStopActive,
} from "./gates.js";

function risk(overrides: Partial<RiskConfig> = {}): RiskConfig {
  return {
    dailySolCap: 0.25,
    maxOpenPositions: 3,
    minLiquiditySol: 20,
    allowUnknownLiquidity: true,
    dailyLossLimitSol: 0.1,
    duplicateBuyWindowMs: 60_000,
    liquidityCollapseBps: 5_000,
    emergencyStop: false,
    emergencyStopPath: "./EMERGENCY_STOP_TEST_UNUSED",
    journalPath: "",
    ...overrides,
  };
}

function intent(partial: Partial<SwapIntent> = {}): SwapIntent {
  return {
    source: "launch",
    mint: "Mint111111111111111111111111111111111111111",
    amountSol: 0.05,
    slippageBps: 100,
    venue: "pumpfun",
    triggerSignature: "sig",
    dryRun: false,
    meta: { liquiditySol: 25 },
    ...partial,
  };
}

describe("evaluateLiquidityHealth", () => {
  it("refuses below min liquidity", () => {
    const r = evaluateLiquidityHealth({
      minLiquiditySol: 20,
      collapseBps: 5_000,
      current: { liquiditySol: 10 },
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "min_liquidity");
  });

  it("detects LP / reserve collapse vs baseline", () => {
    const r = evaluateLiquidityHealth({
      minLiquiditySol: 0,
      collapseBps: 5_000,
      baseline: { liquiditySol: 40 },
      current: { liquiditySol: 10 },
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "liquidity_collapse");
  });

  it("allows unknown liquidity when configured", () => {
    const r = evaluateLiquidityHealth({
      minLiquiditySol: 20,
      collapseBps: 5_000,
      allowUnknown: true,
    });
    assert.equal(r.ok, true);
  });
});

describe("evaluateFastRiskGates", () => {
  it("passes with defaults on a fresh journal", () => {
    const journal = new RiskJournal({ journalPath: "" });
    const r = evaluateFastRiskGates({
      risk: risk(),
      journal,
      intent: intent(),
      maxSolPerTrade: 0.05,
    });
    assert.equal(r.ok, true);
  });

  it("blocks emergency stop flag", () => {
    const journal = new RiskJournal({ journalPath: "" });
    const r = evaluateFastRiskGates({
      risk: risk({ emergencyStop: true }),
      journal,
      intent: intent(),
      maxSolPerTrade: 0.05,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "emergency_stop");
  });

  it("enforces daily SOL cap", () => {
    const journal = new RiskJournal({ journalPath: "" });
    journal.replaceCounters({ dailySpentSol: 0.22 });
    const r = evaluateFastRiskGates({
      risk: risk({ dailySolCap: 0.25 }),
      journal,
      intent: intent({ amountSol: 0.05 }),
      maxSolPerTrade: 0.05,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "daily_sol_cap");
  });

  it("enforces daily loss limit", () => {
    const journal = new RiskJournal({ journalPath: "" });
    journal.replaceCounters({ dailyLossSol: 0.1 });
    const r = evaluateFastRiskGates({
      risk: risk({ dailyLossLimitSol: 0.1 }),
      journal,
      intent: intent(),
      maxSolPerTrade: 0.05,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "daily_loss_limit");
  });

  it("enforces max open positions", () => {
    const journal = new RiskJournal({ journalPath: "" });
    for (let i = 0; i < 3; i++) {
      journal.recordBuy({
        mint: `MintOpen${i}111111111111111111111111111111111`,
        amountSol: 0.01,
        signature: `sig-${i}`,
        source: "launch",
      });
    }
    const r = evaluateFastRiskGates({
      risk: risk({ maxOpenPositions: 3 }),
      journal,
      intent: intent({ mint: "MintNew111111111111111111111111111111111111" }),
      maxSolPerTrade: 0.05,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "max_open_positions");
  });

  it("blocks duplicate mint while open / inside window", () => {
    const journal = new RiskJournal({ journalPath: "" });
    const mint = "MintDup11111111111111111111111111111111111";
    journal.recordBuy({
      mint,
      amountSol: 0.05,
      signature: "sig-1",
      source: "launch",
      at: 1_000,
    });
    const r = evaluateFastRiskGates({
      risk: risk({ duplicateBuyWindowMs: 60_000 }),
      journal,
      intent: intent({ mint }),
      maxSolPerTrade: 0.05,
      now: 1_000 + 1_000,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "duplicate_buy");
  });

  it("refuses low liquidity from intent meta", () => {
    const journal = new RiskJournal({ journalPath: "" });
    const r = evaluateFastRiskGates({
      risk: risk({ minLiquiditySol: 20 }),
      journal,
      intent: intent({ meta: { liquiditySol: 5 } }),
      maxSolPerTrade: 0.05,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "min_liquidity");
  });
});

describe("evaluatePumpReserveGate", () => {
  it("aborts when reserves collapse vs baseline meta", () => {
    const r = evaluatePumpReserveGate({
      risk: risk({ minLiquiditySol: 0, liquidityCollapseBps: 5_000 }),
      intent: intent({ meta: { liquiditySol: 40 } }),
      // 10 SOL left in real quote reserves
      realQuoteReservesLamports: 10_000_000_000n,
      complete: false,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "liquidity_collapse");
  });

  it("aborts when curve marked complete", () => {
    const r = evaluatePumpReserveGate({
      risk: risk(),
      intent: intent(),
      realQuoteReservesLamports: 50_000_000_000n,
      complete: true,
    });
    assert.equal(r.ok, false);
    assert.equal(r.code, "curve_complete");
  });
});

describe("isEmergencyStopActive file/env", () => {
  let dir: string;
  let prevEnv: string | undefined;

  beforeEach(() => {
    clearEmergencyStopCache();
    dir = mkdtempSync(join(tmpdir(), "sniper-estop-"));
    prevEnv = process.env.EMERGENCY_STOP;
    delete process.env.EMERGENCY_STOP;
  });

  afterEach(() => {
    clearEmergencyStopCache();
    rmSync(dir, { recursive: true, force: true });
    if (prevEnv === undefined) delete process.env.EMERGENCY_STOP;
    else process.env.EMERGENCY_STOP = prevEnv;
  });

  it("trips when stop file exists", () => {
    const path = join(dir, "EMERGENCY_STOP");
    writeFileSync(path, "stop\n");
    assert.equal(isEmergencyStopActive(risk({ emergencyStopPath: path })), true);
  });

  it("trips on EMERGENCY_STOP env", () => {
    process.env.EMERGENCY_STOP = "1";
    assert.equal(
      isEmergencyStopActive(risk({ emergencyStopPath: join(dir, "missing") })),
      true,
    );
  });
});
