/** Task screens (sale, customer, payment…): no bottom nav, one primary action. */
export default function FlowLayout({ children }: { children: React.ReactNode }) {
  return (
    <main id="main" className="app-main">
      {children}
    </main>
  );
}
