import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { getMissingBookingDetails, splitMissingForClient } from "@/lib/profile";
import { safeInternalPath } from "@/lib/safe-path";
import { registrationAcceptanceRequired } from "@/lib/legal";
import { readSignupState } from "@/lib/signup-gate";
import { CompleteProfileForm } from "./complete-profile-form";

export default async function CompleteProfilePage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string; edit?: string }>;
}) {
  const session = await auth();
  if (!session?.user) redirect("/login?callbackUrl=/complete-profile");
  if (session.user.role === "ADMIN") redirect("/admin");

  const { next, edit } = await searchParams;
  const isEdit = edit === "1";
  const nextPath = safeInternalPath(next, isEdit ? "/profile" : "/booking");

  const user = await prisma.user.findUnique({ where: { id: session.user.id } });
  if (!user) redirect("/login");

  // משתמש חדש שטרם אישר את התקנון ומדיניות הפרטיות (למשל אחרי הרשמה דרך Google). משתמשים קיימים - לא
  const needsLegalAcceptance = await registrationAcceptanceRequired(user);

  // אין מה להשלים — חוזרים ישר לתהליך ההזמנה
  if (!isEdit && !needsLegalAcceptance && splitMissingForClient(getMissingBookingDetails(user)).clientMissing.length === 0) redirect(nextPath);

  return (
    <CompleteProfileForm
      nextPath={nextPath}
      isEdit={isEdit}
      needsAdultDeclaration={user.role === "CLIENT" && !user.adultDeclaredAt}
      needsLegalAcceptance={needsLegalAcceptance}
      completingSignup={!!(await readSignupState(prisma, user.id))?.redirectTo}
      initial={{
        firstName: user.firstName ?? "",
        lastName: user.lastName ?? "",
        phone: user.phone ?? "",
        idNumber: user.idNumber ?? "",
      }}
    />
  );
}
