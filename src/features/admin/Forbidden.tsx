import type { TKey } from "@/i18n/translate";

export function AdminForbidden({ t }: { t: (k: TKey) => string }) {
  return (
    <div className="card pad" role="alert">
      <h1 className="h2">{t("admin.notAllowedTitle")}</h1>
      <p className="t2" style={{ margin: 0 }}>
        {t("admin.notAllowedBody")}
      </p>
    </div>
  );
}
