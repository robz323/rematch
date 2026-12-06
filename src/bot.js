import { Bot, InlineKeyboard, InputFile } from "grammy";
import QRCode from "qrcode";
import { config } from "./config.js";
import { getHbarBalance, hashscan, logEvent } from "./hedera.js";
import { analyzeItem, MAX_DISCOUNT } from "./agents/seller.js";
import { createListing, deals, getListing, identities, listings, negotiations, searches, updateListing } from "./store.js";
import { ensEnabled, namesFor, readTexts, registerIdentity, sepoliaTx, updateReputation } from "./ens.js";
import { WELCOME_BALANCE_MXN, ensureWallet, fundDeal, pesoBalance, releaseDeal, topUp, txLink } from "./onchain.js";
import { buyPriceReport, priceCheckHbar, startX402Server, x402Enabled } from "./x402.js";
import { findMatches, parseRequest, scoreListing } from "./agents/buyer.js";
import { negotiate } from "./agents/negotiation.js";
import { clean, listingCard, mxn } from "./format.js";

const bot = new Bot(config.telegramToken());

// Registra en la bitacora de Hedera sin frenar al bot si la red esta ocupada.
async function audit(event) {
  if (!config.hedera.topicId()) return null;
  try {
    const { txId } = await logEvent(event);
    console.log(`HCS ${event.type}: ${txId}`);
    return txId;
  } catch (err) {
    console.error(`No se pudo registrar ${event.type} en HCS:`, err.message);
    return null;
  }
}

bot.command("start", async (ctx) => {
  if (ctx.match?.startsWith("r_")) return handleRelease(ctx, ctx.match);
  return ctx.reply(
    "Hola, soy Rematch 🎾\n\n" +
      "Tu agente vende tu equipo deportivo por ti: palas, bicis, tenis, relojes y más.\n\n" +
      "Mándame una foto de lo que quieres vender. Si quieres, agrega en el texto el estado o cuánto quieres por él.\n\n" +
      "¿Buscas algo? Escribe /buscar y lo que quieres, por ejemplo:\n/buscar pala de pádel, tengo 1,500\n\n" +
      "Comandos:\n/buscar  tu agente busca y negocia por ti\n/busquedas  lo que tu agente está buscando 24/7\n/cartera  ver tu saldo\n/recargar  cargar pesos de prueba\n/pagar  compras cerradas pendientes de pago\n/misanuncios  ver o retirar tus anuncios\n/perfil  tu identidad y reputación en ENS\n/ping  probar que estoy vivo",
  );
});

bot.command("ping", (ctx) => ctx.reply("pong 🏓"));

async function showWallet(ctx) {
  if (!config.hedera.tokenId()) {
    return ctx.reply(`Saldo de la cuenta operadora en Hedera: ${await getHbarBalance()}`);
  }
  await ctx.replyWithChatAction("typing");
  // Cada persona tiene dos agentes con su propia cartera: el vendedor cobra, el comprador paga.
  const seller = await ensureWallet(ctx.from.id, ctx.from.first_name);
  const buyer = await ensureWallet(`${ctx.from.id}-comprador`, `${ctx.from.first_name} (comprador)`);
  const bal = async (w) => (w.created ? WELCOME_BALANCE_MXN : await pesoBalance(w.accountId));
  const [sb, bb] = await Promise.all([bal(seller), bal(buyer)]);
  const net = config.hedera.network;
  await ctx.reply(
    (seller.created || buyer.created ? `👛 Te creé tus carteras Rematch con ${mxn(WELCOME_BALANCE_MXN)} pesos de prueba cada una.\n\n` : "") +
      `🏷️ *Agente vendedor* (lo que cobras): *${mxn(sb ?? 0)}*\n🔗 https://hashscan.io/${net}/account/${seller.accountId}\n\n` +
      `🛒 *Agente comprador* (para pagar): *${mxn(bb ?? 0)}*\n🔗 https://hashscan.io/${net}/account/${buyer.accountId}\n\n` +
      `¿Te falta saldo para comprar? /recargar`,
    { parse_mode: "Markdown", link_preview_options: { is_disabled: true } },
  );
}

// Recarga de pesos de prueba para el demo (en produccion: deposito por SPEI)
bot.command("recargar", async (ctx) => {
  if (!config.hedera.tokenId()) return ctx.reply("El peso de prueba no está configurado.");
  await ctx.replyWithChatAction("typing");
  try {
    const buyer = await ensureWallet(`${ctx.from.id}-comprador`, `${ctx.from.first_name} (comprador)`);
    const txId = await topUp(buyer.accountId);
    await audit({ type: "demo_topup", account: buyer.accountId, mxn: WELCOME_BALANCE_MXN });
    const balance = await pesoBalance(buyer.accountId, { afterMs: 5000 });
    await ctx.reply(
      `💸 Le cargué ${mxn(WELCOME_BALANCE_MXN)} pesos de prueba a la cartera de tu agente comprador.` +
        (balance !== null ? `\n👛 Saldo para comprar: ${mxn(balance)}` : "") +
        `\n\n🔗 ${txLink(txId)}\n\n(En producción esto sería un depósito por SPEI.)`,
      { link_preview_options: { is_disabled: true } },
    );
  } catch (err) {
    console.error(err);
    await ctx.reply("No pude recargar tu cartera. Intenta en un momento.");
  }
});

const getListingsBy = (userId) => listings.list((l) => l.sellerId === userId && l.status === "published");

// Anuncios del vendedor: verlos y retirarlos
bot.command("misanuncios", async (ctx) => {
  const mine = getListingsBy(ctx.from.id);
  if (!mine.length) return ctx.reply("No tienes anuncios publicados.");
  const kb = new InlineKeyboard();
  mine.forEach((l, i) => kb.text(`🗑️ Retirar ${i + 1}`, `withdraw:${l.id}`).row());
  return ctx.reply(
    "🏷️ *Tus anuncios publicados:*\n\n" + mine.map((l, i) => `${i + 1}. ${clean(l.title)} · ${mxn(l.suggested_price_mxn)}`).join("\n"),
    { parse_mode: "Markdown", reply_markup: kb },
  );
});

bot.callbackQuery(/^withdraw:(.+)$/, async (ctx) => {
  const l = getListing(ctx.match[1]);
  if (!l || l.sellerId !== ctx.from.id) return ctx.answerCallbackQuery("No encontré ese anuncio");
  updateListing(l.id, { status: "withdrawn" });
  await audit({ type: "listing_withdrawn", listingId: l.id });
  await ctx.answerCallbackQuery("Anuncio retirado");
  await ctx.reply(`🗑️ Retiré: ${l.title}`);
});

// Tratos cerrados que todavia no se pagan (por ejemplo, si faltaba saldo)
bot.command("pagar", async (ctx) => {
  const pending = negotiations.list((n) => n.buyerId === ctx.from.id && n.status === "deal" && !deals.get(n.id));
  if (!pending.length) return ctx.reply("No tienes compras pendientes de pago.");
  const kb = new InlineKeyboard();
  const lines = pending.map((n, i) => {
    kb.text(`🔒 Pagar ${i + 1}: ${mxn(n.price)}`, `pay:${n.id}`).row();
    return `${i + 1}. ${clean(getListing(n.listingId)?.title)} · ${mxn(n.price)}`;
  });
  return ctx.reply(`🛒 *Compras cerradas pendientes de pago:*\n\n${lines.join("\n")}`, { parse_mode: "Markdown", reply_markup: kb });
});

bot.command(["cartera", "saldo"], async (ctx) => {
  try {
    await showWallet(ctx);
  } catch (err) {
    console.error(err);
    await ctx.reply("No pude leer tu cartera en Hedera. Intenta en un momento.");
  }
});

async function downloadPhoto(ctx, fileId) {
  const file = await ctx.api.getFile(fileId);
  const url = `https://api.telegram.org/file/bot${config.telegramToken()}/${file.file_path}`;
  return Buffer.from(await (await fetch(url)).arrayBuffer()).toString("base64");
}

const listingButtons = (id) =>
  new InlineKeyboard()
    .text("✅ Publicar", `pub:${id}`)
    .row()
    .text("✏️ Cambiar precio", `price:${id}`)
    .text("🛠️ Corregir datos", `fix:${id}`);

// Agente vendedor: foto -> anuncio con precio
bot.on("message:photo", async (ctx) => {
  if (!config.anthropic.hasKey()) {
    return ctx.reply("Falta ANTHROPIC_API_KEY en el .env para que mi agente pueda ver la foto.");
  }
  await ctx.replyWithChatAction("typing");
  const status = await ctx.reply("📸 Recibí tu foto. Mi agente la está analizando...");

  try {
    const photo = ctx.message.photo.at(-1); // la de mayor resolucion
    const imageBase64 = await downloadPhoto(ctx, photo.file_id);

    const item = await analyzeItem({ imageBase64, sellerNote: ctx.message.caption ?? "" });

    if (!item.is_sports_item) {
      return ctx.api.editMessageText(ctx.chat.id, status.message_id,
        "🤔 No parece un artículo deportivo. Mándame una foto de lo que quieres vender: una pala, una bici, unos tenis, un reloj...");
    }

    const listing = createListing({
      ...item,
      sellerId: ctx.from.id,
      sellerName: ctx.from.first_name,
      chatId: ctx.chat.id,
      photoFileId: photo.file_id,
      sellerNote: ctx.message.caption ?? "",
    });

    const kb = listingButtons(listing.id);

    await ctx.api.deleteMessage(ctx.chat.id, status.message_id).catch(() => {});
    await ctx.replyWithPhoto(photo.file_id, {
      caption: listingCard(listing),
      parse_mode: "Markdown",
      reply_markup: kb,
    });
  } catch (err) {
    console.error(err);
    await ctx.api.editMessageText(ctx.chat.id, status.message_id,
      "😵 Mi agente no pudo analizar la foto. Intenta otra vez en un momento.");
  }
});

// Publicar el anuncio y dejar constancia en Hedera
bot.callbackQuery(/^pub:(.+)$/, async (ctx) => {
  const listing = getListing(ctx.match[1]);
  if (!listing) return ctx.answerCallbackQuery("No encontré ese anuncio");
  if (listing.status === "published") return ctx.answerCallbackQuery("Ya está publicado");

  await ctx.answerCallbackQuery("Publicando...");
  const txId = await audit({
    type: "listing_published",
    listingId: listing.id,
    category: listing.category,
    title: listing.title,
    priceMxn: listing.suggested_price_mxn,
  });
  updateListing(listing.id, { status: "published", publishTx: txId });

  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  await ctx.reply(
    `🟢 Publicado: *${clean(listing.title)}* a ${mxn(listing.suggested_price_mxn)}\n\n` +
      `Tu agente ya está buscando compradores y va a negociar por ti. Nunca baja de ${mxn(listing.floor_price_mxn)}.` +
      (txId ? `\n\n🔗 Registro en Hedera: ${hashscan(`topic/${config.hedera.topicId()}`)}` : ""),
    { parse_mode: "Markdown", link_preview_options: { is_disabled: true } },
  );

  // Los agentes compradores que estaban esperando algo asi se ponen a trabajar solos
  wakeUpSearches(getListing(listing.id)).catch((err) => console.error("Busqueda activa:", err));
  // Identidad ENS del vendedor y sus agentes (una sola vez, en segundo plano)
  ensureIdentity(ctx.api, ctx.from, ctx.chat.id);
});

// El siguiente texto que escriba el vendedor: un precio nuevo o una correccion
const awaiting = new Map(); // userId -> { kind: "price" | "fix", listingId }

bot.callbackQuery(/^price:(.+)$/, async (ctx) => {
  awaiting.set(ctx.from.id, { kind: "price", listingId: ctx.match[1] });
  await ctx.answerCallbackQuery();
  await ctx.reply("¿En cuánto lo quieres publicar? Escríbeme solo el número en pesos, por ejemplo: 2300");
});

bot.callbackQuery(/^fix:(.+)$/, async (ctx) => {
  awaiting.set(ctx.from.id, { kind: "fix", listingId: ctx.match[1] });
  await ctx.answerCallbackQuery();
  await ctx.reply(
    "¿Qué corrijo? Escríbemelo como se lo dirías a alguien, por ejemplo:\n" +
      "\"Es Kuikma, no Oxdog. Nueva cuesta 2,799\"",
  );
});

bot.on("message:text", async (ctx, next) => {
  const pending = awaiting.get(ctx.from.id);
  if (!pending || ctx.message.text.startsWith("/")) return next();
  awaiting.delete(ctx.from.id);
  const listing = getListing(pending.listingId);
  if (!listing) return ctx.reply("No encontré ese anuncio.");

  let updated;
  if (pending.kind === "price") {
    const price = Number(ctx.message.text.replace(/[^\d.]/g, ""));
    if (!price) {
      awaiting.set(ctx.from.id, pending);
      return ctx.reply("Escríbeme solo el número, por ejemplo: 2300");
    }
    updated = updateListing(listing.id, {
      suggested_price_mxn: price,
      seller_ask_mxn: price,
      floor_price_mxn: Math.round(price * (1 - MAX_DISCOUNT)),
    });
  } else {
    // Correccion: el agente vuelve a analizar la foto con lo que dice el vendedor
    await ctx.replyWithChatAction("typing");
    const status = await ctx.reply("🛠️ Entendido, mi agente está corrigiendo el anuncio...");
    try {
      const note = [
        listing.sellerNote && `Nota original del vendedor: ${listing.sellerNote}`,
        `CORRECCION DEL VENDEDOR (tiene prioridad sobre lo que veas en la foto): ${ctx.message.text}`,
      ].filter(Boolean).join("\n");
      const item = await analyzeItem({ imageBase64: await downloadPhoto(ctx, listing.photoFileId), sellerNote: note });
      const corrections = [...(listing.corrections ?? []), ctx.message.text];
      updated = updateListing(listing.id, { ...item, sellerNote: note, corrections });
      await ctx.api.deleteMessage(ctx.chat.id, status.message_id).catch(() => {});
    } catch (err) {
      console.error(err);
      return ctx.api.editMessageText(ctx.chat.id, status.message_id, "😵 No pude corregir el anuncio. Intenta otra vez.");
    }
  }

  await ctx.replyWithPhoto(updated.photoFileId, {
    caption: listingCard(updated),
    parse_mode: "Markdown",
    reply_markup: listingButtons(updated.id),
  });
});

const LABEL = { buyer: "🛒 Agente comprador", seller: "🏷️ Agente vendedor" };
// ---------- Identidad ENS (ENSv2 en Sepolia) ----------
let botUsername = null;
const ensInFlight = new Map(); // userId -> Promise

const identityOf = (userId) => identities.get(String(userId));

// Nombre para mostrar de un agente: su ENS si ya existe
function agentLabel(role, userId) {
  const id = identityOf(userId);
  const emoji = role === "seller" ? "🏷️" : "🛒";
  if (id?.status === "ready") return `${emoji} ${role === "seller" ? id.names.seller : id.names.buyer}`;
  return LABEL[role];
}

/** Crea la identidad ENS del usuario y sus agentes (en segundo plano, una sola vez). */
function ensureIdentity(api, user, chatId) {
  if (!ensEnabled()) return null;
  const existing = identityOf(user.id);
  if (existing?.status === "ready") return Promise.resolve(existing);
  if (ensInFlight.has(user.id)) return ensInFlight.get(user.id);

  const job = (async () => {
    const taken = (h) => identities.list((i) => i.names?.handle === h && i.id !== String(user.id)).length > 0;
    const names = namesFor(user.first_name, user.id, taken);
    identities.put(String(user.id), { names, status: "creating", chatId });
    const seller = await ensureWallet(user.id, user.first_name);
    const buyerW = await ensureWallet(`${user.id}-comprador`, `${user.first_name} (comprador)`);
    const txs = await registerIdentity({
      names,
      firstName: user.first_name,
      hederaAccount: seller.accountId,
      sellerEvm: seller.evmAddress,
      buyerEvm: buyerW.evmAddress,
      x402Endpoint: `http://localhost:${config.x402.port}/x402/price-check/{listingId}`,
      botUsername,
    });
    const identity = identities.put(String(user.id), { names, status: "ready", txs, chatId });
    await audit({ type: "ens_identity", user: names.user, seller: names.seller, buyer: names.buyer });
    await api.sendMessage(chatId,
      `🪪 *Tu identidad ya está en ENS*\n\n` +
        `👤 Tú: \`${names.user}\`\n🏷️ Tu agente vendedor: \`${names.seller}\`\n🛒 Tu agente comprador: \`${names.buyer}\`\n\n` +
        `Ahí queda tu reputación de vendedor y el perfil de tus agentes, verificable por cualquiera.\n🔗 ${sepoliaTx(txs.user)}`,
      { parse_mode: "Markdown", link_preview_options: { is_disabled: true } }).catch(() => {});
    return identity;
  })()
    .catch((err) => {
      console.error("ENS identity:", err.message);
      identities.update(String(user.id), { status: "error", error: err.message });
      return null;
    })
    .finally(() => ensInFlight.delete(user.id));
  ensInFlight.set(user.id, job);
  return job;
}

bot.command("perfil", async (ctx) => {
  if (!ensEnabled()) return ctx.reply("La identidad ENS todavía no está configurada (npm run setup:ens).");
  const id = identityOf(ctx.from.id);
  if (id?.status !== "ready") {
    ensureIdentity(ctx.api, ctx.from, ctx.chat.id);
    return ctx.reply("🪪 Estoy creando tu identidad en ENS para ti y tus agentes. Te aviso en cuanto esté lista (tarda un minuto).");
  }
  await ctx.replyWithChatAction("typing");
  const rep = await readTexts(id.names.user, ["rematch.sales", "rematch.deliveries", "rematch.volume-mxn"]);
  return ctx.reply(
    `🪪 *Tu perfil en ENS*\n\n👤 \`${id.names.user}\`\n🏷️ \`${id.names.seller}\`\n🛒 \`${id.names.buyer}\`\n\n` +
      `⭐ Reputación on-chain: ${rep["rematch.sales"] ?? 0} ventas, ${rep["rematch.deliveries"] ?? 0} entregas cumplidas, ${mxn(Number(rep["rematch.volume-mxn"] ?? 0))} vendidos.`,
    { parse_mode: "Markdown" },
  );
});

// ---------- Agente comprador + negociacion entre agentes ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const publicCard = (listing) => listingCard({ ...listing, floor_price_mxn: undefined }).split("\n🤝")[0];

/**
 * El agente comprador negocia un anuncio para una persona y le cuenta todo en su chat.
 * Se usa con /buscar y tambien cuando una busqueda activa encuentra algo nuevo (24/7).
 */
async function runNegotiation({ api, chatId, buyer, listing, budget, intro, searchId }) {
  await api.sendPhoto(chatId, listing.photoFileId, {
    caption: `${intro}\n\n${publicCard(listing)}\n\n🛒 Voy a negociar por ti. Tu tope: *${mxn(budget)}*`,
    parse_mode: "Markdown",
  });

  const neg = negotiations.create({
    listingId: listing.id,
    buyerId: buyer.id,
    buyerName: buyer.name,
    buyerChatId: chatId,
    sellerChatId: listing.chatId,
    budget,
    searchId,
    status: "negotiating",
  });
  await audit({ type: "negotiation_started", negotiationId: neg.id, listingId: listing.id, listPriceMxn: listing.suggested_price_mxn, auto: Boolean(searchId) });

  // Antes de negociar, el agente comprador revisa la reputacion del vendedor en ENS
  const sellerId = identityOf(listing.sellerId);
  if (ensEnabled() && sellerId?.status === "ready") {
    try {
      const rep = await readTexts(sellerId.names.user, ["rematch.sales", "rematch.deliveries"]);
      await api.sendMessage(chatId,
        `${agentLabel("buyer", buyer.id)}\nRevisé la reputación del vendedor en ENS: \`${sellerId.names.user}\`\n` +
          `⭐ ${rep["rematch.sales"] ?? 0} ventas · ${rep["rematch.deliveries"] ?? 0} entregas cumplidas`,
        { parse_mode: "Markdown" });
    } catch (err) {
      console.error("ENS reputacion:", err.message);
    }
  }

  // Antes de negociar, el agente comprador compra un reporte de precio de mercado con x402
  let intel = null;
  if (x402Enabled() && config.hedera.tokenId()) {
    try {
      await api.sendChatAction(chatId, "typing").catch(() => {});
      const wallet = await ensureWallet(buyerWalletKey(buyer.id, listing.sellerId), `${buyer.name} (comprador)`);
      const { report, txId } = await buyPriceReport(wallet, listing.id);
      intel = report;
      await audit({ type: "x402_price_report", negotiationId: neg.id, payer: wallet.accountId, txId });
      await api.sendMessage(chatId,
        `${agentLabel("buyer", buyer.id)}\nAntes de ofertar, le pagué ${priceCheckHbar()} ℏ con x402 a un servicio de precios. ` +
          `Precio justo: ${mxn(report.fairMinMxn)} a ${mxn(report.fairMaxMxn)}.` +
          (txId ? `\n🔗 Pago x402 en Hedera: ${txLink(txId)}` : ""),
        { link_preview_options: { is_disabled: true } });
    } catch (err) {
      console.error("x402 price report:", err.message);
    }
  }

  const result = await negotiate({
    listing,
    budget,
    intel,
    onMessage: async (m) => {
      await api.sendChatAction(chatId, "typing").catch(() => {});
      await sleep(1200);
      await api.sendMessage(chatId, `${agentLabel(m.from, m.from === "seller" ? listing.sellerId : buyer.id)}\n${m.text}`);
      await audit({ type: "offer", negotiationId: neg.id, from: m.from, round: m.round, priceMxn: m.price });
    },
  });

  negotiations.update(neg.id, { status: result.outcome, price: result.price, rounds: result.rounds });
  await sleep(800);

  if (result.outcome === "deal") {
    await announceDeal(api, chatId, neg.id, listing, result.price);
    return result;
  }
  if (result.outcome === "needs_approval") {
    await api.sendMessage(chatId,
      `✋ El vendedor no baja de *${mxn(result.price)}* y tu tope era ${mxn(budget)}.\n\nNo voy a pasar tu presupuesto sin tu permiso. ¿Lo subo?`,
      {
        parse_mode: "Markdown",
        reply_markup: new InlineKeyboard()
          .text(`✅ Sí, subir a ${mxn(result.price)}`, `approve:${neg.id}`)
          .text("❌ No, déjalo", `reject:${neg.id}`),
      });
    return result;
  }
  await audit({ type: "no_deal", negotiationId: neg.id });
  await api.sendMessage(chatId,
    `🤷 No hubo trato: el vendedor pide mínimo ${mxn(result.price ?? listing.floor_price_mxn)}, muy arriba de tu tope de ${mxn(budget)}.`);
  return result;
}

// Guarda la busqueda para que el agente siga buscando 24/7
function saveSearch(ctx, query, search) {
  return searches.create({
    userId: ctx.from.id,
    userName: ctx.from.first_name,
    chatId: ctx.chat.id,
    query,
    search,
    budget: search.max_budget_mxn,
    status: "active",
  });
}

bot.command("buscar", async (ctx) => {
  const query = ctx.match?.trim();
  if (!query) return ctx.reply("Dime qué buscas y tu presupuesto, por ejemplo:\n/buscar pala de pádel, tengo 1,500");
  if (!config.anthropic.hasKey()) return ctx.reply("Falta ANTHROPIC_API_KEY en el .env.");
  // El comprador tambien obtiene su identidad ENS (en segundo plano, una sola vez)
  ensureIdentity(ctx.api, ctx.from, ctx.chat.id);

  await ctx.replyWithChatAction("typing");
  let search;
  try {
    search = await parseRequest(query);
  } catch (err) {
    console.error(err);
    return ctx.reply("😵 Mi agente no entendió la búsqueda. Intenta de otra forma.");
  }
  if (!search.max_budget_mxn) {
    return ctx.reply("¿Cuál es tu presupuesto máximo? Por ejemplo:\n/buscar " + query + ", tengo 1,500");
  }

  const [listing] = findMatches(search);
  if (!listing) {
    const saved = saveSearch(ctx, query, search);
    await audit({ type: "search_saved", searchId: saved.id, category: search.category, budgetMxn: search.max_budget_mxn });
    return ctx.reply(
      `🔎 Busqué "${search.summary}" y por ahora no hay nada publicado.\n\n` +
        `🤖 *Tu agente se queda buscando 24/7.* En cuanto alguien publique algo así, lo negocio por ti sin pasar de ${mxn(search.max_budget_mxn)} y te aviso.\n\n` +
        `Ve lo que estoy buscando con /busquedas`,
      { parse_mode: "Markdown" },
    );
  }

  const result = await runNegotiation({
    api: ctx.api,
    chatId: ctx.chat.id,
    buyer: { id: ctx.from.id, name: ctx.from.first_name },
    listing,
    budget: search.max_budget_mxn,
    intro: "🔎 Encontré esto para ti:",
  });
  if (result.outcome === "no_deal") {
    saveSearch(ctx, query, search);
    await ctx.reply("🤖 Me quedo buscando otras opciones 24/7 y te aviso. Ve /busquedas");
  }
});

// Cuando se publica algo nuevo, despierta a los agentes compradores que buscaban eso
async function wakeUpSearches(listing) {
  if (!listing || listing.status !== "published") return;
  const candidates = searches
    .list((s) => s.status === "active")
    .map((s) => ({ s, score: scoreListing(s.search, listing) }))
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || a.s.createdAt.localeCompare(b.s.createdAt));
  if (!candidates.length) return;

  // El primero que lo estaba buscando negocia primero
  const { s } = candidates[0];
  searches.update(s.id, { status: "negotiating", lastListingId: listing.id });
  await sleep(2500);
  await bot.api.sendMessage(s.chatId,
    `🔔 *¡Tu agente encontró algo!*\n\nMientras no estabas, alguien publicó algo que coincide con tu búsqueda: "${clean(s.search.summary)}".`,
    { parse_mode: "Markdown" });

  const result = await runNegotiation({
    api: bot.api,
    chatId: s.chatId,
    buyer: { id: s.userId, name: s.userName },
    listing,
    budget: s.budget,
    intro: "🔎 Lo encontré mientras no estabas:",
    searchId: s.id,
  });
  searches.update(s.id, { status: result.outcome === "no_deal" ? "active" : "matched" });
}

bot.command("busquedas", async (ctx) => {
  const mine = searches.list((s) => s.userId === ctx.from.id && s.status === "active");
  if (!mine.length) return ctx.reply("No tienes búsquedas activas. Usa /buscar y si no hay nada, tu agente se queda buscando 24/7.");
  const kb = new InlineKeyboard();
  mine.forEach((s, i) => kb.text(`❌ Cancelar búsqueda ${i + 1}`, `unsearch:${s.id}`).row());
  const line = (s, i) => {
    const summary = clean(s.search.summary);
    return `${i + 1}. ${summary}${summary.includes("$") ? "" : ` (tope ${mxn(s.budget)})`}`;
  };
  return ctx.reply("🤖 *Tu agente está buscando 24/7:*\n\n" + mine.map(line).join("\n"), {
    parse_mode: "Markdown",
    reply_markup: kb,
  });
});

bot.callbackQuery(/^unsearch:(.+)$/, async (ctx) => {
  searches.update(ctx.match[1], { status: "cancelled" });
  await ctx.answerCallbackQuery("Búsqueda cancelada");
  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
});

async function announceDeal(api, chatId, negId, listing, price) {
  negotiations.update(negId, { status: "deal", price });
  updateListing(listing.id, { status: "reserved", reservedBy: negId });
  const txId = await audit({ type: "deal", negotiationId: negId, listingId: listing.id, priceMxn: price });

  await api.sendMessage(chatId,
    `🤝 *¡Trato cerrado en ${mxn(price)}!*\n\n${clean(listing.title)}\nPublicado en ${mxn(listing.suggested_price_mxn)}, ahorraste ${mxn(listing.suggested_price_mxn - price)}.\n\n` +
      `🔒 Con *Pago protegido* tu dinero queda guardado y el vendedor lo recibe solo cuando tú le muestres tu código QR al recibir el artículo. Si no hay entrega en 72 horas, te lo regresamos.` +
      (txId ? `\n\n🔗 Negociación registrada en Hedera: ${hashscan(`topic/${config.hedera.topicId()}`)}` : ""),
    {
      parse_mode: "Markdown",
      link_preview_options: { is_disabled: true },
      reply_markup: new InlineKeyboard().text("🔒 Pagar protegido", `pay:${negId}`),
    });

  // Aviso al vendedor si es otra persona
  if (listing.chatId && listing.chatId !== chatId) {
    await api.sendMessage(listing.chatId,
      `🎉 Tu agente vendió *${clean(listing.title)}* en ${mxn(price)}. En cuanto el comprador pague, el dinero queda protegido hasta la entrega.`,
      { parse_mode: "Markdown" }).catch(() => {});
  }
}

bot.callbackQuery(/^approve:(.+)$/, async (ctx) => {
  const neg = negotiations.get(ctx.match[1]);
  if (!neg || neg.status !== "needs_approval") return ctx.answerCallbackQuery("Esta negociación ya terminó");
  await ctx.answerCallbackQuery("Autorizado");
  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  await audit({ type: "human_approval", negotiationId: neg.id, approved: true, priceMxn: neg.price });
  await ctx.reply(`${LABEL.buyer}\nVa, mi humano autorizó. Cerramos en ${mxn(neg.price)}.`);
  return announceDeal(ctx.api, ctx.chat.id, neg.id, getListing(neg.listingId), neg.price);
});

bot.callbackQuery(/^reject:(.+)$/, async (ctx) => {
  const neg = negotiations.get(ctx.match[1]);
  if (!neg) return ctx.answerCallbackQuery();
  negotiations.update(neg.id, { status: "rejected" });
  if (neg.searchId) searches.update(neg.searchId, { status: "active" });
  await ctx.answerCallbackQuery("Listo");
  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  await audit({ type: "human_approval", negotiationId: neg.id, approved: false });
  await ctx.reply("👍 No pasé tu presupuesto. Sigo buscando opciones para ti 24/7.");
});

// ---------- Pago protegido (escrow en Hedera) ----------
// Cada persona tiene dos agentes, cada uno con su propia cartera: el vendedor cobra, el comprador paga.
const buyerWalletKey = (buyerId) => `${buyerId}-comprador`;

bot.callbackQuery(/^pay:(.+)$/, async (ctx) => {
  const neg = negotiations.get(ctx.match[1]);
  if (!neg || neg.status !== "deal") return ctx.answerCallbackQuery("Esta compra ya no está disponible");
  if (deals.get(neg.id)) return ctx.answerCallbackQuery("Ya pagaste esta compra");
  if (!config.hedera.escrowId()) return ctx.answerCallbackQuery("Falta configurar el pago protegido (npm run setup:onchain)");
  await ctx.answerCallbackQuery("Procesando tu pago...");
  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});

  const listing = getListing(neg.listingId);
  const status = await ctx.reply("🔒 Preparando tu pago protegido...");
  const step = (t) => ctx.api.editMessageText(ctx.chat.id, status.message_id, t).catch(() => {});

  try {
    await step("👛 Revisando tu cartera...");
    const buyer = await ensureWallet(buyerWalletKey(ctx.from.id, listing.sellerId), `${ctx.from.first_name} (comprador)`);
    const seller = await ensureWallet(listing.sellerId, listing.sellerName);
    const balance = buyer.created ? WELCOME_BALANCE_MXN : await pesoBalance(buyer.accountId);
    if (balance !== null && balance < neg.price) {
      await step(`😕 Tu saldo (${mxn(balance)}) no alcanza para ${mxn(neg.price)}.`);
      negotiations.update(neg.id, { status: "deal" }); // se puede reintentar despues de recargar
      return ctx.reply("Usa /recargar para cargar pesos de prueba y luego toca aquí:", {
        reply_markup: new InlineKeyboard().text("🔒 Pagar protegido", `pay:${neg.id}`),
      });
    }

    await step(`🔒 Guardando ${mxn(neg.price)} en el contrato de pago protegido en Hedera...`);
    const deal = await fundDeal({ negotiationId: neg.id, buyer, seller, priceMxn: neg.price });
    deals.put(neg.id, {
      negotiationId: neg.id,
      listingId: listing.id,
      buyerAccount: buyer.accountId,
      sellerAccount: seller.accountId,
      sellerId: listing.sellerId,
      sellerChatId: listing.chatId,
      buyerChatId: ctx.chat.id,
      priceMxn: neg.price,
      secretHash: deal.secretHash, // el secreto NO se guarda: solo va en el QR
      deadline: deal.deadline,
      fundTx: deal.txId,
      status: "funded",
    });
    updateListing(listing.id, { status: "paid" });
    await audit({ type: "payment_protected", negotiationId: neg.id, priceMxn: neg.price, fundTx: deal.txId });

    // QR = link de Telegram que abre el bot con el secreto. El vendedor lo escanea con su camara.
    const me = await ctx.api.getMe();
    const releaseLink = `https://t.me/${me.username}?start=r_${neg.id}_${deal.secret}`;
    const qr = await QRCode.toBuffer(releaseLink, { width: 600, margin: 2 });

    await ctx.api.deleteMessage(ctx.chat.id, status.message_id).catch(() => {});
    await ctx.reply(
      `✅ *Pago protegido listo*\n\n${mxn(neg.price)} quedaron guardados en un contrato en Hedera. Nadie los puede mover, ni siquiera Rematch.\n\n` +
        `🔗 Ver el pago en Hedera: ${txLink(deal.txId)}`,
      { parse_mode: "Markdown", link_preview_options: { is_disabled: true } },
    );
    await ctx.replyWithPhoto(new InputFile(qr, "rematch-qr.png"), {
      caption:
        "📱 Este es tu código de entrega.\n\n" +
        "Cuando tengas el artículo en tus manos y estés conforme, enséñaselo al vendedor para que lo escanee con la cámara de su celular. En ese momento recibe su dinero.\n\n" +
        "⚠️ No lo compartas antes de recibir el artículo.",
    });

    if (listing.chatId && listing.chatId !== ctx.chat.id) {
      await ctx.api.sendMessage(listing.chatId,
        `💰 El comprador ya pagó ${mxn(neg.price)} por *${clean(listing.title)}*. El dinero está protegido.\n\nCuando se vean, entrega el artículo y escanea el QR del comprador con la cámara de tu celular para recibir tu pago.`,
        { parse_mode: "Markdown" }).catch(() => {});
    }
  } catch (err) {
    console.error(err);
    await step(`😵 No se pudo completar el pago protegido: ${err.message}`);
  }
});

// El vendedor escanea el QR: Telegram abre el bot con /start r_<negociacion>_<secreto>
async function handleRelease(ctx, payload) {
  const m = payload.match(/^r_([0-9a-f]+)_([0-9a-f]{48})$/);
  const deal = m && deals.get(m[1]);
  if (!deal) return ctx.reply("Este código de entrega no es válido.");
  if (deal.status === "released") return ctx.reply("✅ Este pago ya se había liberado.");
  if (ctx.from.id !== deal.sellerId) {
    return ctx.reply("🔒 Este código es para el vendedor. Enséñaselo para que lo escanee cuando te entregue el artículo.");
  }

  const status = await ctx.reply("📱 Código recibido. Liberando tu pago en Hedera...");
  try {
    const { txId } = await releaseDeal({ negotiationId: deal.negotiationId, secretHex: m[2] });
    deals.update(deal.negotiationId, { status: "released", releaseTx: txId });
    updateListing(deal.listingId, { status: "sold" });
    await audit({ type: "payment_released", negotiationId: deal.negotiationId, priceMxn: deal.priceMxn, releaseTx: txId });

    const listing = getListing(deal.listingId);
    const balance = await pesoBalance(deal.sellerAccount, { afterMs: 6000 });
    await ctx.api.deleteMessage(ctx.chat.id, status.message_id).catch(() => {});
    await ctx.reply(
      `🎉 *¡Venta completada!*\n\nRecibiste *${mxn(deal.priceMxn)}* por ${clean(listing?.title)}.` +
        (balance !== null ? `\n👛 Tu cartera: ${mxn(balance)}` : "") +
        `\n\n🔗 Ver en Hedera: ${txLink(txId)}`,
      { parse_mode: "Markdown", link_preview_options: { is_disabled: true } },
    );
    // Reputacion del vendedor en ENS (en segundo plano)
    const sellerIdentity = identityOf(deal.sellerId);
    if (ensEnabled() && sellerIdentity?.status === "ready") {
      const mine = deals.list((d) => d.sellerId === deal.sellerId && d.status === "released");
      updateReputation(sellerIdentity.names.user, {
        sales: mine.length,
        deliveries: mine.length,
        volumeMxn: mine.reduce((t, d) => t + d.priceMxn, 0),
      })
        .then((hash) => ctx.api.sendMessage(ctx.chat.id,
          `⭐ Tu reputación en ENS subió: ${mine.length} ventas con entrega cumplida.\n🔗 ${sepoliaTx(hash)}`,
          { link_preview_options: { is_disabled: true } }))
        .catch((err) => console.error("ENS reputacion:", err.message));
    }
    if (deal.buyerChatId !== ctx.chat.id) {
      await ctx.api.sendMessage(deal.buyerChatId, `✅ Entrega confirmada. El vendedor recibió su pago por ${clean(listing?.title)}. ¡Disfrútala! 🎾`).catch(() => {});
    }
  } catch (err) {
    console.error(err);
    await ctx.api.editMessageText(ctx.chat.id, status.message_id, `😵 No se pudo liberar el pago: ${err.message}`).catch(() => {});
  }
}

bot.catch((err) => console.error("Error en el bot:", err));

await startX402Server().catch((err) => console.error("No se pudo iniciar x402:", err.message));
botUsername = (await bot.api.getMe()).username;
console.log(ensEnabled() ? `ENS activo: ${config.ens.parent()}` : "ENS desactivado (npm run setup:ens)");
console.log("Rematch bot corriendo. Ctrl+C para detener.");
bot.start();
