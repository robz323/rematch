// Configura la identidad ENS de Rematch en Sepolia (ENSv2). Se corre las veces que haga falta.
import { encodeFunctionData } from "viem";
import { config } from "../src/config.js";
import { ROLE_SET_ADDRESS, ROLE_SET_TEXT, botAddress, diagnose, newBotKey, readTexts, sepoliaTx, writeAppProfile } from "../src/ens.js";

if (!config.ens.botKey()) {
  const key = newBotKey();
  const { privateKeyToAccount } = await import("viem/accounts");
  console.log("Cree una wallet NUEVA solo para el bot (no es tu MetaMask):\n");
  console.log(`>> Agrega a tu .env:  ENS_BOT_PRIVATE_KEY=${key}`);
  console.log(`\nDireccion del bot: ${privateKeyToAccount(key).address}`);
  console.log("Mandale ~0.03 ETH de Sepolia desde tu MetaMask y vuelve a correr: npm run setup:ens");
  process.exit(0);
}

const roles = ROLE_SET_TEXT | ROLE_SET_ADDRESS;
console.log(`Bot ENS: ${botAddress()}`);

if (!config.ens.parent() || !config.ens.resolver()) {
  console.log(`
Siguiente paso:
1. Registra tu nombre en la ENS App (Sepolia, ENSv2) con tu MetaMask, por ejemplo rematchmarket.eth
2. Copia la direccion de su Permissioned Resolver
3. Agrega a tu .env:
   ENS_PARENT_NAME=rematchmarket.eth
   ENS_RESOLVER_ADDRESS=0x...
4. Dale al bot permiso de escribir textos y direcciones en ese resolver:
   grantRootRoles(${roles}, ${botAddress()})
   (calldata: ${encodeFunctionData({ abi: [{ type: "function", name: "grantRootRoles", inputs: [{ type: "uint256" }, { type: "address" }], outputs: [], stateMutability: "nonpayable" }], functionName: "grantRootRoles", args: [roles, botAddress()] })})
5. Vuelve a correr: npm run setup:ens`);
  process.exit(0);
}

const report = await diagnose();
console.log(JSON.stringify(report, null, 2));
if (Number(report.botBalanceEth) < 0.005) console.log("\n⚠️  El bot tiene poco ETH de Sepolia para escribir registros.");

let parentTexts = await readTexts(config.ens.parent(), ["alias", "description", "url"]);
if (!parentTexts.alias) {
  console.log("\nProbando permisos: escribiendo el perfil de la app en el nombre padre...");
  try {
    const hash = await writeAppProfile();
    console.log(`✅ El bot ya puede escribir en ENS: ${sepoliaTx(hash)}`);
    parentTexts = await readTexts(config.ens.parent(), ["alias", "description", "url"]);
  } catch (err) {
    console.log(`❌ El bot todavia no tiene permisos (${err.shortMessage ?? err.message})`);
    console.log(`   Dale Set Text + Set Address (User, All names) a ${botAddress()} en el resolver.`);
    process.exit(1);
  }
}
console.log("\nPerfil de la app en ENS:", parentTexts);
console.log("\nTodo listo: ENS activo. Corre npm run bot");
