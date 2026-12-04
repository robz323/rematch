// x402 en Hedera: servicio de precios que cobra por consulta (pay-per-request) en HBAR.
//
//  Agente comprador --GET--> /x402/price-check/:id
//                  <--402--  "paga 0.1 HBAR a 0.0.x"
//  firma la transferencia (sin enviarla) y reintenta con PAYMENT-SIGNATURE
//                  --GET-->  servidor verifica y liquida con el facilitador (que paga la comision de red)
//                  <--200--  reporte de precio de mercado + PAYMENT-RESPONSE (id de la transaccion)
//
// Facilitador y servidor de recursos corren dentro del mismo proceso del bot (puerto X402_PORT).
import http from "node:http";
import { x402Facilitator } from "@x402/core/facilitator";
import { x402ResourceServer } from "@x402/core/server";
import { x402Client, x402HTTPClient } from "@x402/core/client";
import {
  decodePaymentSignatureHeader,
  encodePaymentRequiredHeader,
  encodePaymentResponseHeader,
} from "@x402/core/http";
import {
  PrivateKey,
  createClientHederaSigner,
  createHederaClient,
  createHederaPreflightTransfer,
  createHederaSignAndSubmitTransaction,
  createHederaVerifyPayerSignature,
  toFacilitatorHederaSigner,
} from "@x402/hedera";
import { ExactHederaScheme as ClientScheme } from "@x402/hedera/exact/client";
import { ExactHederaScheme as ServerScheme } from "@x402/hedera/exact/server";
import { ExactHederaScheme as FacilitatorScheme } from "@x402/hedera/exact/facilitator";
import { config } from "./config.js";
import { listings } from "./store.js";

const NETWORK = config.x402.network;
export const x402Enabled = () => Boolean(config.x402.facilitatorAccountId() && config.x402.facilitatorPrivateKey());
export const priceCheckHbar = () => Number(config.x402.priceCheckTinybars) / 1e8;

let resourceServer;

async function buildResourceServer() {
  const feePayerId = config.x402.facilitatorAccountId();
  const feePayerKey = PrivateKey.fromStringECDSA(config.x402.facilitatorPrivateKey());
  const buildClient = (network) => {
    const c = createHederaClient(network);
    c.setOperator(feePayerId, feePayerKey);
    return c;
  };

  const signer = toFacilitatorHederaSigner({
    getAddresses: () => [feePayerId],
    signAndSubmitTransaction: createHederaSignAndSubmitTransaction(buildClient, feePayerKey),
    verifyPayerSignature: createHederaVerifyPayerSignature(),
    preflightTransfer: createHederaPreflightTransfer(),
  });
  const facilitator = new x402Facilitator().register(NETWORK, new FacilitatorScheme(signer));

  // El servidor de recursos habla con el facilitador local (mismo contrato que HTTPFacilitatorClient)
  const facilitatorClient = {
    verify: (payload, reqs) => facilitator.verify(payload, reqs),
    settle: (payload, reqs) => facilitator.settle(payload, reqs),
    getSupported: async () => facilitator.getSupported(),
  };
  const server = new x402ResourceServer(facilitatorClient).register(NETWORK, new ServerScheme());
  await server.initialize();
  return server;
}

async function requirementsFor() {
  return resourceServer.buildPaymentRequirements({
    scheme: "exact",
    network: NETWORK,
    payTo: config.hedera.accountId(), // el servicio de precios de Rematch cobra en la cuenta operadora
    price: { asset: "0.0.0", amount: config.x402.priceCheckTinybars }, // HBAR nativo, en tinybars
    maxTimeoutSeconds: 120,
  });
}

// Reporte de mercado que vende el servicio (pagado por consulta)
function priceReport(listingId) {
  const l = listings.get(listingId);
  if (!l) {
    return { listingId, item: "Test item", fairMinMxn: 1000, fairMaxMxn: 1500, newPriceMxn: 2500, source: "rematch-price-oracle" };
  }
  return {
    listingId,
    item: l.title,
    category: l.category,
    fairMinMxn: l.fair_min_mxn,
    fairMaxMxn: l.fair_max_mxn,
    newPriceMxn: l.new_price_mxn ?? null,
    condition: l.condition,
    source: "rematch-price-oracle",
  };
}

const send = (res, status, body, headers = {}) => {
  res.writeHead(status, { "Content-Type": "application/json", ...headers });
  res.end(JSON.stringify(body));
};

export async function startX402Server() {
  if (!x402Enabled()) {
    console.log("x402 desactivado: falta FACILITATOR_ACCOUNT_ID / FACILITATOR_PRIVATE_KEY (npm run setup:onchain)");
    return null;
  }
  resourceServer = await buildResourceServer();

  const srv = http.createServer(async (req, res) => {
    const m = req.url.match(/^\/x402\/price-check\/([\w-]+)/);
    if (!m) return send(res, 404, { error: "not found" });
    try {
      const [requirement] = await requirementsFor();
      const header = req.headers["payment-signature"] ?? req.headers["x-payment"];
      const resourceUrl = `http://localhost:${config.x402.port}${req.url}`;

      if (!header) {
        const paymentRequired = await resourceServer.createPaymentRequiredResponse([requirement], {
          url: resourceUrl,
          description: "Rematch price oracle: independent fair-price report for a listing",
          mimeType: "application/json",
        });
        return send(res, 402, paymentRequired, { "PAYMENT-REQUIRED": encodePaymentRequiredHeader(paymentRequired) });
      }

      const payload = decodePaymentSignatureHeader(header);
      const verification = await resourceServer.verifyPayment(payload, requirement);
      if (!verification.isValid) return send(res, 402, { error: "payment invalid", reason: verification.invalidReason });

      const settlement = await resourceServer.settlePayment(payload, requirement);
      if (!settlement.success) return send(res, 402, { error: "settlement failed", reason: settlement.errorReason });

      return send(res, 200, priceReport(m[1]), { "PAYMENT-RESPONSE": encodePaymentResponseHeader(settlement) });
    } catch (err) {
      console.error("x402 server:", err);
      return send(res, 500, { error: err.message });
    }
  });

  await new Promise((resolve) => srv.listen(config.x402.port, resolve));
  console.log(`x402 activo: servicio de precios en http://localhost:${config.x402.port}/x402/price-check/:id (${priceCheckHbar()} HBAR por consulta)`);
  return srv;
}

/**
 * El agente comprador compra un reporte de precio pagando con x402 desde su propia cartera.
 * Regresa { report, txId } o lanza error.
 */
export async function buyPriceReport(wallet, listingId) {
  const url = `http://localhost:${config.x402.port}/x402/price-check/${listingId}`;
  const signer = createClientHederaSigner(wallet.accountId, PrivateKey.fromStringECDSA(wallet.privateKey), { network: NETWORK });
  // Limite de gasto del agente: maximo 0.5 HBAR por pago x402 (nunca paga mas aunque se lo pidan)
  const client = new x402HTTPClient(
    x402Client.fromConfig({
      schemes: [{ network: NETWORK, client: new ClientScheme(signer) }],
      spendControls: { allowedAssets: [{ network: NETWORK, asset: "0.0.0", maxAmountPerPayment: "50000000" }] },
    }),
  );

  const first = await fetch(url);
  if (first.status !== 402) throw new Error(`se esperaba 402 y llego ${first.status}`);
  const paymentRequired = client.getPaymentRequiredResponse(
    (name) => first.headers.get(name),
    await first.clone().json().catch(() => undefined),
  );
  const payload = await client.createPaymentPayload(paymentRequired);
  const paid = await fetch(url, { headers: client.encodePaymentSignatureHeader(payload) });
  if (paid.status !== 200) throw new Error(`pago x402 rechazado (${paid.status}): ${await paid.text()}`);

  const settlement = client.getPaymentSettleResponse((name) => paid.headers.get(name));
  return { report: await paid.json(), txId: settlement?.transaction ?? null };
}
