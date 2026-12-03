// Primera prueba en Hedera: saldo, bitacora (HCS) y un mensaje de prueba.
import { config } from "../src/config.js";
import { closeClient, createAuditTopic, getHbarBalance, hashscan, logEvent } from "../src/hedera.js";

function explain(err) {
  console.error(`\nError: ${err.message}`);
  if (/BUSY|max attempts/i.test(err.message)) {
    console.error("Los nodos de testnet estan saturados. Espera 1 o 2 minutos y vuelve a correr: npm run check:hedera");
    console.error("Estado de la red: https://status.hedera.com");
  } else if (/INVALID_SIGNATURE/i.test(err.message)) {
    console.error("La llave privada no corresponde a la cuenta. Usa la 'HEX Encoded Private Key' ECDSA del portal.");
  }
  closeClient();
  process.exit(1);
}

try {
  const accountId = config.hedera.accountId();
  console.log(`Cuenta: ${accountId} (${config.hedera.network})`);
  console.log(`Saldo: ${await getHbarBalance()}`);

  let topicId = config.hedera.topicId();
  if (!topicId) {
    console.log("\nCreando bitacora en Hedera (puede tardar si la red esta ocupada)...");
    topicId = await createAuditTopic();
    console.log(`Bitacora creada: ${topicId}`);
    console.log(`>> Agrega esta linea a tu .env:  HEDERA_TOPIC_ID=${topicId}`);
  } else {
    console.log(`Bitacora existente: ${topicId}`);
  }

  const result = await logEvent({ type: "hello", msg: "Rematch is live on Hedera" }, topicId);
  console.log(`\nMensaje enviado: ${result.status}`);
  console.log(`Ver en HashScan: ${hashscan(`topic/${topicId}`)}`);
  closeClient();
} catch (err) {
  explain(err);
}
