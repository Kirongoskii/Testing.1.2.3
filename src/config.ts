import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { config as loadDotenv } from "dotenv";
import type { SniperConfig } from "./types.js";

const DEFAULTS: SniperConfig = {
  rpcUrl: "https://api.mainnet-beta.solana.com",
  walletKeyPath: "./wallet.json",
  maxSolPerTrade: 0.05,
  slippageBps: 100,
  dryRun: true,
};

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined || value === "") return fallback;
  const v = value.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(v)) return true;
  if (["0", "false", "no", "off"].includes(v)) return false;
  return fallback;
}

function parseNumber(value: string | undefined, fallback: number): number {
  if (value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

function fromYamlFile(path: string): Partial<SniperConfig> {
  if (!existsSync(path)) return {};
  const raw = readFileSync(path, "utf8");
  const data = parseYaml(raw) as Record<string, unknown> | null;
  if (!data || typeof data !== "object") return {};

  const out: Partial<SniperConfig> = {};
  if (typeof data.rpcUrl === "string") out.rpcUrl = data.rpcUrl;
  if (typeof data.walletKeyPath === "string") out.walletKeyPath = data.walletKeyPath;
  if (typeof data.maxSolPerTrade === "number") out.maxSolPerTrade = data.maxSolPerTrade;
  if (typeof data.slippageBps === "number") out.slippageBps = data.slippageBps;
  if (typeof data.dryRun === "boolean") out.dryRun = data.dryRun;
  return out;
}

function fromEnv(): Partial<SniperConfig> {
  const out: Partial<SniperConfig> = {};
  if (process.env.SOLANA_RPC_URL) out.rpcUrl = process.env.SOLANA_RPC_URL;
  if (process.env.WALLET_KEY_PATH) out.walletKeyPath = process.env.WALLET_KEY_PATH;
  if (process.env.MAX_SOL_PER_TRADE !== undefined) {
    out.maxSolPerTrade = parseNumber(process.env.MAX_SOL_PER_TRADE, DEFAULTS.maxSolPerTrade);
  }
  if (process.env.SLIPPAGE_BPS !== undefined) {
    out.slippageBps = parseNumber(process.env.SLIPPAGE_BPS, DEFAULTS.slippageBps);
  }
  if (process.env.DRY_RUN !== undefined) {
    out.dryRun = parseBool(process.env.DRY_RUN, DEFAULTS.dryRun);
  }
  return out;
}

export interface LoadConfigOptions {
  /** Path to YAML config. Defaults to ./config.yaml */
  configPath?: string;
  /** CLI --dry-run / --no-dry-run override (highest priority). */
  dryRunOverride?: boolean;
}

/**
 * Load config: defaults ← YAML ← env ← CLI dry-run flag.
 * Does not read the wallet key file; only stores its path.
 */
export function loadConfig(options: LoadConfigOptions = {}): SniperConfig {
  loadDotenv({ quiet: true });

  const configPath = resolve(options.configPath ?? "config.yaml");
  const yaml = fromYamlFile(configPath);
  const env = fromEnv();

  const merged: SniperConfig = {
    ...DEFAULTS,
    ...yaml,
    ...env,
  };

  if (options.dryRunOverride !== undefined) {
    merged.dryRun = options.dryRunOverride;
  }

  if (!(merged.maxSolPerTrade > 0)) {
    throw new Error(`maxSolPerTrade must be > 0 (got ${merged.maxSolPerTrade})`);
  }
  if (!(merged.slippageBps >= 0)) {
    throw new Error(`slippageBps must be >= 0 (got ${merged.slippageBps})`);
  }
  if (!merged.rpcUrl) {
    throw new Error("rpcUrl is required (set in config.yaml or SOLANA_RPC_URL)");
  }

  return merged;
}
