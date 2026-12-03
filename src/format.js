const CONDITION = {
  nuevo: "Nuevo",
  como_nuevo: "Como nuevo",
  buen_estado: "Buen estado",
  uso_visible: "Uso visible",
  para_reparar: "Para reparar",
};

// Quita caracteres que rompen el Markdown de Telegram
export const clean = (t) => String(t ?? "").replace(/[*_`\[\]]/g, "");

export const mxn = (n) => `$${Math.round(n).toLocaleString("es-MX")} MXN`;

export function listingCard(l) {
  return [
    `🏷️ *${clean(l.title)}*`,
    ``,
    `${clean(l.description)}`,
    ``,
    `🔎 ${clean(l.brand)} · ${clean(l.model)}`,
    `📦 Estado: ${CONDITION[l.condition] ?? l.condition}`,
    `💰 Precio sugerido: *${mxn(l.suggested_price_mxn)}*`,
    `📊 Rango justo: ${mxn(l.fair_min_mxn)} a ${mxn(l.fair_max_mxn)} (nuevo ~${mxn(l.new_price_mxn)})`,
    `🤝 Tu agente no baja de: ${mxn(l.floor_price_mxn)}`,
    `🧠 Confianza: ${l.confidence}. ${clean(l.reasoning)}`,
  ].join("\n");
}
