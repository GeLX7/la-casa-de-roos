/* eslint-disable @typescript-eslint/no-explicit-any -- cuerpos JSON de prueba */
/* Pruebas del resumen agregado. Fechas simuladas; no se contacta ningún servicio real.
   Run: npx --yes tsx --test "src/lib/booking/group-availability.test.ts" */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildAvailability } from "@/lib/booking/availability";
import { handleSummary } from "@/lib/booking/group-availability-handler";
import type { DateBlock } from "@/lib/booking/types";

const NOW = new Date("2026-11-26T15:00:00Z");
const KEY = "k".repeat(32);
const SLUGS = ["roos-corazon", "roos-centro", "roos-vista", "roos-familiar", "roos-mini-centro"];

type Sim = Record<string, "free" | "error" | "hang" | "stale" | "throw" | [string, string][]>;

function reader(sim: Sim) {
  return async (slug: string, start: string, end: string) => {
    const s = sim[slug] ?? "free";
    if (s === "hang") return new Promise<never>(() => {});
    if (s === "throw") throw new Error("boom");
    const blocks: DateBlock[] = Array.isArray(s)
      ? s.map(([a, b], i) => ({ roomSlug: slug, startDate: a, endDate: b, source: "airbnb", uid: `SECRET-UID-${i}`, summary: "Reserved" }))
      : [];
    const readAt = s === "stale" ? new Date(NOW.getTime() - 8 * 3600_000) : NOW;
    return buildAvailability({
      roomSlug: slug, startDate: start, endDate: end, checkedAt: NOW.toISOString(),
      calendarReadAt: s === "error" ? null : readAt.toISOString(), blocks, verified: s !== "error",
    });
  };
}

let scope = 0;
async function call(qs: string, sim: Sim = {}, opts: { key?: string | null; timeout?: number; scope?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.key !== null) headers["x-api-key"] = opts.key ?? KEY;
  const res = await handleSummary(new Request(`https://x.test/api/availability/summary?${qs}`, { headers }), {
    apiKey: KEY, now: () => NOW, readUnit: reader(sim), unitTimeoutMs: opts.timeout ?? 200, rateScope: opts.scope ?? `t${scope++}`,
  });
  const text = await res.text();
  return { status: res.status, body: JSON.parse(text) as any, raw: text };
}
const Q = "checkin=2026-12-10&checkout=2026-12-13";

describe("resumen agregado", () => {
  it("1) cuatro huéspedes en dos habitaciones", async () => {
    const { body } = await call(`${Q}&adultos=4`);
    assert.equal(body.estadoConsulta, "completa");
    const first = body.combinaciones[0];
    assert.equal(first.unidades.length, 2);
    assert.equal(first.capacidadSobrante, 0);
    assert.ok(first.unidades.every((u: string) => u !== "roos-familiar"), "preferir dos de 2 sin sobrante");
    assert.equal(body.requiereConfirmacionFinal, true);
  });
  it("2) cinco huéspedes: Familiar + otra suite", async () => {
    const { body } = await call(`${Q}&adultos=4&ninos=1`);
    for (const o of body.combinaciones) { assert.equal(o.unidades.length, 2); assert.ok(o.unidades.includes("roos-familiar")); }
    assert.equal(body.combinaciones.length, 3);
    assert.deepEqual(body.combinaciones[0].distribucionSugerida["roos-familiar"], 3);
  });
  it("3) Familiar ocupada y cinco huéspedes: dos de 2 no alcanzan; propone tres", async () => {
    const { body } = await call(`${Q}&adultos=5`, { "roos-familiar": [["2026-12-11", "2026-12-12"]] });
    assert.deepEqual(body.bloqueadasAlgunaNoche, ["roos-familiar"]);
    assert.ok(body.combinaciones.length > 0);
    assert.ok(body.combinaciones.every((o: any) => o.unidades.length === 3));
  });
  it("3b) Familiar y dos más ocupadas con cinco: sin combinación", async () => {
    const blk: [string, string][] = [["2026-12-10", "2026-12-13"]];
    const { body } = await call(`${Q}&adultos=5`, { "roos-familiar": blk, "roos-centro": blk, "roos-vista": blk });
    assert.deepEqual(body.combinaciones, []);
    assert.equal(body.sinCombinacionMotivo, "las_unidades_sin_bloqueos_no_alcanzan_para_el_grupo");
  });
  it("4) una habitación bloqueada una parte de la estadía", async () => {
    const { body } = await call(`${Q}&adultos=2`, { "roos-corazon": [["2026-12-12", "2026-12-14"]] });
    const u = body.unidades.find((x: any) => x.id === "roos-corazon");
    assert.equal(u.estado, "bloqueada");
    assert.equal(u.nochesBloqueadas, 1);
    assert.ok(!body.sinBloqueosTodasLasNoches.includes("roos-corazon"));
  });
  it("4b) día de salida no cuenta: bloqueo que empieza el día del checkout", async () => {
    const { body } = await call(`${Q}&adultos=2`, { "roos-corazon": [["2026-12-13", "2026-12-15"]] });
    assert.ok(body.sinBloqueosTodasLasNoches.includes("roos-corazon"));
    const r = await call(`${Q}&adultos=2`, { "roos-corazon": [["2026-12-08", "2026-12-10"]] });
    assert.ok(r.body.sinBloqueosTodasLasNoches.includes("roos-corazon"), "salida de otro huésped el día del checkin");
  });
  it("5) dos unidades con fechas que no coinciden: ninguna combinación usa la bloqueada", async () => {
    const { body } = await call(`${Q}&adultos=4`, {
      "roos-corazon": [["2026-12-10", "2026-12-11"]], "roos-centro": [["2026-12-12", "2026-12-13"]],
      "roos-familiar": [["2026-12-11", "2026-12-12"]] });
    assert.deepEqual(body.sinBloqueosTodasLasNoches.sort(), ["roos-mini-centro", "roos-vista"]);
    assert.deepEqual(body.combinaciones[0].unidades.sort(), ["roos-mini-centro", "roos-vista"]);
  });
  it("6) error de conexión del calendario: no se presenta como disponible", async () => {
    const all: Sim = Object.fromEntries(SLUGS.map((s) => [s, "error"]));
    const { body } = await call(`${Q}&adultos=2`, all);
    assert.equal(body.estadoConsulta, "no_verificable");
    assert.equal(body.puedePresentarDisponibilidad, false);
    assert.deepEqual(body.combinaciones, []);
    assert.equal(body.noVerificables.length, 5);
  });
  it("6b) timeout o excepción por unidad => no_verificable", async () => {
    const { body } = await call(`${Q}&adultos=2`, { "roos-vista": "hang", "roos-centro": "throw" });
    assert.deepEqual(body.noVerificables.sort(), ["roos-centro", "roos-vista"]);
    assert.equal(body.estadoConsulta, "parcial");
  });
  it("7) calendario desactualizado (>6 h) => no_verificable", async () => {
    const { body } = await call(`${Q}&adultos=2`, { "roos-corazon": "stale" });
    assert.ok(body.noVerificables.includes("roos-corazon"));
    assert.ok(!body.sinBloqueosTodasLasNoches.includes("roos-corazon"));
  });
  it("8) fechas inválidas", async () => {
    for (const qs of ["checkin=2026-02-30&checkout=2026-03-02&adultos=2", "checkin=2026-12-13&checkout=2026-12-10&adultos=2",
      "checkin=2026-12-10&checkout=2026-12-10&adultos=2", "checkin=2026-11-01&checkout=2026-11-03&adultos=2",
      "checkin=2026-12-10&checkout=2027-02-10&adultos=2", "checkin=abc&checkout=def&adultos=2", "checkin=2026-12-10&checkout=2026-12-12"]) {
      const r = await call(qs);
      assert.equal(r.status, 400, qs);
      assert.equal(r.body.puedePresentarDisponibilidad, false);
    }
    assert.equal((await call(`${Q}&adultos=0`)).status, 400);
  });
  it("9) unidad desconocida en preferencias", async () => {
    const r = await call(`${Q}&adultos=2&preferencias=roos-inexistente`);
    assert.equal(r.status, 400);
  });
  it("9b) preferencia válida se respeta dentro del mismo tamaño", async () => {
    const { body } = await call(`${Q}&adultos=2&preferencias=roos-vista`);
    assert.deepEqual(body.combinaciones[0].unidades, ["roos-vista"]);
  });
  it("10) grupo grande que necesita tres alojamientos (7) y grupo sobre capacidad total (12)", async () => {
    const { body } = await call(`${Q}&adultos=7`);
    assert.ok(body.combinaciones.every((o: any) => o.unidades.length === 3 && o.capacidadTotal >= 7));
    assert.ok(body.combinaciones[0].unidades.includes("roos-familiar"));
    const big = await call(`${Q}&adultos=12`);
    assert.deepEqual(big.body.combinaciones, []);
    assert.equal(big.body.sinCombinacionMotivo, "excede_capacidad_total_de_las_cinco_unidades");
  });
  it("nunca una unidad sola para un grupo mayor que su capacidad", async () => {
    for (let g = 3; g <= 11; g++) {
      const { body } = await call(`${Q}&adultos=${g}`);
      for (const o of body.combinaciones) assert.ok(o.capacidadTotal >= g && o.unidades.length <= g);
      assert.ok(!body.combinaciones.some((o: any) => o.unidades.length === 1 && g > 3));
    }
  });
  it("aviso cuando una unidad no verificable podría cambiar el resultado", async () => {
    const { body } = await call(`${Q}&adultos=5`, { "roos-familiar": "error" });
    assert.equal(body.unaNoVerificablePodriaCambiarElResultado, true);
  });
  it("no filtra uid, summary, enlaces iCal ni fechas bloqueadas", async () => {
    const r = await call(`${Q}&adultos=2`, { "roos-corazon": [["2026-12-11", "2026-12-12"]] });
    for (const bad of ["SECRET-UID", "Reserved", "ical", "summary", "uid", "unavailableDates", "2026-12-11", "2026-12-12"]) {
      assert.ok(!r.raw.includes(bad), `filtra ${bad}`);
    }
  });
  it("seguridad: sin clave, clave errónea, sin configurar, límites", async () => {
    assert.equal((await call(`${Q}&adultos=2`, {}, { key: null })).status, 401);
    assert.equal((await call(`${Q}&adultos=2`, {}, { key: "x".repeat(32) })).status, 401);
    const off = await handleSummary(new Request(`https://x.test/s?${Q}&adultos=2`), { apiKey: "", rateScope: "off" });
    assert.equal(off.status, 503);
    const bearer = await handleSummary(new Request(`https://x.test/s?${Q}&adultos=2`, { headers: { authorization: `Bearer ${KEY}` } }),
      { apiKey: KEY, now: () => NOW, readUnit: reader({}), rateScope: "bearer" });
    assert.equal(bearer.status, 200);
    assert.equal(bearer.headers.get("cache-control"), "no-store");
  });
  it("limite de intentos fallidos => 429", async () => {
    let last = 0;
    for (let i = 0; i < 14; i++) last = (await call(`${Q}&adultos=2`, {}, { key: "bad", scope: "bruteforce" })).status;
    assert.equal(last, 429);
  });
});

/* Tarea 119: combinaciones de 4 y 5 unidades para grupos grandes (antes
   bloqueadas por un tope fijo de 3 unidades por combinación). */
describe("resumen agregado — grupos grandes (Tarea 119)", () => {
  it("7 huéspedes: combinación de tres unidades", async () => {
    const { body } = await call(`${Q}&adultos=7`);
    assert.ok(body.combinaciones.length > 0);
    assert.ok(body.combinaciones.every((o: any) => o.unidades.length === 3 && o.capacidadTotal >= 7));
  });
  it("8 huéspedes: combinación de cuatro unidades cuando corresponda", async () => {
    const { body } = await call(`${Q}&adultos=8`);
    assert.ok(body.combinaciones.length > 0);
    const first = body.combinaciones[0];
    assert.equal(first.unidades.length, 4, "la de menor número de unidades gana, con sobrante 0");
    assert.equal(first.capacidadTotal, 8);
    assert.ok(!first.unidades.includes("roos-familiar"), "las cuatro unidades de 2 ya suman 8 exacto");
  });
  it("9 huéspedes: Familiar más tres unidades de dos", async () => {
    const { body } = await call(`${Q}&adultos=9`);
    assert.ok(body.combinaciones.length > 0);
    for (const o of body.combinaciones) {
      assert.equal(o.unidades.length, 4);
      assert.ok(o.unidades.includes("roos-familiar"), "9 solo cabe usando Familiar (capacidad 3) + tres de 2");
      assert.equal(o.capacidadTotal, 9);
    }
  });
  it("10 huéspedes: cinco unidades", async () => {
    const { body } = await call(`${Q}&adultos=10`);
    assert.ok(body.combinaciones.length > 0);
    for (const o of body.combinaciones) {
      assert.equal(o.unidades.length, 5, "ninguna combinación de 4 unidades alcanza 10");
      assert.equal(o.capacidadTotal, 11);
    }
  });
  it("11 huéspedes: cinco unidades, capacidad exacta", async () => {
    const { body } = await call(`${Q}&adultos=11`);
    assert.equal(body.combinaciones.length, 1);
    assert.equal(body.combinaciones[0].unidades.length, 5);
    assert.equal(body.combinaciones[0].capacidadTotal, 11);
    assert.equal(body.combinaciones[0].capacidadSobrante, 0);
  });
  it("12 huéspedes: excede la capacidad total de las cinco unidades", async () => {
    const { body } = await call(`${Q}&adultos=12`);
    assert.deepEqual(body.combinaciones, []);
    assert.equal(body.sinCombinacionMotivo, "excede_capacidad_total_de_las_cinco_unidades");
  });
  it("unidad bloqueada parcialmente: ninguna combinación (de cualquier tamaño) la incluye", async () => {
    const { body } = await call(`${Q}&adultos=10`, { "roos-familiar": [["2026-12-11", "2026-12-12"]] });
    const u = body.unidades.find((x: any) => x.id === "roos-familiar");
    assert.equal(u.estado, "bloqueada");
    for (const o of body.combinaciones) assert.ok(!o.unidades.includes("roos-familiar"));
    // Sin Familiar (capacidad 3) las otras cuatro suman 8 < 10: no hay combinación.
    assert.deepEqual(body.combinaciones, []);
    assert.equal(body.sinCombinacionMotivo, "las_unidades_sin_bloqueos_no_alcanzan_para_el_grupo");
  });
  it("fuente no verificable: nunca se presenta como disponible, ni en combinaciones de 4 o 5", async () => {
    const { body } = await call(`${Q}&adultos=10`, { "roos-vista": "error" });
    assert.ok(body.noVerificables.includes("roos-vista"));
    for (const o of body.combinaciones) assert.ok(!o.unidades.includes("roos-vista"));
    // Sin roos-vista (capacidad 2) las otras cuatro suman 9 < 10: no hay combinación verificada.
    assert.deepEqual(body.combinaciones, []);
  });
  it("sin combinaciones duplicadas por distinto orden de las mismas unidades", async () => {
    for (const adultos of [5, 7, 8, 9, 10, 11]) {
      const { body } = await call(`${Q}&adultos=${adultos}`);
      const seen = new Set<string>();
      for (const o of body.combinaciones) {
        const key = [...o.unidades].sort().join(",");
        assert.ok(!seen.has(key), `combinación duplicada para adultos=${adultos}: ${key}`);
        seen.add(key);
      }
    }
  });
});

/* Invariantes exhaustivos: 3^5 asignaciones de estado x 1..13 huéspedes. */
import { buildSummary, UNITS } from "@/lib/booking/group-availability";

describe("invariantes de combinaciones (exhaustivo)", () => {
  it("solo unidades sin_bloqueos, capacidad suficiente, ≥1 huésped por unidad, sin exceder capacidad", () => {
    const states = ["free", "blocked", "unverified"] as const;
    const q = (g: number) => ({ checkin: "2026-12-10", checkout: "2026-12-13", adultos: g, ninos: 0, huespedes: g, preferencias: [] as string[] });
    let cases = 0;
    for (let code = 0; code < 3 ** 5; code++) {
      const st = UNITS.map((_, i) => states[Math.floor(code / 3 ** i) % 3]);
      const readings = UNITS.map((u, i) => {
        const base = { room: u.slug, startDate: "2026-12-10", endDate: "2026-12-13", checkedAt: NOW.toISOString() };
        if (st[i] === "free") return { slug: u.slug, result: { ...base, live: true, status: "available" as const, unavailableRanges: [], unavailableDates: [], calendarReadAt: NOW.toISOString(), message: "" } };
        if (st[i] === "blocked") return { slug: u.slug, result: { ...base, live: true, status: "unavailable" as const, unavailableRanges: [], unavailableDates: ["2026-12-11"], calendarReadAt: NOW.toISOString(), message: "" } };
        return { slug: u.slug, result: { ...base, live: false, status: "unverified" as const, unavailableRanges: [], unavailableDates: [], calendarReadAt: null, message: "" } };
      });
      for (let g = 1; g <= 13; g++) {
        const s = buildSummary(q(g), readings, NOW);
        for (const o of s.combinaciones) {
          cases++;
          for (const slug of o.unidades) assert.equal(st[UNITS.findIndex((u) => u.slug === slug)], "free", `unidad no libre en combinación (${st}, g=${g})`);
          const cap = o.unidades.reduce((a, slug) => a + UNITS.find((u) => u.slug === slug)!.capacidad, 0);
          assert.ok(cap >= g && o.unidades.length <= g && o.unidades.length <= UNITS.length);
          let sum = 0;
          for (const slug of o.unidades) {
            const v = o.distribucionSugerida[slug];
            assert.ok(v >= 1 && v <= UNITS.find((u) => u.slug === slug)!.capacidad);
            sum += v;
          }
          assert.equal(sum, g);
        }
        if (s.combinaciones.length === 0) assert.equal(s.puedePresentarDisponibilidad, st.includes("free"));
      }
    }
    assert.ok(cases > 1000, `solo ${cases} combinaciones evaluadas`);
  });
});
