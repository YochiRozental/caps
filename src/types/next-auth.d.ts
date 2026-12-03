import { DefaultSession } from "next-auth";

declare module "next-auth" {
  interface Session {
    user: {
      id: string;
      role: "CLIENT" | "ADMIN";
      status: "PENDING" | "APPROVED" | "BLOCKED";
      mustChangePassword: boolean;
    } & DefaultSession["user"];
  }

  interface User {
    role: "CLIENT" | "ADMIN";
    status: "PENDING" | "APPROVED" | "BLOCKED";
    mustChangePassword?: boolean;
    sessionVersion?: number;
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
  }
}
