export const SOURCE_CATALOG = Object.freeze([
  Object.freeze({
    name: "grammY",
    repository: "grammyjs/grammY",
    license: "MIT",
    role: "Telegram Bot API framework and update routing",
    reuse: "architecture only",
  }),
  Object.freeze({
    name: "Telegraf",
    repository: "telegraf/telegraf",
    license: "MIT",
    role: "Middleware and bot API patterns",
    reuse: "architecture only",
  }),
  Object.freeze({
    name: "Shieldy",
    repository: "1inch/shieldy",
    license: "MIT",
    role: "Anti-spam and group protection",
    reuse: "behavioral design",
  }),
  Object.freeze({
    name: "Telegram Support Bot",
    repository: "EVMlord/Telegram-Support-Bot",
    license: "MIT",
    role: "Support ticket routing",
    reuse: "behavioral design",
  }),
  Object.freeze({
    name: "Telehelp",
    repository: "alaleh-ki/telehelp-template",
    license: "MIT",
    role: "Operator assignment and Redis-style sessions",
    reuse: "behavioral design",
  }),
  Object.freeze({
    name: "Telegram Moderation Bot",
    repository: "Jefino9488/Telegram-Moderation-Bot",
    license: "MIT",
    role: "Group administration commands",
    reuse: "behavioral design",
  }),
]);

export function getSourceCatalogSummary() {
  return SOURCE_CATALOG.map(
    ({ name, repository, license, role, reuse }) =>
      `${name} (${repository}, ${license}) — ${role}; ${reuse}`,
  ).join("\n");
}
