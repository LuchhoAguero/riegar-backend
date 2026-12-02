const assert = require("node:assert/strict");
const { IncomingMessage, ServerResponse } = require("node:http");
const { Socket } = require("node:net");
const test = require("node:test");
const { createApp } = require("../src/app");

test("closed staging CORS preflight admits only the academic HTTPS origin", async () => {
  const origin = "https://riegar-academico.netlify.app";
  const app = createApp({ staging: { origin, ready: async () => {}, log: () => {}, creationEnabled: false } });
  function preflight(requestOrigin) {
    return new Promise((resolve, reject) => {
      const req = new IncomingMessage(new Socket());
      req.url = "/api/fincas/2/irrigation-simulations";
      req.method = "OPTIONS";
      req.headers = {
        origin: requestOrigin,
        "access-control-request-method": "POST",
        "access-control-request-headers": "authorization, content-type",
      };
      const res = new ServerResponse(req);
      res.end = () => { resolve(res); return res; };
      app.handle(req, res, reject);
    });
  }
  const allowed = await preflight(origin);
  assert.equal(allowed.statusCode, 204);
  assert.equal(allowed.getHeader("access-control-allow-origin"), origin);
  assert.match(allowed.getHeader("access-control-allow-methods"), /\bPOST\b/);
  assert.match(allowed.getHeader("access-control-allow-headers"), /\bAuthorization\b/i);
  assert.match(allowed.getHeader("access-control-allow-headers"), /\bContent-Type\b/i);
  const rejected = await preflight("https://foreign.invalid");
  assert.equal(rejected.statusCode, 403);
  assert.equal(rejected.getHeader("access-control-allow-origin"), undefined);
});
