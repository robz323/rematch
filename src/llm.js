// Cliente de Anthropic compartido por todos los agentes.
import Anthropic from "@anthropic-ai/sdk";
import { config } from "./config.js";

let anthropic;
function client() {
  anthropic ??= new Anthropic({ apiKey: config.anthropic.apiKey() });
  return anthropic;
}

// Pide al modelo que llene un "formulario" (herramienta) y regresa los datos.
// Este modelo no acepta forzar la herramienta, asi que se lo pedimos en el system
// y si contesta en texto buscamos el JSON en la respuesta.
export async function callTool({ system, tool, content, maxTokens = 4096, attempts = 2 }) {
  const required = tool.input_schema.required ?? [];
  let lastError;
  for (let i = 1; i <= attempts; i++) {
    try {
      const msg = await client().messages.create({
        model: config.anthropic.model,
        max_tokens: maxTokens,
        system: `${system}\n- Responde SIEMPRE llamando a la herramienta ${tool.name}, sin texto adicional, llenando TODOS los campos.`,
        tools: [tool],
        tool_choice: { type: "auto" },
        messages: [{ role: "user", content }],
      });
      if (msg.stop_reason === "max_tokens") throw new Error("respuesta cortada por limite de tokens");

      let data = msg.content.find((b) => b.type === "tool_use" && b.name === tool.name)?.input;
      if (!data) {
        const text = msg.content.filter((b) => b.type === "text").map((b) => b.text).join("\n");
        const json = text.match(/\{[\s\S]*\}/);
        if (json) data = JSON.parse(json[0]);
      }
      if (!data) throw new Error(`sin ${tool.name}`);

      const missing = required.filter((k) => data[k] === undefined || data[k] === null);
      if (missing.length) throw new Error(`faltan campos: ${missing.join(", ")}`);
      return data;
    } catch (err) {
      lastError = err;
      console.warn(`callTool ${tool.name} intento ${i} fallo: ${err.message}`);
    }
  }
  throw lastError;
}

// Texto corto y libre (mensajes de los agentes en la negociacion).
// Si el modelo se queda sin tokens, el texto llega cortado: en ese caso regresamos null.
export async function say({ system, prompt, maxTokens = 1024 }) {
  const msg = await client().messages.create({
    model: config.anthropic.model,
    max_tokens: maxTokens,
    system,
    messages: [{ role: "user", content: prompt }],
  });
  if (msg.stop_reason === "max_tokens") return null;
  return msg.content.filter((b) => b.type === "text").map((b) => b.text).join(" ").trim() || null;
}
