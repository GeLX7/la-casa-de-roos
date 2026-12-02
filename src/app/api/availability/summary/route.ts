import { handleSummary } from "@/lib/booking/group-availability-handler";

export const dynamic = "force-dynamic";
export const maxDuration = 20;

/* Consulta agregada de solo lectura para la IA de GoHighLevel.
   Requiere cabecera x-api-key (o Authorization: Bearer) = GHL_AVAILABILITY_API_KEY.
   No modifica /api/availability, que sigue público para la web. */
export async function GET(request: Request) {
  return handleSummary(request);
}
