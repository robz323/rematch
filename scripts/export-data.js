// Empaqueta la carpeta data/ (carteras, anuncios, reputacion) en un solo texto para el servidor.
// Se guarda en data-seed.b64 (NO se sube a GitHub). Pega su contenido en Railway como DATA_SEED_B64.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

const dir = path.resolve("data");
const files = {};
for (const f of fs.readdirSync(dir).filter((f) => f.endsWith(".json"))) {
  files[f.replace(/\.json$/, "")] = fs.readFileSync(path.join(dir, f), "utf8");
}
const b64 = zlib.gzipSync(Buffer.from(JSON.stringify(files))).toString("base64");
fs.writeFileSync("data-seed.b64", b64);
console.log(`Listo: data-seed.b64 (${b64.length} caracteres) con ${Object.keys(files).join(", ")}`);
console.log(`Empieza con "${b64.slice(0, 12)}" y termina con "${b64.slice(-12)}"`);
console.log("Abre el archivo, copia TODO su contenido y pegalo en Railway como variable DATA_SEED_B64.");
console.log("Para copiarlo directo al portapapeles en Mac:  pbcopy < data-seed.b64");
