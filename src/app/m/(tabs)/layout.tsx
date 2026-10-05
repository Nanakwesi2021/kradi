import { BottomNav } from "@/features/shell/MerchantChrome";

export default function TabsLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      <main id="main" className="app-main">
        {children}
      </main>
      <BottomNav />
    </>
  );
}
