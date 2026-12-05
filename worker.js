import { handleUploaderRequest } from "./handlers/uploader.handler.js";
import { createTelegramClient } from "./services/telegram.service.js";
import { constantTimeEqual, getRequiredEnv, safeLog } from "./services/security.service.js";

/**
 * Cloudflare Worker - Telegram File Store Bot (With Force Subscribe)
 * အစားထိုးရမည့်နေရာများတွင် မူရင်း Value များကို Comment ဖြင့် ဖော်ပြပေးထားပါသည်။
 */

const WEBHOOK_SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";
const MAX_AUTO_DELETE_SECONDS = 3600;
const MAX_START_PAYLOAD_LENGTH = 512;
const MAX_PAYLOAD_IDS = 100;

// အောက်ခြေတွင် အမြဲပေါ်နေမည့် Reply Keyboard မီနူး
const MAIN_KEYBOARD = {
  keyboard: [
    [{ text: "🍿 Movies" }, { text: "🎞️ Series" }],
    [{ text: "⚡ Ongoing" }, { text: "✨ Bollywood" }]
  ],
  resize_keyboard: true,
  is_persistent: true
};

// Menu button URL များသည် Telegram invite link ဖြစ်ရပြီး numeric channel ID မဟုတ်ပါ။
// Channel ID များကို environment မှ shared configuration အဖြစ် ထည့်သွင်းထားသည်။
function createMenuActions(categoryChannelIds, categoryInviteUrls) {
  return {
  "🍿 Movies": {
    channelId: categoryChannelIds.Movie,
    title: "🍿 <b>MOVIES CHANNEL</b>",
    desc: "မြန်မာစာတန်းထိုး ရုပ်ရှင်ဇာတ်ကားကောင်းများကို တစ်နေရာတည်းတွင် ကြည့်ရှုရန် အောက်ပါခလုတ်ကို နှိပ်ပါ။",
    btnText: "🚀 Movies Channel သို့ ဝင်ရန်",
    url: categoryInviteUrls.Movie || "https://t.me/+YOUR_MOVIES_INVITE_LINK"
  },
  "🎞️ Series": {
    channelId: categoryChannelIds.Series,
    title: "🎞️ <b>TV SERIES & K-DRAMA</b>",
    desc: "လူကြိုက်များသော ကိုရီးယားနှင့် နိုင်ငံတကာ ဇာတ်လမ်းတွဲများ စုံလင်စွာ ကြည့်ရှုရန် အောက်ပါခလုတ်ကို နှိပ်ပါ။",
    btnText: "🚀 Series Channel သို့ ဝင်ရန်",
    url: categoryInviteUrls.Series || "https://t.me/+YOUR_SERIES_INVITE_LINK"
  },
  "⚡ Ongoing": {
    channelId: categoryChannelIds.Ongoing,
    title: "⚡ <b>ONGOING SERIES</b>",
    desc: "အပတ်စဉ် အသစ်ထွက်ရှိနေသော Ongoing ဇာတ်လမ်းတွဲများကို အချိန်နှင့်တပြေးညီ ကြည့်ရှုရန် ဝင်ရောက်ပါ။",
    btnText: "🚀 Ongoing Channel သို့ ဝင်ရန်",
    url: categoryInviteUrls.Ongoing || "https://t.me/+YOUR_ONGOING_INVITE_LINK"
  },
  "✨ Bollywood": {
    channelId: categoryChannelIds.Bollywood,
    title: "✨ <b>BOLLYWOOD & INDIA</b>",
    desc: "အိန္ဒိယ ရုပ်ရှင်ဇာတ်ကားကောင်းများနှင့် ဇာတ်လမ်းတွဲများကို ကြည့်ရှုရန် အောက်ပါခလုတ်ကို နှိပ်ပါ။",
    btnText: "🚀 Bollywood Channel သို့ ဝင်ရန်",
    url: categoryInviteUrls.Bollywood || "https://t.me/+YOUR_BOLLYWOOD_INVITE_LINK"
  }
  };
}

export default {
  async fetch(request, env, ctx) {
    const pathname = new URL(request.url).pathname;

    if (pathname === "/webhook/uploader") {
      return handleUploaderRequest(request, env, ctx);
    }

    if (pathname !== "/" && pathname !== "/webhook/viewer") {
      return new Response("Not found", { status: 404 });
    }

    if (request.method !== "POST") {
      return new Response("Bot is running smoothly...", { status: 200 });
    }

    let config;

    try {
      config = {
        botToken: getRequiredEnv(env, "BOT_TOKEN"),
        channelId: getRequiredEnv(env, "FILE_STORE_CHANNEL_ID"),
        forceSubChannelId: getRequiredEnv(env, "FORCE_SUB_CHANNEL_ID"),
        forceSubChannelUrl: getRequiredEnv(env, "FORCE_SUB_CHANNEL_URL"),
        botUsername: getRequiredEnv(env, "BOT_USERNAME"),
        webhookSecret: getRequiredEnv(env, "WEBHOOK_SECRET_TOKEN"),
        categoryChannelIds: {
          Movie: getRequiredEnv(env, "MOVIE_CATEGORY_CHANNEL_ID"),
          Series: getRequiredEnv(env, "SERIES_CATEGORY_CHANNEL_ID"),
          Ongoing: getRequiredEnv(env, "ONGOING_CATEGORY_CHANNEL_ID"),
          Bollywood: getRequiredEnv(env, "BOLLYWOOD_CATEGORY_CHANNEL_ID")
        },
        categoryInviteUrls: {
          Movie: getOptionalEnv(env, "MOVIE_CATEGORY_INVITE_URL"),
          Series: getOptionalEnv(env, "SERIES_CATEGORY_INVITE_URL"),
          Ongoing: getOptionalEnv(env, "ONGOING_CATEGORY_INVITE_URL"),
          Bollywood: getOptionalEnv(env, "BOLLYWOOD_CATEGORY_INVITE_URL")
        },
        deleteDelay: getDeleteDelay(env)
      };
    } catch (error) {
      safeLog("viewer_configuration_error", { errorType: error?.name || "ConfigurationError" });
      return new Response("Service unavailable", { status: 503 });
    }

    const providedSecret = request.headers.get(WEBHOOK_SECRET_HEADER) || "";
    if (!(await constantTimeEqual(providedSecret, config.webhookSecret))) {
      return new Response("Unauthorized", { status: 401 });
    }

    const tg = createTelegramClient(config.botToken);

    try {
      if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
        return new Response("Unsupported Media Type", { status: 415 });
      }

      let update;
      try {
        update = await request.json();
      } catch (error) {
        safeLog("viewer_invalid_json", { errorType: error?.name || "SyntaxError" });
        return new Response("Invalid JSON", { status: 400 });
      }

      const message = update?.message;

      if (!message?.text) {
        return new Response("OK", { status: 200 });
      }

      if (typeof message.text !== "string" || message.text.length > 4096 ||
        !Number.isSafeInteger(message.chat?.id) || !Number.isSafeInteger(message.from?.id)) {
        return new Response("Invalid Telegram update", { status: 400 });
      }

      const chatId = message.chat.id;
      const userId = message.from.id;
      const text = message.text.trim();

      // ၁။ Reply Keyboard မီနူးခလုတ်များ နှိပ်ခြင်း
      const menuActions = createMenuActions(config.categoryChannelIds, config.categoryInviteUrls);
      if (menuActions[text]) {
        await handleMenuSelection(tg, chatId, menuActions[text]);
        return new Response("OK", { status: 200 });
      }

      // ၂။ /start Command နှင့် Deep Link များ ကိုင်တွယ်ခြင်း
      if (text.startsWith("/start")) {
        const payload = text.split(/\s+/)[1] || "";

        // Main Channel Join ထားခြင်း ရှိ/မရှိ စစ်ဆေးခြင်း
        const isJoined = await checkUserMembership(tg, config.forceSubChannelId, userId);

        if (isJoined === null) {
          await sendMembershipCheckRetry(tg, chatId, payload, config);
          return new Response("OK", { status: 200 });
        }

        if (!isJoined) {
          await sendForceSubscribePrompt(tg, chatId, payload, config);
          return new Response("OK", { status: 200 });
        }

        // Join ထားပြီးသားဖြစ်ပြီး Payload မပါလျှင် Welcome Menu ပြမည်
        if (!payload) {
          const welcomeMsg =
            `👋 <b>မင်္ဂလာပါ! ကြိုဆိုပါတယ်</b>\n` +
            `━━━━━━━━━━━━━━━━━━\n` +
            `လိုချင်သော ဇာတ်ကားအမျိုးအစားများကို အောက်ပါ မီနူးခလုတ်များမှတစ်ဆင့် ရွေးချယ်ကြည့်ရှုနိုင်ပါသည်။`;

          await sendWelcomeMenu(tg, chatId, welcomeMsg);
          return new Response("OK", { status: 200 });
        }

        const targetIds = parseStartPayload(payload);

        if (targetIds.length === 0) {
          await sendWelcomeMenu(
            tg,
            chatId,
            "⚠️ <b>Link မှားယွင်းနေပါသည်</b>\nကျေးဇူးပြု၍ Channel မှ Link ကို ပြန်လည်နှိပ်ပေးပါ။"
          );
          return new Response("OK", { status: 200 });
        }

        if (targetIds.length === 1) {
          ctx.waitUntil(
            sendMovieAndAutoDelete(tg, chatId, targetIds[0], payload, config)
          );
        } else {
          await sendSeriesMenu(tg, chatId, targetIds, config.botUsername);
          await sendWelcomeMenu(tg, chatId, "🧭 <i>အခြားဇာတ်ကားများ ရှာဖွေရန် အောက်ပါမီနူးကို အသုံးပြုပါ။</i>");
        }

        return new Response("OK", { status: 200 });
      }

      // ၃။ အခြားစာသားများ ပို့လာပါက
      await sendWelcomeMenu(
        tg,
        chatId,
        "💡 <i>ကျေးဇူးပြု၍ အောက်ခြေရှိ မီနူးခလုတ်များမှတစ်ဆင့် ရွေးချယ်ပေးပါ။</i>"
      );
    } catch (err) {
      safeLog("viewer_execution_error", { errorType: err?.name || "Error" });
    }

    return new Response("OK", { status: 200 });
  }
};

// ============================================================================
// Force Subscribe Functions
// ============================================================================

/**
 * User သည် Main Channel ထဲတွင် Member ဖြစ်မဖြစ် စစ်ဆေးခြင်း
 */
async function checkUserMembership(tg, channelId, userId) {
  // Channel ID မသတ်မှတ်ရသေးပါက access ကို ခွင့်မပြုပါ
  if (!channelId) {
    safeLog("viewer_membership_configuration_error");
    return null;
  }

  const res = await tg("getChatMember", {
    chat_id: channelId,
    user_id: userId
  });

  if (!res.ok) {
    safeLog("viewer_membership_check_failed", {
      errorCode: res.error_code || res.errorCode || "unknown"
    });
    return null;
  }

  const status = res.result?.status;
  return ["member", "administrator", "creator"].includes(status);
}

async function sendMembershipCheckRetry(tg, chatId, payload, config) {
  const cleanPayload = payload.replace(/=+$/, "");
  const retryUrl = cleanPayload
    ? `https://t.me/${config.botUsername}?start=${encodeURIComponent(cleanPayload)}`
    : `https://t.me/${config.botUsername}?start=true`;

  return tg("sendMessage", {
    chat_id: chatId,
    text: "⚠️ Channel membership စစ်ဆေး၍ မရသေးပါ။ ခဏအကြာတွင် Try Again ကို ပြန်နှိပ်ပါ။",
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: "🔄 Try Again", url: retryUrl }]]
    }
  });
}

/**
 * Main Channel Join ရန် သတိပေးစာနှင့် ခလုတ်များ ပေးပို့ခြင်း
 */
async function sendForceSubscribePrompt(tg, chatId, payload, config) {
  const cleanPayload = payload.replace(/=+$/, "");
  const retryUrl = cleanPayload
    ? `https://t.me/${config.botUsername}?start=${encodeURIComponent(cleanPayload)}`
    : `https://t.me/${config.botUsername}?start=true`;

  const promptText =
    `🔒 <b>JOIN CHANNEL REQUIRED</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `<blockquote>ဇာတ်ကားဖိုင်များ ရယူနိုင်ရန် ကျွန်ုပ်တို့၏ <b>Main Channel</b> ကို အရင်ဦးဆုံး Join ထားရန် လိုအပ်ပါသည်။</blockquote>\n\n` +
    `၁။ အောက်ပါ <b>📢 Join Main Channel</b> ခလုတ်ကို နှိပ်ပြီး Join ပါ။\n` +
    `၂။ Join ပြီးပါက <b>🔄 Join ပြီးပါပြီ (Try Again)</b> ခလုတ်ကို ပြန်နှိပ်ပါ။`;

  return tg("sendMessage", {
    chat_id: chatId,
    text: promptText,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [
        [{ text: "📢 Join Main Channel", url: config.forceSubChannelUrl }],
        [{ text: "🔄 Join ပြီးပါပြီ (Try Again)", url: retryUrl }]
      ]
    }
  });
}

// ============================================================================
// Helper Functions
// ============================================================================

function getDeleteDelay(env) {
  const value = Number(getRequiredEnv(env, "AUTO_DELETE_SECONDS"));

  if (!Number.isFinite(value) || value < 0 || value > MAX_AUTO_DELETE_SECONDS) {
    throw new Error("Invalid AUTO_DELETE_SECONDS");
  }

  return value;
}

function getOptionalEnv(env, name) {
  return env?.[name] === undefined || env?.[name] === null
    ? ""
    : String(env[name]).trim();
}

function parseStartPayload(rawPayload) {
  if (rawPayload === "true") return [];
  if (rawPayload.length > MAX_START_PAYLOAD_LENGTH) return [];

  const decoded = safeBase64Decode(rawPayload).trim();
  if (!decoded) return [];

  if (decoded.includes("-") && !decoded.startsWith("http")) {
    const [start, end] = decoded.split("-").map(n => Number(n.trim()));
    if (!Number.isInteger(start) || !Number.isInteger(end) || end < start) return [];

    const maxCount = Math.min(end - start + 1, MAX_PAYLOAD_IDS);
    return Array.from({ length: maxCount }, (_, idx) => start + idx);
  }

  if (decoded.includes(",")) {
    const values = decoded.split(",");
    if (values.length > MAX_PAYLOAD_IDS) return [];

    return values
      .map(id => Number(id.trim()))
      .filter(id => Number.isInteger(id) && id > 0);
  }

  if (decoded.startsWith("http")) {
    const lastSegment = decoded.split("/").filter(Boolean).pop();
    const id = Number(lastSegment);
    return Number.isInteger(id) && id > 0 ? [id] : [];
  }

  const singleId = Number(decoded);
  return Number.isInteger(singleId) && singleId > 0 ? [singleId] : [];
}

function safeBase64Decode(str) {
  try {
    let base64 = decodeURIComponent(str).replace(/-/g, "+").replace(/_/g, "/");
    while (base64.length % 4 !== 0) base64 += "=";
    return atob(base64);
  } catch {
    return str;
  }
}

function safeBase64Encode(str) {
  return btoa(String(str))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

async function sendWelcomeMenu(tg, chatId, htmlText) {
  return tg("sendMessage", {
    chat_id: chatId,
    text: htmlText,
    parse_mode: "HTML",
    reply_markup: MAIN_KEYBOARD
  });
}

async function handleMenuSelection(tg, chatId, action) {
  const cardMessage =
    `${action.title}\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `<blockquote>${action.desc}</blockquote>`;

  await tg("sendMessage", {
    chat_id: chatId,
    text: cardMessage,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: action.btnText, url: action.url }]]
    }
  });
}

async function sendSeriesMenu(tg, chatId, messageIds, botUsername) {
  const buttonsPerRow = 4;
  const keyboard = [];

  for (let i = 0; i < messageIds.length; i += buttonsPerRow) {
    const chunk = messageIds.slice(i, i + buttonsPerRow);
    const row = chunk.map((msgId, idx) => {
      const epNum = String(i + idx + 1).padStart(2, "0");
      const epPayload = safeBase64Encode(msgId);
      return {
        text: `▸ Ep ${epNum}`,
        url: `https://t.me/${botUsername}?start=${epPayload}`
      };
    });
    keyboard.push(row);
  }

  const headerText =
    `🎞️ <b>SERIES EPISODES LIST</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `📦 စုစုပေါင်း အပိုင်း <b>${messageIds.length}</b> ပိုင်း ရှိပါသည်။\n` +
    `👇 ကြည့်ရှုလိုသော အပိုင်းကို နှိပ်၍ ရယူပါ။`;

  return tg("sendMessage", {
    chat_id: chatId,
    text: headerText,
    parse_mode: "HTML",
    reply_markup: { inline_keyboard: keyboard }
  });
}

async function sendMovieAndAutoDelete(tg, chatId, targetMessageId, rawPayload, config) {
  const movieResult = await tg("copyMessage", {
    chat_id: chatId,
    from_chat_id: config.channelId,
    message_id: Number(targetMessageId)
  });

  if (!movieResult.ok) {
    safeLog("viewer_movie_copy_failed", {
      errorCode: movieResult.error_code || movieResult.errorCode || "unknown"
    });
    await tg("sendMessage", {
      chat_id: chatId,
      text: "❌ <b>ဖိုင်ပေးပို့မှု မအောင်မြင်ပါ</b>\nခဏအကြာတွင် ပြန်လည်စမ်းသပ်ပါ။",
      parse_mode: "HTML"
    });
    return;
  }

  const movieMessageId = movieResult.result.message_id;
  const warningText =
    `⏳ <b>AUTO-DELETE NOTICE</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `<blockquote>⚠️ ဤ Video ဖိုင်သည် <b>၃၀ စက္ကန့်</b> ပြည့်ပါက အလိုအလျောက် ပျက်သွားပါမည်။\n\n` +
    `📌 ဖိုင်မပျောက်စေရန် သင်၏ <b>Saved Messages</b> ထဲသို့ ယခုချက်ချင်း Forward လုပ်ထားပါ။</blockquote>`;

  const warnResult = await tg("sendMessage", {
    chat_id: chatId,
    text: warningText,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[
        {
          text: "📌 Saved Messages သို့သွားရန်",
          url: `tg://openmessage?user_id=${chatId}`
        }
      ]]
    }
  });

  // Keep the persistent bottom menu visible while the user saves the video.
  await sendWelcomeMenu(
    tg,
    chatId,
    "✅ <i>Saved Messages သို့ သွားကြည့်နိုင်ပါပြီ။ Video ကို Forward လုပ်ထားပါ။</i>"
  );

  await new Promise(resolve => setTimeout(resolve, config.deleteDelay * 1000));

  const deleteTasks = [
    tg("deleteMessage", { chat_id: chatId, message_id: movieMessageId })
  ];

  if (warnResult.ok && warnResult.result?.message_id) {
    deleteTasks.push(
      tg("deleteMessage", { chat_id: chatId, message_id: warnResult.result.message_id })
    );
  }

  await Promise.allSettled(deleteTasks);

  const cleanPayload = rawPayload.replace(/=+$/, "");
  const getAgainUrl = `https://t.me/${config.botUsername}?start=${encodeURIComponent(cleanPayload)}`;

  const deletedNoticeText =
    `🗑️ <b>ဖိုင် ဖျက်သိမ်းပြီးပါပြီ</b>\n` +
    `━━━━━━━━━━━━━━━━━━\n` +
    `ဖိုင်ကို ပြန်လည်ကြည့်ရှုလိုပါက အောက်ပါခလုတ်ကို နှိပ်၍ ထပ်မံတောင်းယူနိုင်ပါသည်။`;

  await tg("sendMessage", {
    chat_id: chatId,
    text: deletedNoticeText,
    parse_mode: "HTML",
    reply_markup: {
      inline_keyboard: [[{ text: "🔄 ဖိုင်ပြန်ယူရန် (Get File)", url: getAgainUrl }]]
    }
  });
}
