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

// Que tanto coincide un anuncio con una busqueda (0 = nada). Prioriza categoria y palabras clave.
export function scoreListing(search, l) {
  const kws = (search.keywords ?? []).map((k) => k.toLowerCase());
  const hay = `${l.title} ${l.brand} ${l.model} ${l.description}`.toLowerCase();
  let score = 0;
  if (l.category === search.category) score += 10;
  for (const k of kws) if (hay.includes(k)) score += 3;
  if (search.max_budget_mxn && l.floor_price_mxn <= search.max_budget_mxn * 1.15) score += 2;
  return score >= 10 || (score > 0 && search.category === "otro") ? score : 0;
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
