/** מחליף את עמוד ה-404 המובנה של Next, שקובע גופן מערכת משלו. אותו נוסח, בגופן האתר. */
export default function NotFound() {
  return (
    <div dir="ltr" className="flex flex-wrap items-center justify-center gap-5 py-24">
      <h1 className="text-2xl font-bold border-e border-cream-300 pe-5">404</h1>
      <p className="text-sm">This page could not be found.</p>
    </div>
  );
}
