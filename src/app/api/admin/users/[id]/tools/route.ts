import { NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminUser } from "@/lib/payments/flow";
import { messageBody } from "@/lib/booking-messages";
import { isJsonRequest, isSameOriginRequest } from "@/lib/same-origin";
import { confirmEmailCode, releaseSignupPhone, sendEmailCode, setTemporaryPassword, updateCustomerDetails } from "@/lib/admin-customer-tools";

const schema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("details"),
    firstName: z.string().max(60).optional(),
    lastName: z.string().max(60).optional(),
    phone: z.string().max(20).optional(),
    idNumber: z.string().max(20).optional(),
    gender: z.enum(["MALE", "FEMALE"]).optional(),
    verification: z.string().max(200).optional(),
  }),
  z.object({ action: z.literal("temporaryPassword") }),
  z.object({ action: z.literal("emailCode"), email: z.string().max(120) }),
  z.object({ action: z.literal("emailConfirm"), email: z.string().max(120), code: z.string().max(10) }),
  z.object({ action: z.literal("releasePhone") }),
]);

/** כלי לקוח למנהל (אפיון §10) */
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await requireAdminUser();
  if ("response" in admin) return admin.response;
  if (!isJsonRequest(request) || !isSameOriginRequest(request)) return NextResponse.json(messageBody("BAD_REQUEST"), { status: 400 });
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return NextResponse.json(messageBody("BAD_REQUEST"), { status: 400 });

  const { id } = await params;
  const adminId = admin.user.id;
  const body = parsed.data;
  const result =
    body.action === "details"
      ? await updateCustomerDetails(adminId, id, body)
      : body.action === "temporaryPassword"
        ? await setTemporaryPassword(adminId, id)
        : body.action === "emailCode"
          ? await sendEmailCode(adminId, id, body.email)
          : body.action === "emailConfirm"
            ? await confirmEmailCode(adminId, id, body.email, body.code)
            : await releaseSignupPhone(adminId, id);
  return NextResponse.json(result, { status: result.ok ? 200 : 400 });
}
