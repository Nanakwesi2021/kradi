import { requireMerchant } from "@/server/page";
import { SyncProvider } from "@/client/offline/SyncProvider";
import { OfflineBanner } from "@/features/shell/MerchantChrome";
import { ServiceWorkerRegistration } from "@/client/offline/ServiceWorker";

/** Every /m page requires an active staff membership, resolved server-side. */
export default async function MerchantLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireMerchant();
  return (
    <SyncProvider owner={{ userId: ctx.userId, shopId: ctx.shop.id }}>
      <ServiceWorkerRegistration />
      <div className="app">
        <OfflineBanner />
        {children}
      </div>
    </SyncProvider>
  );
}
