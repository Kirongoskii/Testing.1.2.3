#!/usr/bin/env node
import { Command } from "commander";
import { loadConfig } from "./config.js";
import { checkReadiness, createConnection, formatReadiness } from "./rpc.js";
import { log } from "./logger.js";
import { createLaunchSniper } from "./modes/launch-sniper.js";
import { createCopyTrader } from "./modes/copy-trade.js";

const program = new Command();

program
  .name("sniper")
  .description("Solana memecoin sniper CLI (phase 1 skeleton)")
  .version("0.1.0")
  .option("-c, --config <path>", "Path to YAML config", "config.yaml")
  .option("--dry-run", "Refuse to send transactions (default)", true)
  .option("--no-dry-run", "Allow live trading (not implemented in phase 1)")
  .option(
    "--mode <mode>",
    "Entry mode: ready (health check only), launch (stub), copy (stub)",
    "ready",
  )
  .action(async (opts: { config: string; dryRun: boolean; mode: string }) => {
    try {
      const config = loadConfig({
        configPath: opts.config,
        dryRunOverride: opts.dryRun,
      });

      log.info("config loaded", {
        rpcUrl: config.rpcUrl,
        walletKeyPath: config.walletKeyPath,
        maxSolPerTrade: config.maxSolPerTrade,
        slippageBps: config.slippageBps,
        dryRun: config.dryRun,
        mode: opts.mode,
      });

      if (!config.dryRun) {
        log.warn(
          "dry-run is OFF — live buy/sell is not implemented in phase 1; refusing to continue",
        );
        process.exitCode = 1;
        return;
      }

      const connection = createConnection(config);
      const readiness = await checkReadiness(connection, config.rpcUrl);
      const line = formatReadiness(readiness, config);
      if (readiness.ok) {
        log.info(line);
      } else {
        log.error(line);
        process.exitCode = 1;
        return;
      }

      const mode = (opts.mode ?? "ready").toLowerCase();
      if (mode === "ready") {
        log.info("phase-1 skeleton ready; launch/copy modes are stubs");
        return;
      }

      if (mode === "launch") {
        const sniper = createLaunchSniper();
        await sniper.start(config);
        return;
      }

      if (mode === "copy") {
        const trader = createCopyTrader();
        await trader.start(config);
        return;
      }

      log.error(`unknown mode: ${opts.mode} (use ready | launch | copy)`);
      process.exitCode = 1;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(message);
      process.exitCode = 1;
    }
  });

await program.parseAsync(process.argv);
