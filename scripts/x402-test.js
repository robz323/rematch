// Prueba de punta a punta de x402: levanta el servicio de precios y lo paga con una cartera de agente.
import { config } from "../src/config.js";
import { closeClient } from "../src/hedera.js";
import { wallets } from "../src/store.js";
import { buyPriceReport, startX402Server } from "../src/x402.js";
import { txLink } from "../src/onchain.js";

const srv = await startX402Server();
if (!srv) process.exit(1);
const wallet = wallets.list().find((w) => w.id.endsWith("-comprador")) ?? wallets.list()[0];
if (!wallet) {
  console.log("No hay carteras todavia: usa /cartera en el bot primero.");
  process.exit(1);
}
console.log(`\nAgente comprador ${wallet.accountId} pagando el servicio de precios con x402...`);
try {
  const { report, txId } = await buyPriceReport(wallet, "test");
  console.log("Reporte recibido:", report);
  if (txId) console.log(`Pago x402 en Hedera: ${txLink(txId)}`);
  console.log(`\nOK. Revisa en HashScan la cuenta ${config.hedera.accountId()}: recibio el pago.`);
} catch (err) {
  console.error("Fallo x402:", err);
  process.exitCode = 1;
} finally {
  srv.close();
  closeClient();
}
