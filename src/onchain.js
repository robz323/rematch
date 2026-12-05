// Todo lo que pasa en Hedera para el pago protegido:
// - tMXN: un "peso de prueba" creado con Hedera Token Service (HTS), 2 decimales.
// - Carteras de agente: cada usuario de Telegram tiene una cuenta Hedera que el bot crea por el.
// - RematchEscrow: contrato que guarda el pago y lo libera con el secreto del QR.
import crypto from "node:crypto";
import fs from "node:fs";
import {
  AccountAllowanceApproveTransaction,
  AccountCreateTransaction,
  AccountId,
  Client,
  ContractCreateFlow,
  ContractExecuteTransaction,
  ContractFunctionParameters,
  ContractId,
  Hbar,
  PrivateKey,
  TokenCreateTransaction,
  TokenId,
  TokenSupplyType,
  TransferTransaction,
} from "@hashgraph/sdk";
import { hexToString, keccak256, toBytes } from "viem";
import { config } from "./config.js";
import { getClient, mirrorUrl } from "./hedera.js";
import { wallets } from "./store.js";

export const DECIMALS = 2;
export const WELCOME_BALANCE_MXN = 5000;
const toUnits = (mxn) => Math.round(mxn * 10 ** DECIMALS);
const fromUnits = (u) => Number(u) / 10 ** DECIMALS;

function clientFor(accountId, privateKey) {
  const c = config.hedera.network === "mainnet" ? Client.forMainnet() : Client.forTestnet();
  c.setMaxAttempts(30).setMaxBackoff(16_000).setRequestTimeout(180_000);
  c.setDefaultMaxTransactionFee(new Hbar(10));
  return c.setOperator(AccountId.fromString(accountId), PrivateKey.fromStringECDSA(privateKey));
}

// ---------- Setup (una sola vez) ----------

export async function createPesoToken() {
  const operatorKey = PrivateKey.fromStringECDSA(config.hedera.privateKey());
  const tx = await new TokenCreateTransaction()
    .setTokenName("Rematch Peso (test)")
    .setTokenSymbol("tMXN")
    .setDecimals(DECIMALS)
    .setInitialSupply(toUnits(10_000_000))
    .setSupplyType(TokenSupplyType.Infinite)
    .setTreasuryAccountId(config.hedera.accountId())
    .setAdminKey(operatorKey.publicKey)
    .setSupplyKey(operatorKey.publicKey)
    .setTokenMemo("Test peso for the Rematch hackathon demo. In production: a real MXN or USD stablecoin.")
    .execute(getClient());
  const receipt = await tx.getReceipt(getClient());
  return receipt.tokenId.toString();
}

export async function deployEscrow(tokenId) {
  const { bytecode } = JSON.parse(fs.readFileSync(new URL("../contracts/RematchEscrow.json", import.meta.url)));
  const tx = await new ContractCreateFlow()
    .setBytecode(bytecode)
    .setGas(1_500_000)
    .setMaxAutomaticTokenAssociations(10)
    .setConstructorParameters(new ContractFunctionParameters().addAddress(TokenId.fromString(tokenId).toSolidityAddress()))
    .execute(getClient());
  const receipt = await tx.getReceipt(getClient());
  return receipt.contractId.toString();
}

// Cuenta ECDSA dedicada para el facilitador x402 (separada del operador y de los vendedores)
export async function createFacilitatorAccount() {
  const key = PrivateKey.generateECDSA();
  const tx = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(key)
    .setInitialBalance(new Hbar(30))
    .setAccountMemo("Rematch x402 facilitator (fee payer)")
    .execute(getClient());
  const accountId = (await tx.getReceipt(getClient())).accountId.toString();
  return { accountId, privateKey: key.toStringRaw() };
}

// ---------- Carteras de agente ----------

/**
 * Regresa la cartera de un usuario, y si no existe la crea: cuenta Hedera con un poco de HBAR
 * para comisiones y $5,000 tMXN de bienvenida. El usuario nunca ve llaves ni direcciones.
 */
export async function ensureWallet(key, label = "") {
  const existing = wallets.get(String(key));
  if (existing) return { ...existing, created: false };

  const privateKey = PrivateKey.generateECDSA();
  const createTx = await new AccountCreateTransaction()
    .setECDSAKeyWithAlias(privateKey)
    .setInitialBalance(new Hbar(15))
    .setMaxAutomaticTokenAssociations(10)
    .setAccountMemo(`Rematch agent wallet ${label}`.trim())
    .execute(getClient());
  const accountId = (await createTx.getReceipt(getClient())).accountId.toString();

  const fundTx = await new TransferTransaction()
    .addTokenTransfer(config.hedera.tokenId(), config.hedera.accountId(), -toUnits(WELCOME_BALANCE_MXN))
    .addTokenTransfer(config.hedera.tokenId(), accountId, toUnits(WELCOME_BALANCE_MXN))
    .execute(getClient());
  await fundTx.getReceipt(getClient());

  const wallet = wallets.put(String(key), {
    label,
    accountId,
    evmAddress: privateKey.publicKey.toEvmAddress(),
    privateKey: privateKey.toStringRaw(), // demo: custodiado por el bot
  });
  return { ...wallet, created: true };
}

// Recarga de pesos de prueba (demo): la tesoreria de tMXN le manda saldo a una cartera.
// En produccion esto seria un deposito por SPEI convertido a stablecoin.
export async function topUp(accountId, mxn = WELCOME_BALANCE_MXN) {
  const tx = await new TransferTransaction()
    .addTokenTransfer(config.hedera.tokenId(), config.hedera.accountId(), -toUnits(mxn))
    .addTokenTransfer(config.hedera.tokenId(), accountId, toUnits(mxn))
    .execute(getClient());
  await tx.getReceipt(getClient());
  return tx.transactionId.toString();
}

// Saldo en tMXN desde el Mirror Node. El Mirror Node tarda unos segundos en reflejar
// lo mas reciente, asi que despues de un movimiento esperamos antes de consultar (afterMs).
export async function pesoBalance(accountId, { afterMs = 0 } = {}) {
  if (afterMs) await new Promise((r) => setTimeout(r, afterMs));
  const res = await fetch(mirrorUrl(`accounts/${accountId}/tokens?token.id=${config.hedera.tokenId()}`));
  if (!res.ok) return null;
  const data = await res.json();
  return fromUnits(data.tokens?.[0]?.balance ?? 0);
}

// ---------- Pago protegido ----------

const dealIdFor = (negotiationId) => keccak256(toBytes(`rematch:${negotiationId}`));
const pad32 = (buf) => Buffer.concat([buf, Buffer.alloc(32 - buf.length)]);
const hexToBytes = (hex) => Buffer.from(hex.replace(/^0x/, ""), "hex");

/**
 * El agente del comprador deposita el precio en el contrato.
 * Regresa el secreto (va SOLO en el QR del comprador; el bot no lo guarda).
 */
export async function fundDeal({ negotiationId, buyer, seller, priceMxn, hours = 72 }) {
  const escrowId = config.hedera.escrowId();
  const amount = toUnits(priceMxn);
  const secret = crypto.randomBytes(24);
  const secretHash = keccak256(pad32(secret));
  const dealId = dealIdFor(negotiationId);
  const deadline = Math.floor(Date.now() / 1000) + hours * 3600;
  const buyerClient = clientFor(buyer.accountId, buyer.privateKey);

  try {
    // 1) El comprador autoriza al contrato a tomar exactamente el precio
    const approve = await new AccountAllowanceApproveTransaction()
      .approveTokenAllowance(config.hedera.tokenId(), buyer.accountId, ContractId.fromString(escrowId).toString(), amount)
      .execute(buyerClient);
    await approve.getReceipt(buyerClient);

    // 2) El agente del comprador llama fund() en el contrato
    const fund = await new ContractExecuteTransaction()
      .setContractId(escrowId)
      .setGas(800_000)
      .setFunction("fund", new ContractFunctionParameters()
        .addBytes32(hexToBytes(dealId))
        // Las carteras tienen alias EVM: Hedera exige pagarles en esa direccion (no en la 0.0.x),
        // si no la transferencia del token falla con INVALID_ALIAS_KEY.
        .addAddress(seller.evmAddress ?? AccountId.fromString(seller.accountId).toSolidityAddress())
        .addUint256(amount)
        .addBytes32(hexToBytes(secretHash))
        .addUint64(deadline))
      .execute(buyerClient);
    await fund.getReceipt(buyerClient);

    return {
      dealId,
      secretHash,
      secret: secret.toString("hex"),
      deadline,
      amount,
      txId: fund.transactionId.toString(),
    };
  } finally {
    buyerClient.close();
  }
}

/** Libera el pago al vendedor. Lo puede mandar cualquiera: el contrato solo paga al vendedor. */
export async function releaseDeal({ negotiationId, secretHex }) {
  const tx = await new ContractExecuteTransaction()
    .setContractId(config.hedera.escrowId())
    .setGas(600_000)
    .setFunction("release", new ContractFunctionParameters()
      .addBytes32(hexToBytes(dealIdFor(negotiationId)))
      .addBytes32(pad32(Buffer.from(secretHex, "hex"))))
    .execute(getClient());
  try {
    await tx.getReceipt(getClient());
  } catch (err) {
    const reason = await revertReason(tx.transactionId.toString());
    console.error(`release revirtio: ${reason ?? err.message} (${txLink(tx.transactionId.toString())})`);
    throw new Error(reason ? `el contrato dijo "${reason}"` : err.message);
  }
  return { txId: tx.transactionId.toString() };
}

// Link de HashScan para una transaccion (formato 0.0.x-segundos-nanos)
export function txLink(txId) {
  if (!txId.includes("@")) return `https://hashscan.io/${config.hedera.network}/transaction/${txId}`;
  const [acct, ts] = txId.split("@");
  const [s, n] = ts.split(".");
  return `https://hashscan.io/${config.hedera.network}/transaction/${acct}-${s}-${n}`;
}

export function contractLink() {
  return `https://hashscan.io/${config.hedera.network}/contract/${config.hedera.escrowId()}`;
}

// Si el contrato revierte, el Mirror Node guarda el motivo ("wrong secret", "not funded"...).
export async function revertReason(txId) {
  try {
    const [acct, ts] = txId.split("@");
    const [sec, nanos] = ts.split(".");
    await new Promise((r) => setTimeout(r, 5000)); // el Mirror Node tarda unos segundos
    const res = await fetch(mirrorUrl(`contracts/results/${acct}-${sec}-${nanos}`));
    if (!res.ok) return null;
    const { error_message: msg } = await res.json();
    if (!msg) return null;
    // Error(string): 0x08c379a0 + offset + length + texto
    if (msg.startsWith("0x08c379a0")) {
      const data = msg.slice(10);
      const len = parseInt(data.slice(64, 128), 16);
      return hexToString(`0x${data.slice(128, 128 + len * 2)}`);
    }
    return msg;
  } catch {
    return null;
  }
}
