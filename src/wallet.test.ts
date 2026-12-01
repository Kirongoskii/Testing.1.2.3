import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Keypair } from "@solana/web3.js";
import { loadKeypair } from "./wallet.js";

describe("loadKeypair", () => {
  it("loads a 64-byte secret key JSON array", () => {
    const dir = mkdtempSync(join(tmpdir(), "sniper-wallet-"));
    const path = join(dir, "wallet.json");
    try {
      const kp = Keypair.generate();
      writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)));
      const loaded = loadKeypair(path);
      assert.equal(loaded.publicKey.toBase58(), kp.publicKey.toBase58());
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("throws a clear error when the file is missing", () => {
    assert.throws(
      () => loadKeypair("./no-such-wallet-ef8c.json"),
      /wallet key file not found/,
    );
  });
});
