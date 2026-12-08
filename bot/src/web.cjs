"use strict";

// The bot's small public web API (CORS open, JSON only):
//   GET  /health                 is the bot ticking?
//   GET  /receipts               every settlement receipt (without the raw samples)
//   GET  /receipts/<marketId>    one receipt with its samples
//   GET  /history/<marketPda>    the market's chance over time
//   GET  /leaderboard            profit per wallet and traction numbers (rebuilt every 5 min)
//   GET  /launch/preview?asset=[&deadlineMs=]  price, volatility, deadlines and level limits
//                                (deadlineMs checks a custom whole-hour deadline)
//   POST /launch                 { asset, level, deadlineMs } → opens that market

const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const { DATA_DIR } = require("./config.cjs");
const history = require("./history.cjs");
const store = require("./store.cjs");
const { preview, launch } = require("./launch.cjs");

function startWeb({ port, state, client, log }) {
  const receiptsDir = path.join(DATA_DIR, "receipts");
  const send = (res, code, body) => {
    res.writeHead(code, {
      "content-type": "application/json",
      "access-control-allow-origin": "*",
      "access-control-allow-methods": "GET, POST, OPTIONS",
      "access-control-allow-headers": "content-type",
    });
    res.end(JSON.stringify(body));
  };
  const readBody = (req) =>
    new Promise((resolve, reject) => {
      let data = "";
      req.on("data", (c) => {
        data += c;
        if (data.length > 4096) reject(new Error("body too large"));
      });
      req.on("end", () => resolve(data));
      req.on("error", reject);
    });

  let launching = false; // one launch at a time keeps the creator's transactions in order

  http
    .createServer(async (req, res) => {
      try {
        if (req.method === "OPTIONS") return send(res, 204, {});
        const url = new URL(req.url, "http://x");

        if (url.pathname === "/health") {
          const ok = Date.now() - state.lastTickOk < 5 * 60_000;
          return send(res, ok ? 200 : 503, { ok, lastTickOk: new Date(state.lastTickOk).toISOString(), open: state.unresolvedCount() });
        }

        if (url.pathname === "/receipts") {
          const files = fs.existsSync(receiptsDir) ? fs.readdirSync(receiptsDir).filter((f) => f.endsWith(".json")) : [];
          const list = files
            .map((f) => JSON.parse(fs.readFileSync(path.join(receiptsDir, f), "utf8")))
            // Wednesday's first end-to-end test receipt used an older shape: { market: {...}, ... }.
            .map(({ samples, market, ...r }) => (market ? { ...r, marketId: String(market.marketId), name: market.name, asset: market.asset, level: market.level, settledAt: r.window?.end } : r))
            .sort((a, b) => ((a.settledAt || "") < (b.settledAt || "") ? 1 : -1));
          return send(res, 200, list);
        }

        // Markets the bot would not settle under rule v3 (no complete price window). Normally empty.
        if (url.pathname === "/held") return send(res, 200, store.listHolds());

        let m = /^\/receipts\/(\d+)$/.exec(url.pathname);
        if (m) {
          const file = path.join(receiptsDir, `${m[1]}.json`);
          if (!fs.existsSync(file)) return send(res, 404, { error: "not found" });
          return send(res, 200, JSON.parse(fs.readFileSync(file, "utf8")));
        }

        if (url.pathname === "/leaderboard") {
          return send(res, 200, state.leaderboard || { updatedAt: null, stats: null, players: [], note: "The first count is still running. Try again in a few minutes." });
        }

        m = /^\/history\/([1-9A-HJ-NP-Za-km-z]{32,44})$/.exec(url.pathname);
        if (m) return send(res, 200, history.read(m[1]) || []);

        if (url.pathname === "/launch/preview" && req.method === "GET") {
          try {
            const customMs = url.searchParams.get("deadlineMs") ? Number(url.searchParams.get("deadlineMs")) : null;
            return send(res, 200, await preview(String(url.searchParams.get("asset") || "").toUpperCase(), state.markets, Date.now(), customMs));
          } catch (e) {
            return send(res, 400, { error: e.message });
          }
        }

        if (url.pathname === "/launch" && req.method === "POST") {
          if (launching) return send(res, 429, { error: "Another market is being launched. Try again in a few seconds." });
          let body;
          try {
            body = JSON.parse(await readBody(req));
          } catch {
            return send(res, 400, { error: "bad request" });
          }
          const visitor = String(req.headers["x-forwarded-for"] || req.socket.remoteAddress || "?").split(",")[0].trim();
          launching = true;
          try {
            const result = await launch(body, visitor, client, state.markets, log);
            await state.refresh();
            return send(res, 200, { status: result.status, marketPda: result.market.marketPda, marketId: String(result.market.marketId), name: result.market.name });
          } catch (e) {
            return send(res, 400, { error: e.message });
          } finally {
            launching = false;
          }
        }

        send(res, 404, { error: "not found" });
      } catch (e) {
        send(res, 500, { error: e.message });
      }
    })
    .listen(port, () => log(`web: listening on ${port}`));
}

module.exports = { startWeb };
