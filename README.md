# Solana sniper (CLI)

TypeScript Node CLI for Solana memecoin sniping. **Phase 2 launch sniping** and **phase 3 wallet copy-trading** share a `BuyExecutor`. Dry-run is the default. Live `--no-dry-run` encodes and submits buys (Pump.fun `buy_exact_sol_in`, or Jupiter for Raydium / unknown / graduated curves).

## Requirements

- Node.js 20+
- A Solana RPC URL (private/dedicated recommended for `logs` mode)
- For live trades: a local keypair JSON file with enough SOL for spend + ATA rent + fees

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

```bash
npm run sniper -- copy --dry-run
```

You should see copy candidates, at least one filter reject (blacklisted mint fixture), and `DRY-RUN buy` lines with `source: "copy"`.

### Live wallet watching (best-effort)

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

## Live buys (`--no-dry-run`)

Live mode **builds, signs, and broadcasts** swaps when all gates pass:

1. `--no-dry-run` (or `dryRun: false` / `DRY_RUN=false`)
2. Readable wallet key at `walletKeyPath` (solana-keygen JSON byte array)
3. Fast risk gates (below) + `amountSol` within `maxSolPerTrade`
4. Wallet SOL balance ≥ spend + ~0.01 SOL headroom (ATA rent / fees)
5. Valid mint pubkey (mock fixture mints are refused)

### Risk gates (defaults)

| Gate | Default | Hot path |
| --- | --- | --- |
| `maxSolPerTrade` | 0.05 SOL | O(1) |
| `risk.dailySolCap` | 0.25 SOL / UTC day | O(1) journal counter |
| `risk.maxOpenPositions` | 3 | O(1) counter |
| `risk.minLiquiditySol` | 20 SOL | O(1) from `intent.meta.liquiditySol` (prefetched at detect/filter) |
| `risk.dailyLossLimitSol` | 0.10 SOL | O(1) journal counter |
| Duplicate mint | `duplicateBuyWindowMs` 24h (0 = forever) | O(1) map / open-position scan |
| LP / reserve collapse | `liquidityCollapseBps` 5000 (50%) | Pump: reuse bonding-curve `getAccountInfo` already fetched for encode — **no extra RPC** |
| Emergency stop | off | O(1): `risk.emergencyStop`, `EMERGENCY_STOP=1`, `--emergency-stop`, or `touch ./EMERGENCY_STOP` |

**RPC that stays async / prefetched (not on the sync gate path):**

- Wallet `getBalance` before send
- Pump global / bonding-curve / mint `getAccountInfo` during encode (collapse check piggybacks here)
- Launch filter mint/freeze authority lookups
- Jupiter quote HTTP for Raydium / unknown venues

Arm emergency stop without restarting:

```bash
touch EMERGENCY_STOP
# or
EMERGENCY_STOP=1 npm run sniper -- launch --no-dry-run --source logs
# or
npm run sniper -- launch --no-dry-run --emergency-stop --source logs
```

### Venue routing

| Venue | Path |
| --- | --- |
| `pumpfun` | Native `buy_exact_sol_in` on the bonding curve (creates user ATA if needed). Liquidity-gate failures do **not** fall back to Jupiter. Cashback coins skip native encode (`TODO(cashback)`) and try Jupiter. Token-2022 mint owner is handled for ATAs. |
| `raydium` / `unknown` | Live AMM v4 SOL-vault reserve check when `meta.poolId` / `quoteVault` is present, then Jupiter ExactIn SOL → mint |

Logs include mint, SOL spent (intent), expected/min tokens (Pump), Jupiter out amount, and the submitted signature, then confirmation. Successful buys update `risk.journalPath` (daily spend + open positions).

### Sells → daily loss

```bash
npm run sniper -- sell --mint <TOKEN_MINT> --dry-run
# live:
npm run sniper -- sell --mint <TOKEN_MINT> --no-dry-run
```

Live sells use Jupiter (token → SOL), then `journal.recordSell` computes `lossSol = max(0, costBasis - proceeds)` and accrues `dailyLossSol` so the daily loss limit is enforced on later buys.

### Mainnet / private RPC (real SOL)

```bash
# 1. Fund a dedicated hot wallet; export keypair JSON (never commit).
# 2. Point config at a reliable RPC + that wallet path.
# 3. Keep maxSolPerTrade tiny (e.g. 0.01) and raise slippage for launches.

npm run sniper -- launch --no-dry-run --source logs
# or
npm run sniper -- copy --no-dry-run --source logs
```

**Needed for a successful submit:**

- Working RPC (HTTP + websocket for `logs`)
- Wallet key file on disk
- Enough SOL for `maxSolPerTrade` + ATA rent + priority fees
- For Pump launches: an active (non-migrated) SOL-paired bonding curve
- For Raydium / graduated tokens: Jupiter must find a route (brand-new pools may lag)

Mock + `--no-dry-run` will attempt live encode against fixture mints and **fail gates** (invalid mint) or RPC lookups — use `logs` + real events for end-to-end live tests.

### Devnet note

Pump.fun program state and Jupiter mainnet routes are **mainnet-oriented**. Devnet dry-run / readiness works; live Pump buys generally need mainnet (or a cluster where those programs and curves exist).

## Tests

Unit/fixture tests cover encode math, PDAs, instruction bytes, wallet load, risk gates (cap/dup/LP/e-stop), and live safety gates — no SOL is spent:

```bash
npm test
npm run typecheck
```

## Project layout

```text
src/
  index.ts                 CLI entry (commander subcommands)
  config.ts                YAML + env + CLI overrides
  rpc.ts                   Connection + slot/health probe
  wallet.ts                Load keypair JSON (never logs secrets)
  logger.ts                Simple timestamped logs
  types.ts                 Config + mode interfaces
  execution/
    types.ts               Shared SwapIntent / BuyExecutor / CopySignal
    buy.ts                 Dry-run + live encode/sign/send + risk gates
    pumpfun.ts             PDAs, curve decode, buy_exact_sol_in
    jupiter.ts             Jupiter quote + swap tx build
    *.test.ts              Fixture / gate tests
  risk/
    gates.ts               O(1) risk / e-stop / liquidity helpers
    journal.ts             Daily spend / open positions / sell→loss
  execution/
    sell.ts                Jupiter sell + journal.recordSell
    raydium.ts             AMM v4 decode + live SOL vault liquidity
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
- Live requires an explicit `--no-dry-run` plus a local wallet key and balance checks.
- Wallet material stays on disk under a path you configure; this CLI does not print private keys.
- Use a dedicated hot wallet with small balances for live trading.
