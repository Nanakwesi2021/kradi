"use client";

import { useI18n } from "@/i18n/client";
import { Button } from "@/components/ui/Button";
import { ErrorState } from "@/components/ui/States";
import { Icon } from "@/components/ui/Icon";

/** Route-level error boundary: plain words, a retry, and a support reference (never a stack trace). */
export default function RouteError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const { t } = useI18n();
  return (
    <main id="main" className="app">
      <ErrorState
        title={t("states.errorTitle")}
        body={t("states.errorBody")}
        code={error.digest ? `Réf. ${error.digest}` : undefined}
        action={
          <Button onClick={reset}>
            <Icon name="refresh" size={20} />
            {t("common.retry")}
          </Button>
        }
      />
    </main>
  );
}
