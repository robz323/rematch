// Crea el peso de prueba (tMXN) y despliega el contrato de pago protegido. Se corre una vez.
import { config } from "../src/config.js";
import { closeClient } from "../src/hedera.js";
import { createFacilitatorAccount, createPesoToken, deployEscrow } from "../src/onchain.js";

try {
  let tokenId = config.hedera.tokenId();
  if (!tokenId) {
    console.log("Creando el peso de prueba tMXN en Hedera Token Service...");
    tokenId = await createPesoToken();
    console.log(`>> Agrega a tu .env:  HEDERA_TOKEN_ID=${tokenId}`);
  } else console.log(`tMXN existente: ${tokenId}`);
  console.log(`   https://hashscan.io/${config.hedera.network}/token/${tokenId}\n`);

  let escrowId = config.hedera.escrowId();
  if (!escrowId) {
    console.log("Desplegando el contrato RematchEscrow (puede tardar un minuto)...");
    escrowId = await deployEscrow(tokenId);
    console.log(`>> Agrega a tu .env:  ESCROW_CONTRACT_ID=${escrowId}`);
  } else console.log(`Contrato existente: ${escrowId}`);
  console.log(`   https://hashscan.io/${config.hedera.network}/contract/${escrowId}\n`);

  if (!config.x402.facilitatorAccountId()) {
    console.log("Creando la cuenta del facilitador x402 (paga las comisiones de red de los pagos x402)...");
    const f = await createFacilitatorAccount();
    console.log(`>> Agrega a tu .env:\nFACILITATOR_ACCOUNT_ID=${f.accountId}\nFACILITATOR_PRIVATE_KEY=${f.privateKey}`);
  } else console.log(`Facilitador x402 existente: ${config.x402.facilitatorAccountId()}`);
} catch (err) {
  console.error(`\nError: ${err.message}`);
  if (/BUSY|max attempts/i.test(err.message)) console.error("Testnet saturado: espera un minuto y vuelve a correr npm run setup:onchain");
  process.exitCode = 1;
} finally {
  closeClient();
}
