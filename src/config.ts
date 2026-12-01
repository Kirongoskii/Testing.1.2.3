import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { config as loadDotenv } from "dotenv";
import type {
  LaunchConfig,
  LaunchFiltersConfig,
  LaunchSourceConfig,
  LaunchSourceKind,
  LaunchVenueConfig,
  SniperConfig,
} from "./types.js";

const DEFAULT_FILTERS: LaunchFiltersConfig = {
  requireNoMintAuthority: true,
  requireNoFreezeAuthority: true,
  minLiquiditySol: 0,
  allowUnknownLiquidity: true,
  allowUnknownAuthorities: true,
  maxNameLength: 32,
  blockNameKeywords: ["rug", "scam"],
};

const DEFAULT_SOURCE: LaunchSourceConfig = {
  kind: "mock",
  venues: ["pumpfun", "raydium"],
  mockIntervalMs: 400,
  mockCount: 3,
};

const DEFAULT_LAUNCH: LaunchConfig = {
  source: DEFAULT_SOURCE,
  filters: DEFAULT_FILTERS,
  /** 0 in defaults so mock demos show multiple buys; raise for live ops. */
  cooldownMs: 0,
};

const DEFAULTS: SniperConfig = {
  rpcUrl: "https://api.mainnet-beta.solana.com",
  walletKeyPath: "./wallet.json",
  maxSolPerTrade: 0.05,
  slippageBps: 100,
  dryRun: true,
  launch: DEFAULT_LAUNCH,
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

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function parseVenues(value: unknown, fallback: LaunchVenueConfig[]): LaunchVenueConfig[] {
  if (!Array.isArray(value)) return fallback;
  const out: LaunchVenueConfig[] = [];
  for (const item of value) {
    if (item === "pumpfun" || item === "raydium") out.push(item);
  }
  return out.length > 0 ? out : fallback;
}

function parseSourceKind(value: unknown, fallback: LaunchSourceKind): LaunchSourceKind {
  if (value === "mock" || value === "logs") return value;
  return fallback;
}

function parseFilters(
  raw: Record<string, unknown> | null,
  base: LaunchFiltersConfig,
): LaunchFiltersConfig {
  if (!raw) return { ...base, blockNameKeywords: [...base.blockNameKeywords] };
  const keywords = Array.isArray(raw.blockNameKeywords)
    ? raw.blockNameKeywords.filter((k): k is string => typeof k === "string")
    : base.blockNameKeywords;
  return {
    requireNoMintAuthority:
      typeof raw.requireNoMintAuthority === "boolean"
        ? raw.requireNoMintAuthority
        : base.requireNoMintAuthority,
    requireNoFreezeAuthority:
      typeof raw.requireNoFreezeAuthority === "boolean"
        ? raw.requireNoFreezeAuthority
        : base.requireNoFreezeAuthority,
    minLiquiditySol:
      typeof raw.minLiquiditySol === "number" ? raw.minLiquiditySol : base.minLiquiditySol,
    allowUnknownLiquidity:
      typeof raw.allowUnknownLiquidity === "boolean"
        ? raw.allowUnknownLiquidity
        : base.allowUnknownLiquidity,
    allowUnknownAuthorities:
      typeof raw.allowUnknownAuthorities === "boolean"
        ? raw.allowUnknownAuthorities
        : base.allowUnknownAuthorities,
    maxNameLength:
      typeof raw.maxNameLength === "number" ? raw.maxNameLength : base.maxNameLength,
    blockNameKeywords: [...keywords],
  };
}

function parseLaunch(
  raw: Record<string, unknown> | null,
  base: LaunchConfig,
): LaunchConfig {
  if (!raw) {
    return {
      source: { ...base.source, venues: [...base.source.venues] },
      filters: {
        ...base.filters,
        blockNameKeywords: [...base.filters.blockNameKeywords],
      },
      cooldownMs: base.cooldownMs,
    };
  }

  const sourceRaw = asRecord(raw.source);
  const filtersRaw = asRecord(raw.filters);

  const source: LaunchSourceConfig = {
    kind: parseSourceKind(sourceRaw?.kind ?? raw.sourceKind, base.source.kind),
    venues: parseVenues(sourceRaw?.venues ?? raw.venues, base.source.venues),
    mockIntervalMs:
      typeof sourceRaw?.mockIntervalMs === "number"
        ? sourceRaw.mockIntervalMs
        : typeof raw.mockIntervalMs === "number"
          ? raw.mockIntervalMs
          : base.source.mockIntervalMs,
    mockCount:
      typeof sourceRaw?.mockCount === "number"
        ? sourceRaw.mockCount
        : typeof raw.mockCount === "number"
          ? raw.mockCount
          : base.source.mockCount,
  };

  return {
    source,
    filters: parseFilters(filtersRaw, base.filters),
    cooldownMs: typeof raw.cooldownMs === "number" ? raw.cooldownMs : base.cooldownMs,
  };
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
  if (data.launch !== undefined) {
    out.launch = parseLaunch(asRecord(data.launch), DEFAULT_LAUNCH);
  }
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

  const launchPatch: Record<string, unknown> = {};
  if (process.env.LAUNCH_SOURCE) launchPatch.sourceKind = process.env.LAUNCH_SOURCE;
  if (process.env.LAUNCH_MOCK_COUNT !== undefined) {
    launchPatch.mockCount = parseNumber(
      process.env.LAUNCH_MOCK_COUNT,
      DEFAULT_SOURCE.mockCount,
    );
  }
  if (process.env.LAUNCH_MOCK_INTERVAL_MS !== undefined) {
    launchPatch.mockIntervalMs = parseNumber(
      process.env.LAUNCH_MOCK_INTERVAL_MS,
      DEFAULT_SOURCE.mockIntervalMs,
    );
  }
  if (Object.keys(launchPatch).length > 0) {
    out.launch = parseLaunch(launchPatch, DEFAULT_LAUNCH);
  }
  return out;
}

export interface LoadConfigOptions {
  /** Path to YAML config. Defaults to ./config.yaml */
  configPath?: string;
  /** CLI --dry-run / --no-dry-run override (highest priority). */
  dryRunOverride?: boolean;
  /** CLI --source mock|logs override for launch mode. */
  launchSourceOverride?: LaunchSourceKind;
}

/**
 * Load config: defaults ← YAML ← env ← CLI overrides.
 * Does not read the wallet key file; only stores its path.
 */
export function loadConfig(options: LoadConfigOptions = {}): SniperConfig {
  loadDotenv({ quiet: true });

  const configPath = resolve(options.configPath ?? "config.yaml");
  const yaml = fromYamlFile(configPath);
  const env = fromEnv();

  const launchBase = parseLaunch(null, DEFAULT_LAUNCH);
  const launchFromYaml = yaml.launch ?? launchBase;
  const launchFromEnv = env.launch
    ? parseLaunch(
        {
          sourceKind: env.launch.source.kind,
          venues: env.launch.source.venues,
          mockIntervalMs: env.launch.source.mockIntervalMs,
          mockCount: env.launch.source.mockCount,
          cooldownMs: env.launch.cooldownMs,
          filters: env.launch.filters,
        },
        launchFromYaml,
      )
    : launchFromYaml;

  const merged: SniperConfig = {
    ...DEFAULTS,
    ...yaml,
    ...env,
    launch: launchFromEnv,
  };

  if (options.dryRunOverride !== undefined) {
    merged.dryRun = options.dryRunOverride;
  }

  if (options.launchSourceOverride) {
    merged.launch = {
      ...merged.launch,
      source: {
        ...merged.launch.source,
        kind: options.launchSourceOverride,
        venues: [...merged.launch.source.venues],
      },
      filters: {
        ...merged.launch.filters,
        blockNameKeywords: [...merged.launch.filters.blockNameKeywords],
      },
    };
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
  if (!(merged.launch.cooldownMs >= 0)) {
    throw new Error(`launch.cooldownMs must be >= 0 (got ${merged.launch.cooldownMs})`);
  }
  if (!(merged.launch.source.mockIntervalMs > 0)) {
    throw new Error(
      `launch.source.mockIntervalMs must be > 0 (got ${merged.launch.source.mockIntervalMs})`,
    );
  }

  return merged;
}
