# Consulta agregada de disponibilidad para la IA (GoHighLevel)

Endpoint de **solo lectura**: `GET /api/availability/summary`. No modifica reservas, bloqueos, Supabase ni Airbnb, y **no cambia** `/api/availability` (el que usa la web).

## Parámetros
`checkin`, `checkout` (AAAA-MM-DD, obligatorios), `adultos` (obligatorio), `ninos` (opcional), `preferencias` (opcional, slugs separados por coma).

## Autenticación
Cabecera `x-api-key: <valor>` (también `Authorization: Bearer <valor>`), comparada con la variable de entorno `GHL_AVAILABILITY_API_KEY` (mínimo 24 caracteres). Sin la variable, el endpoint responde 503. **Nunca por query string, y la clave no debe escribirse en el repositorio, issues, PR ni registros.**

## Reglas de seguridad de datos
- `sin_bloqueos` solo si el calendario de Airbnb **y** la base se leyeron bien ahora y la lectura del calendario tiene ≤ 6 h.
- Hay bloqueo en alguna noche de [checkin, checkout) → `bloqueada`. (El día de salida no cuenta.)
- Error de red, timeout (12 s por suite), HTTP no 200, contenido que no es calendario, error de base, enlace no configurado o lectura vieja → `no_verificable`.
- Una unidad `no_verificable` o `bloqueada` jamás entra en una combinación. Combinación válida: capacidad total ≥ huéspedes, ≥ 1 huésped por unidad, hasta las 5 unidades conocidas (se prioriza el menor número de unidades, sin descartar alternativas válidas).
- La respuesta no incluye `uid`, `summary`, enlaces iCal ni fechas bloqueadas; solo el número de noches bloqueadas.
- `requiereConfirmacionFinal` siempre es `true`: la disponibilidad final la confirma Roos.

## Límites
30 consultas/min en total; 10 intentos con clave errónea/min por origen (429); estadía ≤ 30 noches; entrada no pasada (hora de Arequipa) y ≤ 540 días; `cache-control: no-store`. Los contadores son en memoria por instancia.

## Revisión
`npm test` (incluye `group-availability*.test.ts`: pruebas unitarias, de extremo a extremo con un servidor local que simula Airbnb/Supabase, e invariantes exhaustivos), `npx tsc --noEmit`, `npx eslint src`.

## Despliegue
1. Crear `GHL_AVAILABILITY_API_KEY` en Vercel (valor aleatorio largo; solo en Vercel y en GHL).
2. Probar primero en una vista previa: sin clave → 401; con clave y fechas futuras → 200. Para datos reales en Preview hay que definir allí las variables iCal; no copiar secretos de producción sin decisión explícita.
3. Fusionar y desplegar solo con aprobación de Luis.

## Reversión
Quitar `GHL_AVAILABILITY_API_KEY` (el endpoint pasa a 503 de inmediato) o revertir el commit. La ruta pública no se tocó.
