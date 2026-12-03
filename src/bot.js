import { Bot, InlineKeyboard } from "grammy";
import { config } from "./config.js";
import { getHbarBalance, hashscan, logEvent } from "./hedera.js";
import { analyzeItem, MAX_DISCOUNT } from "./agents/seller.js";
import { createListing, getListing, updateListing } from "./store.js";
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

bot.command("start", (ctx) =>
  ctx.reply(
    "Hola, soy Rematch 🎾\n\n" +
      "Tu agente vende tu equipo deportivo por ti: palas, bicis, tenis, relojes y más.\n\n" +
      "Mándame una foto de lo que quieres vender. Si quieres, agrega en el texto el estado o cuánto quieres por él.\n\n" +
      "Comandos:\n/saldo  ver el saldo de la cuenta en Hedera\n/ping  probar que estoy vivo",
  ),
);

bot.command("ping", (ctx) => ctx.reply("pong 🏓"));

bot.command("saldo", async (ctx) => {
  try {
    await ctx.reply(`Saldo en Hedera ${config.hedera.network}: ${await getHbarBalance()}`);
  } catch (err) {
    console.error(err);
    await ctx.reply("No pude leer el saldo en Hedera. Revisa la consola.");
  }
});

// Agente vendedor: foto -> anuncio con precio
bot.on("message:photo", async (ctx) => {
  if (!config.anthropic.hasKey()) {
    return ctx.reply("Falta ANTHROPIC_API_KEY en el .env para que mi agente pueda ver la foto.");
  }
  await ctx.replyWithChatAction("typing");
  const status = await ctx.reply("📸 Recibí tu foto. Mi agente la está analizando...");

  try {
    const photo = ctx.message.photo.at(-1); // la de mayor resolucion
    const file = await ctx.api.getFile(photo.file_id);
    const url = `https://api.telegram.org/file/bot${config.telegramToken()}/${file.file_path}`;
    const imageBase64 = Buffer.from(await (await fetch(url)).arrayBuffer()).toString("base64");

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
    });

    const kb = new InlineKeyboard()
      .text("✅ Publicar", `pub:${listing.id}`)
      .text("✏️ Cambiar precio", `price:${listing.id}`);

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

// Cambiar precio: el siguiente numero que escriba el vendedor
const awaitingPrice = new Map(); // userId -> listingId

bot.callbackQuery(/^price:(.+)$/, async (ctx) => {
  awaitingPrice.set(ctx.from.id, ctx.match[1]);
  await ctx.answerCallbackQuery();
  await ctx.reply("¿En cuánto lo quieres publicar? Escríbeme solo el número en pesos, por ejemplo: 2300");
});

bot.on("message:text", async (ctx, next) => {
  const listingId = awaitingPrice.get(ctx.from.id);
  if (!listingId) return next();
  const price = Number(ctx.message.text.replace(/[^\d.]/g, ""));
  if (!price) return ctx.reply("Escríbeme solo el número, por ejemplo: 2300");

  awaitingPrice.delete(ctx.from.id);
  const listing = getListing(listingId);
  const floor = Math.round(price * (1 - MAX_DISCOUNT));
  const updated = updateListing(listingId, { suggested_price_mxn: price, floor_price_mxn: floor });

  await ctx.replyWithPhoto(updated.photoFileId, {
    caption: listingCard(updated),
    parse_mode: "Markdown",
    reply_markup: new InlineKeyboard().text("✅ Publicar", `pub:${listingId}`).text("✏️ Cambiar precio", `price:${listingId}`),
  });
});

bot.catch((err) => console.error("Error en el bot:", err));

console.log("Rematch bot corriendo. Ctrl+C para detener.");
bot.start();
