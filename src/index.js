
import { DurableObject } from "cloudflare:workers";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET,POST,OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};
function json(data, status=200) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json; charset=utf-8", ...cors } });
}
function makeCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = new Uint8Array(6); crypto.getRandomValues(bytes);
  return [...bytes].map(x => chars[x % chars.length]).join("");
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (request.method === "OPTIONS") return new Response(null, { headers: cors });
    if (url.pathname === "/health") return json({ ok: true, service: "Multiverse Adventure rooms" });
    if (url.pathname === "/api/rooms" && request.method === "POST") {
      for (let i = 0; i < 8; i++) {
        const code = makeCode();
        const stub = env.GAME_ROOMS.getByName(code);
        const init = await stub.fetch("https://room.internal/init", { method: "POST" });
        if (init.ok) return json({ code });
      }
      return json({ error: "ลองสร้างห้องใหม่อีกครั้ง" }, 503);
    }
    if (url.pathname === "/ws") {
      if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
      const code = (url.searchParams.get("room") || "").toUpperCase();
      if (!/^[A-Z0-9]{6}$/.test(code)) return new Response("Invalid room code", { status: 400 });
      const stub = env.GAME_ROOMS.getByName(code);
      return stub.fetch(request);
    }
    return json({ ok: true, service: "Multiverse Adventure server", endpoints: ["/health", "POST /api/rooms", "/ws?room=CODE"] });
  }
};

export class GameRoom extends DurableObject {
  constructor(ctx, env) { super(ctx, env); }
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/init" && request.method === "POST") {
      await this.ctx.storage.put("created", true);
      return new Response("ok");
    }
    if (request.headers.get("Upgrade") !== "websocket") return new Response("WebSocket upgrade required", { status: 426 });
    if (!(await this.ctx.storage.get("created"))) return new Response(JSON.stringify({ type: "error", message: "ไม่พบห้องนี้" }), { status: 404 });
    const sockets = this.ctx.getWebSockets();
    if (sockets.length >= 4) return new Response(JSON.stringify({ type: "error", message: "ห้องเต็มแล้ว (4/4)" }), { status: 403 });
    const u = new URL(request.url);
    const id = (u.searchParams.get("id") || crypto.randomUUID()).slice(0, 40);
    const name = (u.searchParams.get("name") || "Player").slice(0, 20);
    const pair = new WebSocketPair();
    const [client, server] = Object.values(pair);
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ id, name, x: 0, z: 0, ry: 0 });
    const players = this.ctx.getWebSockets().map(ws => ws.deserializeAttachment()).filter(Boolean);
    server.send(JSON.stringify({ type: "room", code: u.searchParams.get("room"), players }));
    this.broadcast({ type: "peer-join", player: { id, name }, count: players.length }, server);
    this.broadcast({ type: "count", count: players.length });
    return new Response(null, { status: 101, webSocket: client });
  }
  broadcast(message, except=null) {
    const data = JSON.stringify(message);
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except) continue;
      try { ws.send(data); } catch {}
    }
  }
  async webSocketMessage(ws, message) {
    if (typeof message !== "string") return;
    let m; try { m = JSON.parse(message); } catch { return; }
    if (m.type !== "state" || !m.player) return;
    const a = ws.deserializeAttachment() || {};
    const p = m.player;
    const safe = { id: a.id, name: a.name, x: Number(p.x) || 0, z: Number(p.z) || 0, ry: Number(p.ry) || 0, world: Number(p.world) || 0 };
    ws.serializeAttachment(safe);
    this.broadcast({ type: "state", player: safe }, ws);
  }
  async webSocketClose(ws) {
    const a = ws.deserializeAttachment() || {};
    this.broadcast({ type: "peer-leave", id: a.id });
    this.broadcast({ type: "count", count: this.ctx.getWebSockets().length });
  }
  async webSocketError(ws) {
    const a = ws.deserializeAttachment() || {};
    this.broadcast({ type: "peer-leave", id: a.id });
  }
}
