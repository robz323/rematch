// Almacen simple de anuncios en un JSON local. Suficiente para el hackathon.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const FILE = path.resolve("data/listings.json");

function load() {
  try {
    return JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    return {};
  }
}

function save(db) {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE, JSON.stringify(db, null, 2));
}

export function createListing(data) {
  const db = load();
  const id = crypto.randomBytes(3).toString("hex");
  db[id] = { id, status: "draft", createdAt: new Date().toISOString(), ...data };
  save(db);
  return db[id];
}

export function getListing(id) {
  return load()[id] ?? null;
}

export function updateListing(id, patch) {
  const db = load();
  if (!db[id]) return null;
  db[id] = { ...db[id], ...patch, updatedAt: new Date().toISOString() };
  save(db);
  return db[id];
}

export function listListings(filter = () => true) {
  return Object.values(load()).filter(filter);
}
