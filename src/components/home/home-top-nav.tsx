"use client";

import Link from "next/link";
import { signOut, useSession } from "next-auth/react";
import { Icon, Logo } from "@/components/ui";

export type HomeNavLink = { href: string; label: string; active: boolean };

/**
 * סרגל ניווט עליון של דף הבית בלבד (שולחן עבודה). שאר העמודים ממשיכים להשתמש בתפריט הצדי.
 * הקישורים מגיעים מהתפריט המשותף (sidebar.tsx) כדי שמצב ההתחברות וסוג המשתמש יישארו מקור אמת יחיד.
 */
export function HomeTopNav({ links, bookingHref }: { links: HomeNavLink[]; bookingHref: string }) {
  const { data: session, status } = useSession();

  return (
    <header className="hidden lg:block sticky top-0 z-30 bg-cream-50/90 backdrop-blur-md border-b border-bronze-200/60">
      <div className="mx-auto flex h-20 max-w-7xl items-center gap-6 px-8">
        <Link href="/" className="shrink-0" aria-label="הקפסולה — דף הבית">
          <Logo />
        </Link>

        <nav aria-label="ניווט ראשי" className="flex-1">
          <ul className="flex items-center justify-center gap-1 xl:gap-3">
            {links.map((l) => (
              <li key={l.href}>
                <Link
                  href={l.href}
                  aria-current={l.active ? "page" : undefined}
                  className={`relative block px-3 py-2 text-[0.95rem] font-semibold transition-colors hover:text-brand-600 ${
                    l.active ? "text-brand-800" : "text-stone-700"
                  }`}
                >
                  {l.label}
                  {l.active && (
                    <span
                      aria-hidden="true"
                      className="absolute inset-x-3 -bottom-0.5 h-0.5 rounded-full bg-bronze-400"
                    />
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>

        <div className="flex shrink-0 items-center gap-3">
          {status === "authenticated" ? (
            <>
              <span className="hidden xl:inline max-w-40 truncate text-sm text-stone-600">
                שלום, {session.user?.name}
              </span>
              <button
                type="button"
                onClick={() => signOut({ callbackUrl: "/" })}
                className="btn btn-sm btn-ghost"
              >
                <Icon name="logout" className="w-4 h-4" />
                התנתקות
              </button>
            </>
          ) : status === "unauthenticated" ? (
            <span className="inline-flex items-center gap-2 rounded-full border border-bronze-200 bg-white/70 px-4 py-2 text-sm font-semibold text-stone-700">
              <Icon name="user" className="w-4 h-4 text-bronze-600" />
              <Link href="/login" className="hover:text-brand-600">
                התחברות
              </Link>
              <span aria-hidden="true" className="text-stone-400">/</span>
              <Link href="/register" className="hover:text-brand-600">
                הרשמה
              </Link>
            </span>
          ) : null}
          <Link href={bookingHref} className="btn btn-primary px-6!">
            <Icon name="calendar" className="w-4 h-4" />
            הזמנת חדר
          </Link>
        </div>
      </div>
    </header>
  );
}
