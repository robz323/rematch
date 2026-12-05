# 🎾 Rematch

**Your agent sells your sports gear for you.**

Send a photo of your padel racket, bike, running shoes or watch to a Telegram bot. Your AI agent identifies the item, prices it, and negotiates with buyers' agents, never going below your floor price. The buyer pays into a protected payment on Hedera, and **the seller only gets paid when the buyer has the item in hand and scans a QR code at the in-person handoff.** No more getting scammed.

If you're looking for something that isn't listed yet, your buyer agent keeps searching 24/7 and negotiates on its own the moment it appears.

Built for **ETHGlobal Agentic Markets** (Dec 2026).

---

## Why

Second-hand sports gear is a big, informal market in Latin America: padel rackets, bikes, Hyrox shoes, smartwatches. It runs on WhatsApp groups and Marketplace, and it has two problems:

1. **Trust.** You pay and the item never arrives, or it's not what you were promised.
2. **Time.** Pricing, haggling and checking listings every day is tedious.

Rematch fixes both: **agents do the tedious work, and a smart contract holds the money until the buyer is happy.** Users never see a wallet, a key or a token. They see pesos.

## How it works

```
 Seller (Telegram)                  Rematch                            Hedera
 ───────────────                    ───────                            ──────
 📸 photo + "I want ~1,500"  ──▶  Seller agent (Claude vision)
                                    identifies brand/model/condition,
                                    fair range, floor price (−5% max)  ──▶ HCS: listing_published

 Buyer: /buscar padel racket,       Buyer agent
 budget 1,500                ──▶  pays a price oracle via x402      ──▶ x402: 0.1 ℏ, settled by facilitator
                                    negotiates with the seller agent   ──▶ HCS: every offer
                                    (each agent only knows its own
                                    private limit)
                                    asks the human before going over
                                    budget                             ──▶ HCS: human_approval

 🔒 "Pay protected"          ──▶  buyer's agent wallet             ──▶ RematchEscrow.fund() in tMXN (HTS)
 📱 QR code (secret)
 🎾 Handoff at the club:
 seller scans the QR         ──▶  bot reveals the secret           ──▶ RematchEscrow.release() → seller
                                    (72h without handoff → refund)
```

### The agents

| Agent | Brain | Rules (enforced in code, not by the LLM) |
|---|---|---|
| 🏷️ **Seller agent** | Claude reads the photo, identifies brand/model, estimates condition and fair price | Never sells below the floor. If the seller names a price, the floor is at most 5% below it. |
| 🛒 **Buyer agent** | Claude parses what you want and your budget, writes the messages | Never pays above your budget. If the seller's final price is slightly above, it **asks you first**. Max 0.5 ℏ per x402 payment. |
| 🔔 **Active search** | Same buyer agent, running 24/7 | When a new listing matches a saved search, it wakes up, buys a price report and negotiates on its own. |

**The LLM writes; the code decides.** Prices are computed by each agent's strategy with its own private information (the buyer never sees the seller's floor, the seller never sees the buyer's budget). They only exchange messages: offer, counter-offer, "final price", accept. A message that doesn't contain the exact price decided by the code is discarded and replaced by a template.

## Hedera integration

| Service | What Rematch uses it for |
|---|---|
| **Hedera Token Service (HTS)** | `tMXN`, a test peso with 2 decimals. Users see pesos, not crypto. In production this would be a real MXN or USD stablecoin with SPEI on/off-ramp. |
| **Smart contract (Hedera EVM)** | `RematchEscrow`: hash-locked protected payment. Funds go to the seller only with the buyer's secret (the QR), or back to the buyer after 72h. Nobody else, not even Rematch, can move them. |
| **x402 on Hedera** | Pay-per-request price oracle. The buyer agent pays 0.1 ℏ per report with `@x402/hedera` (exact scheme). A dedicated ECDSA facilitator account co-signs and pays network fees. |
| **Hedera Consensus Service (HCS)** | Public, verifiable audit log: listings, every negotiation offer, human approvals, deals, payments and releases. |
| **Account creation with EVM alias** | Every Telegram user gets an agent wallet (ECDSA, auto token association) created by the bot. |
| **Mirror Node REST** | Balances, revert reasons and contract call traces. |

## ENS integration (ENSv2 on Sepolia)

Every user and each of their agents gets a readable, verifiable identity under `rematchmarket.eth`:

```
rematchmarket.eth                    the app (alias, description, url)
rob.rematchmarket.eth                the user: on-chain seller reputation
vendedor.rob.rematchmarket.eth       their seller agent
comprador.rob.rematchmarket.eth      their buyer agent
```

| Record | Where | Standard |
|---|---|---|
| `alias`, `description`, `url` | app, users, agents | ENSIP-18 |
| `agent-context` (the agent's hard rules) | agents | ENSIP-26 |
| `agent-endpoint[x402]`, `agent-endpoint[telegram]` | agents | ENSIP-26 |
| `addr(60)` (each agent's own wallet) | users, agents | ENSIP-9/11 |
| `rematch.sales`, `rematch.deliveries`, `rematch.volume-mxn`, `rematch.last-sale` | users | ENSIP-5 text records |
| `rematch.hedera-account`, `rematch.owner` | users, agents | ENSIP-5 text records |

- **Records live in the name's Permissioned Resolver** (ENSv2). Subnames resolve by wildcard (ENSIP-10), so no subname tokens are needed.
- **Enhanced Access Control:** the owner of `rematchmarket.eth` granted the bot only `Set Text` + `Set Address` (user role, no admin). The bot can write profiles and reputation but cannot transfer, re-point or upgrade anything.
- **Reputation is used by the agents:** before negotiating, the buyer agent reads the seller's reputation from ENS through the Universal Resolver. After every QR release, the seller's reputation is updated on-chain.
- Each identity is written with one `multicall` per name.

### On-chain evidence (testnet)

| What | Link |
|---|---|
| tMXN token | [0.0.11718040](https://hashscan.io/testnet/token/0.0.11718040) |
| RematchEscrow contract | [0.0.11718134](https://hashscan.io/testnet/contract/0.0.11718134) |
| HCS audit log topic | [0.0.11716611](https://hashscan.io/testnet/topic/0.0.11716611) |
| Protected payment (fund) | [0.0.11718297-1796329764-552820260](https://hashscan.io/testnet/transaction/0.0.11718297-1796329764-552820260) |
| Release after QR scan | [0.0.11682270-1796329845-441627269](https://hashscan.io/testnet/transaction/0.0.11682270-1796329845-441627269) |
| x402 payment (price oracle) | [0.0.11735765-1796423225-493447211](https://hashscan.io/testnet/transaction/0.0.11735765-1796423225-493447211) |
| ENS: app profile on `rematchmarket.eth` | [0xd04a2cea…bba2](https://sepolia.etherscan.io/tx/0xd04a2cea1f23148ff16c86a6fd98e22f60602d7acd7cfb3a752064fff70fbba2) |
| ENS: reputation update after a sale | [0xbed1397e…2275c](https://sepolia.etherscan.io/tx/0xbed1397e41897361ed10f02d74f60eeccee1f94a66815e055c915b59c512275c) |

## Project structure

```
contracts/
  RematchEscrow.sol        hash-locked escrow for HTS tokens (with 0x167 association)
  RematchEscrow.json       compiled ABI + bytecode (solc 0.8.24)
src/
  bot.js                   Telegram bot (grammY): all user flows
  agents/seller.js         seller agent: photo → priced listing (+ seller rules)
  agents/buyer.js          buyer agent: parse search, match listings
  agents/negotiation.js    SellerAgent / BuyerAgent with private limits
  llm.js                   Anthropic client (structured output + short messages)
  onchain.js               tMXN, agent wallets, escrow fund/release
  x402.js                  x402 facilitator + resource server + paying client
  hedera.js                Hedera client, HCS audit log, Mirror Node
  ens.js                   ENSv2 identities, agent profiles, reputation (viem)
  store.js                 local JSON store (demo)
scripts/
  hedera-check.js          balance + HCS topic
  setup-onchain.js         create tMXN, deploy escrow, create x402 facilitator
  x402-test.js             end-to-end x402 payment test
  debug-tx.js              contract call trace from the Mirror Node
  setup-ens.js             ENS bot wallet, resolver diagnostics, permission check
```

## Run it

Requirements: Node 20+, a Hedera testnet ECDSA account, a Telegram bot token, an Anthropic API key.

```bash
npm install
cp .env.example .env          # fill TELEGRAM_BOT_TOKEN, HEDERA_ACCOUNT_ID, HEDERA_PRIVATE_KEY, ANTHROPIC_API_KEY
npm run check:hedera          # creates the HCS audit topic → add HEDERA_TOPIC_ID to .env
npm run setup:onchain         # creates tMXN, deploys RematchEscrow, creates the x402 facilitator → add the printed lines to .env
npm run test:x402             # optional: end-to-end x402 payment
npm run setup:ens             # ENS bot wallet → register your name on ENSv2 (Sepolia), grant the bot Set Text + Set Address, add ENS_* to .env
npm run bot
```

In Telegram:

- 📸 Send a photo (optionally with a note like *"used 3 months, I want ~1,500"*) → **Publish**
- `/buscar padel racket, budget 1,500` → watch the agents negotiate → **🔒 Pay protected** → scan the QR
- `/busquedas` → what your agent is searching for 24/7
- `/cartera` → your agents' wallets · `/recargar` → test pesos · `/pagar` → pending purchases
- `/perfil` → your ENS identity and on-chain reputation

## Honest limitations (hackathon scope)

- **Custodial demo wallets.** The bot generates and stores the agent wallets' keys locally. Production would use proper key management with on-chain guardrails per agent.
- **Both agents run in the same process.** They are separate objects with private state that only exchange messages; the next step is having them exchange offers over HCS.
- **tMXN is a test token.** Production would use a regulated stablecoin and a fiat on/off-ramp.
- **Local JSON storage**, single bot instance.

## Built with

Hedera (HTS, HCS, EVM, x402), ENSv2, Anthropic Claude (vision + language), grammY, viem, `@hashgraph/sdk`, `@x402/core`, `@x402/hedera`, solc. Code written with the help of Claude.

Made in Mexico City 🇲🇽 by Rob Zavala.
