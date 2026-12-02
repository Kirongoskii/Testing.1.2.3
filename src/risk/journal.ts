import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import type { RiskConfig } from "../types.js";
import { log } from "../logger.js";

export interface OpenPosition {
  mint: string;
  /** Cost basis in SOL spent on the buy. */
  amountSol: number;
  signature: string;
  openedAt: number;
  source: string;
  /** Optional raw token amount received (stringified u64) for sells. */
  tokenAmountRaw?: string;
  venue?: string;
}

export interface SellCloseResult {
  closed: boolean;
  mint: string;
  costBasisSol: number;
  proceedsSol: number;
  /** Positive when proceeds < cost basis; 0 on break-even/profit. */
  lossSol: number;
  dailyLossSol: number;
}

export interface RiskJournalSnapshot {
  /** UTC day key YYYY-MM-DD */
  dayKey: string;
  dailySpentSol: number;
  dailyLossSol: number;
  openPositions: OpenPosition[];
  /** mint → last successful buy timestamp */
  lastBuyByMint: Record<string, number>;
}

function utcDayKey(now = Date.now()): string {
  return new Date(now).toISOString().slice(0, 10);
}

function emptySnapshot(now = Date.now()): RiskJournalSnapshot {
  return {
    dayKey: utcDayKey(now),
    dailySpentSol: 0,
    dailyLossSol: 0,
    openPositions: [],
    lastBuyByMint: {},
  };
}

/**
 * In-memory risk journal with optional JSON persistence.
 * Hot-path reads are O(1) / O(open positions) — keep maxOpenPositions small.
 */
export class RiskJournal {
  private state: RiskJournalSnapshot;
  private readonly persistPath: string | null;

  constructor(opts: { journalPath?: string; initial?: RiskJournalSnapshot } = {}) {
    this.persistPath =
      opts.journalPath && opts.journalPath.trim()
        ? resolve(opts.journalPath)
        : null;
    this.state = opts.initial ?? this.loadOrEmpty();
    this.rollDayIfNeeded();
  }

  static fromConfig(risk: RiskConfig): RiskJournal {
    return new RiskJournal({ journalPath: risk.journalPath });
  }

  get snapshot(): Readonly<RiskJournalSnapshot> {
    this.rollDayIfNeeded();
    return this.state;
  }

  get dailySpentSol(): number {
    return this.snapshot.dailySpentSol;
  }

  get dailyLossSol(): number {
    return this.snapshot.dailyLossSol;
  }

  get openPositionCount(): number {
    return this.snapshot.openPositions.length;
  }

  lastBuyAt(mint: string): number | undefined {
    return this.snapshot.lastBuyByMint[mint];
  }

  hasOpenMint(mint: string): boolean {
    return this.snapshot.openPositions.some((p) => p.mint === mint);
  }

  getOpenPosition(mint: string): OpenPosition | undefined {
    return this.snapshot.openPositions.find((p) => p.mint === mint);
  }

  /** Record a successful live buy. */
  recordBuy(params: {
    mint: string;
    amountSol: number;
    signature: string;
    source: string;
    tokenAmountRaw?: string;
    venue?: string;
    at?: number;
  }): void {
    this.rollDayIfNeeded(params.at);
    const at = params.at ?? Date.now();
    this.state.dailySpentSol += params.amountSol;
    this.state.lastBuyByMint[params.mint] = at;
    this.state.openPositions.push({
      mint: params.mint,
      amountSol: params.amountSol,
      signature: params.signature,
      openedAt: at,
      source: params.source,
      tokenAmountRaw: params.tokenAmountRaw,
      venue: params.venue,
    });
    this.persist();
  }

  /**
   * Close a position from a completed sell and auto-accrue daily loss.
   * lossSol = max(0, costBasisSol - proceedsSol). Profits do not reduce dailyLoss.
   */
  recordSell(params: {
    mint: string;
    proceedsSol: number;
    at?: number;
  }): SellCloseResult {
    this.rollDayIfNeeded(params.at);
    const idx = this.state.openPositions.findIndex((p) => p.mint === params.mint);
    if (idx < 0) {
      return {
        closed: false,
        mint: params.mint,
        costBasisSol: 0,
        proceedsSol: params.proceedsSol,
        lossSol: 0,
        dailyLossSol: this.state.dailyLossSol,
      };
    }
    const [pos] = this.state.openPositions.splice(idx, 1);
    const costBasisSol = pos!.amountSol;
    const proceedsSol = Math.max(0, params.proceedsSol);
    const lossSol = Math.max(0, costBasisSol - proceedsSol);
    if (lossSol > 0) {
      this.state.dailyLossSol += lossSol;
    }
    this.persist();
    return {
      closed: true,
      mint: params.mint,
      costBasisSol,
      proceedsSol,
      lossSol,
      dailyLossSol: this.state.dailyLossSol,
    };
  }

  /**
   * Close a position and optionally record a loss (positive SOL lost).
   * Prefer `recordSell` when proceeds are known so loss is computed automatically.
   */
  closePosition(params: {
    mint: string;
    lossSol?: number;
    at?: number;
  }): boolean {
    this.rollDayIfNeeded(params.at);
    const idx = this.state.openPositions.findIndex((p) => p.mint === params.mint);
    if (idx < 0) return false;
    this.state.openPositions.splice(idx, 1);
    if (params.lossSol && params.lossSol > 0) {
      this.state.dailyLossSol += params.lossSol;
    }
    this.persist();
    return true;
  }

  /** Add to daily loss without closing (e.g. fees on failed confirmed tx). */
  recordLoss(lossSol: number, at?: number): void {
    if (!(lossSol > 0)) return;
    this.rollDayIfNeeded(at);
    this.state.dailyLossSol += lossSol;
    this.persist();
  }

  /** Test / ops helper to replace counters without touching positions. */
  replaceCounters(partial: Partial<Pick<RiskJournalSnapshot, "dailySpentSol" | "dailyLossSol">>): void {
    this.rollDayIfNeeded();
    if (typeof partial.dailySpentSol === "number") {
      this.state.dailySpentSol = partial.dailySpentSol;
    }
    if (typeof partial.dailyLossSol === "number") {
      this.state.dailyLossSol = partial.dailyLossSol;
    }
    this.persist();
  }

  private rollDayIfNeeded(now = Date.now()): void {
    const key = utcDayKey(now);
    if (this.state.dayKey === key) return;
    this.state = {
      dayKey: key,
      dailySpentSol: 0,
      dailyLossSol: 0,
      openPositions: this.state.openPositions,
      lastBuyByMint: this.state.lastBuyByMint,
    };
    this.persist();
  }

  private loadOrEmpty(): RiskJournalSnapshot {
    if (!this.persistPath || !existsSync(this.persistPath)) {
      return emptySnapshot();
    }
    try {
      const raw = JSON.parse(readFileSync(this.persistPath, "utf8")) as RiskJournalSnapshot;
      if (!raw || typeof raw !== "object") return emptySnapshot();
      return {
        dayKey: typeof raw.dayKey === "string" ? raw.dayKey : utcDayKey(),
        dailySpentSol: typeof raw.dailySpentSol === "number" ? raw.dailySpentSol : 0,
        dailyLossSol: typeof raw.dailyLossSol === "number" ? raw.dailyLossSol : 0,
        openPositions: Array.isArray(raw.openPositions) ? raw.openPositions : [],
        lastBuyByMint:
          raw.lastBuyByMint && typeof raw.lastBuyByMint === "object"
            ? raw.lastBuyByMint
            : {},
      };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      log.warn("risk journal load failed — starting empty", {
        path: this.persistPath,
        detail,
      });
      return emptySnapshot();
    }
  }

  private persist(): void {
    if (!this.persistPath) return;
    try {
      mkdirSync(dirname(this.persistPath), { recursive: true });
      writeFileSync(this.persistPath, JSON.stringify(this.state, null, 2));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      log.warn("risk journal persist failed", { path: this.persistPath, detail });
    }
  }
}
