# Solana sniper (CLI)

TypeScript Node CLI for Solana memecoin sniping. Phase 1 skeleton is in place; **phase 2 new-launch sniping** runs in dry-run by default (mock fixtures or RPC log subscriptions). Copy-trading remains a stub. Live swap encoding is not implemented yet.

## Requirements

- Node.js 20+
- A Solana RPC URL (public or private)
- Optional: a local keypair JSON file (path only configured; keys are never committed)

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
| Launch source | `launch.source.kind` | `LAUNCH_SOURCE` | `mock` (default) or `logs` |
| Mock count | `launch.source.mockCount` | `LAUNCH_MOCK_COUNT` | Fixtures then exit |
| Mock interval | `launch.source.mockIntervalMs` | `LAUNCH_MOCK_INTERVAL_MS` | Ms between fixtures |

Precedence: defaults ← YAML ← env ← `--dry-run` / `--no-dry-run` / `--source`.

**Secrets:** never commit `.env`, `config.yaml` with private paths you care about, or wallet key files. `.gitignore` already excludes `.env`, `config.yaml`, `*.key`, `wallet.json`, and `id.json`.

## Run readiness (dry-run)

```bash
npm run sniper -- --dry-run
# or
npm run sniper -- ready --dry-run
```

Expected: config load logs, then a readiness line like:

```text
READY | mode=dry-run | slot=... | health=ok | rpc=... | maxSol=0.05 | slippageBps=100
```

## Run launch sniping (dry-run)

Default launch source is **mock** (fixture stream) so demos and CI work without a reliable public websocket:

```bash
npm run sniper -- launch --dry-run
```

You should see candidates, filter decisions, and `DRY-RUN buy — would execute swap` lines, then a clean exit after `mockCount` fixtures.

### Live log subscription (best-effort)

Subscribe to Pump.fun / Raydium program logs over the RPC websocket:

```bash
npm run sniper -- launch --dry-run --source logs
```

Public RPC websockets are often rate-limited or flaky. Prefer a private RPC for `logs`, or stay on `mock` for demos.

Detection notes:

- **Pump.fun** program `6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P` — looks for `Instruction: Create` / `CreateV2` in logs
- **Raydium** AMM V4 / CPMM — looks for initialize / create-pool style log lines
- Mint extraction is best-effort from the confirmed parsed transaction (no Pump.fun IDL decode yet)

### Filters (configurable under `launch.filters`)

- `requireNoMintAuthority` / `requireNoFreezeAuthority`
- `minLiquiditySol` (+ `allowUnknownLiquidity`)
- `maxNameLength`, `blockNameKeywords` (e.g. `rug`, `scam`)
- `cooldownMs` between successful buy intents

### Live path

`--no-dry-run` runs detection and filters, but the buy executor **refuses to broadcast** until swap instruction encoding lands (see TODO in `src/execution/buy.ts`).

```bash
npm run sniper -- launch --no-dry-run --source mock
```

## Copy-trade stub

```bash
npm run sniper -- copy --dry-run
```

Still throws until phase 3.

## Project layout

```text
src/
  index.ts                 CLI entry (commander subcommands)
  config.ts                YAML + env + CLI overrides
  rpc.ts                   Connection + slot/health probe
  logger.ts                Simple timestamped logs
  types.ts                 Config + mode interfaces
  execution/
    types.ts               Shared SwapIntent / BuyExecutor
    buy.ts                 Dry-run logger + live gate (TODO encode)
  launch/
    programs.ts            Pump.fun / Raydium program IDs
    detect.ts              mock fixtures + RPC logs detector
    filters.ts             Authority / liquidity / name heuristics
  modes/
    launch-sniper.ts       Wires detect → filter → buy
    copy-trade.ts          Phase 3 stub (untouched)
config.example.yaml
.env.example
```

## Safety

- Dry-run is the default. No transactions are broadcast in dry-run.
- Live buys are gated until swap encoding is implemented.
- Wallet material stays on disk under a path you configure; this CLI does not print private keys.
- Use a dedicated hot wallet with small balances when live trading is eventually enabled.
