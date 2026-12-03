import type { KeyboardEvent } from "react";

/** מאפייני ARIA ללשונית (role=tab) עם roving tabindex. הכפתורים עצמם והעיצוב נשארים בבעלות הרכיב. */
export function tabProps(prefix: string, id: string, selected: boolean) {
  return {
    id: `${prefix}-tab-${id}`,
    role: "tab" as const,
    "aria-selected": selected,
    "aria-controls": `${prefix}-panel`,
    tabIndex: selected ? 0 : -1,
  };
}

/** מאפייני ARIA ללוח התוכן של הלשונית הפעילה */
export function tabPanelProps(prefix: string, activeId: string) {
  return { role: "tabpanel" as const, id: `${prefix}-panel`, "aria-labelledby": `${prefix}-tab-${activeId}` };
}

/** ניווט במקלדת בלשוניות (RTL: חץ שמאלי = הבא). חצים, Home ו-End. */
export function onTablistKeyDown(
  e: KeyboardEvent<HTMLElement>,
  prefix: string,
  ids: string[],
  current: string,
  select: (id: string) => void,
) {
  const i = ids.indexOf(current);
  let next = -1;
  if (e.key === "ArrowLeft") next = (i + 1) % ids.length;
  else if (e.key === "ArrowRight") next = (i - 1 + ids.length) % ids.length;
  else if (e.key === "Home") next = 0;
  else if (e.key === "End") next = ids.length - 1;
  if (next < 0) return;
  e.preventDefault();
  select(ids[next]);
  document.getElementById(`${prefix}-tab-${ids[next]}`)?.focus();
}
