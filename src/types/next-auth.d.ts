import { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: "CLIENT" | "ADMIN";
      status: "PENDING" | "APPROVED" | "BLOCKED";
      mustChangePassword: boolean;
      /** false = כתובת המייל טרם אומתה (Google שאינו מהימן). undefined/true = אין חסימה. נבדק מחדש מהמסד בכל קריאה */
      emailConfirmed: boolean;
    } & DefaultSession["user"];
  }

  interface User {
    role: "CLIENT" | "ADMIN";
    status: "PENDING" | "APPROVED" | "BLOCKED";
    mustChangePassword?: boolean;
    sessionVersion?: number;
    emailConfirmed?: boolean;
  }
}

declare module "next-auth/jwt" {
  interface JWT {
    /** גרסת ה-Session בעת ההתחברות (ראו User.sessionVersion) */
    sv?: number;
    id: string;
    role: "CLIENT" | "ADMIN";
    status: "PENDING" | "APPROVED" | "BLOCKED";
    mustChangePassword?: boolean;
    /** false = אימות מייל טרם הושלם. חסר (טוקנים ישנים) = ללא חסימה עד ההתחברות הבאה */
    ev?: boolean;
  }
}
