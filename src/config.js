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
};
