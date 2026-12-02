/* eslint-disable @typescript-eslint/no-explicit-any -- cuerpos JSON de prueba */
/* Evidencia de extremo a extremo: errores reales de calendario/base NUNCA se vuelven disponibilidad
   en el endpoint agregado. Usa getRoomAvailability real contra un servidor local que simula
   Airbnb y Supabase (datos de ensayo; ningún servicio real). */
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, beforeEach, describe, it } from "node:test";

const ROOM = "roos-corazon";
const ICAL_ENV = "AIRBNB_ICAL_ROOS_CORAZON";
const KEY = "e".repeat(32);

function feed(...events: [string, string][]): string {
  const l = ["BEGIN:VCALENDAR", "VERSION:2.0"];
  events.forEach(([s, e], i) =>
    l.push("BEGIN:VEVENT", `UID:ensayo-${i}`, `DTSTART;VALUE=DATE:${s.replace(/-/g, "")}`, `DTEND;VALUE=DATE:${e.replace(/-/g, "")}`, "SUMMARY:Reserved", "END:VEVENT"));
  l.push("END:VCALENDAR");
  return l.join("\r\n") + "\r\n";
}

type Mode = { feed: { status: number; body: string; hang?: boolean }; restStatus: number };
let server: Server;
let base = "";
let mode: Mode;
let handleSummary: typeof import("@/lib/booking/group-availability-handler").handleSummary;
let clearCalendarCache: typeof import("@/lib/booking/calendar-cache").clearCalendarCache;
let n = 0;

before(async () => {
  server = createServer((req, res) => {
    const url = req.url ?? "";
    if (url.startsWith("/ical")) {
      if (mode.feed.hang) return;
      res.statusCode = mode.feed.status;
      res.end(mode.feed.body);
      return;
    }
    if (url.startsWith("/rest/v1/")) {
      if (mode.restStatus !== 200) { res.statusCode = mode.restStatus; res.end("{}"); return; }
      res.setHeader("content-type", "application/json");
      res.end(url.includes("rooms?") ? JSON.stringify([{ id: "room-1", slug: ROOM, name: "Ensayo" }]) : "[]");
      return;
    }
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.NEXT_PUBLIC_SUPABASE_URL = base;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "clave-de-ensayo-no-real";
  delete process.env.CATALOG_DATA_SOURCE;
  for (const k of ["AIRBNB_ICAL_ROOS_CENTRO", "AIRBNB_ICAL_ROOS_VISTA", "AIRBNB_ICAL_ROOS_FAMILIAR", "AIRBNB_ICAL_ROOS_MINI_CENTRO"]) delete process.env[k];
  ({ handleSummary } = await import("@/lib/booking/group-availability-handler"));
  ({ clearCalendarCache } = await import("@/lib/booking/calendar-cache"));
});
after(() => server.close());
beforeEach(() => {
  clearCalendarCache();
  mode = { feed: { status: 200, body: feed() }, restStatus: 200 };
  process.env[ICAL_ENV] = `${base}/ical`;
});

async function summary(adultos = 2, now = new Date()) {
  const ci = new Date(now.getTime() + 14 * 86400_000).toISOString().slice(0, 10);
  const co = new Date(now.getTime() + 17 * 86400_000).toISOString().slice(0, 10);
  const res = await handleSummary(
    new Request(`https://x.test/s?checkin=${ci}&checkout=${co}&adultos=${adultos}`, { headers: { "x-api-key": KEY } }),
    { apiKey: KEY, rateScope: `e2e${n++}`, unitTimeoutMs: 12_000 });
  return { ci, co, body: await res.json() as any };
}

describe("errores reales => no_verificable, nunca disponible", () => {
  it("calendario correcto y sin bloqueos => sin_bloqueos (única unidad configurada)", async () => {
    const { body } = await summary();
    assert.deepEqual(body.sinBloqueosTodasLasNoches, [ROOM]);
    assert.equal(body.noVerificables.length, 4, "las cuatro sin enlace configurado no son verificables");
    assert.deepEqual(body.combinaciones.map((o: any) => o.unidades), [[ROOM]]);
  });
  for (const status of [404, 500]) {
    it(`HTTP ${status} del calendario`, async () => {
      mode.feed = { status, body: "x" };
      const { body } = await summary();
      assert.equal(body.noVerificables.includes(ROOM), true);
      assert.deepEqual(body.combinaciones, []);
      assert.equal(body.puedePresentarDisponibilidad, false);
    });
  }
  it("respuesta que no es calendario", async () => {
    mode.feed = { status: 200, body: "<html>login</html>" };
    const { body } = await summary();
    assert.ok(body.noVerificables.includes(ROOM) && body.combinaciones.length === 0);
  });
  it("conexión rechazada", async () => {
    process.env[ICAL_ENV] = "http://127.0.0.1:1/ical";
    const { body } = await summary();
    assert.ok(body.noVerificables.includes(ROOM) && body.combinaciones.length === 0);
  });
  it("calendario que no responde (timeout)", { timeout: 20000 }, async () => {
    mode.feed = { status: 200, body: "", hang: true };
    const { body } = await summary();
    assert.ok(body.noVerificables.includes(ROOM) && body.combinaciones.length === 0);
  });
  it("error de base de datos con calendario válido", async () => {
    mode.restStatus = 500;
    const { body } = await summary();
    assert.ok(body.noVerificables.includes(ROOM) && body.combinaciones.length === 0);
  });
  it("enlace no configurado", async () => {
    delete process.env[ICAL_ENV];
    const { body } = await summary();
    assert.equal(body.estadoConsulta, "no_verificable");
    assert.equal(body.puedePresentarDisponibilidad, false);
  });
  it("bloqueo parcial => bloqueada y fuera de toda combinación", async () => {
    const now = new Date();
    const d = (k: number) => new Date(now.getTime() + k * 86400_000).toISOString().slice(0, 10);
    mode.feed = { status: 200, body: feed([d(15), d(16)]) };
    const { body } = await summary();
    assert.deepEqual(body.bloqueadasAlgunaNoche, [ROOM]);
    assert.deepEqual(body.combinaciones, []);
  });
  it("calendario con bloqueo el día de salida no bloquea la estadía", async () => {
    const now = new Date();
    const d = (k: number) => new Date(now.getTime() + k * 86400_000).toISOString().slice(0, 10);
    mode.feed = { status: 200, body: feed([d(17), d(19)]) };
    const { body } = await summary();
    assert.deepEqual(body.sinBloqueosTodasLasNoches, [ROOM]);
  });
});
