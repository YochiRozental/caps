import { createManualOrder } from "@/lib/admin/manual-order";
import { orderRoute } from "@/lib/admin/order-http";

/** יצירה ידנית של כרטיסייה או משמרת עבור לקוח, בכל אמצעי תשלום */
export async function POST(request: Request) {
  return orderRoute(request, ({ adminId, provider, body }) => createManualOrder(body, { adminId, provider }));
}
