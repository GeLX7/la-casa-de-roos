import { createHash, timingSafeEqual } from "node:crypto";
import { checkRateLimit } from "@/lib/admin/rate-limit";
import { getRoomAvailability } from "@/lib/booking/availability";
import { buildSummary, parseQuery, UNITS, type UnitReading } from "@/lib/booking/group-availability";
import type { AvailabilityResult } from "@/lib/booking/types";

export const UNIT_TIMEOUT_MS = 12_000;
const OK_LIMIT = 30; // consultas por minuto en total
const FAIL_LIMIT = 10; // intentos con clave incorrecta por minuto y origen
const WINDOW = 60_000;

export type Deps = {
  apiKey?: string;
  now?: () => Date;
  readUnit?: (slug: string, start: string, end: string) => Promise<AvailabilityResult>;
  unitTimeoutMs?: number;
  /** Solo pruebas: separa los contadores de límite. */
  rateScope?: string;
};

const NO_STORE = { "cache-control": "no-store", "x-content-type-options": "nosniff" };
const json = (body: unknown, status: number, extra: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json; charset=utf-8", ...NO_STORE, ...extra } });

function keyMatches(given: string, expected: string): boolean {
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

function presentedKey(req: Request): string {
  const h = req.headers.get("x-api-key");
  if (h) return h;
  const auth = req.headers.get("authorization") ?? "";
  return auth.toLowerCase().startsWith("bearer ") ? auth.slice(7).trim() : "";
}

async function withTimeout<T>(p: Promise<T>, ms: number): Promise<T | null> {
  let t: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([p, new Promise<null>((r) => { t = setTimeout(() => r(null), ms); })]);
  } catch {
    return null;
  } finally {
    if (t) clearTimeout(t);
  }
}

export async function handleSummary(req: Request, deps: Deps = {}): Promise<Response> {
  const expected = deps.apiKey ?? process.env.GHL_AVAILABILITY_API_KEY ?? "";
  if (expected.length < 24) {
    return json({ estado: "deshabilitado", puedePresentarDisponibilidad: false, mensaje: "Consulta no configurada." }, 503);
  }

  const origin = (req.headers.get("x-forwarded-for") ?? "desconocido").split(",")[0].trim().slice(0, 64);
  if (!keyMatches(presentedKey(req), expected)) {
    const rl = checkRateLimit({ key: `summary-fail:${deps.rateScope ?? ""}:${origin}`, limit: FAIL_LIMIT, windowMs: WINDOW });
    return json({ estado: "no_autorizado", puedePresentarDisponibilidad: false }, rl.allowed ? 401 : 429,
      rl.allowed ? {} : { "retry-after": String(rl.retryAfterSeconds) });
  }

  const rl = checkRateLimit({ key: `summary-ok:${deps.rateScope ?? ""}`, limit: OK_LIMIT, windowMs: WINDOW });
  if (!rl.allowed) {
    return json({ estado: "limite_excedido", puedePresentarDisponibilidad: false }, 429, { "retry-after": String(rl.retryAfterSeconds) });
  }

  const now = (deps.now ?? (() => new Date()))();
  const parsed = parseQuery(new URL(req.url).searchParams, now);
  if (!parsed.ok) {
    return json({ estado: "solicitud_invalida", puedePresentarDisponibilidad: false, errores: parsed.errors }, 400);
  }

  const read = deps.readUnit ?? getRoomAvailability;
  const { checkin, checkout } = parsed.query;
  const readings: UnitReading[] = await Promise.all(
    UNITS.map(async (u) => ({
      slug: u.slug,
      result: await withTimeout(read(u.slug, checkin, checkout), deps.unitTimeoutMs ?? UNIT_TIMEOUT_MS),
    })),
  );

  return json(buildSummary(parsed.query, readings, now), 200);
}
