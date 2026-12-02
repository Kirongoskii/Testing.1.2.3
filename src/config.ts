import { readFileSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { config as loadDotenv } from "dotenv";
import type {
  CopyConfirmCommitment,
  CopySourceConfig,
  CopySourceKind,
  CopyTradeConfig,
  LaunchConfig,
  LaunchFiltersConfig,
  LaunchSourceConfig,
  LaunchSourceKind,
  LaunchVenueConfig,
  RiskConfig,
  SniperConfig,
} from "./types.js";

const DEFAULT_FILTERS: LaunchFiltersConfig = {
  requireNoMintAuthority: true,
  requireNoFreezeAuthority: true,
  minLiquiditySol: 20,
  allowUnknownLiquidity: true,
  allowUnknownAuthorities: true,
  maxNameLength: 32,
  blockNameKeywords: ["rug", "scam"],
};

const DEFAULT_RISK: RiskConfig = {
  dailySolCap: 0.25,
  maxOpenPositions: 3,
  minLiquiditySol: 20,
  allowUnknownLiquidity: true,
  dailyLossLimitSol: 0.1,
  /** 24h duplicate window for the same mint. */
  duplicateBuyWindowMs: 24 * 60 * 60 * 1000,
  /** 50% drop vs signal baseline → abort. */
  liquidityCollapseBps: 5_000,
  emergencyStop: false,
  emergencyStopPath: "./EMERGENCY_STOP",
  journalPath: "./data/risk-journal.json",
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

const DEFAULT_COPY_SOURCE: CopySourceConfig = {
  kind: "mock",
  mockIntervalMs: 400,
  mockCount: 3,
};

const DEFAULT_COPY: CopyTradeConfig = {
  source: DEFAULT_COPY_SOURCE,
  wallets: [],
  maxSolPerCopy: 0.05,
  maxSizeFraction: 1,
  lagMs: 0,
  requireConfirmation: true,
  confirmCommitment: "confirmed",
  tokenAllowlist: [],
  /** Matches mock fixture mint so dry-run demos show a filter reject. */
  tokenBlacklist: ["BlacklistedMint11111111111111111111111111111"],
  programAllowlist: [],
  programBlacklist: [],
  cooldownMs: 0,
};

const DEFAULTS: SniperConfig = {
  rpcUrl: "https://api.mainnet-beta.solana.com",
  walletKeyPath: "./wallet.json",
  maxSolPerTrade: 0.05,
  slippageBps: 100,
  dryRun: true,
  risk: { ...DEFAULT_RISK },
  launch: DEFAULT_LAUNCH,
  copyTrade: DEFAULT_COPY,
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

function parseStringList(value: unknown, fallback: string[]): string[] {
  if (!Array.isArray(value)) return [...fallback];
  return value.filter((item): item is string => typeof item === "string");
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

function parseCopySourceKind(value: unknown, fallback: CopySourceKind): CopySourceKind {
  if (value === "mock" || value === "logs") return value;
  return fallback;
}

function parseConfirmCommitment(
  value: unknown,
  fallback: CopyConfirmCommitment,
): CopyConfirmCommitment {
  if (value === "processed" || value === "confirmed" || value === "finalized") {
    return value;
  }
  return fallback;
}

function cloneRisk(base: RiskConfig): RiskConfig {
  return { ...base };
}

function parseRisk(raw: Record<string, unknown> | null, base: RiskConfig): RiskConfig {
  if (!raw) return cloneRisk(base);
  return {
    dailySolCap:
      typeof raw.dailySolCap === "number" ? raw.dailySolCap : base.dailySolCap,
    maxOpenPositions:
      typeof raw.maxOpenPositions === "number"
        ? raw.maxOpenPositions
        : base.maxOpenPositions,
    minLiquiditySol:
      typeof raw.minLiquiditySol === "number"
        ? raw.minLiquiditySol
        : base.minLiquiditySol,
    allowUnknownLiquidity:
      typeof raw.allowUnknownLiquidity === "boolean"
        ? raw.allowUnknownLiquidity
        : base.allowUnknownLiquidity,
    dailyLossLimitSol:
      typeof raw.dailyLossLimitSol === "number"
        ? raw.dailyLossLimitSol
        : base.dailyLossLimitSol,
    duplicateBuyWindowMs:
      typeof raw.duplicateBuyWindowMs === "number"
        ? raw.duplicateBuyWindowMs
        : base.duplicateBuyWindowMs,
    liquidityCollapseBps:
      typeof raw.liquidityCollapseBps === "number"
        ? raw.liquidityCollapseBps
        : base.liquidityCollapseBps,
    emergencyStop:
      typeof raw.emergencyStop === "boolean"
        ? raw.emergencyStop
        : base.emergencyStop,
    emergencyStopPath:
      typeof raw.emergencyStopPath === "string"
        ? raw.emergencyStopPath
        : base.emergencyStopPath,
    journalPath:
      typeof raw.journalPath === "string" ? raw.journalPath : base.journalPath,
  };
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

function cloneCopy(base: CopyTradeConfig): CopyTradeConfig {
  return {
    source: { ...base.source },
    wallets: [...base.wallets],
    maxSolPerCopy: base.maxSolPerCopy,
    maxSizeFraction: base.maxSizeFraction,
    lagMs: base.lagMs,
    requireConfirmation: base.requireConfirmation,
    confirmCommitment: base.confirmCommitment,
    tokenAllowlist: [...base.tokenAllowlist],
    tokenBlacklist: [...base.tokenBlacklist],
    programAllowlist: [...base.programAllowlist],
    programBlacklist: [...base.programBlacklist],
    cooldownMs: base.cooldownMs,
  };
}

function parseCopyTrade(
  raw: Record<string, unknown> | null,
  base: CopyTradeConfig,
): CopyTradeConfig {
  if (!raw) return cloneCopy(base);

  const sourceRaw = asRecord(raw.source);

  const source: CopySourceConfig = {
    kind: parseCopySourceKind(sourceRaw?.kind ?? raw.sourceKind, base.source.kind),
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
    wallets: parseStringList(raw.wallets, base.wallets),
    maxSolPerCopy:
      typeof raw.maxSolPerCopy === "number" ? raw.maxSolPerCopy : base.maxSolPerCopy,
    maxSizeFraction:
      typeof raw.maxSizeFraction === "number"
        ? raw.maxSizeFraction
        : base.maxSizeFraction,
    lagMs: typeof raw.lagMs === "number" ? raw.lagMs : base.lagMs,
    requireConfirmation:
      typeof raw.requireConfirmation === "boolean"
        ? raw.requireConfirmation
        : base.requireConfirmation,
    confirmCommitment: parseConfirmCommitment(
      raw.confirmCommitment,
      base.confirmCommitment,
    ),
    tokenAllowlist: parseStringList(raw.tokenAllowlist, base.tokenAllowlist),
    tokenBlacklist: parseStringList(raw.tokenBlacklist, base.tokenBlacklist),
    programAllowlist: parseStringList(raw.programAllowlist, base.programAllowlist),
    programBlacklist: parseStringList(raw.programBlacklist, base.programBlacklist),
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
  if (data.risk !== undefined) {
    out.risk = parseRisk(asRecord(data.risk), DEFAULT_RISK);
  }
  if (data.launch !== undefined) {
    out.launch = parseLaunch(asRecord(data.launch), DEFAULT_LAUNCH);
  }
  if (data.copyTrade !== undefined) {
    out.copyTrade = parseCopyTrade(asRecord(data.copyTrade), DEFAULT_COPY);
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

  const riskPatch: Record<string, unknown> = {};
  if (process.env.DAILY_SOL_CAP !== undefined) {
    riskPatch.dailySolCap = parseNumber(
      process.env.DAILY_SOL_CAP,
      DEFAULT_RISK.dailySolCap,
    );
  }
  if (process.env.MAX_OPEN_POSITIONS !== undefined) {
    riskPatch.maxOpenPositions = parseNumber(
      process.env.MAX_OPEN_POSITIONS,
      DEFAULT_RISK.maxOpenPositions,
    );
  }
  if (process.env.MIN_LIQUIDITY_SOL !== undefined) {
    riskPatch.minLiquiditySol = parseNumber(
      process.env.MIN_LIQUIDITY_SOL,
      DEFAULT_RISK.minLiquiditySol,
    );
  }
  if (process.env.DAILY_LOSS_LIMIT_SOL !== undefined) {
    riskPatch.dailyLossLimitSol = parseNumber(
      process.env.DAILY_LOSS_LIMIT_SOL,
      DEFAULT_RISK.dailyLossLimitSol,
    );
  }
  if (process.env.DUPLICATE_BUY_WINDOW_MS !== undefined) {
    riskPatch.duplicateBuyWindowMs = parseNumber(
      process.env.DUPLICATE_BUY_WINDOW_MS,
      DEFAULT_RISK.duplicateBuyWindowMs,
    );
  }
  if (process.env.LIQUIDITY_COLLAPSE_BPS !== undefined) {
    riskPatch.liquidityCollapseBps = parseNumber(
      process.env.LIQUIDITY_COLLAPSE_BPS,
      DEFAULT_RISK.liquidityCollapseBps,
    );
  }
  if (process.env.EMERGENCY_STOP !== undefined) {
    // Presence of truthy EMERGENCY_STOP arms the flag; file path still checked separately.
    riskPatch.emergencyStop = parseBool(process.env.EMERGENCY_STOP, false);
  }
  if (process.env.EMERGENCY_STOP_PATH) {
    riskPatch.emergencyStopPath = process.env.EMERGENCY_STOP_PATH;
  }
  if (process.env.RISK_JOURNAL_PATH) {
    riskPatch.journalPath = process.env.RISK_JOURNAL_PATH;
  }
  if (Object.keys(riskPatch).length > 0) {
    // Partial patch only — loadConfig merges onto YAML via parseRisk.
    out.risk = riskPatch as unknown as RiskConfig;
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

  const copyPatch: Record<string, unknown> = {};
  if (process.env.COPY_SOURCE) copyPatch.sourceKind = process.env.COPY_SOURCE;
  if (process.env.COPY_MOCK_COUNT !== undefined) {
    copyPatch.mockCount = parseNumber(
      process.env.COPY_MOCK_COUNT,
      DEFAULT_COPY_SOURCE.mockCount,
    );
  }
  if (process.env.COPY_MOCK_INTERVAL_MS !== undefined) {
    copyPatch.mockIntervalMs = parseNumber(
      process.env.COPY_MOCK_INTERVAL_MS,
      DEFAULT_COPY_SOURCE.mockIntervalMs,
    );
  }
  if (process.env.COPY_WALLETS) {
    copyPatch.wallets = process.env.COPY_WALLETS.split(",")
      .map((w) => w.trim())
      .filter(Boolean);
  }
  if (process.env.COPY_MAX_SOL !== undefined) {
    copyPatch.maxSolPerCopy = parseNumber(
      process.env.COPY_MAX_SOL,
      DEFAULT_COPY.maxSolPerCopy,
    );
  }
  if (process.env.COPY_MAX_SIZE_FRACTION !== undefined) {
    copyPatch.maxSizeFraction = parseNumber(
      process.env.COPY_MAX_SIZE_FRACTION,
      DEFAULT_COPY.maxSizeFraction,
    );
  }
  if (process.env.COPY_LAG_MS !== undefined) {
    copyPatch.lagMs = parseNumber(process.env.COPY_LAG_MS, DEFAULT_COPY.lagMs);
  }
  if (Object.keys(copyPatch).length > 0) {
    out.copyTrade = parseCopyTrade(copyPatch, DEFAULT_COPY);
  }
  return out;
}

export interface LoadConfigOptions {
  /** Path to YAML config. Defaults to ./config.yaml */
  configPath?: string;
  /** CLI --dry-run / --no-dry-run override (highest priority). */
  dryRunOverride?: boolean;
  /** CLI --emergency-stop forces risk.emergencyStop. */
  emergencyStopOverride?: boolean;
  /** CLI --source mock|logs override for launch mode. */
  launchSourceOverride?: LaunchSourceKind;
  /** CLI --source mock|logs override for copy mode. */
  copySourceOverride?: CopySourceKind;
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

  const copyBase = parseCopyTrade(null, DEFAULT_COPY);
  const copyFromYaml = yaml.copyTrade ?? copyBase;
  const copyFromEnv = env.copyTrade
    ? parseCopyTrade(
        {
          sourceKind: env.copyTrade.source.kind,
          mockIntervalMs: env.copyTrade.source.mockIntervalMs,
          mockCount: env.copyTrade.source.mockCount,
          wallets: env.copyTrade.wallets,
          maxSolPerCopy: env.copyTrade.maxSolPerCopy,
          maxSizeFraction: env.copyTrade.maxSizeFraction,
          lagMs: env.copyTrade.lagMs,
          requireConfirmation: env.copyTrade.requireConfirmation,
          confirmCommitment: env.copyTrade.confirmCommitment,
          tokenAllowlist: env.copyTrade.tokenAllowlist,
          tokenBlacklist: env.copyTrade.tokenBlacklist,
          programAllowlist: env.copyTrade.programAllowlist,
          programBlacklist: env.copyTrade.programBlacklist,
          cooldownMs: env.copyTrade.cooldownMs,
        },
        copyFromYaml,
      )
    : copyFromYaml;

  const riskBase = parseRisk(null, DEFAULT_RISK);
  const riskFromYaml = yaml.risk ?? riskBase;
  const riskFromEnv = env.risk
    ? parseRisk(env.risk as unknown as Record<string, unknown>, riskFromYaml)
    : riskFromYaml;

  const merged: SniperConfig = {
    ...DEFAULTS,
    ...yaml,
    ...env,
    risk: riskFromEnv,
    launch: launchFromEnv,
    copyTrade: copyFromEnv,
  };

  if (options.dryRunOverride !== undefined) {
    merged.dryRun = options.dryRunOverride;
  }

  if (options.emergencyStopOverride === true) {
    merged.risk = { ...merged.risk, emergencyStop: true };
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

  if (options.copySourceOverride) {
    merged.copyTrade = {
      ...cloneCopy(merged.copyTrade),
      source: {
        ...merged.copyTrade.source,
        kind: options.copySourceOverride,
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
  if (!(merged.copyTrade.maxSolPerCopy > 0)) {
    throw new Error(
      `copyTrade.maxSolPerCopy must be > 0 (got ${merged.copyTrade.maxSolPerCopy})`,
    );
  }
  if (
    !(merged.copyTrade.maxSizeFraction > 0) ||
    merged.copyTrade.maxSizeFraction > 1
  ) {
    throw new Error(
      `copyTrade.maxSizeFraction must be in (0, 1] (got ${merged.copyTrade.maxSizeFraction})`,
    );
  }
  if (!(merged.copyTrade.lagMs >= 0)) {
    throw new Error(`copyTrade.lagMs must be >= 0 (got ${merged.copyTrade.lagMs})`);
  }
  if (!(merged.copyTrade.cooldownMs >= 0)) {
    throw new Error(
      `copyTrade.cooldownMs must be >= 0 (got ${merged.copyTrade.cooldownMs})`,
    );
  }
  if (!(merged.copyTrade.source.mockIntervalMs > 0)) {
    throw new Error(
      `copyTrade.source.mockIntervalMs must be > 0 (got ${merged.copyTrade.source.mockIntervalMs})`,
    );
  }
  if (!(merged.risk.dailySolCap > 0)) {
    throw new Error(`risk.dailySolCap must be > 0 (got ${merged.risk.dailySolCap})`);
  }
  if (!(merged.risk.maxOpenPositions > 0)) {
    throw new Error(
      `risk.maxOpenPositions must be > 0 (got ${merged.risk.maxOpenPositions})`,
    );
  }
  if (!(merged.risk.minLiquiditySol >= 0)) {
    throw new Error(
      `risk.minLiquiditySol must be >= 0 (got ${merged.risk.minLiquiditySol})`,
    );
  }
  if (!(merged.risk.dailyLossLimitSol >= 0)) {
    throw new Error(
      `risk.dailyLossLimitSol must be >= 0 (got ${merged.risk.dailyLossLimitSol})`,
    );
  }
  if (!(merged.risk.duplicateBuyWindowMs >= 0)) {
    throw new Error(
      `risk.duplicateBuyWindowMs must be >= 0 (got ${merged.risk.duplicateBuyWindowMs})`,
    );
  }
  if (!(merged.risk.liquidityCollapseBps >= 0)) {
    throw new Error(
      `risk.liquidityCollapseBps must be >= 0 (got ${merged.risk.liquidityCollapseBps})`,
    );
  }

  return merged;
}
