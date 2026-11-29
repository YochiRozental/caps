import { createHash } from "node:crypto";
import type { PrismaClient } from "@/generated/prisma/client";
import { recordSuccess, reserveAttempt } from "@/lib/ivr-pin/throttle";
import type { ThrottlePolicy } from "@/lib/ivr-pin/policy";

/**
 * הגבלת ניסיונות התחברות בסיסמה (הגנה מפני brute force), עמידה במסד דרך מנגנון ה-throttle הקיים (PinThrottle).
 * המונה הוא לפי חשבון (האימייל המנורמל), נשמר כ-hash בלבד (בלי האימייל עצמו), ומתאפס בהתחברות מוצלחת.
 * הניסיון נספר לפני השוואת הסיסמה, כך שבקשות מקבילות אינן עוקפות את התקרה. משתמשים קיימים אינם מושפעים כל עוד
 * אינם צוברים כשלונות; אחרי החסימה ההתחברות חוזרת מעצמה בתום הזמן.
 */
export const LOGIN_THROTTLE_POLICY: ThrottlePolicy = { maxAttempts: 10, blockMinutes: 15 };

export const loginSubject = (email: string) => createHash("sha256").update(`login:${email.trim().toLowerCase()}`).digest("hex");

/** true = מותר לנסות להתחבר עכשיו (והניסיון נרשם). false = החשבון חסום זמנית */
export async function reserveLoginAttempt(db: PrismaClient, email: string, now: Date = new Date()): Promise<boolean> {
  const res = await reserveAttempt(db, { scope: "LOGIN", subject: loginSubject(email), policy: LOGIN_THROTTLE_POLICY, now });
  return res.allowed;
}

export async function recordLoginSuccess(db: PrismaClient, email: string) {
  await recordSuccess(db, "LOGIN", loginSubject(email));
}
