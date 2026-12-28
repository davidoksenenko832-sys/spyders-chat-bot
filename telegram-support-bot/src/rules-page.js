import { readFileSync } from "node:fs";

const RULES_PAGE = readFileSync(new URL("../public/rules.html", import.meta.url), "utf8");

export function handleRulesPage(request, response) {
  if (request.method !== "GET" || !["/", "/rules", "/rules/"].includes(request.url?.split("?", 1)[0])) {
    return false;
  }
  response.writeHead(200, {
    "content-type": "text/html; charset=utf-8",
    "cache-control": "public, max-age=300",
    "x-content-type-options": "nosniff",
  });
  response.end(RULES_PAGE);
  return true;
}

export { RULES_PAGE };
