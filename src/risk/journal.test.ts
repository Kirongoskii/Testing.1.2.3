import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RiskJournal } from "./journal.js";

describe("RiskJournal recordSell auto daily-loss", () => {
  it("accrues loss when proceeds < cost basis and closes the position", () => {
    const journal = new RiskJournal({ journalPath: "" });
    journal.recordBuy({
      mint: "MintSell111111111111111111111111111111111",
      amountSol: 0.05,
      signature: "buy-sig",
      source: "launch",
      tokenAmountRaw: "1000",
    });
    assert.equal(journal.openPositionCount, 1);

    const closed = journal.recordSell({
      mint: "MintSell111111111111111111111111111111111",
      proceedsSol: 0.02,
    });

    assert.equal(closed.closed, true);
    assert.equal(closed.costBasisSol, 0.05);
    assert.equal(closed.proceedsSol, 0.02);
    assert.ok(Math.abs(closed.lossSol - 0.03) < 1e-12);
    assert.ok(Math.abs(journal.dailyLossSol - 0.03) < 1e-12);
    assert.equal(journal.openPositionCount, 0);
    assert.equal(journal.hasOpenMint("MintSell111111111111111111111111111111111"), false);
  });

  it("records zero loss on profitable sells (does not reduce dailyLoss)", () => {
    const journal = new RiskJournal({ journalPath: "" });
    journal.replaceCounters({ dailyLossSol: 0.04 });
    journal.recordBuy({
      mint: "MintWin1111111111111111111111111111111111",
      amountSol: 0.05,
      signature: "buy-sig",
      source: "copy",
    });
    const closed = journal.recordSell({
      mint: "MintWin1111111111111111111111111111111111",
      proceedsSol: 0.12,
    });
    assert.equal(closed.lossSol, 0);
    assert.equal(journal.dailyLossSol, 0.04);
  });

  it("returns closed=false when mint has no open position", () => {
    const journal = new RiskJournal({ journalPath: "" });
    const closed = journal.recordSell({
      mint: "MissingMint11111111111111111111111111111",
      proceedsSol: 0.01,
    });
    assert.equal(closed.closed, false);
    assert.equal(journal.dailyLossSol, 0);
  });
});
