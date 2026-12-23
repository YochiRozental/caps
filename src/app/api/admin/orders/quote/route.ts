import { quoteManualOrder } from "@/lib/admin/manual-order";
import { orderRoute } from "@/lib/admin/order-http";

/** המחיר הרגיל ואפשרויות התשלום להצגה לפני יצירה. קריאה בלבד */
export async function POST(request: Request) {
  return orderRoute(request, ({ provider, body }) => quoteManualOrder(body, provider));
}
