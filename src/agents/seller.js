// Agente vendedor: mira la foto, identifica el articulo y propone el anuncio con precio.
import { callTool } from "../llm.js";

export const CATEGORIES = ["padel", "tenis", "ciclismo", "running", "hyrox_crossfit", "gym", "reloj_deportivo", "ropa_deportiva", "calzado", "otro"];

const listingTool = {
  name: "create_listing",
  description: "Crea un anuncio de reventa para un articulo deportivo usado o nuevo a partir de la foto.",
  input_schema: {
    type: "object",
    properties: {
      is_sports_item: { type: "boolean", description: "true si la foto muestra un articulo deportivo vendible" },
      category: { type: "string", enum: CATEGORIES },
      brand: { type: "string", description: "Marca, o 'desconocida'" },
      model: { type: "string", description: "Modelo especifico si se reconoce, o 'desconocido'" },
      title: { type: "string", description: "Titulo corto del anuncio en espanol, max 60 caracteres" },
      description: { type: "string", description: "Descripcion del anuncio en espanol, 2 o 3 frases, tono cercano" },
      condition: { type: "string", enum: ["nuevo", "como_nuevo", "buen_estado", "uso_visible", "para_reparar"] },
      new_price_mxn: { type: "number", description: "Precio aproximado nuevo en Mexico, en MXN" },
      fair_min_mxn: { type: "number", description: "Precio justo minimo de reventa en MXN" },
      fair_max_mxn: { type: "number", description: "Precio justo maximo de reventa en MXN" },
      suggested_price_mxn: { type: "number", description: "Precio de publicacion sugerido en MXN" },
      floor_price_mxn: { type: "number", description: "Precio minimo recomendado para negociar en MXN" },
      confidence: { type: "string", enum: ["alta", "media", "baja"] },
      seller_ask_mxn: { type: "number", description: "Precio que pide el vendedor en su nota, en MXN. 0 si no menciono precio" },
      reasoning: { type: "string", description: "Por que ese precio, una frase corta de maximo 90 caracteres" },
    },
    required: ["is_sports_item", "category", "brand", "model", "title", "description", "condition", "new_price_mxn", "fair_min_mxn", "fair_max_mxn", "suggested_price_mxn", "floor_price_mxn", "confidence", "seller_ask_mxn", "reasoning"],
  },
};

const SYSTEM = `Eres el agente vendedor de Rematch, un mercado de equipo deportivo de segunda mano en Mexico.
Tu trabajo: identificar el articulo de la foto, estimar su estado y proponer un precio justo de reventa en pesos mexicanos.
Reglas:
- Lee con cuidado logos, letras y textos impresos en el articulo para identificar marca y modelo.
- Marcas comunes de padel: Bullpadel, Babolat, Head, Adidas, Nox, Siux, Kuikma (marca de Decathlon), Wilson, Star Vie, Varlion, Drop Shot, Black Crown, Vibora, Royal Padel, Dunlop, Oxdog.
- Marcas de Decathlon que se ven mucho en Mexico: Kuikma (padel), Rockrider y Van Rysel (ciclismo), Kalenji y Kiprun (running), Domyos (gym).
- No elijas una marca de la lista solo por parecido: si no ves el logo o el nombre con claridad, pon "desconocida".
- Si el vendedor menciona la marca, el modelo o el precio de nuevo en su nota o correccion, usa lo que el dice: el conoce su articulo.
- No inventes datos que no veas en la foto ni te diga el vendedor (tiempo de uso, accesorios, golpes reparados). Si no lo sabes, no lo menciones.
- Se honesto con la confianza: si no reconoces el modelo exacto, dilo y usa confidence "baja".
- Los precios son de reventa entre particulares en Mexico, no de tienda.
- Si el vendedor da datos en el texto (estado, años de uso, precio deseado), tomalos en cuenta.
- Si la foto no es un articulo deportivo, marca is_sports_item false.`;

// Regla de Rematch: si el vendedor dijo un precio, su agente nunca baja mas de 5% de ese precio.
export const MAX_DISCOUNT = 0.05;

const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.round(Number(v)) : null);

// Completa precios que falten para que el anuncio nunca salga con NaN.
function normalizePrices(item) {
  const ask = num(item.seller_ask_mxn);
  let suggested = num(item.suggested_price_mxn) ?? ask ?? num(item.fair_max_mxn) ?? num(item.fair_min_mxn);
  if (!suggested && num(item.new_price_mxn)) suggested = Math.round(num(item.new_price_mxn) * 0.6);
  if (!suggested) throw new Error("El modelo no pudo estimar un precio");
  item.suggested_price_mxn = suggested;
  item.fair_min_mxn = num(item.fair_min_mxn) ?? Math.round(suggested * 0.85);
  item.fair_max_mxn = num(item.fair_max_mxn) ?? Math.round(suggested * 1.1);
  item.floor_price_mxn = num(item.floor_price_mxn) ?? Math.round(suggested * 0.85);
  item.new_price_mxn = num(item.new_price_mxn);
  item.seller_ask_mxn = ask ?? 0;
  item.confidence ??= "baja";
  item.reasoning ??= "";
  return item;
}

/**
 * Lee del texto del vendedor el precio que pide ("quiero unos 2,500", "$2500", "2.5k").
 * Ignora numeros chicos como "6 meses". Si hay varios, toma el ultimo (la correccion mas reciente).
 */
export function parseAskFromNote(note = "") {
  const re = /\$?\s*(\d{1,3}(?:[,.]\d{3})+|\d+(?:\.\d+)?)\s*(k|mil)?/gi;
  let ask = null;
  for (const m of note.matchAll(re)) {
    let n = Number(m[1].replace(/[,.](?=\d{3}\b)/g, ""));
    if (m[2]) n *= 1000;
    if (n >= 100 && n <= 1_000_000) ask = Math.round(n);
  }
  return ask;
}

export function applySellerRules(item, sellerNote = "") {
  // El precio que escribio el vendedor manda sobre lo que haya estimado el modelo
  const parsed = parseAskFromNote(sellerNote);
  if (parsed) item.seller_ask_mxn = parsed;
  normalizePrices(item);
  const ask = Number(item.seller_ask_mxn) || 0;
  if (ask > 0) {
    item.floor_price_mxn = Math.round(ask * (1 - MAX_DISCOUNT));
    // Publica cerca de lo que pidio el vendedor: nunca abajo, y como mucho 10% arriba para negociar
    item.suggested_price_mxn = Math.min(Math.max(item.suggested_price_mxn, ask), Math.round((ask * 1.1) / 10) * 10);
  }
  return item;
}

export async function analyzeItem({ imageBase64, mediaType = "image/jpeg", sellerNote = "" }) {
  const item = await callTool({
    system: SYSTEM,
    tool: listingTool,
    content: [
      {
        type: "text",
        text: sellerNote
          ? `DATOS DEL VENDEDOR (son ciertos y tienen prioridad sobre lo que veas en la foto, incluida la marca):\n${sellerNote}`
          : "El vendedor no agrego datos.",
      },
      { type: "image", source: { type: "base64", media_type: mediaType, data: imageBase64 } },
    ],
  });
  return applySellerRules(item, sellerNote);
}
