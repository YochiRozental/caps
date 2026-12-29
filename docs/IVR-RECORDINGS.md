# הקלטות המערכת בקו הטלפון

נוצר מתוך `src/ivr/recordings/catalog.ts`. לא לערוך ידנית.

## איך מחליפים הקראה בהקלטה

1. בממשק הניהול של ימות המשיח יוצרים את התיקייה `90` ובתוכה את תיקיית הנושא (למשל `90/2`).
2. מעלים או מקליטים קובץ בשם המספר שבטבלה, למשל `001.wav`, עם הנוסח שלידו.
3. קובץ חדש נכנס לשימוש תוך כ-5 דקות (ובשיחה שאחרי טעינת הרשימה). החלפת קובץ קיים באותו שם נכנסת מיד.
4. חזרה להקראה: מוחקים את הקובץ וממתינים 5 דקות. בזמן ההמתנה אותה הודעה עלולה לא להישמע, ולכן לעדכון נוסח עדיף להחליף ולא למחוק.

- אין צורך בפריסה או בשינוי קוד. ההקלטה משנה רק את מה שנשמע, לא את המקשים ולא את התהליך: חובה לומר את אותם מקשים.
- נתונים משתנים (שמות, תאריכים, שעות, מחירים, יתרות) מוקראים תמיד, לפני ההקלטה או אחריה.
- תקנון, מדיניות והודעות פרטיות מוקראים תמיד מהנוסח המאושר באתר ואינם ניתנים להחלפה.
- הקלטות לקוחות (שמות ופניות) נשמרות ב-`99/inquiries` ואינן חלק מהרשימה.
- ימות משנה את שם הקובץ בהעלאה (000, 001, ...) ושומרת את השם המקורי בכותרת. הקו מזהה את ההודעה לפי הכותרת, ולכן מעלים קובץ בשם שבטבלה ואין צורך לשנות אותו אחר כך.
- דרוש בשירות הקו המשתנה `YEMOT_RECORDINGS_API_KEY`. בלעדיו הכול מוקרא.

## הקלטות שנוספו לניווט ברשימות

| נתיב | נוסח |
|---|---|
| `90/7/025.wav` | לבקשת ביטול 3 |
| `90/7/026.wav` | לשנוצלו או פגו 4 |
| `90/7/027.wav` | לשמיעה חוזרת 3 |
| `90/8/020.wav` | לקודמת 6 |
| `90/9/014.wav` | לקודם 2 |
| `90/9/015.wav` | לסעיף לפי מספר 4 |
| `90/7/028.wav` | לפרטים 1, לרכישה 2 |

## הודעות כלליות: תיקייה `90/1`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `general.invalid` | ההקשה אינה תקינה |
| `004.wav` | `general.fault` | אירעה תקלה זמנית והפעולה לא בוצעה, אפשר לנסות שוב, או להקיש 9 לשירות לקוחות |
| `005.wav` | `general.unknownOutcome` | לא הצלחנו לוודא את תוצאת הפעולה, אל תבצעו אותה שוב, בדקו בהזמנות שלי או בתשלומים, או פנו לשירות |
| `006.wav` | `general.cancelled` | הפעולה בוטלה, לא בוצע שינוי |
| `007.wav` | `general.forbidden` | הפעולה אינה זמינה בחשבון שלכם, לשירות לקוחות 9 |
| `008.wav` | `general.sessionEnded` | ההתחברות הסתיימה, חייגו שוב |
| `009.wav` | `general.closed` | השירות אינו זמין כרגע, לשירות לקוחות 9 |
| `010.wav` | `general.goodbye` | להתראות |
| `011.wav` | `general.back` | לחזרה כוכבית |
| `012.wav` | `general.repeat1` | לשמיעה חוזרת 1 |
| `013.wav` | `general.nextPrevious` | לבאה 1, לקודמת 2 |
| `014.wav` | `general.noRecording` | לא נקלטה הקלטה |
| `015.wav` | `general.passwordUnavailable` | אימות בסיסמה אינו זמין כרגע, לא בוצעה פעולה |
| `016.wav` | `general.noInputBye` | לא התקבלה הקשה, תודה ולהתראות |
| `017.wav` | `general.entryCodeIntro` | הקוד לכניסה לקפסולה הינו |

## פתיחה וכניסה: תיקייה `90/2`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `opening.welcome` | ברוכים הבאים לקפסולה, קליניקות מעוצבות להשכרה לפי שעה |
| `009.wav` | `opening.guestRegister` | להרשמה הקישו 1 |
| `003.wav` | `opening.guestMenu` | להסבר על המערכת הקישו 7, למחירונים הקישו 8, לשירות לקוחות הקישו 9 |
| `007.wav` | `opening.wrongPassword` | הסיסמה שגויה |
| `010.wav` | `opening.enterPassword` | להתחברות הקישו סיסמה וסולמית, לעזרה הקישו כוכבית |
| `011.wav` | `opening.helpMenu` | לאיפוס סיסמה הקישו 4, להסבר הקישו 7, למחירונים הקישו 8, לשירות לקוחות הקישו 9, לחזרה הקישו כוכבית |
| `012.wav` | `opening.wrongPasswordRetry` | הסיסמה שגויה, נסו שוב, לעזרה הקישו כוכבית |
| `013.wav` | `opening.passwordReset` | הסיסמה הוחלפה, להתחברות הקישו אותה וסולמית |

## הרשמה: תיקייה `90/3`

| קובץ | מזהה | נוסח |
|---|---|---|
| `002.wav` | `register.limit` | לא ניתן להירשם כרגע, לשירות לקוחות 9 |
| `013.wav` | `register.badId` | מספר הזהות אינו תקין, נסו שוב |
| `018.wav` | `register.cannotComplete` | לא ניתן להשלים את ההרשמה בטלפון, לשירות לקוחות 9 |
| `020.wav` | `register.nextSection` | לסעיף הבא 1 |
| `021.wav` | `register.endOfDocument` | סוף המסמך |
| `023.wav` | `register.firstName` | אמרו את שמכם הפרטי לאחר הצפצוף, לסיום הקישו סולמית |
| `024.wav` | `register.lastName` | אמרו את שם המשפחה לאחר הצפצוף, לסיום הקישו סולמית |
| `025.wav` | `register.enterId` | הקישו את מספר הזהות שלכם, תשע ספרות |
| `026.wav` | `register.choosePassword` | בחרו סיסמה בת שש ספרות לפחות, ובסיומה הקישו סולמית |
| `027.wav` | `register.againPassword` | הקישו שוב את הסיסמה ובסיומה סולמית |
| `028.wav` | `register.heardName` | השם שהוקלט |
| `029.wav` | `register.heardId` | מספר הזהות שהוקש |
| `031.wav` | `register.cancelConfirm` | לביטול ההרשמה הקישו 1, להמשך 2, בביטול ההרשמה לא תישמר |
| `033.wav` | `register.finalConsent` | בני 18 ומעלה שקראו או שמעו את התקנון ואת מדיניות הפרטיות ומסכימים לתקנון, להשלמת ההרשמה הקישו 1, לשמיעת התקנון הקישו 2, לשמיעת מדיניות הפרטיות הקישו 3, לתיקון הפרטים הקישו 4 |
| `034.wav` | `register.fixMenu` | לתיקון השם הקישו 1, לתיקון מספר הזהות הקישו 2 |
| `032.wav` | `register.success` | הרשמתכם לקפסולה התקבלה בהצלחה וממתינה לאישור ההנהלה, תודה ולהתראות |

## סיסמה וחשבון: תיקייה `90/4`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `account.choose` | בחרו סיסמה בספרות, לפחות שש, וסולמית |
| `002.wav` | `account.weak` | הסיסמה פשוטה מדי, בחרו אחרת, לפחות שש ספרות |
| `003.wav` | `account.again` | הקישו שוב וסולמית |
| `004.wav` | `account.mismatch` | שתי ההקשות אינן זהות, נתחיל מחדש |
| `005.wav` | `account.temporary` | זו סיסמה זמנית, יש לבחור סיסמה חדשה לפני שממשיכים |
| `006.wav` | `account.changed` | הסיסמה הוחלפה, היא משמשת גם באתר |
| `007.wav` | `account.enterCode` | הקישו את שש הספרות וסולמית |
| `008.wav` | `account.codeExpired` | הקוד פג, לקוד חדש 1 |
| `009.wav` | `account.tooManyCodes` | יותר מדי ניסיונות, לפנייה להנהלה 2 |
| `010.wav` | `account.wrongCode` | הקוד שגוי, נסו שוב |
| `011.wav` | `account.resetInquiryPrompt` | אמרו את שמכם ומספר לחזרה |
| `012.wav` | `account.resetInquirySaved` | הפנייה נרשמה, ניצור קשר לאחר אימות |
| `014.wav` | `account.codeSent` | אם רשום דואר אלקטרוני בחשבון, נשלח אליו קוד |
| `015.wav` | `account.completeSignup` | ההרשמה שלכם לא הושלמה, לשליחת קוד לדואר האלקטרוני הרשום 1, לשירות 9 |
| `016.wav` | `account.codeUnavailable` | לא ניתן לשלוח קוד כרגע, נסו מאוחר יותר |
| `017.wav` | `account.verified` | האימות הושלם, החשבון ממתין לאישור |
| `018.wav` | `account.menu` | לפרטי החשבון 1, להתנתקות 2 |
| `019.wav` | `account.menuDeclare` | להצהרה 3 |
| `020.wav` | `account.loggedOut` | התנתקתם, להתראות |
| `021.wav` | `account.declare` | אני מצהיר או מצהירה שאני בן או בת 18 ומעלה, לאישור 1 |
| `022.wav` | `account.declared` | ההצהרה נרשמה |
| `024.wav` | `account.changePasswordOption` | לשינוי סיסמה 4 |
| `026.wav` | `account.currentPassword` | הקישו את הסיסמה הנוכחית וסולמית |
| `027.wav` | `account.wrongCurrentPassword` | הסיסמה שגויה, נסו שוב |
| `028.wav` | `account.updateByManagement` | לשינוי מספר טלפון או מספר זהות פנו להנהלה |
| `029.wav` | `account.changeFirstNameOption` | לשינוי שם פרטי 5 |
| `030.wav` | `account.changeLastNameOption` | לשינוי שם משפחה 6 |
| `031.wav` | `account.changeEmailOption` | לעדכון דואר אלקטרוני 7 |
| `032.wav` | `account.typeFirstName` | הקלידו את השם הפרטי החדש |
| `033.wav` | `account.typeLastName` | הקלידו את שם המשפחה החדש |
| `034.wav` | `account.typedFirstName` | השם הפרטי שהוקלד |
| `035.wav` | `account.typedLastName` | שם המשפחה שהוקלד |
| `036.wav` | `account.spelled` | באיות |
| `037.wav` | `account.confirmSave` | לאישור ושמירה הקישו 1, לתיקון 2, לביטול 3, לשמיעה חוזרת 4 |
| `038.wav` | `account.invalidName` | השם אינו תקין, יש להקליד לפחות שתי אותיות, בלי ספרות וסימנים |
| `039.wav` | `account.sameName` | זה השם הרשום כבר, לא בוצע שינוי |
| `040.wav` | `account.nameSaved` | השם עודכן, הוא מופיע גם באתר |
| `041.wav` | `account.changeLimit` | הגעתם למגבלת השינויים, אפשר לנסות שוב מחר |
| `042.wav` | `account.typeEmail` | הקלידו את כתובת הדואר האלקטרוני החדשה |
| `043.wav` | `account.typedEmail` | הכתובת שהוקלדה |
| `044.wav` | `account.confirmSendCode` | לאישור ושליחת קוד הקישו 1, לתיקון 2, לביטול 3, לשמיעה חוזרת 4 |
| `045.wav` | `account.invalidEmail` | כתובת הדואר אינה תקינה |
| `046.wav` | `account.sameEmail` | זו הכתובת הרשומה כבר, לא בוצע שינוי |
| `047.wav` | `account.emailUnavailable` | לא ניתן להשתמש בכתובת הזו |
| `048.wav` | `account.enterNewEmailCode` | הקישו את שש הספרות שנשלחו לכתובת החדשה, לקוד חדש הקישו 1 וסולמית, לביטול כוכבית |
| `049.wav` | `account.codeNoLongerValid` | הקוד אינו תקף עוד |
| `050.wav` | `account.emailSaved` | כתובת הדואר עודכנה ואומתה, היא משמשת גם באתר |

## תפריט ראשי והזמנת קליניקה: תיקייה `90/5`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `booking.menu1` | להזמנת קליניקה 1 |
| `002.wav` | `booking.menu2` | להזמנות שלי 2 |
| `003.wav` | `booking.menu3` | לכרטיסיות ויתרה 3 |
| `004.wav` | `booking.menu4` | למשמרות 4 |
| `005.wav` | `booking.menu5` | לתשלומים ורכישות 5 |
| `006.wav` | `booking.menu6` | לחשבון שלי 6 |
| `007.wav` | `booking.menu7` | להסבר 7 |
| `008.wav` | `booking.menu8` | למחירונים 8 |
| `009.wav` | `booking.menu9` | לשירות לקוחות 9 |
| `039.wav` | `booking.pendingAccount` | החשבון שלכם ממתין לאישור |
| `011.wav` | `booking.blockedAccount` | החשבון שלכם חסום, לבירור פנו לשירות בשלוחה 9 |
| `012.wav` | `booking.pickDay` | להיום 1, למחר 2, למחרתיים 3, לתאריך אחר 4 |
| `040.wav` | `booking.enterDate` | הקישו יום וחודש בארבע ספרות |
| `041.wav` | `booking.enterHour` | הקישו את שעת ההתחלה בשתי ספרות |
| `042.wav` | `booking.dateInPast` | התאריך שהוקש כבר עבר, יש לבחור תאריך מהיום ואילך |
| `043.wav` | `booking.noHourThisWeek` | לא נמצאה שעה פנויה בשבוע הקרוב, לתאריך אחר הקישו 4 |
| `044.wav` | `booking.otherDay` | ליום אחר הקישו 4 |
| `045.wav` | `booking.autoPick` | לבחירה אוטומטית הקישו 7 |
| `019.wav` | `booking.notEnoughHours` | אין מספיק שעות לקליניקה זו, לבחירה אחרת 1 |
| `021.wav` | `booking.noRefundNow` | שימו לב, ההזמנה בתוך 24 שעות, וביטולה לא יזכה בהחזר |
| `052.wav` | `booking.approve` | לאישור לפי התקנון והמדיניות 1 |
| `053.wav` | `booking.changeCancelPolicy` | לשינוי 3, לביטול 4, למדיניות 2 |
| `023.wav` | `booking.allCash` | לתשלום הכל בכסף 5 |
| `024.wav` | `booking.cashInstead` | לתשלום בכסף במקום זאת 5 |
| `054.wav` | `booking.noBalanceLeft` | לא תישאר יתרה |
| `026.wav` | `booking.notPaid` | התשלום לא בוצע, לא חויבתם |
| `055.wav` | `booking.confirmed` | הזמנתכם אושרה בהצלחה |
| `056.wav` | `booking.details` | לפרטי ההזמנה הקישו 1 |
| `057.wav` | `booking.repeatDetails` | לשמיעה חוזרת הקישו 1 |
| `058.wav` | `booking.afterBooking` | להזמנה נוספת הקישו 2, לתפריט הראשי הקישו 0 |
| `029.wav` | `booking.completeDetails` | יש להשלים פרטים באתר, או לפנות לשירות 9 |
| `030.wav` | `booking.noCardHours` | אין בכרטיסייה שעות להזמנה, לרכישת כרטיסייה בתפריט הראשי 3, לשירות 9 |
| `031.wav` | `booking.noBooking` | לא בוצעה הזמנה |
| `032.wav` | `booking.dataChanged` | הנתונים השתנו |
| `033.wav` | `booking.testPayment` | לא יתבצע חיוב, לתשלום שמצליח הקישו 1, לתשלום שנכשל 2, לביטול 3 |
| `034.wav` | `booking.shabbat` | הקפסולה סגורה בשבת. יש לבחור יום אחר. |
| `035.wav` | `booking.pastTime` | השעה שנבחרה כבר עברה. יש לבחור שעה מאוחרת יותר. |
| `059.wav` | `booking.outsideHours` | השעה שנבחרה מחוץ לשעות הפעילות. יש לבחור שעה אחרת. |
| `037.wav` | `booking.roomTaken` | הקליניקה תפוסה בשעה זו. יש לבחור שעה אחרת. |
| `038.wav` | `booking.notApproved` | הפעולה אפשרית רק לחשבון מאושר. מצב החשבון מופיע במסך מצב החשבון. |
| `060.wav` | `booking.noBalanceRegular` | אין מספיק שעות בכרטיסייה להזמנה זו. |
| `061.wav` | `booking.noBalanceWorkshop` | אין מספיק שעות בכרטיסיית הסדנאות להזמנה זו. |

## ההזמנות שלי: תיקייה `90/6`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `myBookings.none` | אין הזמנות עתידיות, להזמנה 1, להיסטוריה 5, לתפריט 0 |
| `002.wav` | `myBookings.one` | יש הזמנה קרובה אחת |
| `003.wav` | `myBookings.itemMenu` | לבאה 1, לקודמת 2, לביטול 3, לפרטים 4, להיסטוריה 5 |
| `004.wav` | `myBookings.noHistory` | אין היסטוריה |
| `005.wav` | `myBookings.confirmCancel` | לאישור 1, להשארה 2 |
| `006.wav` | `myBookings.confirmLateCancel` | לביטול בכל זאת 1, להשארה 2, למדיניות 3 |
| `007.wav` | `myBookings.nothingReturned` | לא יוחזרו שעות או כסף |
| `008.wav` | `myBookings.alreadyCancelled` | ההזמנה כבר בוטלה |
| `009.wav` | `myBookings.cancelDone` | ההזמנה בוטלה |
| `010.wav` | `myBookings.noRefund` | בלי החזר |
| `011.wav` | `myBookings.refunded` | התשלום הוחזר, מועד הופעת הזיכוי תלוי בחברת האשראי |
| `012.wav` | `myBookings.refundPending` | החזר הכסף נרשם ויטופל |
| `013.wav` | `myBookings.sessionMeeting` | זה מפגש משמרת, ביטול מחייב אישור הנהלה, לבקשה, שלוחה 4 |
| `014.wav` | `myBookings.blockedCancel` | החשבון חסום ולא ניתן לבטל, לפתיחת פנייה להנהלה 1 |
| `015.wav` | `myBookings.inquiryExists` | כבר קיימת פנייה להזמנה זו |
| `016.wav` | `myBookings.notFound` | ההזמנה לא נמצאה |
| `018.wav` | `myBookings.endOfSingle` | סיימתם לשמוע את ההזמנה שלכם |
| `019.wav` | `myBookings.endReplay` | להשמעה חוזרת הקישו 1, לחזרה לתפריט הקודם הקישו 0 |
| `020.wav` | `myBookings.endReplayAll` | להשמעה חוזרת של כל ההזמנות הקישו 1, לחזרה לתפריט הקודם הקישו 0 |
| `021.wav` | `myBookings.itemActions` | לביטול 3, לפרטים 4, להיסטוריה 5 |
| `022.wav` | `myBookings.next` | לבאה 1 |
| `023.wav` | `myBookings.previous` | לקודמת 2 |

## כרטיסיות ותשלומים: תיקייה `90/7`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `payments.noHours` | אין לכם שעות זמינות |
| `002.wav` | `payments.cardsMenu` | לפרטים 1, לרכישה 2, לביטול כרטיסייה 3 |
| `003.wav` | `payments.noActiveCard` | אין כרטיסייה פעילה |
| `004.wav` | `payments.cardItemMenu` | לבאה 1, לקודמת 2, לבקשת ביטול 3, לשנוצלו או פגו 4 |
| `006.wav` | `payments.noPast` | אין כרטיסיות שנוצלו או פגו |
| `007.wav` | `payments.nothingToCancel` | אין כרטיסייה שאפשר לבקש את ביטולה |
| `008.wav` | `payments.requestExists` | כבר קיימת בקשה פתוחה |
| `009.wav` | `payments.cancelRequest` | זו בקשה להנהלה, היא אינה מבטלת את הכרטיסייה ואינה מחזירה כסף אוטומטית, והכרטיסייה פעילה עד להחלטה, לשליחה 1, לחזרה 2 |
| `010.wav` | `payments.stillActive` | הכרטיסייה עדיין פעילה |
| `011.wav` | `payments.declareFirst` | לפני רכישה יש להצהיר על גיל 18 בשלוחה 6 |
| `012.wav` | `payments.buyOnSite` | רכישה בטלפון אינה זמינה כרגע, אפשר לרכוש באתר |
| `013.wav` | `payments.openPurchase` | קיימת רכישה שטרם הושלמה, לטיפול בה, שלוחה 5 |
| `014.wav` | `payments.confirmCard` | בתוקף שנה, הרכישה לפי התקנון ומדיניות הביטולים, לאישור 1, למדיניות 2, לביטול 3 |
| `015.wav` | `payments.noHistory` | אין עדיין תנועות |
| `016.wav` | `payments.historyMenu` | לבאה 1, לקודמת 2, לשמיעה חוזרת 3 |
| `018.wav` | `payments.cancelOrContinue` | לביטולה 2, להמשך 3 |
| `019.wav` | `payments.purchaseActivated` | תשלום הבדיקה התקבל, הרכישה הופעלה |
| `020.wav` | `payments.purchaseCancelled` | הרכישה בוטלה |
| `021.wav` | `payments.alreadyActivated` | הרכישה כבר שולמה והופעלה |
| `022.wav` | `payments.cannotVerify` | לא הצלחנו לוודא את מצב התשלום, אל תשלמו שוב, פנו לשירות |
| `023.wav` | `payments.menu` | לרכישה 1, להיסטוריית התנועות 2 |
| `024.wav` | `payments.buyWhat` | לכרטיסיית שעות 1, למשמרת 2, להזמנת קליניקה 3 |
| `025.wav` | `payments.requestCancelOption` | לבקשת ביטול 3 |
| `026.wav` | `payments.usedOrExpiredOption` | לשנוצלו או פגו 4 |
| `027.wav` | `payments.repeat3` | לשמיעה חוזרת 3 |
| `028.wav` | `payments.cardsMenuNoCancel` | לפרטים 1, לרכישה 2 |

## משמרות: תיקייה `90/8`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `sessions.menu` | למשמרות שלכם 1, למשמרות ומחירים 2, למשמרת חדשה 3 |
| `002.wav` | `sessions.pendingPurchase` | יש רכישה הממתינה לתשלום, להמשך 1, לביטולה 2 |
| `003.wav` | `sessions.none` | אין לכם משמרות |
| `004.wav` | `sessions.windowInactive` | המשמרת אינה פעילה עוד, לשירות 9 |
| `005.wav` | `sessions.renewByManagement` | לחידוש במועד אחר פנו להנהלה בשלוחה 9 |
| `006.wav` | `sessions.bookByManagement` | לקביעת משמרת פנו להנהלה בשלוחה 9 |
| `007.wav` | `sessions.changeChoice` | לשינוי משמרת 1, תאריך 2, קליניקה 3 |
| `008.wav` | `sessions.firstDate` | הקישו תאריך המפגש הראשון בארבע ספרות, יום וחודש, וסולמית |
| `009.wav` | `sessions.requestNotice` | זו בקשה להנהלה, היא אינה משנה דבר ואינה מחזירה כסף, המשמרת והתשלום נשארים עד להחלטה |
| `010.wav` | `sessions.sendOrBack` | לשליחה 1, לחזרה 2 |
| `011.wav` | `sessions.changeMenu` | לשינוי קליניקה 1, יום 2, משמרת 3, לשליחת הבקשה 4, לחזרה כוכבית |
| `012.wav` | `sessions.weekdays` | לראשון 1, לשני 2, לשלישי 3, לרביעי 4, לחמישי 5, לשישי 6 |
| `013.wav` | `sessions.nothingChanged` | לא נבחר שינוי |
| `014.wav` | `sessions.paidOnce` | שולמה בעסקה אחת |
| `015.wav` | `sessions.noCharges` | אין תשלומים רשומים |
| `016.wav` | `sessions.commitment` | התחייבות: שינוי וביטול באישור הנהלה בלבד, היעדרות אינה מוחזרת, לאישור 1, למדיניות 2, לשמיעת המועדים 3, לביטול 4 |
| `017.wav` | `sessions.pendingCancelled` | ביטול הרכישה הממתינה בוצע |
| `018.wav` | `sessions.alreadyPaid` | הרכישה כבר שולמה |
| `019.wav` | `sessions.cannotVerify` | לא הצלחנו לוודא שלא שולמה, אל תשלמו שוב, פנו לשירות |
| `020.wav` | `sessions.previousSession` | לקודמת 6 |

## מידע ומחירונים: תיקייה `90/9`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `info.menu` | על הקפסולה 1, איך מזמינים 2, איך משתמשים בקו 3, שעות פעילות 4, תקנון ומדיניות 5 |
| `002.wav` | `info.about` | הקפסולה, קליניקות מעוצבות להשכרה לפי שעה במודיעין עילית, מרחב מקצועי, נעים ומעורר השראה לטיפולים, ייעוץ, אימון, סדנאות ופגישות עסקיות |
| `003.wav` | `info.howToBook` | נרשמים וממתינים לאישור, אחר כך מתקשרים מהמספר הרשום, מקישים סיסמה, ובוחרים תאריך, שעה וקליניקה, אפשר להזמין גם באתר |
| `004.wav` | `info.howToUse` | בכל תפריט כוכבית לחזרה ואפס לתפריט הראשי, פעולות בחשבון דורשות סיסמה בספרות |
| `005.wav` | `info.legalMenu` | לתקנון 1, למדיניות הפרטיות 2, למדיניות הביטולים 3, להצהרת הנגישות 4, לתמצית הביטולים 5 |
| `006.wav` | `info.sectionMenu` | לסעיף הבא 1, לקודם 2, לשמיעה חוזרת 3, לסעיף לפי מספר 4 |
| `007.wav` | `info.sectionNumber` | הקישו את מספר הסעיף וסולמית |
| `008.wav` | `info.noSection` | אין סעיף כזה |
| `009.wav` | `info.documentUnavailable` | המסמך אינו זמין כרגע, לשירות 9 |
| `010.wav` | `info.pricingMenu` | להזמנה בודדת 1, לכרטיסיות 2, למשמרות 3, להטבת התנסות 4 |
| `011.wav` | `info.cardKind` | לקפסולות 1, לסדנאות 2 |
| `012.wav` | `info.workshopCards` | כרטיסיית סדנאות מנוצלת רק בחדר הסדנאות |
| `013.wav` | `info.priceUnavailable` | המחירון אינו זמין כרגע |
| `014.wav` | `info.previousSection` | לקודם 2 |
| `015.wav` | `info.sectionByNumber` | לסעיף לפי מספר 4 |

## שירות לקוחות: תיקייה `90/10`

| קובץ | מזהה | נוסח |
|---|---|---|
| `001.wav` | `service.menu` | לשיחה עם נציג 1, להשארת הודעה 2, לביטול עסקה 3, לדרכי התקשרות 4 |
| `003.wav` | `service.contact` | טלפון ווואטסאפ 0534841223, דואר אלקטרוני info כרוכית caps נקודה co נקודה il |
| `004.wav` | `service.inquiryLimit` | הגעתם למגבלת הפניות, נסו מאוחר יותר |
| `005.wav` | `service.sendRecording` | לשליחה 1, להקלטה מחדש 2, לביטול 3 |
| `006.wav` | `service.retryRecording` | להקלטה מחדש 2, לביטול 3 |
| `007.wav` | `service.messagePrompt` | הקליטו את ההודעה אחרי הצפצוף |
| `009.wav` | `service.finishHash` | וסיימו בסולמית |
| `010.wav` | `service.messageSent` | ההודעה נשלחה, נחזור אליכם בהקדם |
| `011.wav` | `service.cancelKind` | להזמנת חדר 1, לכרטיסיית שעות 2, למסלול משמרות 3, לאחר 4 |
| `012.wav` | `service.callbackNumber` | הקישו מספר לחזרה וסולמית |
| `013.wav` | `service.confirmCallback` | לאישור 1, למספר אחר 2 |
| `014.wav` | `service.cancelReceived` | בקשת הביטול נמסרה |
| `015.wav` | `service.noAnswer` | לא הצלחנו לענות כרגע |
| `016.wav` | `service.callbackIs` | המספר לחזרה הוא |
| `017.wav` | `service.namePrompt` | אמרו את שמכם המלא אחרי הצפצוף |
| `018.wav` | `service.confirmName` | לאישור 1, להקלטה מחדש 2 |
| `019.wav` | `service.confirmMessage` | לאישור ושליחה 1, להאזנה 2, להקלטה מחדש 3 |
