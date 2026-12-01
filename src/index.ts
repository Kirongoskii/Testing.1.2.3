#!/usr/bin/env node
import { Command, Option } from "commander";
import { loadConfig } from "./config.js";
import { checkReadiness, createConnection, formatReadiness } from "./rpc.js";
import { log } from "./logger.js";
import { createLaunchSniper } from "./modes/launch-sniper.js";
import { createCopyTrader } from "./modes/copy-trade.js";
import type { CopySourceKind, LaunchSourceKind, SniperConfig } from "./types.js";

interface CliOpts {
  config: string;
  dryRun: boolean;
  mode?: string;
  source?: string;
}

function addSharedOptions(cmd: Command): Command {
  return cmd
    .option("-c, --config <path>", "Path to YAML config", "config.yaml")
    .addOption(
      new Option("--dry-run", "Refuse to send transactions (default)").default(true),
    )
    .option("--no-dry-run", "Allow live trading path (swap encoding still TODO)");
}

async function boot(
  opts: CliOpts,
  mode: "ready" | "launch" | "copy",
): Promise<SniperConfig> {
  const sourceOverride =
    opts.source === "mock" || opts.source === "logs" ? opts.source : undefined;

  const config = loadConfig({
    configPath: opts.config,
    dryRunOverride: opts.dryRun,
    launchSourceOverride:
      mode === "launch" ? (sourceOverride as LaunchSourceKind | undefined) : undefined,
    copySourceOverride:
      mode === "copy" ? (sourceOverride as CopySourceKind | undefined) : undefined,
  });

  log.info("config loaded", {
    rpcUrl: config.rpcUrl,
    walletKeyPath: config.walletKeyPath,
    maxSolPerTrade: config.maxSolPerTrade,
    slippageBps: config.slippageBps,
    dryRun: config.dryRun,
  });

  const connection = createConnection(config);
  const readiness = await checkReadiness(connection, config.rpcUrl);
  const line = formatReadiness(readiness, config);
  if (readiness.ok) {
    log.info(line);
  } else {
    log.error(line);
    throw new Error("RPC not ready");
  }

  return config;
}

async function runReady(opts: CliOpts): Promise<void> {
  await boot(opts, "ready");
  log.info("ready — use `sniper launch` or `sniper copy` for entry modes");
}

async function runLaunch(opts: CliOpts): Promise<void> {
  const config = await boot(opts, "launch");

  if (!config.dryRun) {
    log.warn(
      "dry-run OFF — live swap encoding is not implemented; detection will run but buys refuse to broadcast",
    );
  }

  const sniper = createLaunchSniper();
  await sniper.start(config);
}

async function runCopy(opts: CliOpts): Promise<void> {
  const config = await boot(opts, "copy");

  if (!config.dryRun) {
    log.warn(
      "dry-run OFF — live swap encoding is not implemented; watching will run but mirrored buys refuse to broadcast",
    );
  }

  const trader = createCopyTrader();
  await trader.start(config);
}

function wrap(action: (opts: CliOpts) => Promise<void>) {
  return async function (this: Command): Promise<void> {
    try {
      const opts = this.optsWithGlobals() as CliOpts;
      await action(opts);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(message);
      process.exitCode = 1;
    }
  };
}

const program = new Command();

addSharedOptions(
  program
    .name("sniper")
    .description("Solana memecoin sniper CLI")
    .version("0.3.0"),
).option(
  "--mode <mode>",
  "Legacy entry mode: ready | launch | copy (prefer subcommands)",
);

addSharedOptions(
  program.command("ready").description("Load config and print RPC readiness"),
).action(wrap(runReady));

addSharedOptions(
  program
    .command("launch")
    .description("New-launch sniping (Pump.fun / Raydium-class)")
    .option(
      "--source <source>",
      "Launch signal source: mock (fixtures, default for demos/CI) | logs (RPC websocket)",
    ),
).action(wrap(runLaunch));

addSharedOptions(
  program
    .command("copy")
    .description("Wallet copy-trading")
    .option(
      "--source <source>",
      "Copy signal source: mock (fixtures, default for demos/CI) | logs (wallet RPC websocket)",
    ),
).action(wrap(runCopy));

// Default / legacy: `sniper --dry-run` or `sniper --mode launch`
program.action(
  wrap(async (opts) => {
    const mode = (opts.mode ?? "ready").toLowerCase();
    if (mode === "ready") {
      await runReady(opts);
      return;
    }
    if (mode === "launch") {
      await runLaunch(opts);
      return;
    }
    if (mode === "copy") {
      await runCopy(opts);
      return;
    }
    log.error(`unknown mode: ${opts.mode} (use ready | launch | copy)`);
    process.exitCode = 1;
  }),
);

await program.parseAsync(process.argv);
