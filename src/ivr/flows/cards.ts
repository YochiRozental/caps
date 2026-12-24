import { prisma } from "@/lib/prisma";
import { getBalanceView, type PackageView } from "@/lib/payments/views";
import { listCatalog } from "@/lib/payments/catalog-db";
import {
  finalizePackagePayment,
  isTrialCardOffer,
  previewTrialCardDiscount,
  requestPackageCancellation,
  startPackagePurchase,
} from "@/lib/payments/packages";
import { isOnlinePackageAllowed } from "@/lib/payments/online-scope";
import { mustVerifyEmail } from "@/lib/email-verification-policy";
import { needsAdultDeclaration } from "@/lib/profile";
import { renderMessage } from "@/lib/booking-messages";
import { Nav, listPosition, menuLoop } from "@/ivr/engine";
import { committing } from "@/ivr/errors";
import * as say from "@/ivr/say";
import { currentUser, type Session } from "@/ivr/session";
import { simulatePayment } from "@/ivr/flows/payment-sim";
import { playExcerpt } from "@/ivr/flows/legal";
import { releaseLeftovers } from "@/ivr/flows/leftovers";

async function balances(s: Session) {
  await currentUser(s);
  const view = await getBalanceView(s.userId);
  const now = Date.now();
  const minutes = (workshop: boolean) =>
    view.packages.filter((p) => p.workshop === workshop).reduce((n, p) => n + p.minutesRemaining, 0) +
    view.credits.filter((c) => c.workshop === workshop && Date.parse(c.expiresAt) > now).reduce((n, c) => n + c.minutesRemaining, 0);
  return { view, regular: minutes(false), workshop: minutes(true) };
}

const day = (iso: string) => say.date(new Date(iso));

const requestStatus = (p: PackageView) =>
  p.cancellationRequest
    ? `, בקשת ביטול ${{ PENDING: "ממתינה", APPROVED: "אושרה", REJECTED: "נדחתה" }[p.cancellationRequest.status]}`
    : "";

const [NEXT, PREVIOUS, REQUEST_CANCEL, USED_OR_EXPIRED] = "לבאה 1, לקודמת 2, לבקשת ביטול 3, לשנוצלו או פגו 4".split(", ");

type BalanceView = Awaited<ReturnType<typeof getBalanceView>>;

const [DETAILS, BUY, CANCEL_CARD] = "לפרטים 1, לרכישה 2, לביטול כרטיסייה 3".split(", ");

/** כרטיסייה פעילה שאפשר לבקש את ביטולה: אין לה בקשה פתוחה או מאושרת */
const canRequestCancel = (p: PackageView) => !["PENDING", "APPROVED"].includes(p.cancellationRequest?.status ?? "");

const pastLines = (view: BalanceView) => [
  ...view.expiredPackages.map((p) => `כרטיסיית ${p.hours} שעות פגה ב${day(p.expiresAt)}, ${say.duration(p.minutesRemaining)} לא נוצלו`),
  ...view.exhaustedPackages.map((p) => `כרטיסיית ${p.hours} שעות נוצלה במלואה`),
];

/** שלוחה 3 */
export async function cards(s: Session): Promise<void> {
  const { d } = s;
  if (!s.payments.provider) {
    d.say("השירות אינו זמין כרגע, לשירות לקוחות 9");
    return;
  }
  await menuLoop(
    async () => {
      const b = await balances(s);
      const empty = b.regular + b.workshop === 0;
      const status = empty
        ? "אין לכם שעות זמינות"
        : `יש לכם ${say.duration(b.regular)} לקפסולות${b.workshop ? ` ו${say.duration(b.workshop)} לסדנאות` : ""}`;
      return d.choose(status, [["1", DETAILS], ["2", BUY], b.view.packages.some(canRequestCancel) && ["3", CANCEL_CARD]]);
    },
    async (key) => {
      if (key === "1") await list(s);
      else if (key === "2") await buy(s);
      else await cancelChoice(s);
    },
  );
}

async function list(s: Session) {
  const { d } = s;
  let index = 0;
  for (;;) {
    const { view } = await balances(s);
    const lines = [
      ...view.packages.map((p) => ({
        pack: p as PackageView | null,
        text: `כרטיסיית ${p.hours} שעות${p.workshop ? " לסדנאות" : ""}, נרכשה ב${day(p.purchasedAt)}, ${say.counted(p.minutesRemaining, "נותרה", "נותרו")}, בתוקף עד ${day(p.expiresAt)}${requestStatus(p)}`,
      })),
      ...view.credits.map((c) => ({ pack: null, text: `זיכוי של ${say.duration(c.minutesRemaining)}, בתוקף עד ${day(c.expiresAt)}` })),
    ];
    const hasPast = pastLines(view).length > 0;
    // אין כרטיסייה פעילה ואין ישנות: ההודעה בלבד, וחוזרים לתפריט הכרטיסיות
    if (!lines.length && !hasPast) {
      d.say("אין כרטיסייה פעילה");
      return;
    }
    index = Math.max(0, Math.min(index, lines.length - 1));
    const current = lines.at(index);
    const { next, previous } = listPosition(index, lines.length);
    // ביטול מוצע רק לכרטיסייה (לא לזיכוי) שאפשר לבקש את ביטולה
    const cancellable = current?.pack && canRequestCancel(current.pack) ? current.pack : null;
    const key = await d.choose(current ? current.text : "אין כרטיסייה פעילה", [
      next && ["1", NEXT],
      previous && ["2", PREVIOUS],
      !!cancellable && ["3", REQUEST_CANCEL],
      hasPast && ["4", USED_OR_EXPIRED],
    ]);
    if (key === "1") index++;
    else if (key === "2") index--;
    else if (key === "3") await requestCancel(s, cancellable!);
    else await past(s);
  }
}

async function past(s: Session) {
  const { view } = await balances(s);
  const lines = pastLines(view);
  if (!lines.length) {
    s.d.say("אין כרטיסיות שנוצלו או פגו");
    return;
  }
  let index = 0;
  await menuLoop(
    () => {
      const { next, previous } = listPosition(index, lines.length);
      return s.d.choose(lines[index], [next && ["1", NEXT], previous && ["2", PREVIOUS]], "לחזרה כוכבית");
    },
    async (key) => {
      index += key === "1" ? 1 : -1;
    },
  );
}

async function cancelChoice(s: Session) {
  const { view } = await balances(s);
  const eligible = view.packages.filter(canRequestCancel).slice(0, 9);
  if (!eligible.length) {
    s.d.say(view.packages.length ? "כבר קיימת בקשה פתוחה" : "אין כרטיסייה שאפשר לבקש את ביטולה");
    return;
  }
  const keys = eligible.map((_, i) => String(i + 1));
  const key = await s.d.menu(
    eligible.map((p, i) => `לכרטיסיית ${p.hours} שעות מ${day(p.purchasedAt)} הקישו ${i + 1}`).join(", "),
    keys,
  );
  await requestCancel(s, eligible[Number(key) - 1]);
}

async function requestCancel(s: Session, pack: PackageView) {
  const { d } = s;
  const key = await d.menu(
    "זו בקשה להנהלה, היא אינה מבטלת את הכרטיסייה ואינה מחזירה כסף אוטומטית, והכרטיסייה פעילה עד להחלטה, לשליחה 1, לחזרה 2",
    ["1", "2"],
  );
  if (key !== "1") return;
  await currentUser(s);
  await requestPackageCancellation({ userId: s.userId, packageId: pack.id });
  d.say(`הבקשה נרשמה ב${say.when(new Date())}, הכרטיסייה עדיין פעילה`);
}

async function buy(s: Session) {
  const { d } = s;
  const provider = s.payments.provider!;
  const user = await currentUser(s);
  if (user.status !== "APPROVED" || mustVerifyEmail(user) || user.mustChangePassword) {
    d.say(renderMessage("NOT_APPROVED", "ivr"));
    return;
  }
  if (needsAdultDeclaration(user)) {
    d.say("לפני רכישה יש להצהיר על גיל 18 בשלוחה 6");
    return;
  }
  if (!s.payments.sim) {
    d.say("רכישה בטלפון אינה זמינה כרגע, אפשר לרכוש באתר");
    return;
  }
  if (await prisma.payment.count({ where: { userId: s.userId, purpose: "PACKAGE", status: "PENDING" } })) {
    d.say("קיימת רכישה שטרם הושלמה, לטיפול בה, שלוחה 5");
    return;
  }

  const options = (await listCatalog({ activeOnly: true, workshop: false })).filter((o) => isOnlinePackageAllowed(provider, o.workshop));
  const spoken: string[] = [];
  for (const [i, o] of options.entries()) {
    const discount = o.trialEligible && isTrialCardOffer(o.hours, false) ? await previewTrialCardDiscount(s.userId, o.priceAgorot) : 0;
    spoken.push(
      discount
        ? `ל${o.hours} שעות עם הנחת התנסות, ${say.money(o.priceAgorot - discount)} במקום ${say.money(o.priceAgorot)}, הקישו ${i + 1}`
        : `ל${o.hours} שעות ב${say.money(o.priceAgorot)} הקישו ${i + 1}`,
    );
  }
  if (!options.length) {
    d.say("רכישה בטלפון אינה זמינה כרגע, אפשר לרכוש באתר");
    return;
  }
  const choice = await d.menu(spoken.join(", "), options.map((_, i) => String(i + 1)));
  const option = options[Number(choice) - 1];

  for (;;) {
    const key = await d.menu(
      `כרטיסיית ${option.hours} שעות, בתוקף שנה, הרכישה לפי התקנון ומדיניות הביטולים, לאישור 1, למדיניות 2, לביטול 3`,
      ["1", "2", "3"],
    );
    if (key === "2") {
      await playExcerpt(d, "packagePurchase");
      continue;
    }
    if (key === "3") throw new Nav("back");
    break;
  }
  await currentUser(s);
  // מפתח לכל כוונת רכישה: אותה שיחה ואותה בחירה מחזירות את אותה רכישה
  const clientKey = `ivr-${s.d.call.callId}-${option.hours}-${Date.now()}`.replace(/[^A-Za-z0-9_-]/g, "").slice(-60);
  const started = await startPackagePurchase({ userId: s.userId, hours: option.hours, clientKey, provider });
  let settled = false;
  try {
    if (!(await simulatePayment(s, started.providerPaymentId!, started.amountAgorot))) {
      d.say("הפעולה בוטלה, לא בוצע שינוי");
      return;
    }
    const { outcome } = await committing(finalizePackagePayment({ paymentId: started.paymentId, provider }));
    settled = outcome === "PACKAGE_ACTIVATED" || outcome === "ALREADY_ACTIVATED";
    if (settled) {
      const after = await balances(s);
      d.say(`תשלום הבדיקה התקבל, הכרטיסייה הופעלה, היתרה ${say.duration(after.regular)}`);
    } else d.say("התשלום לא בוצע, לא חויבתם");
  } finally {
    // ביטול או ניתוק לפני תשלום: הרכישה הממתינה מבוטלת כדי לא לחסום את הבאה
    if (!settled) await releaseLeftovers(s);
  }
}
