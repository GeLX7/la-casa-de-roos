/* Consulta agregada de disponibilidad para la IA (solo lectura).

   El servidor, no el modelo, valida fechas y calcula combinaciones.
   Reglas de honestidad (heredadas de availability.ts):
   - "sin_bloqueos" solo si el calendario de Airbnb Y la base se leyeron bien,
     y la lectura del calendario es reciente.
   - Cualquier fallo, calendario viejo o suite desconocida => "no_verificable".
   - Nunca se devuelven uid, summary, enlaces iCal ni fechas bloqueadas exactas.
   - El día de salida no cuenta como noche ocupada (rango [checkin, checkout)). */
import { addDays, isIsoDate } from "@/lib/booking/dates";
import type { AvailabilityResult } from "@/lib/booking/types";

export type UnitInfo = {
  slug: string;
  nombre: string;
  capacidad: number;
  piso: string;
  airbnbUrl: string;
};

/* Enlaces tomados de las fichas del sitio; verificación en vivo pendiente (Informe 107). */
export const UNITS: UnitInfo[] = [
  { slug: "roos-corazon", nombre: "Roos Corazón", capacidad: 2, piso: "tercer piso, sin ascensor", airbnbUrl: "https://www.airbnb.com.pe/rooms/1352543068552764001" },
  { slug: "roos-centro", nombre: "Roos Centro", capacidad: 2, piso: "tercer piso, sin ascensor", airbnbUrl: "https://www.airbnb.com.pe/rooms/1353094020937867539" },
  { slug: "roos-vista", nombre: "Roos Vista", capacidad: 2, piso: "tercer piso, sin ascensor", airbnbUrl: "https://www.airbnb.com.pe/rooms/1352529733779964415" },
  { slug: "roos-familiar", nombre: "Roos Familiar", capacidad: 3, piso: "tercer piso, sin ascensor", airbnbUrl: "https://www.airbnb.com.pe/rooms/1352501815600410248" },
  { slug: "roos-mini-centro", nombre: "Roos Mini Centro", capacidad: 2, piso: "primer piso", airbnbUrl: "https://www.airbnb.com.pe/rooms/1716388598680620581" },
];

export const TOTAL_CAPACITY = UNITS.reduce((s, u) => s + u.capacidad, 0);
export const MAX_NIGHTS = 30;
export const MAX_DAYS_AHEAD = 540;
export const MAX_AGE_MS = 6 * 60 * 60 * 1000;
export const MAX_OPTIONS = 3;
/* Hasta todas las unidades conocidas: con 2/2/2/3/2 de capacidad, grupos de
   9+ huéspedes solo caben repartidos en 4 o 5 alojamientos (Tarea 119: antes
   un tope fijo de 3 dejaba sin combinación a 9 y 11 huéspedes aunque las
   cinco unidades estuvieran libres). */
export const MAX_UNITS_PER_OPTION = UNITS.length;

export type Query = {
  checkin: string;
  checkout: string;
  adultos: number;
  ninos: number;
  huespedes: number;
  preferencias: string[];
};

export type ParseResult = { ok: true; query: Query } | { ok: false; errors: string[] };

/** Fecha de hoy en Arequipa (UTC-5), sin horario de verano. */
export function peruToday(now: Date): string {
  return new Date(now.getTime() - 5 * 3600 * 1000).toISOString().slice(0, 10);
}

function intParam(raw: string | null, name: string, min: number, max: number, errors: string[], def?: number): number {
  if (raw === null || raw === "") {
    if (def !== undefined) return def;
    errors.push(`${name} es obligatorio`);
    return 0;
  }
  if (!/^\d{1,3}$/.test(raw)) {
    errors.push(`${name} debe ser un entero`);
    return 0;
  }
  const n = Number(raw);
  if (n < min || n > max) errors.push(`${name} debe estar entre ${min} y ${max}`);
  return n;
}

export function parseQuery(params: URLSearchParams, now: Date = new Date()): ParseResult {
  const errors: string[] = [];
  const checkin = params.get("checkin") ?? "";
  const checkout = params.get("checkout") ?? "";

  if (!isIsoDate(checkin)) errors.push("checkin debe ser una fecha real AAAA-MM-DD");
  if (!isIsoDate(checkout)) errors.push("checkout debe ser una fecha real AAAA-MM-DD");
  if (isIsoDate(checkin) && isIsoDate(checkout)) {
    const today = peruToday(now);
    if (checkin < today) errors.push("checkin no puede estar en el pasado");
    if (checkin > addDays(today, MAX_DAYS_AHEAD)) errors.push(`checkin excede ${MAX_DAYS_AHEAD} días hacia adelante`);
    if (checkout <= checkin) errors.push("checkout debe ser posterior a checkin");
    else if (checkout > addDays(checkin, MAX_NIGHTS)) errors.push(`la estadía no puede superar ${MAX_NIGHTS} noches`);
  }

  const adultos = intParam(params.get("adultos"), "adultos", 1, 20, errors);
  const ninos = intParam(params.get("ninos"), "ninos", 0, 20, errors, 0);

  const known = new Set(UNITS.map((u) => u.slug));
  const preferencias: string[] = [];
  const rawPref = params.get("preferencias") ?? "";
  if (rawPref.length > 200) errors.push("preferencias demasiado largo");
  else if (rawPref) {
    for (const p of rawPref.split(",").map((s) => s.trim().toLowerCase()).filter(Boolean)) {
      if (!known.has(p)) errors.push(`unidad desconocida en preferencias: ${p.slice(0, 40)}`);
      else if (!preferencias.includes(p)) preferencias.push(p);
    }
  }

  if (errors.length) return { ok: false, errors };
  return { ok: true, query: { checkin, checkout, adultos, ninos, huespedes: adultos + ninos, preferencias } };
}

export type UnitState = "bloqueada" | "sin_bloqueos" | "no_verificable";

export function classifyUnit(r: AvailabilityResult | null, now: number, maxAgeMs = MAX_AGE_MS, stay?: { checkin: string; checkout: string }): { estado: UnitState; nochesBloqueadas: number } {
  if (!r) return { estado: "no_verificable", nochesBloqueadas: 0 };
  if (r.status === "unavailable") {
    // unavailableDates puede incluir noches fuera de la estadía consultada: recortar a [checkin, checkout).
    const n = stay ? r.unavailableDates.filter((d) => d >= stay.checkin && d < stay.checkout).length : r.unavailableDates.length;
    return { estado: "bloqueada", nochesBloqueadas: n };
  }
  const readAt = r.calendarReadAt ? Date.parse(r.calendarReadAt) : NaN;
  const fresh = Number.isFinite(readAt) && now - readAt <= maxAgeMs && readAt <= now + 60_000;
  if (r.status === "available" && r.live && fresh) return { estado: "sin_bloqueos", nochesBloqueadas: 0 };
  return { estado: "no_verificable", nochesBloqueadas: 0 };
}

export type Option = { slugs: string[]; capacidadTotal: number; capacidadSobrante: number };

function subsets(units: UnitInfo[], maxSize: number): UnitInfo[][] {
  const out: UnitInfo[][] = [];
  const rec = (start: number, cur: UnitInfo[]) => {
    if (cur.length) out.push([...cur]);
    if (cur.length === maxSize) return;
    for (let i = start; i < units.length; i++) rec(i + 1, [...cur, units[i]]);
  };
  rec(0, []);
  return out;
}

/** Combinaciones válidas: suma de capacidades >= huéspedes y al menos 1 huésped por unidad. */
export function computeCombinations(free: UnitInfo[], guests: number, preferencias: string[] = [], limit = MAX_OPTIONS): Option[] {
  const valid = subsets(free, MAX_UNITS_PER_OPTION)
    .filter((s) => s.length <= guests && s.reduce((a, u) => a + u.capacidad, 0) >= guests)
    .map((s) => {
      const cap = s.reduce((a, u) => a + u.capacidad, 0);
      return { slugs: s.map((u) => u.slug), capacidadTotal: cap, capacidadSobrante: cap - guests };
    });
  const prefScore = (o: Option) => preferencias.filter((p) => o.slugs.includes(p)).length;
  valid.sort((a, b) =>
    a.slugs.length - b.slugs.length ||
    a.capacidadSobrante - b.capacidadSobrante ||
    prefScore(b) - prefScore(a) ||
    a.slugs.join().localeCompare(b.slugs.join()));
  // Preferencia del huésped: dentro del mismo número de unidades pesa antes que el sobrante.
  if (preferencias.length) {
    valid.sort((a, b) => a.slugs.length - b.slugs.length || prefScore(b) - prefScore(a) || a.capacidadSobrante - b.capacidadSobrante || a.slugs.join().localeCompare(b.slugs.join()));
  }
  return valid.slice(0, limit);
}

function distribute(slugs: string[], guests: number): Record<string, number> {
  const caps = slugs.map((s) => UNITS.find((u) => u.slug === s)!.capacidad);
  const out = slugs.map(() => 1);
  let left = guests - slugs.length;
  for (let i = 0; left > 0; i = (i + 1) % slugs.length) {
    if (out[i] < caps[i]) { out[i]++; left--; }
  }
  return Object.fromEntries(slugs.map((s, i) => [s, out[i]]));
}

export type UnitReading = { slug: string; result: AvailabilityResult | null };

export function buildSummary(query: Query, readings: UnitReading[], now: Date) {
  const nowMs = now.getTime();
  const nights = Math.round((Date.parse(query.checkout) - Date.parse(query.checkin)) / 86_400_000);
  const bySlug = new Map(readings.map((r) => [r.slug, r.result]));
  const classified = UNITS.map((u) => ({ u, ...classifyUnit(bySlug.get(u.slug) ?? null, nowMs, MAX_AGE_MS, query) }));

  const free = classified.filter((c) => c.estado === "sin_bloqueos").map((c) => c.u);
  const unverified = classified.filter((c) => c.estado === "no_verificable").map((c) => c.u);

  const options = computeCombinations(free, query.huespedes, query.preferencias).map((o) => ({
    unidades: o.slugs,
    distribucionSugerida: distribute(o.slugs, query.huespedes),
    capacidadTotal: o.capacidadTotal,
    capacidadSobrante: o.capacidadSobrante,
  }));

  let sinCombinacionMotivo: string | null = null;
  if (query.huespedes > TOTAL_CAPACITY) sinCombinacionMotivo = "excede_capacidad_total_de_las_cinco_unidades";
  else if (!options.length) sinCombinacionMotivo = free.length ? "las_unidades_sin_bloqueos_no_alcanzan_para_el_grupo" : "ninguna_unidad_sin_bloqueos_verificada";

  const withUnverified = computeCombinations([...free, ...unverified], query.huespedes, [], 50);
  const unverifiedSlugs = new Set(unverified.map((u) => u.slug));
  const podriaCambiar = unverified.length > 0 && withUnverified.some((o) => o.slugs.some((s) => unverifiedSlugs.has(s)));

  const verifiedCount = classified.filter((c) => c.estado !== "no_verificable").length;
  const estadoConsulta = verifiedCount === 0 ? "no_verificable" : unverified.length ? "parcial" : "completa";

  const readTimes = readings.map((r) => (r.result?.calendarReadAt ? Date.parse(r.result.calendarReadAt) : NaN)).filter(Number.isFinite);
  const oldest = readTimes.length ? new Date(Math.min(...readTimes)).toISOString() : null;

  return {
    estadoConsulta,
    puedePresentarDisponibilidad: free.length > 0,
    consulta: { checkin: query.checkin, checkout: query.checkout, noches: nights, adultos: query.adultos, ninos: query.ninos, huespedes: query.huespedes },
    reglaNoches: "El día de salida no cuenta como noche ocupada.",
    unidades: classified.map((c) => ({
      id: c.u.slug,
      nombre: c.u.nombre,
      capacidadMaxima: c.u.capacidad,
      ubicacion: c.u.piso,
      enlaceAirbnb: c.u.airbnbUrl,
      estado: c.estado,
      ...(c.estado === "bloqueada" ? { nochesBloqueadas: c.nochesBloqueadas } : {}),
    })),
    sinBloqueosTodasLasNoches: free.map((u) => u.slug),
    bloqueadasAlgunaNoche: classified.filter((c) => c.estado === "bloqueada").map((c) => c.u.slug),
    noVerificables: unverified.map((u) => u.slug),
    combinaciones: options,
    sinCombinacionMotivo,
    unaNoVerificablePodriaCambiarElResultado: podriaCambiar,
    actualizadoEn: now.toISOString(),
    lecturaCalendarioMasAntigua: oldest,
    requiereConfirmacionFinal: true,
    aviso: "Sin bloqueos detectados no es una confirmación: Roos confirma la disponibilidad final. No prometas la reserva ni habitaciones conectadas.",
  };
}
