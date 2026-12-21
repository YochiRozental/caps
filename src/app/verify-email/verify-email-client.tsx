"use client";

import { EmailVerificationStep } from "@/components/email-verification-step";

export function VerifyEmailClient({ email }: { email: string }) {
  return (
    <EmailVerificationStep
      email={email}
      autoSend
      intro="חשבון Google שלך מקושר לכתובת שאינה Gmail או חשבון Workspace, ולכן נדרש אימות."
      // טעינה מלאה: מטמון הניווט עשוי להחזיק הפניה ישנה אל מסך האימות
      onVerified={() => window.location.assign("/booking")}
    />
  );
}
