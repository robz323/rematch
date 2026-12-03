// Agente vendedor: mira la foto, identifica el articulo y propone el anuncio con precio.
import Anthropic from "@anthropic-ai/sdk";
import { config } from "../config.js";

const CATEGORIES = ["padel", "tenis", "ciclismo", "running", "hyrox_crossfit", "gym", "reloj_deportivo", "ropa_deportiva", "calzado", "otro"];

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
- Se honesto con la confianza: si no reconoces el modelo exacto, dilo y usa confidence "baja".
- Los precios son de reventa entre particulares en Mexico, no de tienda.
- Si el vendedor da datos en el texto (estado, años de uso, precio deseado), tomalos en cuenta.
- Si la foto no es un articulo deportivo, marca is_sports_item false.
- Responde SIEMPRE llamando a la herramienta create_listing, sin texto adicional.`;

// Regla de Rematch: si el vendedor dijo un precio, su agente nunca baja mas de 5% de ese precio.
export const MAX_DISCOUNT = 0.05;

export function applySellerRules(item) {
  const ask = Number(item.seller_ask_mxn) || 0;
  if (ask > 0) {
    item.floor_price_mxn = Math.round(ask * (1 - MAX_DISCOUNT));
    item.suggested_price_mxn = Math.max(item.suggested_price_mxn, ask);
  }
  return item;
}

let anthropic;
function client() {
  anthropic ??= new Anthropic({ apiKey: config.anthropic.apiKey() });
  return anthropic;
}

export async function analyzeItem({ imageBase64, mediaType = "image/jpeg", sellerNote = "" }) {
  const msg = await client().messages.create({
    model: config.anthropic.model,
    max_tokens: 1024,
    system: SYSTEM,
    tools: [listingTool],
    tool_choice: { type: "auto" }, // este modelo no acepta forzar la herramienta
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: mediaType, data: imageBase64 } },
          { type: "text", text: sellerNote ? `Nota del vendedor: ${sellerNote}` : "El vendedor no agrego nota." },
        ],
      },
    ],
  });
  const block = msg.content.find((b) => b.type === "tool_use" && b.name === "create_listing");
  if (block) return applySellerRules(block.input);

  // Respaldo: si contesto en texto, buscamos el JSON dentro de la respuesta
  const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  const json = text.match(/\{[\s\S]*\}/);
  if (json) {
    try {
      return applySellerRules(JSON.parse(json[0]));
    } catch {}
  }
  console.error("Respuesta del modelo sin anuncio:", text);
  throw new Error("El modelo no devolvio un anuncio");
}
