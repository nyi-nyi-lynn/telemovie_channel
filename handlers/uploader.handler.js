import { buildMovieSynopsisPrompt } from "../prompts/movie-synopsis.prompt.js";
import { generateMovieSynopsis } from "../services/gemini.service.js";
import { getMovieUrlSlug, buildEncodedMovieUrl } from "../services/movie-url.service.js";
import {
  constantTimeEqual,
  getRequiredEnv,
  isAuthorizedUser,
  parseAuthorizedIds,
  safeLog
} from "../services/security.service.js";
import { createTelegramClient } from "../services/telegram.service.js";
import { getMovieDetails, getTmdbPosterUrl, searchMovies } from "../services/tmdb.service.js";

const SESSION_TTL_SECONDS = 1800;
const MAX_MOVIE_NAME_LENGTH = 200;
const MAX_MOVIE_URL_LENGTH = 2048;
const WEBHOOK_SECRET_HEADER = "X-Telegram-Bot-Api-Secret-Token";

export const UPLOADER_STATES = Object.freeze({
  WAITING_FOR_MOVIE_NAME: "WAITING_FOR_MOVIE_NAME",
  WAITING_FOR_MOVIE_URL: "WAITING_FOR_MOVIE_URL",
  SELECTING_TMDB_RESULT: "SELECTING_TMDB_RESULT",
  GENERATING_SYNOPSIS: "GENERATING_SYNOPSIS",
  SELECTING_CATEGORY: "SELECTING_CATEGORY",
  PUBLISHING: "PUBLISHING",
  PUBLISH_FAILED: "PUBLISH_FAILED",
  PREVIEWING_POST: "PREVIEWING_POST"
});

const CATEGORY_NAMES = Object.freeze(["Movie", "Series", "Ongoing", "Bollywood"]);

export async function handleUploaderRequest(request, env, ctx = {}) {
  if (request.method !== "POST") {
    return new Response("Uploader bot is running...", { status: 200 });
  }

  let config;
  try {
    config = getUploaderConfig(env);
  } catch (error) {
    safeLog("uploader_configuration_error", { errorType: error?.name || "ConfigurationError" });
    return new Response("Uploader service unavailable", { status: 503 });
  }

  const providedSecret = request.headers.get(WEBHOOK_SECRET_HEADER) || "";
  if (!(await constantTimeEqual(providedSecret, config.webhookSecret))) {
    return new Response("Unauthorized", { status: 401 });
  }

  if (!request.headers.get("content-type")?.toLowerCase().includes("application/json")) {
    return new Response("Unsupported Media Type", { status: 415 });
  }

  let update;
  try {
    update = await request.json();
  } catch (error) {
    safeLog("uploader_invalid_json", { errorType: error?.name || "SyntaxError" });
    return new Response("Invalid JSON", { status: 400 });
  }

  const telegram = createTelegramClient(config.botToken);

  try {
    if (update?.callback_query) {
      await handleCallbackQuery(update.callback_query, telegram, config);
      return new Response("OK", { status: 200 });
    }

    if (update?.message) {
      await handleMessage(update.message, telegram, config, ctx);
    }

    return new Response("OK", { status: 200 });
  } catch (error) {
    safeLog("uploader_handler_error", { errorType: error?.name || "Error" });

    const chatId = update?.message?.chat?.id;
    if (Number.isSafeInteger(chatId)) {
      await sendText(telegram, chatId, "⚠️ ဝန်ဆောင်မှုတွင် ခေတ္တအခက်အခဲရှိနေပါသည်။ ခဏအကြာတွင် ပြန်လည်စမ်းသပ်ပါ။");
    }

    return new Response("OK", { status: 200 });
  }
}

function getUploaderConfig(env) {
  const authorizedIds = parseAuthorizedIds(getRequiredEnv(env, "AUTHORIZED_UPLOADER_IDS"));
  if (authorizedIds.length === 0) throw new Error("No authorized uploader IDs configured");

  const sessionStore = env?.UPLOADER_SESSIONS;
  if (!sessionStore || typeof sessionStore.get !== "function" || typeof sessionStore.put !== "function") {
    throw new Error("UPLOADER_SESSIONS KV binding is required");
  }

  return {
    botToken: getRequiredEnv(env, "UPLOADER_BOT_TOKEN"),
    webhookSecret: getRequiredEnv(env, "UPLOADER_WEBHOOK_SECRET_TOKEN"),
    tmdbApiKey: getRequiredEnv(env, "TMDB_API_KEY"),
    geminiApiKey: getRequiredEnv(env, "GEMINI_API_KEY"),
    geminiModel: getRequiredEnv(env, "GEMINI_MODEL"),
    authorizedIds,
    movieChannelId: getRequiredEnv(env, "MOVIE_CHANNEL_ID"),
    categoryChannelIds: {
      Movie: getRequiredEnv(env, "MOVIE_CATEGORY_CHANNEL_ID"),
      Series: getRequiredEnv(env, "SERIES_CATEGORY_CHANNEL_ID"),
      Ongoing: getRequiredEnv(env, "ONGOING_CATEGORY_CHANNEL_ID"),
      Bollywood: getRequiredEnv(env, "BOLLYWOOD_CATEGORY_CHANNEL_ID")
    },
    sessionStore
  };
}

async function handleMessage(message, telegram, config) {
  const userId = message?.from?.id;
  const chatId = message?.chat?.id;
  const text = typeof message?.text === "string" ? message.text.trim() : "";

  if (!Number.isSafeInteger(userId) || !Number.isSafeInteger(chatId)) return;

  if (!isAuthorizedUser(config.authorizedIds, userId)) {
    await sendText(telegram, chatId, "⛔ ဤ Bot ကို အသုံးပြုခွင့် မရှိပါ။");
    return;
  }

  if (text === "/start") {
    await deleteSession(config.sessionStore, userId);
    await sendUploaderMenu(telegram, chatId);
    return;
  }

  if (text === "🎬 Create Movie Post") {
    await saveSession(config.sessionStore, userId, {
      state: UPLOADER_STATES.WAITING_FOR_MOVIE_NAME,
      updatedAt: Date.now()
    });
    await sendText(telegram, chatId, "🎬 Please enter the movie name.");
    return;
  }

  if (text === "/cancel" || text.toLowerCase() === "cancel" || text === "❌ Cancel") {
    await deleteSession(config.sessionStore, userId);
    await sendText(telegram, chatId, "✅ လုပ်ဆောင်ချက်ကို ပယ်ဖျက်လိုက်ပါပြီ။");
    await sendUploaderMenu(telegram, chatId);
    return;
  }

  const session = await loadSession(config.sessionStore, userId);
  if (!session) {
    await sendUploaderMenu(telegram, chatId);
    return;
  }

  switch (session.state) {
    case UPLOADER_STATES.WAITING_FOR_MOVIE_NAME:
      await receiveMovieName(text, userId, chatId, telegram, config);
      break;
    case UPLOADER_STATES.WAITING_FOR_MOVIE_URL:
      await receiveMovieUrl(text, userId, chatId, telegram, config, session);
      break;
    case UPLOADER_STATES.SELECTING_TMDB_RESULT:
      await sendText(telegram, chatId, "အပေါ်တွင်ပြထားသော TMDB ရွေးချယ်စရာခလုတ်ကို အသုံးပြုပါ။ မပယ်ဖျက်လိုပါက /cancel ကို နှိပ်ပါ။");
      break;
    case UPLOADER_STATES.GENERATING_SYNOPSIS:
      await sendText(telegram, chatId, "⏳ Movie information ကို ပြင်ဆင်နေပါသည်။ ခဏစောင့်ပေးပါ။");
      break;
    case UPLOADER_STATES.SELECTING_CATEGORY:
      await sendText(telegram, chatId, "Category ကို အောက်ပါခလုတ်များထဲမှ ရွေးချယ်ပါ။");
      break;
    case UPLOADER_STATES.PREVIEWING_POST:
      await sendText(telegram, chatId, "Preview ကို Confirm သို့မဟုတ် Cancel ခလုတ်ဖြင့် ရွေးချယ်ပါ။");
      break;
    case UPLOADER_STATES.PUBLISHING:
      await sendText(telegram, chatId, "⏳ Movie post ကို publish လုပ်နေပါသည်။ ခဏစောင့်ပေးပါ။");
      break;
    case UPLOADER_STATES.PUBLISH_FAILED:
      await sendText(telegram, chatId, "ယခင် publish လုပ်ဆောင်ချက် မပြည့်စုံပါ။ အသစ်ပြန်စရန် Create Movie Post ကို နှိပ်ပါ။");
      break;
    default:
      await deleteSession(config.sessionStore, userId);
      await sendUploaderMenu(telegram, chatId);
  }
}

async function receiveMovieName(text, userId, chatId, telegram, config) {
  if (!text || text.length > MAX_MOVIE_NAME_LENGTH) {
    await sendText(telegram, chatId, "Movie name ကို မဖြစ်မနေ ထည့်ပါ။ စာလုံးရေ ၂၀၀ ထက် မကျော်ရပါ။");
    return;
  }

  await saveSession(config.sessionStore, userId, {
    state: UPLOADER_STATES.WAITING_FOR_MOVIE_URL,
    movieName: text,
    updatedAt: Date.now()
  });
  await sendText(telegram, chatId, "🔗 Please enter the movie URL.");
}

async function receiveMovieUrl(text, userId, chatId, telegram, config, session) {
  if (!text || text.length > MAX_MOVIE_URL_LENGTH) {
    await sendText(telegram, chatId, "Valid HTTP/HTTPS movie URL တစ်ခု ထည့်ပါ။");
    return;
  }

  try {
    getMovieUrlSlug(text);
    buildEncodedMovieUrl(text);
  } catch {
    await sendText(telegram, chatId, "Movie URL မှားယွင်းနေပါသည်။ နောက်ဆုံး path segment ပါသော HTTP/HTTPS URL ကို ထည့်ပါ။");
    return;
  }

  await saveSession(config.sessionStore, userId, {
    ...session,
    state: UPLOADER_STATES.GENERATING_SYNOPSIS,
    originalUrl: text,
    updatedAt: Date.now()
  });

  await sendText(telegram, chatId, "Generating movie poster...");

  let candidates;
  try {
    candidates = await searchMovies(session.movieName, config.tmdbApiKey);
  } catch (error) {
    safeLog("uploader_tmdb_search_error", { errorType: error?.name || "TMDBError" });
    await saveSession(config.sessionStore, userId, { ...session, state: UPLOADER_STATES.WAITING_FOR_MOVIE_URL });
    await sendText(telegram, chatId, "TMDB search မအောင်မြင်ပါ။ URL ကို ပြန်ထည့်ရန် /cancel ပြီး ပြန်စတင်ပါ။");
    return;
  }

  if (candidates.length === 0) {
    await saveSession(config.sessionStore, userId, { ...session, state: UPLOADER_STATES.WAITING_FOR_MOVIE_URL });
    await sendText(telegram, chatId, "ဒီ movie name အတွက် TMDB result မတွေ့ပါ။ အမည်ပြန်စစ်ပြီး URL ကို ပြန်ထည့်ပါ။");
    return;
  }

  if (candidates.length > 1) {
    await saveSession(config.sessionStore, userId, {
      ...session,
      state: UPLOADER_STATES.SELECTING_TMDB_RESULT,
      originalUrl: text,
      candidates,
      updatedAt: Date.now()
    });
    await sendTmdbSelection(telegram, chatId, candidates);
    return;
  }

  await preparePreview({
    userId,
    chatId,
    telegram,
    config,
    session: { ...session, originalUrl: text },
    movieId: candidates[0].id,
    showLoading: false
  });
}

async function handleCallbackQuery(callback, telegram, config) {
  const callbackId = callback?.id;
  const data = typeof callback?.data === "string" ? callback.data : "";

  if (data.startsWith("feedback:")) {
    await handleFeedback(callback, telegram);
    return;
  }

  if (callbackId) await answerCallback(telegram, callbackId);

  const userId = callback?.from?.id;
  const chatId = callback?.message?.chat?.id;
  if (!Number.isSafeInteger(userId) || !Number.isSafeInteger(chatId)) return;

  if (!isAuthorizedUser(config.authorizedIds, userId)) {
    await sendText(telegram, chatId, "⛔ ဤ Bot ကို အသုံးပြုခွင့် မရှိပါ။");
    return;
  }

  if (data === "u:create" || data === "u:cancel") {
    if (data === "u:cancel") {
      await deleteSession(config.sessionStore, userId);
      await sendText(telegram, chatId, "✅ လုပ်ဆောင်ချက်ကို ပယ်ဖျက်လိုက်ပါပြီ။");
      await sendUploaderMenu(telegram, chatId);
      return;
    }

    await saveSession(config.sessionStore, userId, {
      state: UPLOADER_STATES.WAITING_FOR_MOVIE_NAME,
      updatedAt: Date.now()
    });
    await sendText(telegram, chatId, "🎬 Please enter the movie name.");
    return;
  }

  if (data === "u:confirm") {
    await publishPreview(userId, chatId, telegram, config);
    return;
  }

  const categoryMatch = /^category:(Movie|Series|Ongoing|Bollywood)$/.exec(data);
  if (categoryMatch) {
    const session = await loadSession(config.sessionStore, userId);
    if (session?.state !== UPLOADER_STATES.SELECTING_CATEGORY || !session.post) {
      await sendText(telegram, chatId, "Category selection သက်တမ်းကုန်သွားပါပြီ။ /start ဖြင့် ပြန်စတင်ပါ။");
      return;
    }

    await saveSession(config.sessionStore, userId, {
      ...session,
      state: UPLOADER_STATES.PREVIEWING_POST,
      category: categoryMatch[1],
      updatedAt: Date.now()
    });
    await sendText(telegram, chatId, `✅ ${categoryMatch[1]} category ရွေးချယ်ပြီးပါပြီ။ Preview ကို စစ်ဆေးပါ။`);
    await sendPreview(telegram, chatId, session.post, true);
    return;
  }

  const tmdbMatch = /^tmdb:(\d+)$/.exec(data);
  if (tmdbMatch) {
    const session = await loadSession(config.sessionStore, userId);
    const movieId = Number(tmdbMatch[1]);
    const allowed = session?.state === UPLOADER_STATES.SELECTING_TMDB_RESULT &&
      session.candidates?.some(movie => movie.id === movieId);

    if (!allowed) {
      await sendText(telegram, chatId, "ဒီ TMDB selection သည် သက်တမ်းကုန်သွားပါပြီ။ /start ဖြင့် ပြန်စတင်ပါ။");
      return;
    }

    await preparePreview({ userId, chatId, telegram, config, session, movieId, showLoading: true });
    return;
  }

  await sendText(telegram, chatId, "မသိသော action ဖြစ်ပါသည်။ /start ဖြင့် ပြန်စတင်ပါ။");
}

async function preparePreview({ userId, chatId, telegram, config, session, movieId, showLoading = true }) {
  if (showLoading) await sendText(telegram, chatId, "Generating movie poster...");
  await saveSession(config.sessionStore, userId, {
    ...session,
    state: UPLOADER_STATES.GENERATING_SYNOPSIS,
    updatedAt: Date.now()
  });

  try {
    const movie = await getMovieDetails(movieId, config.tmdbApiKey);
    const year = movie.year || "Unknown";
    const genres = movie.genres.join(", ");
    const prompt = buildMovieSynopsisPrompt({
      title: movie.title,
      year,
      genres,
      overview: movie.originalOverview
    });
    const generatedSynopsis = await generateMovieSynopsis({
      apiKey: config.geminiApiKey,
      model: config.geminiModel,
      prompt
    });
    const synopsis = generatedSynopsis || movie.originalOverview || "Synopsis မရရှိသေးပါ။";
    const encodedUrl = buildEncodedMovieUrl(session.originalUrl);
    const post = {
      movie,
      synopsis,
      encodedUrl,
      posterUrl: getTmdbPosterUrl(movie.posterPath),
      caption: formatMovieCaption(movie, synopsis)
    };

    await saveSession(config.sessionStore, userId, {
      state: UPLOADER_STATES.SELECTING_CATEGORY,
      movieName: session.movieName,
      originalUrl: session.originalUrl,
      post,
      updatedAt: Date.now()
    });
    await sendText(telegram, chatId, "📁 Publishing category ကို ရွေးချယ်ပါ။", buildCategoryKeyboard());
  } catch (error) {
    safeLog("uploader_movie_processing_error", { errorType: error?.name || "ProcessingError" });
    await saveSession(config.sessionStore, userId, {
      ...session,
      state: UPLOADER_STATES.WAITING_FOR_MOVIE_URL,
      updatedAt: Date.now()
    });
    await sendText(telegram, chatId, "Movie information ပြင်ဆင်မရသေးပါ။ URL ကို ပြန်စစ်ပြီး ထပ်မံလုပ်ဆောင်ပါ။");
  }
}

async function publishPreview(userId, chatId, telegram, config) {
  const session = await loadSession(config.sessionStore, userId);
  if (session?.state === UPLOADER_STATES.PUBLISHING) {
    await sendText(telegram, chatId, "⏳ ဒီ post ကို publish လုပ်နေဆဲဖြစ်ပါသည်။");
    return;
  }

  if (session?.state === UPLOADER_STATES.PUBLISH_FAILED) {
    await sendText(telegram, chatId, "⚠️ ယခင် publish လုပ်ဆောင်ချက် မပြည့်စုံသဖြင့် ထပ်မံမပို့ပါ။ Create Movie Post ဖြင့် အသစ်စတင်ပါ။");
    return;
  }

  if (session?.state !== UPLOADER_STATES.PREVIEWING_POST || !session.post || !session.category) {
    await sendText(telegram, chatId, "Publish လုပ်ရန် preview မရှိပါ။ /start ဖြင့် ပြန်စတင်ပါ။");
    return;
  }

  const categoryChannelId = config.categoryChannelIds[session.category];
  if (!categoryChannelId || categoryChannelId === config.movieChannelId) {
    await sendText(telegram, chatId, "Main နှင့် category channel configuration ကို စစ်ဆေးရန် လိုအပ်ပါသည်။");
    return;
  }

  const keyboard = buildPublishedKeyboard(session.post.movie.id, session.post.encodedUrl);
  const destinations = [
    { name: "Main Publishing Channel", chatId: config.movieChannelId },
    { name: `${session.category} Category Channel`, chatId: categoryChannelId }
  ];
  const publishResults = {};

  await saveSession(config.sessionStore, userId, {
    ...session,
    state: UPLOADER_STATES.PUBLISHING,
    publishResults,
    updatedAt: Date.now()
  });

  for (const destination of destinations) {
    const result = await publishPost(telegram, destination.chatId, session.post, keyboard);
    publishResults[destination.name] = { ok: Boolean(result?.ok) };
    await saveSession(config.sessionStore, userId, {
      ...session,
      state: UPLOADER_STATES.PUBLISHING,
      publishResults,
      updatedAt: Date.now()
    });
  }

  const failed = destinations.filter(destination => !publishResults[destination.name]?.ok);
  if (failed.length > 0) {
    safeLog("uploader_partial_publish_failure", {
      failedDestinations: failed.map(destination => destination.name)
    });
    await saveSession(config.sessionStore, userId, {
      ...session,
      state: UPLOADER_STATES.PUBLISH_FAILED,
      publishResults,
      updatedAt: Date.now()
    });
    await sendText(
      telegram,
      chatId,
      `⚠️ Publish မပြည့်စုံပါ။ အောင်မြင်သော channel: ${Object.keys(publishResults).filter(name => publishResults[name].ok).join(", ") || "မရှိပါ"}။ မအောင်မြင်သော channel: ${failed.map(destination => destination.name).join(", ")}`
    );
    return;
  }

  await deleteSession(config.sessionStore, userId);
  await sendText(telegram, chatId, "✅ Main နှင့် ရွေးချယ်ထားသော category channel နှစ်ခုလုံးသို့ publish အောင်မြင်ပါသည်။");
}

async function publishPost(telegram, chatId, post, keyboard) {
  let result;

  if (post.posterUrl) {
    result = await telegram("sendPhoto", {
      chat_id: chatId,
      photo: post.posterUrl,
      caption: post.caption,
      parse_mode: "HTML",
      reply_markup: keyboard
    });
  }

  if (!result?.ok) {
    result = await telegram("sendMessage", {
      chat_id: chatId,
      text: post.caption,
      parse_mode: "HTML",
      reply_markup: keyboard
    });
  }

  if (!result?.ok) {
    safeLog("uploader_destination_publish_failed", {
      errorCode: result?.error_code || result?.errorCode || "unknown"
    });
  }

  return result;
}

async function handleFeedback(callback, telegram) {
  const match = /^feedback:(up|down):(\d+)$/.exec(callback?.data || "");
  if (!match) {
    await answerCallback(telegram, callback?.id, "Invalid feedback");
    return;
  }

  safeLog("movie_feedback", {
    vote: match[1],
    movieId: Number(match[2])
  });
  await answerCallback(telegram, callback.id, "ကျေးဇူးတင်ပါတယ်။");
}

function buildPublishedKeyboard(movieId, encodedUrl) {
  return {
    inline_keyboard: [
      [{ text: "🎬 WATCH MOVIE", url: encodedUrl }],
      [
        { text: "👍", callback_data: `feedback:up:${movieId}` },
        { text: "👎", callback_data: `feedback:down:${movieId}` }
      ]
    ]
  };
}

function buildPreviewKeyboard() {
  return {
    inline_keyboard: [[
      { text: "✅ Confirm & Publish", callback_data: "u:confirm" },
      { text: "❌ Cancel", callback_data: "u:cancel" }
    ]]
  };
}

function buildCategoryKeyboard() {
  return {
    inline_keyboard: CATEGORY_NAMES.map(category => [{
      text: category,
      callback_data: `category:${category}`
    }])
  };
}

async function sendPreview(telegram, chatId, post) {
  if (post.posterUrl) {
    const photoResult = await telegram("sendPhoto", {
      chat_id: chatId,
      photo: post.posterUrl,
      caption: post.caption,
      parse_mode: "HTML",
      reply_markup: buildPreviewKeyboard()
    });

    if (photoResult?.ok) return;
    safeLog("uploader_preview_photo_failed", { errorCode: photoResult?.error_code || "unknown" });
  }

  await sendText(telegram, chatId, post.caption, buildPreviewKeyboard());
}

async function sendTmdbSelection(telegram, chatId, candidates) {
  const keyboard = candidates.map(movie => [{
    text: `${movie.title}${movie.year ? ` (${movie.year})` : ""}`.slice(0, 60),
    callback_data: `tmdb:${movie.id}`
  }]);

  await sendText(telegram, chatId, "🔎 TMDB တွင် တွေ့ရှိသော movie များထဲမှ မှန်ကန်သော movie ကို ရွေးချယ်ပါ။", {
    inline_keyboard: keyboard
  });
}

async function sendUploaderMenu(telegram, chatId) {
  await sendText(telegram, chatId, "🎬 Movie Uploader Bot မှ ကြိုဆိုပါတယ်။", {
    keyboard: [
      [{ text: "🎬 Create Movie Post" }],
      [{ text: "❌ Cancel" }]
    ],
    resize_keyboard: true,
    is_persistent: true
  });
}

async function sendText(telegram, chatId, text, replyMarkup) {
  const body = {
    chat_id: chatId,
    text,
    parse_mode: "HTML"
  };
  if (replyMarkup) body.reply_markup = replyMarkup;
  return telegram("sendMessage", body);
}

async function answerCallback(telegram, callbackId, text) {
  if (!callbackId) return;
  return telegram("answerCallbackQuery", {
    callback_query_id: callbackId,
    ...(text ? { text } : {})
  });
}

function formatMovieCaption(movie, synopsis) {
  const year = movie.year || "Unknown";
  const genres = movie.genres.length ? movie.genres.join(", ") : "မသတ်မှတ်ရသေးပါ";
  const runtime = movie.runtime ? `${Math.floor(movie.runtime / 60)}h ${movie.runtime % 60}m` : "မသိရသေးပါ";
  const rating = movie.voteAverage === null ? "N/A" : `${movie.voteAverage.toFixed(1)}/10`;

  return [
    `🎬 <b>${escapeHtml(movie.title)} (${escapeHtml(year)})</b>`,
    "",
    "🍿 <b>Movie information</b>",
    "",
    `🎭 <b>Genre —</b> ${escapeHtml(genres)}`,
    `⏳ <b>Runtime —</b> ${escapeHtml(runtime)}`,
    `⭐ <b>TMDB Rating —</b> ${escapeHtml(rating)}`,
    "",
    `📝 <b>Overview —</b> ${escapeHtml(limitText(synopsis, 700))}`
  ].join("\n");
}

function escapeHtml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#039;");
}

function limitText(value, maxLength) {
  return Array.from(String(value)).slice(0, maxLength).join("");
}

function sessionKey(userId) {
  return `uploader-session:${userId}`;
}

async function loadSession(store, userId) {
  const raw = await store.get(sessionKey(userId));
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  return JSON.parse(raw);
}

async function saveSession(store, userId, session) {
  await store.put(sessionKey(userId), JSON.stringify(session), {
    expirationTtl: SESSION_TTL_SECONDS
  });
}

async function deleteSession(store, userId) {
  if (typeof store.delete === "function") await store.delete(sessionKey(userId));
}
