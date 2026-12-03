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
  const lines = [
    `🏷️ *${clean(l.title)}*`,
    ``,
    clean(l.description),
    ``,
    `🔎 ${clean(l.brand)} · ${clean(l.model)}`,
    `📦 Estado: ${CONDITION[l.condition] ?? clean(l.condition)}`,
    `💰 Precio sugerido: *${mxn(l.suggested_price_mxn)}*`,
    `📊 Rango justo: ${mxn(l.fair_min_mxn)} a ${mxn(l.fair_max_mxn)}` + (l.new_price_mxn ? ` (nuevo ~${mxn(l.new_price_mxn)})` : ""),
  ];
  if (l.floor_price_mxn) lines.push(`🤝 Tu agente no baja de: ${mxn(l.floor_price_mxn)}`);
  if (l.confidence) lines.push(`🧠 Confianza: ${l.confidence}.${l.reasoning ? " " + clean(l.reasoning) : ""}`);
  return lines.join("\n");
}
