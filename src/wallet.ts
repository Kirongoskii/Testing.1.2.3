import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { Keypair } from "@solana/web3.js";

/**
 * Load a Solana keypair from a JSON byte-array file (solana-keygen style).
 * Never logs or returns the secret material beyond the Keypair object.
 */
export function loadKeypair(walletKeyPath: string): Keypair {
  const path = resolve(walletKeyPath);
  if (!existsSync(path)) {
    throw new Error(
      `wallet key file not found: ${path} (set walletKeyPath / WALLET_KEY_PATH)`,
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(path, "utf8"));
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`wallet key file is not valid JSON: ${path} (${detail})`);
  }

  if (!Array.isArray(parsed) || !parsed.every((n) => typeof n === "number")) {
    throw new Error(
      `wallet key file must be a JSON array of numbers (got ${typeof parsed})`,
    );
  }

  const secret = Uint8Array.from(parsed);
  if (secret.length !== 64 && secret.length !== 32) {
    throw new Error(
      `wallet key length must be 64 (secret key) or 32 (seed); got ${secret.length}`,
    );
  }

  return secret.length === 64
    ? Keypair.fromSecretKey(secret)
    : Keypair.fromSeed(secret);
}
