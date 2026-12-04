// Negociacion entre dos agentes independientes.
//
// - Cada agente conoce SOLO su informacion privada: el vendedor su precio minimo,
//   el comprador su presupuesto. Solo se comunican con mensajes (oferta, contraoferta, aceptar).
// - El codigo de cada agente decide los precios y hace cumplir sus limites.
// - El modelo solo redacta los mensajes, y solo con la informacion de su lado.
import { say } from "../llm.js";

const MAX_ROUNDS = 6;
const round10 = (n) => Math.round(n / 10) * 10;
const fmt = (n) => `$${Math.round(n).toLocaleString("es-MX")}`;

async function phrase(role, situation, price, fallback) {
  try {
    const text = await say({
      system:
        `Eres el agente ${role} de Rematch en una negociacion de equipo deportivo usado en Mexico. ` +
        "Escribe UN mensaje corto (maximo 25 palabras) en espanol mexicano, amable y directo. " +
        `Incluye el precio exacto ${fmt(price)} escrito asi. Sin comillas, sin hashtags, sin emojis.`,
      prompt: situation,
    });
    // Si el texto no trae el precio exacto, mejor usamos el mensaje de respaldo.
    return text && text.includes(fmt(price)) ? text : fallback;
  } catch {
    return fallback;
  }
}

export class SellerAgent {
  #floor; // privado: el comprador nunca lo ve
  constructor(listing) {
    this.item = listing.title;
    this.list = listing.suggested_price_mxn;
    this.#floor = listing.floor_price_mxn;
    this.ask = this.list;
  }

  async respond(offer, round) {
    if (offer >= this.#floor && (offer >= this.ask * 0.97 || round >= 3)) {
      return {
        action: "accept",
        price: offer,
        text: await phrase("vendedor", `Aceptas la oferta de ${fmt(offer)} por "${this.item}".`, offer, `Va, trato hecho en ${fmt(offer)}.`),
      };
    }
    this.ask = Math.max(this.#floor, round10((this.ask + offer) / 2));
    const final = this.ask === this.#floor;
    return {
      action: "counter",
      price: this.ask,
      final,
      text: await phrase(
        "vendedor",
        final
          ? `Te ofrecen ${fmt(offer)} por "${this.item}". Contraofertas ${fmt(this.ask)} y dejas claro que es tu ultimo precio.`
          : `Te ofrecen ${fmt(offer)} por "${this.item}". Contraofertas ${fmt(this.ask)}.`,
        this.ask,
        final ? `Lo menos que puedo dejarlo es ${fmt(this.ask)}, es mi último precio.` : `Te lo dejo en ${fmt(this.ask)}.`,
      ),
    };
  }
}

export class BuyerAgent {
  #budget; // privado: el vendedor nunca lo ve
  constructor(budget, intel = null) {
    this.#budget = budget;
    this.intel = intel; // reporte de mercado comprado con x402 (opcional)
  }

  async open(item, list) {
    let offer = Math.min(this.#budget, list) * 0.8;
    // Con el reporte de mercado, abre cerca del minimo justo (sin pasar su presupuesto)
    if (this.intel?.fairMinMxn) offer = Math.min(this.#budget, list * 0.95, Math.max(offer, this.intel.fairMinMxn * 0.95));
    this.offer = round10(offer);
    this.list = list;
    const market = this.intel?.fairMinMxn
      ? ` Segun un reporte de mercado, el precio justo esta entre ${fmt(this.intel.fairMinMxn)} y ${fmt(this.intel.fairMaxMxn)}.`
      : "";
    return {
      action: "offer",
      price: this.offer,
      text: await phrase("comprador", `Abres la negociacion por "${item}" (publicado en ${fmt(list)}). Ofreces ${fmt(this.offer)}.${market}`,
        this.offer, `Hola, me interesa. ¿Lo dejarías en ${fmt(this.offer)}?`),
    };
  }

  async respond(counter, round) {
    const budget = this.#budget;
    if (counter.price <= budget && (counter.price - this.offer <= this.list * 0.03 || counter.final || round >= 3)) {
      return {
        action: "accept",
        price: counter.price,
        text: await phrase("comprador", `Aceptas la contraoferta de ${fmt(counter.price)}.`, counter.price, `Perfecto, cerramos en ${fmt(counter.price)}.`),
      };
    }
    if (counter.price > budget && (counter.final || this.offer === budget)) {
      // El vendedor ya no baja y pasa el presupuesto.
      // Si es poco (hasta 15% arriba), le pregunto a mi humano; si es mucho, me retiro.
      return counter.price <= budget * 1.15
        ? { action: "escalate", price: counter.price }
        : { action: "walk", price: counter.price };
    }
    this.offer = Math.min(budget, round10(this.offer + (counter.price - this.offer) / 2));
    return {
      action: "offer",
      price: this.offer,
      text: await phrase("comprador",
        `El vendedor pide ${fmt(counter.price)}. Subes tu oferta a ${fmt(this.offer)}${this.offer === budget ? " y es lo maximo que puedes" : ""}.`,
        this.offer, `¿Qué tal ${fmt(this.offer)}?`),
    };
  }
}

/**
 * Orquesta los turnos: solo pasa mensajes de un agente al otro.
 * onMessage({ from, text, price, round }) se llama con cada mensaje.
 * Regresa { outcome: "deal" | "needs_approval" | "no_deal", price, rounds }.
 */
export async function negotiate({ listing, budget, onMessage, intel = null }) {
  const seller = new SellerAgent(listing);
  const buyer = new BuyerAgent(budget, intel);
  const rounds = [];
  const emit = async (from, msg) => {
    const m = { from, text: msg.text, price: msg.price, round: rounds.length + 1 };
    rounds.push(m);
    await onMessage?.(m);
  };

  let buyerMsg = await buyer.open(seller.item, seller.list);
  await emit("buyer", buyerMsg);

  for (let r = 1; r <= MAX_ROUNDS; r++) {
    const sellerMsg = await seller.respond(buyerMsg.price, r);
    await emit("seller", sellerMsg);
    if (sellerMsg.action === "accept") return { outcome: "deal", price: sellerMsg.price, rounds };

    buyerMsg = await buyer.respond(sellerMsg, r);
    if (buyerMsg.action === "escalate") return { outcome: "needs_approval", price: buyerMsg.price, rounds };
    if (buyerMsg.action === "walk") return { outcome: "no_deal", price: buyerMsg.price, rounds };
    await emit("buyer", buyerMsg);
    if (buyerMsg.action === "accept") return { outcome: "deal", price: buyerMsg.price, rounds };
  }
  return { outcome: "no_deal", price: null, rounds };
}
