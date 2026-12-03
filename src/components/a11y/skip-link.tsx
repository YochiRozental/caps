/** קישור דילוג לתוכן המרכזי. מוסתר עד שמקבל Focus במקלדת (העיצוב ב-src/app/a11y.css). */
export function SkipLink() {
  return (
    <a href="#main-content" className="a11y-skip-link">
      דילוג לתוכן הראשי
    </a>
  );
}
