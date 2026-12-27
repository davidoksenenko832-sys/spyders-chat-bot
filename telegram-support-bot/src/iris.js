const IRIS_API_BASE_URL = "https://iris-tg.ru/api";

export function createIrisService(config, fetchImpl = fetch) {
  if (!config.irisBotId || !config.irisApiToken) {
    return {
      configured: false,
      checkSpam: async () => {
        throw new Error("Iris Connect is not configured");
      },
    };
  }

  return {
    configured: true,
    async checkSpam(userId) {
      const credential = encodeURIComponent(`${config.irisBotId}_${config.irisApiToken}`);
      const url = new URL(`${credential}/v0.5/user_info/spam`, `${IRIS_API_BASE_URL}/`);
      url.searchParams.set("user_id", String(userId));

      const response = await fetchImpl(url, {
        method: "GET",
        redirect: "error",
        signal: AbortSignal.timeout(10_000),
      });
      if (!response.ok) {
        throw new Error(`Iris Connect request failed with status ${response.status}`);
      }

      const payload = await response.json();
      const result = payload?.result;
      if (
        !result ||
        typeof result.is_spam !== "boolean" ||
        typeof result.is_scam !== "boolean" ||
        typeof result.is_ignore !== "boolean"
      ) {
        throw new Error("Iris Connect returned an invalid spam-check response");
      }
      return result;
    },
  };
}
