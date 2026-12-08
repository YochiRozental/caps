"use client";

import { useRouter } from "next/navigation";
import { EmailVerificationStep } from "@/components/email-verification-step";

export function VerifyEmailClient({ email }: { email: string }) {
  const router = useRouter();
  return (
    <EmailVerificationStep
      email={email}
      autoSend
      intro="חשבון Google שלך מקושר לכתובת שאינה Gmail או חשבון Workspace, ולכן נדרש אימות."
      onVerified={() => {
        router.push("/booking");
        router.refresh();
      }}
    />
  );
}
