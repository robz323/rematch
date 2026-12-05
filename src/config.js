import "dotenv/config";

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) {
    console.error(`Falta ${name} en el archivo .env`);
    process.exit(1);
  }
  return value;
}

export const config = {
  anthropic: {
    apiKey: () => required("ANTHROPIC_API_KEY"),
    hasKey: () => Boolean(process.env.ANTHROPIC_API_KEY?.trim()),
    model: process.env.ANTHROPIC_MODEL?.trim() || "claude-sonnet-5-5",
  },
  telegramToken: () => required("TELEGRAM_BOT_TOKEN"),
  hedera: {
    network: process.env.HEDERA_NETWORK?.trim() || "testnet",
    accountId: () => required("HEDERA_ACCOUNT_ID"),
    privateKey: () => required("HEDERA_PRIVATE_KEY").replace(/^0x/, ""),
    topicId: () => process.env.HEDERA_TOPIC_ID?.trim() || null,
    tokenId: () => process.env.HEDERA_TOKEN_ID?.trim() || null,
    escrowId: () => process.env.ESCROW_CONTRACT_ID?.trim() || null,
  },
  ens: {
    botKey: () => process.env.ENS_BOT_PRIVATE_KEY?.trim() || null,
    parent: () => process.env.ENS_PARENT_NAME?.trim() || null, // ej. rematchmarket.eth
    resolver: () => process.env.ENS_RESOLVER_ADDRESS?.trim() || null, // Permissioned Resolver del nombre padre
    rpcUrl: () => process.env.SEPOLIA_RPC_URL?.trim() || "https://ethereum-sepolia-rpc.publicnode.com",
  },
  x402: {
    network: `hedera:${process.env.HEDERA_NETWORK?.trim() || "testnet"}`,
    port: Number(process.env.X402_PORT || 4021),
    facilitatorAccountId: () => process.env.FACILITATOR_ACCOUNT_ID?.trim() || null,
    facilitatorPrivateKey: () => process.env.FACILITATOR_PRIVATE_KEY?.trim().replace(/^0x/, "") || null,
    // Precio del servicio de precios (pago por consulta), en tinybars: 0.1 HBAR
    priceCheckTinybars: process.env.X402_PRICE_TINYBARS?.trim() || "10000000",
  },
};
