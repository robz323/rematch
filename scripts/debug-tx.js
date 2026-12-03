// Diagnostico de una transaccion de contrato en Hedera: resultado, llamadas internas y saldos.
// Uso: npm run debug:tx -- <link de hashscan o txId>
import { config } from "../src/config.js";
import { mirrorUrl } from "../src/hedera.js";

const arg = process.argv[2] ?? "";
const m = arg.match(/(\d+\.\d+\.\d+)[-@](\d+)[-.](\d+)/);
if (!m) {
  console.log("Uso: npm run debug:tx -- <link de hashscan o txId>");
  process.exit(1);
}
const id = `${m[1]}-${m[2]}-${m[3]}`;
const get = async (path) => {
  const res = await fetch(mirrorUrl(path));
  return res.ok ? res.json() : { status: res.status };
};

const r = await get(`contracts/results/${id}`);
console.log("== Resultado ==");
console.log({ result: r.result, status: r.status, error_message: r.error_message, gas_limit: r.gas_limit, gas_used: r.gas_used, from: r.from, to: r.to });

const a = await get(`contracts/results/${id}/actions`);
console.log("\n== Llamadas internas ==");
for (const x of a.actions ?? []) {
  console.log({ depth: x.call_depth, type: x.call_type, op: x.call_operation_type, from: x.from, to: x.to, gas: x.gas, gas_used: x.gas_used, result_data_type: x.result_data_type, result_data: x.result_data?.slice(0, 140), input: x.input?.slice(0, 10) });
}

const escrow = config.hedera.escrowId();
const token = config.hedera.tokenId();
if (escrow && token) {
  const t = await get(`accounts/${escrow}/tokens?token.id=${token}`);
  console.log(`\n== Saldo tMXN del contrato ${escrow} ==`, t.tokens?.[0] ?? "sin asociacion o sin saldo");
}
