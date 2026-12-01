# Solana sniper (CLI)

TypeScript Node CLI for Solana memecoin sniping. **Phase 2 launch sniping** and **phase 3 wallet copy-trading** both run in dry-run by default (mock fixtures or RPC log subscriptions). Live swap encoding is not implemented yet — buys are logged / refused, never broadcast.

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
| Max SOL / trade | `maxSolPerTrade` | `MAX_SOL_PER_TRADE` | Global risk cap |
| Slippage (bps) | `slippageBps` | `SLIPPAGE_BPS` | 100 = 1% |
| Dry-run | `dryRun` | `DRY_RUN` | **Defaults to true** |
| Launch source | `launch.source.kind` | `LAUNCH_SOURCE` | `mock` (default) or `logs` |
| Copy source | `copyTrade.source.kind` | `COPY_SOURCE` | `mock` (default) or `logs` |
| Copy wallets | `copyTrade.wallets` | `COPY_WALLETS` | Comma-separated base58; required for logs |
| Copy max SOL | `copyTrade.maxSolPerCopy` | `COPY_MAX_SOL` | Also capped by `maxSolPerTrade` |
| Copy size % | `copyTrade.maxSizeFraction` | `COPY_MAX_SIZE_FRACTION` | Fraction of source buy (0–1] |
| Copy lag | `copyTrade.lagMs` | `COPY_LAG_MS` | Delay before mirror |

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

```bash
npm run sniper -- launch --dry-run --source logs
```

Public RPC websockets are often rate-limited or flaky. Prefer a private RPC for `logs`, or stay on `mock` for demos.

## Run wallet copy-trading (dry-run)

Default copy source is **mock** — emits fixture wallet buys, applies filters/size caps, logs dry-run mirrors, exits:

```bash
npm run sniper -- copy --dry-run
```

You should see copy candidates, at least one filter reject (blacklisted mint fixture), and `DRY-RUN buy` lines with `source: "copy"`.

### Live wallet watching (best-effort)

Subscribe to `onLogs` for each wallet in `copyTrade.wallets`:

```bash
# config.yaml: copyTrade.wallets: ["YourTargetWallet..."]
npm run sniper -- copy --dry-run --source logs
```

**Public RPC limitations (logs mode):**

- Websocket `onLogs(wallet)` is frequently rate-limited or dropped on public endpoints
- Each signal triggers a parsed-transaction HTTP fetch (extra load / lag)
- Buy detection is heuristic (SOL balance drop + non-WSOL token gain + known swap programs) — no IDL decode
- Prefer a private / dedicated RPC for live watching; use `mock` for CI and demos

### Copy filters & sizing (`copyTrade`)

- **Wallets** — allowlist of base58 pubkeys to watch (`wallets`)
- **Size caps** — `min(maxSolPerTrade, maxSolPerCopy, sourceAmountSol * maxSizeFraction)`
- **Lag / confirm** — optional `requireConfirmation` + `confirmCommitment`, then `lagMs` delay (confirmation skipped for mock signatures)
- **Token allow/blacklist** — `tokenAllowlist` / `tokenBlacklist`
- **Program filters** — empty `programAllowlist` defaults to Pump.fun + Raydium + Jupiter v6; `programBlacklist` always excludes
- **Cooldown** — `cooldownMs` between successful mirrored intents

### Live path

`--no-dry-run` runs watching and filters, but the shared buy executor **refuses to broadcast** until swap instruction encoding lands (see TODO in `src/execution/buy.ts`).

```bash
npm run sniper -- copy --no-dry-run --source mock
```

## Project layout

```text
src/
  index.ts                 CLI entry (commander subcommands)
  config.ts                YAML + env + CLI overrides
  rpc.ts                   Connection + slot/health probe
  logger.ts                Simple timestamped logs
  types.ts                 Config + mode interfaces
  execution/
    types.ts               Shared SwapIntent / BuyExecutor / CopySignal
    buy.ts                 Dry-run logger + live gate (TODO encode)
  launch/
    programs.ts            Pump.fun / Raydium program IDs
    detect.ts              mock fixtures + RPC logs detector
    filters.ts             Authority / liquidity / name heuristics
  copy/
    programs.ts            Jupiter + re-exports of launch program IDs
    watch.ts               mock fixtures + wallet onLogs watcher
    filters.ts             Wallet / token / program filters + size cap
  modes/
    launch-sniper.ts       Wires detect → filter → buy
    copy-trade.ts          Wires watch → filter → size → buy
config.example.yaml
.env.example
```

## Safety

- Dry-run is the default. No transactions are broadcast in dry-run.
- Live buys are gated until swap encoding is implemented.
- Wallet material stays on disk under a path you configure; this CLI does not print private keys.
- Use a dedicated hot wallet with small balances when live trading is eventually enabled.
