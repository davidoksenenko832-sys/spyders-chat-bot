import test from "node:test";
import assert from "node:assert/strict";
import { handleRulesPage, RULES_PAGE } from "../src/rules-page.js";

test("rules page is served at the root and /rules paths", () => {
  for (const url of ["/", "/rules", "/rules/?from=bot"]) {
    let status;
    let headers;
    let body;
    const handled = handleRulesPage(
      { method: "GET", url },
      {
        writeHead: (code, responseHeaders) => {
          status = code;
          headers = responseHeaders;
        },
        end: (content) => {
          body = content;
        },
      },
    );

    assert.equal(handled, true);
    assert.equal(status, 200);
    assert.equal(headers["content-type"], "text/html; charset=utf-8");
    assert.equal(body, RULES_PAGE);
  }
});

test("rules page explains the flood example and has numbered sections", () => {
  assert.match(RULES_PAGE, /20 сообщений за 3 секунды/);
  assert.match(RULES_PAGE, /id="respect"/);
  assert.match(RULES_PAGE, /id="flood"/);
  assert.match(RULES_PAGE, /id="appeal"/);
  assert.match(RULES_PAGE, /<span class="number">13\.<\/span>/);
});

test("rules page does not intercept other routes or methods", () => {
  const response = { writeHead() { assert.fail("unexpected response"); }, end() { assert.fail("unexpected body"); } };
  assert.equal(handleRulesPage({ method: "POST", url: "/rules" }, response), false);
  assert.equal(handleRulesPage({ method: "GET", url: "/unknown" }, response), false);
});
