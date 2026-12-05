// Agente comprador: entiende que busca la persona y encuentra anuncios publicados.
import { callTool } from "../llm.js";
import { CATEGORIES } from "./seller.js";
import { listings } from "../store.js";

const searchTool = {
  name: "parse_search",
  description: "Interpreta lo que busca un comprador de equipo deportivo de segunda mano.",
  input_schema: {
    type: "object",
    properties: {
      category: { type: "string", enum: CATEGORIES },
      keywords: { type: "array", items: { type: "string" }, description: "Marcas, modelos o palabras clave en minusculas" },
      max_budget_mxn: { type: "number", description: "Presupuesto maximo en MXN. 0 si no lo dijo" },
      summary: { type: "string", description: "Resumen de lo que busca, max 60 caracteres" },
    },
    required: ["category", "keywords", "max_budget_mxn", "summary"],
  },
};

export async function parseRequest(text) {
  return callTool({
    system: "Eres el agente comprador de Rematch, un mercado de equipo deportivo de segunda mano en Mexico. Interpreta la busqueda del usuario.",
    tool: searchTool,
    content: [{ type: "text", text }],
    maxTokens: 400,
  });
}

// Categorias que se traslapan: unos tenis de Hyrox tambien son "calzado" y sirven para el gym.
const RELATED = [
  ["calzado", "running", "hyrox_crossfit", "gym"],
  ["ropa_deportiva", "running", "hyrox_crossfit", "gym", "padel", "tenis", "ciclismo"],
  ["reloj_deportivo", "running", "ciclismo", "hyrox_crossfit"],
  ["padel", "tenis"],
];
const related = (a, b) => a === b || RELATED.some((g) => g.includes(a) && g.includes(b));

// Que tanto coincide un anuncio con una busqueda (0 = nada).
export function scoreListing(search, l) {
  const kws = (search.keywords ?? []).map((k) => k.toLowerCase());
  const hay = `${l.title} ${l.brand} ${l.model} ${l.description}`.toLowerCase();
  const hits = kws.filter((k) => hay.includes(k)).length;
  const sameCat = l.category === search.category;
  const relCat = !sameCat && related(l.category, search.category);

  const matches = sameCat || (relCat && hits >= 1) || hits >= 2;
  if (!matches) return 0;
  let score = (sameCat ? 10 : relCat ? 6 : 0) + hits * 3;
  if (search.max_budget_mxn && l.floor_price_mxn <= search.max_budget_mxn * 1.15) score += 2;
  return score;
}

// Busca anuncios publicados que coincidan, del mejor al peor.
export function findMatches(search) {
  return listings
    .list((l) => l.status === "published")
    .map((listing) => ({ listing, score: scoreListing(search, listing) }))
    .filter((m) => m.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((m) => m.listing);
}
