# Solana sniper (CLI)

Phase 1 skeleton: TypeScript Node CLI that loads config, checks Solana RPC readiness, and boots in dry-run without sending transactions. Live buy/sell, launch sniping, and copy-trading are stubs for later phases.

## Requirements

- Node.js 20+
- A Solana RPC URL (public or private)
- Optional: a local keypair JSON file (path only is configured in phase 1; keys are never committed)

## Setup

```bash
npm install
cp config.example.yaml config.yaml
cp .env.example .env
```

Edit `config.yaml` and/or `.env`:

| Setting | YAML | Env | Notes |
| --- | --- | --- | --- |
| RPC URL | `rpcUrl` | `SOLANA_RPC_URL` | Required for readiness check |
| Wallet key path | `walletKeyPath` | `WALLET_KEY_PATH` | Local path to keypair JSON; do not commit |
| Max SOL / trade | `maxSolPerTrade` | `MAX_SOL_PER_TRADE` | Risk cap |
| Slippage (bps) | `slippageBps` | `SLIPPAGE_BPS` | 100 = 1% |
| Dry-run | `dryRun` | `DRY_RUN` | **Defaults to true** |

Precedence: defaults ← YAML ← env ← `--dry-run` / `--no-dry-run`.

**Secrets:** never commit `.env`, `config.yaml` with private paths you care about, or wallet key files. `.gitignore` already excludes `.env`, `config.yaml`, `*.key`, `wallet.json`, and `id.json`.

## Run (dry-run)

```bash
npm run sniper -- --dry-run
```

Expected: config load logs, then a readiness line like:

```text
READY | mode=dry-run | slot=... | health=ok | rpc=... | maxSol=0.05 | slippageBps=100
```

Other flags:

```bash
# Custom config path
npm run sniper -- --config ./config.yaml --dry-run

# Mode stubs (throw until implemented)
npm run sniper -- --dry-run --mode launch
npm run sniper -- --dry-run --mode copy
```

`--no-dry-run` is refused in phase 1 (live trading not implemented).

## Project layout

```text
src/
  index.ts              CLI entry (commander)
  config.ts             YAML + env + CLI overrides
  rpc.ts                Connection + slot/health probe
  logger.ts             Simple timestamped logs
  types.ts              Config + mode interfaces
  modes/
    launch-sniper.ts    Phase 2 stub (new-launch sniping)
    copy-trade.ts       Phase 3 stub (wallet copy-trading)
config.example.yaml
.env.example
```

## Safety

- Dry-run is the default. Phase 1 never broadcasts transactions.
- Wallet material stays on disk under a path you configure; this skeleton does not load or print private keys.
- Use a dedicated hot wallet with small balances when you enable live trading in later phases.
