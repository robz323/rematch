import { Bot, InlineKeyboard, InputFile } from "grammy";
import QRCode from "qrcode";
import { config } from "./config.js";
import { getHbarBalance, hashscan, logEvent } from "./hedera.js";
import { analyzeItem, MAX_DISCOUNT } from "./agents/seller.js";
import { createListing, deals, getListing, negotiations, updateListing } from "./store.js";
import { WELCOME_BALANCE_MXN, ensureWallet, fundDeal, pesoBalance, releaseDeal, txLink } from "./onchain.js";
import { findMatches, parseRequest } from "./agents/buyer.js";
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
      "Comandos:\n/buscar  tu agente busca y negocia por ti\n/cartera  ver tu saldo\n/ping  probar que estoy vivo",
  );
});

bot.command("ping", (ctx) => ctx.reply("pong 🏓"));

async function showWallet(ctx) {
  if (!config.hedera.tokenId()) {
    return ctx.reply(`Saldo de la cuenta operadora en Hedera: ${await getHbarBalance()}`);
  }
  await ctx.replyWithChatAction("typing");
  const w = await ensureWallet(ctx.from.id, ctx.from.first_name);
  // Recien creada, el Mirror Node todavia no la ve: ya sabemos que tiene el saldo de bienvenida.
  const balance = w.created ? WELCOME_BALANCE_MXN : await pesoBalance(w.accountId);
  await ctx.reply(
    (w.created ? `👛 Te creé tu cartera Rematch con ${mxn(WELCOME_BALANCE_MXN)} pesos de prueba para que pruebes comprar y vender.\n\n` : "") +
      `👛 Tu cartera: *${mxn(balance ?? 0)}* (pesos de prueba)\n\n🔗 Ver en Hedera: https://hashscan.io/${config.hedera.network}/account/${w.accountId}`,
    { parse_mode: "Markdown", link_preview_options: { is_disabled: true } },
  );
}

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

// ---------- Agente comprador + negociacion entre agentes ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const LABEL = { buyer: "🛒 Agente comprador", seller: "🏷️ Agente vendedor" };

bot.command("buscar", async (ctx) => {
  const query = ctx.match?.trim();
  if (!query) return ctx.reply("Dime qué buscas y tu presupuesto, por ejemplo:\n/buscar pala de pádel, tengo 1,500");
  if (!config.anthropic.hasKey()) return ctx.reply("Falta ANTHROPIC_API_KEY en el .env.");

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
    return ctx.reply(`🔎 Busqué "${search.summary}" y por ahora no hay nada publicado. Te aviso cuando aparezca algo.`);
  }

  const budget = search.max_budget_mxn;
  await ctx.replyWithPhoto(listing.photoFileId, {
    caption: `🔎 Encontré esto para ti:\n\n${listingCard({ ...listing, floor_price_mxn: undefined }).split("\n🤝")[0]}\n\n🛒 Voy a negociar por ti. Tu tope: *${mxn(budget)}*`,
    parse_mode: "Markdown",
  });

  const neg = negotiations.create({
    listingId: listing.id,
    buyerId: ctx.from.id,
    buyerName: ctx.from.first_name,
    buyerChatId: ctx.chat.id,
    sellerChatId: listing.chatId,
    budget,
    status: "negotiating",
  });
  await audit({ type: "negotiation_started", negotiationId: neg.id, listingId: listing.id, listPriceMxn: listing.suggested_price_mxn });

  const result = await negotiate({
    listing,
    budget,
    onMessage: async (m) => {
      await ctx.replyWithChatAction("typing");
      await sleep(1200);
      await ctx.reply(`${LABEL[m.from]}\n${m.text}`);
      await audit({ type: "offer", negotiationId: neg.id, from: m.from, round: m.round, priceMxn: m.price });
    },
  });

  negotiations.update(neg.id, { status: result.outcome, price: result.price, rounds: result.rounds });
  await sleep(800);

  if (result.outcome === "deal") return announceDeal(ctx, neg.id, listing, result.price);

  if (result.outcome === "needs_approval") {
    return ctx.reply(
      `✋ El vendedor no baja de *${mxn(result.price)}* y tu tope era ${mxn(budget)}.\n\nNo voy a pasar tu presupuesto sin tu permiso. ¿Lo subo?`,
      {
        parse_mode: "Markdown",
        reply_markup: new InlineKeyboard()
          .text(`✅ Sí, subir a ${mxn(result.price)}`, `approve:${neg.id}`)
          .text("❌ No, déjalo", `reject:${neg.id}`),
      },
    );
  }

  await audit({ type: "no_deal", negotiationId: neg.id });
  return ctx.reply(`🤷 No hubo trato: el vendedor pide mínimo ${mxn(result.price ?? listing.floor_price_mxn)}, muy arriba de tu tope de ${mxn(budget)}. Sigo buscando.`);
});

async function announceDeal(ctx, negId, listing, price) {
  negotiations.update(negId, { status: "deal", price });
  updateListing(listing.id, { status: "reserved", reservedBy: negId });
  const txId = await audit({ type: "deal", negotiationId: negId, listingId: listing.id, priceMxn: price });

  await ctx.reply(
    `🤝 *¡Trato cerrado en ${mxn(price)}!*\n\n${clean(listing.title)}\nPublicado en ${mxn(listing.suggested_price_mxn)}, ahorraste ${mxn(listing.suggested_price_mxn - price)}.\n\n` +
      `🔒 Con *Pago protegido* tu dinero queda guardado y el vendedor lo recibe solo cuando tú le muestres tu código QR al recibir el artículo. Si no hay entrega en 72 horas, te lo regresamos.` +
      (txId ? `\n\n🔗 Negociación registrada en Hedera: ${hashscan(`topic/${config.hedera.topicId()}`)}` : ""),
    {
      parse_mode: "Markdown",
      link_preview_options: { is_disabled: true },
      reply_markup: new InlineKeyboard().text("🔒 Pagar protegido", `pay:${negId}`),
    },
  );

  // Aviso al vendedor si es otra persona
  if (listing.chatId && listing.chatId !== ctx.chat.id) {
    await ctx.api.sendMessage(listing.chatId,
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
  return announceDeal(ctx, neg.id, getListing(neg.listingId), neg.price);
});

bot.callbackQuery(/^reject:(.+)$/, async (ctx) => {
  const neg = negotiations.get(ctx.match[1]);
  if (!neg) return ctx.answerCallbackQuery();
  negotiations.update(neg.id, { status: "rejected" });
  await ctx.answerCallbackQuery("Listo");
  await ctx.editMessageReplyMarkup({ reply_markup: undefined }).catch(() => {});
  await audit({ type: "human_approval", negotiationId: neg.id, approved: false });
  await ctx.reply("👍 No pasé tu presupuesto. Sigo buscando opciones para ti.");
});

// ---------- Pago protegido (escrow en Hedera) ----------
// En el demo una misma persona puede ser vendedor y comprador: le damos al comprador otra cartera.
const buyerWalletKey = (buyerId, sellerId) => (buyerId === sellerId ? `${buyerId}-comprador` : String(buyerId));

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
      return step(`😕 Tu saldo (${mxn(balance)}) no alcanza para ${mxn(neg.price)}.`);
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
    if (deal.buyerChatId !== ctx.chat.id) {
      await ctx.api.sendMessage(deal.buyerChatId, `✅ Entrega confirmada. El vendedor recibió su pago por ${clean(listing?.title)}. ¡Disfrútala! 🎾`).catch(() => {});
    }
  } catch (err) {
    console.error(err);
    await ctx.api.editMessageText(ctx.chat.id, status.message_id, `😵 No se pudo liberar el pago: ${err.message}`).catch(() => {});
  }
}

bot.catch((err) => console.error("Error en el bot:", err));

console.log("Rematch bot corriendo. Ctrl+C para detener.");
bot.start();
