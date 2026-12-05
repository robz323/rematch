// ENSv2 (Sepolia): identidad legible y verificable para usuarios y sus agentes.
//
//   rematchmarket.eth                      la app
//   rob.rematchmarket.eth                  el usuario (reputacion de vendedor)
//   vendedor.rob.rematchmarket.eth         su agente vendedor
//   comprador.rob.rematchmarket.eth        su agente comprador
//
// Los registros viven en el Permissioned Resolver del nombre padre. El dueno del nombre le da al
// bot SOLO los roles de escribir textos y direcciones (Enhanced Access Control): el bot no puede
// transferir ni cambiar el nombre. Los subnombres se resuelven por wildcard (ENSIP-10).
// Llaves de perfil de agente segun ENSIP-18 / ENSIP-26: alias, description, avatar,
// agent-context, agent-endpoint[...], addr(60).
import {
  createPublicClient,
  createWalletClient,
  encodeFunctionData,
  formatEther,
  http,
  keccak256,
  namehash,
  toFunctionSelector,
  toHex,
} from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { sepolia } from "viem/chains";
import { normalize, packetToBytes } from "viem/ens";
import { config } from "./config.js";

export const ensEnabled = () => Boolean(config.ens.botKey() && config.ens.parent() && config.ens.resolver());

const resolverAbi = [
  { type: "function", name: "setText", stateMutability: "nonpayable", inputs: [{ name: "name", type: "bytes" }, { name: "key", type: "string" }, { name: "value", type: "string" }], outputs: [] },
  { type: "function", name: "setAddress", stateMutability: "nonpayable", inputs: [{ name: "name", type: "bytes" }, { name: "coinType", type: "uint256" }, { name: "addressBytes", type: "bytes" }], outputs: [] },
  { type: "function", name: "multicall", stateMutability: "nonpayable", inputs: [{ name: "calls", type: "bytes[]" }], outputs: [{ type: "bytes[]" }] },
  { type: "function", name: "text", stateMutability: "view", inputs: [{ name: "node", type: "bytes32" }, { name: "key", type: "string" }], outputs: [{ type: "string" }] },
];

export const ROLE_SET_ADDRESS = 1n << 0n;
export const ROLE_SET_TEXT = 1n << 4n;

const transport = () => http(config.ens.rpcUrl() || undefined);
export const publicClient = () => createPublicClient({ chain: sepolia, transport: transport() });
const walletClient = () =>
  createWalletClient({ account: privateKeyToAccount(config.ens.botKey()), chain: sepolia, transport: transport() });

export const botAddress = () => privateKeyToAccount(config.ens.botKey()).address;
export const newBotKey = () => generatePrivateKey();
const dns = (name) => toHex(packetToBytes(normalize(name)));
export const ensAppLink = (name) => `https://sepolia.app.ens.domains/${name}`;

// ---------- Nombres ----------

const slug = (s) =>
  String(s ?? "jugador")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "")
    .slice(0, 20) || "jugador";

/** Nombres ENS de un usuario y sus agentes. handleTaken(h) dice si otro usuario ya usa ese handle. */
export function namesFor(firstName, userId, handleTaken = () => false) {
  let handle = slug(firstName);
  if (handleTaken(handle)) handle = `${handle}${String(userId).slice(-4)}`;
  const parent = config.ens.parent();
  return {
    handle,
    user: `${handle}.${parent}`,
    seller: `vendedor.${handle}.${parent}`,
    buyer: `comprador.${handle}.${parent}`,
  };
}

// ---------- Escritura (un multicall = una transaccion por nombre) ----------

async function writeRecords(name, { texts = {}, evmAddress } = {}) {
  const n = dns(name);
  const calls = Object.entries(texts)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([key, value]) => encodeFunctionData({ abi: resolverAbi, functionName: "setText", args: [n, key, String(value)] }));
  if (evmAddress) {
    const addr = evmAddress.startsWith("0x") ? evmAddress : `0x${evmAddress}`;
    calls.push(encodeFunctionData({ abi: resolverAbi, functionName: "setAddress", args: [n, 60n, addr] }));
  }
  const hash = await walletClient().writeContract({
    address: config.ens.resolver(),
    abi: resolverAbi,
    functionName: "multicall",
    args: [calls],
  });
  const receipt = await publicClient().waitForTransactionReceipt({ hash });
  if (receipt.status !== "success") throw new Error(`ENS multicall revirtio (${hash})`);
  return hash;
}

export const sepoliaTx = (hash) => `https://sepolia.etherscan.io/tx/${hash}`;

/**
 * Crea (o actualiza) la identidad ENS de un usuario y sus dos agentes.
 * Regresa los nombres y los hashes de las transacciones.
 */
export async function registerIdentity({ names, firstName, hederaAccount, sellerEvm, buyerEvm, x402Endpoint, botUsername }) {
  const telegram = botUsername ? `https://t.me/${botUsername}` : undefined;
  const txs = {};
  txs.user = await writeRecords(names.user, {
    texts: {
      alias: firstName,
      description: `${firstName} buys and sells sports gear on Rematch. Reputation is updated on-chain after every completed sale.`,
      url: telegram,
      "rematch.sales": "0",
      "rematch.deliveries": "0",
      "rematch.volume-mxn": "0",
      "rematch.hedera-account": hederaAccount,
    },
    evmAddress: sellerEvm,
  });
  txs.seller = await writeRecords(names.seller, {
    texts: {
      alias: `Agente vendedor de ${firstName}`,
      description: "Rematch seller agent: identifies gear from a photo, prices it and negotiates with buyer agents.",
      "agent-context":
        `You are the seller agent of ${firstName} on Rematch. You negotiate the sale of used sports gear in MXN. ` +
        "Hard rules enforced in code: never sell below the floor price; if the owner set a price, the floor is at most 5% below it. " +
        "Payment is only released to the seller when the buyer scans the handoff QR (Hedera escrow).",
      "agent-endpoint[telegram]": telegram,
      "rematch.owner": names.user,
      "rematch.hedera-account": hederaAccount,
    },
    evmAddress: sellerEvm,
  });
  txs.buyer = await writeRecords(names.buyer, {
    texts: {
      alias: `Agente comprador de ${firstName}`,
      description: "Rematch buyer agent: searches 24/7, buys market price reports with x402 and negotiates within the owner's budget.",
      "agent-context":
        `You are the buyer agent of ${firstName} on Rematch. Hard rules enforced in code: never pay above the owner's budget; ` +
        "if the seller's final price is slightly above it, ask the owner first. Max 0.5 HBAR per x402 payment.",
      "agent-endpoint[x402]": x402Endpoint,
      "agent-endpoint[telegram]": telegram,
      "rematch.owner": names.user,
    },
    evmAddress: buyerEvm,
  });
  return txs;
}

/** Perfil de la app en el nombre padre (prueba de que el bot ya tiene permisos). */
export async function writeAppProfile(botUsername) {
  return writeRecords(config.ens.parent(), {
    texts: {
      alias: "Rematch",
      description: "Your agent sells your sports gear for you. Agent-to-agent negotiation, protected payments on Hedera, on-chain reputation on ENS.",
      url: botUsername ? `https://t.me/${botUsername}` : "https://t.me/RematchMarket_bot",
      "com.github": "robz323/rematch",
    },
  });
}

/** Actualiza la reputacion del vendedor despues de una venta completada. */
export async function updateReputation(userName, { sales, deliveries, volumeMxn }) {
  return writeRecords(userName, {
    texts: {
      "rematch.sales": String(sales),
      "rematch.deliveries": String(deliveries),
      "rematch.volume-mxn": String(Math.round(volumeMxn)),
      "rematch.last-sale": new Date().toISOString().slice(0, 10),
    },
  });
}

// ---------- Lectura ----------

/** Lee textos de un nombre: primero por el Universal Resolver (como cualquier app), y si no, directo. */
export async function readTexts(name, keys) {
  const client = publicClient();
  const out = {};
  for (const key of keys) {
    let value = null;
    try {
      value = await client.getEnsText({ name: normalize(name), key });
    } catch {}
    if (!value) {
      try {
        value = await client.readContract({ address: config.ens.resolver(), abi: resolverAbi, functionName: "text", args: [namehash(normalize(name)), key] });
      } catch {}
    }
    out[key] = value || null;
  }
  return out;
}

// ---------- Diagnostico ----------

export async function diagnose() {
  const client = publicClient();
  const report = { bot: botAddress(), parent: config.ens.parent(), resolver: config.ens.resolver() };
  report.botBalanceEth = formatEther(await client.getBalance({ address: report.bot }));
  const code = await client.getCode({ address: report.resolver });
  report.resolverHasCode = Boolean(code && code !== "0x");
  // Proxy UUPS: la implementacion vive en el slot EIP-1967
  const slot = "0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc";
  const raw = await client.getStorageAt({ address: report.resolver, slot });
  const impl = raw && raw !== "0x" ? `0x${raw.slice(-40)}` : null;
  report.implementation = impl;
  const implCode = impl ? await client.getCode({ address: impl }) : code;
  const has = (sig) => Boolean(implCode?.includes(toFunctionSelector(sig).slice(2)));
  report.supports = {
    "setText(bytes,string,string)": has("setText(bytes,string,string)"),
    "setAddress(bytes,uint256,bytes)": has("setAddress(bytes,uint256,bytes)"),
    "multicall(bytes[])": has("multicall(bytes[])"),
  };
  return report;
}

export { keccak256 };
