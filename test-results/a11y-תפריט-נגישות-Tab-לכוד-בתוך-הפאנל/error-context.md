# Instructions

- Following Playwright test failed.
- Explain why, be concise, respect Playwright best practices.
- Provide a snippet of code with the fix, if possible.

# Test info

- Name: a11y.spec.ts >> תפריט נגישות >> Tab לכוד בתוך הפאנל
- Location: e2e\a11y.spec.ts:72:3

# Error details

```
Test timeout of 60000ms exceeded.
```

# Page snapshot

```yaml
- generic [active] [ref=e1]:
  - link "דילוג לתוכן הראשי" [ref=e2] [cursor=pointer]:
    - /url: "#main-content"
  - generic [ref=e7]:
    - text: האתר בהרצה. תודה על הסבלנות! ניתן ליצור קשר במספר
    - link "0534841223" [ref=e8] [cursor=pointer]:
      - /url: tel:0534841223
  - generic [ref=e9]:
    - complementary [ref=e10]:
      - generic [ref=e11]:
        - link [ref=e12] [cursor=pointer]:
          - /url: /
          - img "הקפסולה — קליניקות להשכרה לפי שעה" [ref=e13]
        - button "כווץ תפריט" [ref=e14] [cursor=pointer]
      - navigation "ניווט ראשי" [ref=e18]:
        - link "דף הבית" [ref=e19] [cursor=pointer]:
          - /url: /
        - link "גלריה" [ref=e23] [cursor=pointer]:
          - /url: /gallery
        - link "מחירון" [ref=e27] [cursor=pointer]:
          - /url: /pricing
        - link "הזמנת קליניקה" [ref=e31] [cursor=pointer]:
          - /url: /booking
        - link "צור קשר" [ref=e35] [cursor=pointer]:
          - /url: "#contact"
      - generic [ref=e40]:
        - link "התחברות" [ref=e41] [cursor=pointer]:
          - /url: /login
        - link "הרשמה" [ref=e42] [cursor=pointer]:
          - /url: /register
    - generic [ref=e43]:
      - main [ref=e44]:
        - generic [ref=e45]:
          - generic [ref=e51]:
            - paragraph [ref=e52]: ברוכים הבאים
            - paragraph [ref=e53]: הקפסולה
            - paragraph [ref=e54]: הבית שלך לפגישות עסקיות — חדרי קליניקה מוקפדים, זמינים בכמה לחיצות.
          - generic [ref=e56]:
            - heading "התחברות" [level=1] [ref=e57]
            - paragraph [ref=e58]: ברוכים השבים! התחברו כדי לקבוע ולנהל הזמנות.
            - generic [ref=e59]:
              - generic [ref=e60]:
                - generic [ref=e61]: אימייל
                - textbox "אימייל" [ref=e62]
              - generic [ref=e63]:
                - generic [ref=e64]: סיסמה
                - generic [ref=e65]:
                  - textbox "סיסמה" [ref=e66]
                  - button "הצגת סיסמה" [ref=e67]
                - paragraph [ref=e70]:
                  - link "שכחתי סיסמה" [ref=e71] [cursor=pointer]:
                    - /url: /forgot-password
              - button "התחברות" [ref=e72] [cursor=pointer]
              - paragraph [ref=e73]:
                - text: אין לך חשבון?
                - link "הרשמה" [ref=e74] [cursor=pointer]:
                  - /url: /register
      - generic [ref=e77]:
        - generic [ref=e78]:
          - paragraph [ref=e79]: צור קשר
          - heading "נשמח לשמוע מכם" [level=2] [ref=e80]
          - paragraph [ref=e81]: "השאירו הודעה ונחזור אליכם בהקדם, או פנו אלינו ישירות:"
          - list [ref=e82]:
            - listitem [ref=e83]:
              - generic [ref=e87]:
                - generic [ref=e88]: מייל
                - link "info@caps.co.il" [ref=e89] [cursor=pointer]:
                  - /url: mailto:info@caps.co.il
            - listitem [ref=e90]:
              - generic [ref=e94]:
                - generic [ref=e95]: טלפון
                - link "083130541" [ref=e96] [cursor=pointer]:
                  - /url: tel:083130541
            - listitem [ref=e97]:
              - generic [ref=e101]:
                - generic [ref=e102]: כתובת
                - link "מודיעין עילית" [ref=e103] [cursor=pointer]:
                  - /url: https://www.google.com/maps/search/?api=1&query=%D7%9E%D7%95%D7%93%D7%99%D7%A2%D7%99%D7%9F%20%D7%A2%D7%99%D7%9C%D7%99%D7%AA
        - generic [ref=e104]:
          - generic [ref=e105]:
            - textbox "שם מלא" [ref=e106]
            - textbox "טלפון" [ref=e107]:
              - /placeholder: טלפון *
          - textbox "אימייל" [ref=e108]:
            - /placeholder: אימייל *
          - textbox "הודעה" [ref=e109]
          - generic [ref=e110] [cursor=pointer]:
            - checkbox "אני מאשר/ת קבלת דיוור ועדכונים, ניתן להסיר את עצמי מרשימת הדיוור בכל עת. אישור זה אינו חובה." [ref=e111]
            - generic [ref=e112]: אני מאשר/ת קבלת דיוור ועדכונים, ניתן להסיר את עצמי מרשימת הדיוור בכל עת. אישור זה אינו חובה.
          - paragraph [ref=e113]:
            - text: הפרטים נאספים לצורך מענה לפנייה, ויהיו נגישים להנהלת הקפסולה ולספק הדואר האלקטרוני שדרכו נשלחת הפנייה. אין חובה חוקית למסור אותם, אך בלי טלפון או אימייל לא נוכל לחזור אליכם. ניתן לבקש לעיין במידע, לתקנו או למחקו בהתאם לדין. פרטים נוספים ב
            - link "מדיניות הפרטיות (נפתח בכרטיסייה חדשה)" [ref=e114] [cursor=pointer]:
              - /url: /privacy
              - text: מדיניות הפרטיות
              - generic [ref=e115]: (נפתח בכרטיסייה חדשה)
            - text: .
          - button "שליחת הודעה" [ref=e116]
      - contentinfo [ref=e117]:
        - generic [ref=e118]:
          - generic [ref=e119]: הקפסולה
          - generic [ref=e120]: הבית שלך לפגישות עסקיות · מערכת ניהול קליניקות
        - navigation "מידע משפטי" [ref=e121]:
          - list [ref=e122]:
            - listitem [ref=e123]:
              - link "תקנון ותנאי שימוש" [ref=e124] [cursor=pointer]:
                - /url: /terms
            - listitem [ref=e125]:
              - link "מדיניות פרטיות" [ref=e126] [cursor=pointer]:
                - /url: /privacy
            - listitem [ref=e127]:
              - link "מדיניות ביטולים והחזרים" [ref=e128] [cursor=pointer]:
                - /url: /cancellation-policy
            - listitem [ref=e129]:
              - link "הצהרת נגישות" [ref=e130] [cursor=pointer]:
                - /url: /accessibility
            - listitem [ref=e131]:
              - link "ביטול עסקה" [ref=e132] [cursor=pointer]:
                - /url: /cancel-transaction
  - button "תפריט נגישות" [ref=e133]
  - generic [ref=e140] [cursor=pointer]:
    - button "Open Next.js Dev Tools" [ref=e141]
    - generic [ref=e145]:
      - button "Open issues overlay" [ref=e146]:
        - generic [ref=e147]:
          - generic [aria-hidden] [ref=e148]: "2"
          - generic [ref=e149]: "3"
        - generic [ref=e150]:
          - text: Issue
          - generic [aria-hidden] [ref=e151]: s
      - button "Collapse issues badge" [ref=e152]
  - alert [ref=e155]
```