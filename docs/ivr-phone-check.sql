-- ק6: בדיקת קריאה בלבד של מספרי טלפון. להרצה ב-SQL Editor של Neon (בענף Production, ואפשר גם ב-Staging).
-- השאילתות אינן משנות נתונים. ה-ROLLBACK בסוף סוגר את הטרנזקציה.
-- הפלט כולל ספירות ומזהי משתמש בלבד, בלי שמות ובלי מספרי טלפון.
BEGIN TRANSACTION READ ONLY;

-- 1. ספירות
WITH n AS (
  SELECT id, phone, "idNumber",
         regexp_replace(regexp_replace(phone, '\D', '', 'g'), '^972', '0') AS norm
  FROM "User"
)
SELECT 'users_total' AS check_name, count(*) AS result FROM n
UNION ALL SELECT 'without_phone', count(*) FROM n WHERE phone IS NULL
UNION ALL SELECT 'without_id_number', count(*) FROM n WHERE "idNumber" IS NULL
UNION ALL SELECT 'phone_not_canonical', count(*) FROM n WHERE phone IS NOT NULL AND phone <> norm
UNION ALL SELECT 'phone_invalid', count(*) FROM n WHERE phone IS NOT NULL AND norm !~ '^0\d{8,9}$'
UNION ALL SELECT 'ivr_would_not_identify', count(*) FROM n WHERE phone IS NOT NULL AND right(phone, 9) <> right(norm, 9)
UNION ALL SELECT 'duplicate_groups', count(*) FROM (
  SELECT right(norm, 9) FROM n WHERE phone IS NOT NULL GROUP BY right(norm, 9) HAVING count(*) > 1
) d;

-- 2. פירוט לטיפול: מזהי משתמש וסוג הבעיה
WITH n AS (
  SELECT id, phone, status, "signupPending", role,
         regexp_replace(regexp_replace(phone, '\D', '', 'g'), '^972', '0') AS norm
  FROM "User" WHERE phone IS NOT NULL
), dup AS (
  SELECT right(norm, 9) AS tail FROM n GROUP BY right(norm, 9) HAVING count(*) > 1
)
SELECT n.id, n.role, n.status, n."signupPending",
       concat_ws(', ',
         CASE WHEN n.phone <> n.norm THEN 'not_canonical' END,
         CASE WHEN n.norm !~ '^0\d{8,9}$' THEN 'invalid' END,
         CASE WHEN dup.tail IS NOT NULL THEN 'duplicate_group_' || dense_rank() OVER (ORDER BY dup.tail) END
       ) AS issue
FROM n LEFT JOIN dup ON dup.tail = right(n.norm, 9)
WHERE n.phone <> n.norm OR n.norm !~ '^0\d{8,9}$' OR dup.tail IS NOT NULL
ORDER BY issue;

ROLLBACK;
