const TELEGRAM_API = "https://api.telegram.org";

export function createTelegramClient(token) {
  const baseUrl = `${TELEGRAM_API}/bot${token}`;

  async function call(method, payload) {
    let response;
    try {
      response = await fetch(`${baseUrl}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15_000),
      });
    } catch (error) {
      const code = error?.cause?.code;
      throw new Error(
        `Telegram ${method} network request failed${code ? ` (${code})` : ""}`,
        { cause: error },
      );
    }

    const result = await response.json();
    if (!response.ok || !result.ok) {
      throw new Error(`Telegram ${method} failed with status ${response.status}`);
    }
    return result.result;
  }

  return {
    deleteWebhook: () => call("deleteWebhook", { drop_pending_updates: false }),
    answerCallbackQuery: (callbackQueryId, text, showAlert = false) =>
      call("answerCallbackQuery", {
        callback_query_id: callbackQueryId,
        ...(text ? { text, show_alert: showAlert } : {}),
      }),
    banChatMember: (chatId, userId, untilDate) =>
      call("banChatMember", {
        chat_id: chatId,
        user_id: userId,
        revoke_messages: false,
        ...(untilDate ? { until_date: untilDate } : {}),
      }),
    deleteMessage: (chatId, messageId) =>
      call("deleteMessage", { chat_id: chatId, message_id: messageId }),
    editMessageReplyMarkup: (chatId, messageId, replyMarkup) =>
      call("editMessageReplyMarkup", {
        chat_id: chatId,
        message_id: messageId,
        reply_markup: replyMarkup,
      }),
    editMessageText: (chatId, messageId, text, replyMarkup) =>
      call("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    getChatMember: (chatId, userId) =>
      call("getChatMember", { chat_id: chatId, user_id: userId }),
    getMe: () => call("getMe", {}),
    sendPoll: (chatId, question, options) =>
      call("sendPoll", {
        chat_id: chatId,
        question,
        options,
        is_anonymous: false,
        allows_multiple_answers: false,
      }),
    pinChatMessage: (chatId, messageId) =>
      call("pinChatMessage", {
        chat_id: chatId,
        message_id: messageId,
        disable_notification: true,
      }),
    unpinChatMessage: (chatId, messageId) =>
      call("unpinChatMessage", {
        chat_id: chatId,
        ...(messageId ? { message_id: messageId } : {}),
      }),
    getUpdates: (offset) =>
      call("getUpdates", {
        offset,
        timeout: 25,
        allowed_updates: ["message", "callback_query"],
      }),
    sendMessage: (chatId, text, replyMarkup) =>
      call("sendMessage", {
        chat_id: chatId,
        text,
        ...(replyMarkup ? { reply_markup: replyMarkup } : {}),
      }),
    sendDice: (chatId, emoji = "🎲") =>
      call("sendDice", { chat_id: chatId, emoji }),
    setWebhook: (url, secret) =>
      call("setWebhook", {
        url,
        secret_token: secret,
        allowed_updates: ["message", "callback_query"],
      }),
    restrictChatMember: (chatId, userId, permissions, untilDate) =>
      call("restrictChatMember", {
        chat_id: chatId,
        user_id: userId,
        permissions,
        use_independent_chat_permissions: true,
        until_date: untilDate,
      }),
    setMyCommands: (commands, scope, languageCode) =>
      call("setMyCommands", {
        commands,
        scope,
        ...(languageCode ? { language_code: languageCode } : {}),
      }),
    unbanChatMember: (chatId, userId) =>
      call("unbanChatMember", {
        chat_id: chatId,
        user_id: userId,
        only_if_banned: true,
      }),
  };
}
