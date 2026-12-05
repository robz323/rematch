// Almacen simple en archivos JSON locales (anuncios, negociaciones). Suficiente para el hackathon.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

import zlib from "node:zlib";

const DATA_DIR = path.resolve(process.env.DATA_DIR || "data");
const file = (name) => path.join(DATA_DIR, `${name}.json`);

// Servidor nuevo (Railway): si el volumen esta vacio, restaura los datos desde DATA_SEED_B64
// (generado con npm run export:data). Solo se usa una vez: si ya hay carteras, no toca nada.
(function restoreSeed() {
  const seed = process.env.DATA_SEED_B64?.trim();
  if (!seed || fs.existsSync(file("wallets"))) return;
  const files = JSON.parse(zlib.gunzipSync(Buffer.from(seed, "base64")).toString("utf8"));
  fs.mkdirSync(DATA_DIR, { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(file(name), content);
  console.log(`Datos restaurados desde DATA_SEED_B64: ${Object.keys(files).join(", ")}`);
})();

function load(name) {
  try {
    return JSON.parse(fs.readFileSync(file(name), "utf8"));
  } catch {
    return {};
  }
}

function save(name, db) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.writeFileSync(file(name), JSON.stringify(db, null, 2));
}

function collection(name) {
  return {
    create(data) {
      const db = load(name);
      const id = crypto.randomBytes(3).toString("hex");
      db[id] = { id, createdAt: new Date().toISOString(), ...data };
      save(name, db);
      return db[id];
    },
    put(id, data) {
      const db = load(name);
      db[id] = { id, createdAt: new Date().toISOString(), ...data };
      save(name, db);
      return db[id];
    },
    get(id) {
      return load(name)[id] ?? null;
    },
    update(id, patch) {
      const db = load(name);
      if (!db[id]) return null;
      db[id] = { ...db[id], ...patch, updatedAt: new Date().toISOString() };
      save(name, db);
      return db[id];
    },
    list(filter = () => true) {
      return Object.values(load(name)).filter(filter);
    },
  };
}

export const listings = collection("listings");
export const negotiations = collection("negotiations");
export const wallets = collection("wallets"); // demo: llaves custodiadas por el bot
export const deals = collection("deals");
export const identities = collection("identities"); // nombres ENS por usuario
export const searches = collection("searches"); // busquedas activas: el agente sigue buscando

// Compatibilidad con el paso 2
export const createListing = (d) => listings.create({ status: "draft", ...d });
export const getListing = (id) => listings.get(id);
export const updateListing = (id, p) => listings.update(id, p);
