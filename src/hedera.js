import {
  AccountBalanceQuery,
  Hbar,
  AccountId,
  Client,
  PrivateKey,
  TopicCreateTransaction,
  TopicMessageSubmitTransaction,
} from "@hashgraph/sdk";
import { config } from "./config.js";

let client;

export function getClient() {
  if (client) return client;
  const { network } = config.hedera;
  client = network === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  // Testnet suele responder BUSY cuando hay mucha carga: mas intentos y mas paciencia.
  client.setMaxAttempts(30);
  client.setMaxBackoff(16_000);
  client.setRequestTimeout(180_000);
  // El default de fee es bajo para desplegar contratos: le damos mas margen (solo se cobra lo que cuesta).
  client.setDefaultMaxTransactionFee(new Hbar(50));
  client.setDefaultMaxQueryPayment(new Hbar(5));
  client.setOperator(
    AccountId.fromString(config.hedera.accountId()),
    PrivateKey.fromStringECDSA(config.hedera.privateKey()),
  );
  return client;
}

export function hashscan(path) {
  return `https://hashscan.io/${config.hedera.network}/${path}`;
}

export function mirrorUrl(path) {
  const host = config.hedera.network === "mainnet" ? "mainnet-public" : config.hedera.network;
  return `https://${host}.mirrornode.hedera.com/api/v1/${path}`;
}

// El saldo se lee del Mirror Node (REST): no usa los nodos de consenso y no falla con BUSY.
export async function getHbarBalance(accountId = config.hedera.accountId()) {
  try {
    const res = await fetch(mirrorUrl(`accounts/${accountId}`));
    if (!res.ok) throw new Error(`Mirror Node respondio ${res.status}`);
    const data = await res.json();
    return `${(data.balance.balance / 1e8).toLocaleString("en-US", { maximumFractionDigits: 4 })} ℏ`;
  } catch (err) {
    console.warn(`Mirror Node fallo (${err.message}), intentando por gRPC...`);
    const balance = await new AccountBalanceQuery().setAccountId(accountId).execute(getClient());
    return balance.hbars.toString();
  }
}

// Bitacora publica de Rematch en Hedera Consensus Service (HCS)
export async function createAuditTopic() {
  const tx = await new TopicCreateTransaction()
    .setTopicMemo("Rematch audit log: listings, negotiations, escrow")
    .execute(getClient());
  const receipt = await tx.getReceipt(getClient());
  return receipt.topicId.toString();
}

export async function logEvent(event, topicId = config.hedera.topicId()) {
  if (!topicId) throw new Error("Falta HEDERA_TOPIC_ID en .env");
  const message = JSON.stringify({ app: "rematch", ts: new Date().toISOString(), ...event });
  const tx = await new TopicMessageSubmitTransaction()
    .setTopicId(topicId)
    .setMessage(message)
    .execute(getClient());
  const receipt = await tx.getReceipt(getClient());
  return { status: receipt.status.toString(), txId: tx.transactionId.toString() };
}

export function closeClient() {
  client?.close();
  client = undefined;
}
