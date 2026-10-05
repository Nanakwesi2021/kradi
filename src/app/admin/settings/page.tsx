import { getDb } from "@/server/db/client";
import { adminPage } from "@/server/admin/page";
import { listSettings } from "@/server/admin/settings";
import { listFlags } from "@/server/admin/flags";
import { pageTitle } from "@/server/page";
import type { TKey } from "@/i18n/translate";
import { AdminForbidden } from "@/features/admin/Forbidden";
import { AdminAction } from "@/features/admin/AdminAction";
import { AdminTable, Dl, Notice, Pill, Section } from "@/features/admin/ui";
import { Ref } from "@/features/admin/format";

export const generateMetadata = pageTitle("titles.admin");
export const dynamic = "force-dynamic";

/** Platform settings and feature flags (§49–51). Secrets are environment-only and shown as configured or not. */
export default async function Settings() {
  const { allowed, t, actor, can } = await adminPage("configuration.view");
  if (!allowed || !actor) return <AdminForbidden t={t} />;
  const db = await getDb();
  const [s, flags] = await Promise.all([listSettings(db, actor), listFlags(db, actor)]);
  const conf = (v: boolean | string | null | string[]) => (v && (!Array.isArray(v) || v.length) ? <Pill tone="pay">{t("admin.configured")}{typeof v === "string" ? ` · ${v}` : Array.isArray(v) ? ` · ${v.join(", ")}` : ""}</Pill> : <Pill tone="neutral">{t("admin.hs_NOT_CONFIGURED")}</Pill>);
  return (
    <>
      <h1 className="h1">{t("admin.navSettings")}</h1>
      <Section title={t("admin.providers")} id="prov">
        <Notice tone="neutral">{t("admin.secretsNote")}</Notice>
        <Dl
          items={[
            [t("admin.paymentProvider"), conf(s.providers.payments)],
            [t("admin.messagingChannels"), conf(s.providers.messaging)],
            [t("admin.smsWebhookSecret"), conf(s.providers.smsWebhookSecret)],
            [t("admin.cronSecret"), conf(s.providers.cronSecret)],
            [t("admin.database"), <Ref key="d">{s.providers.database}</Ref>],
            [t("admin.languages"), <Ref key="l">{`${s.languages.supported.join(", ")} (${s.languages.default})`}</Ref>],
          ]}
        />
      </Section>
      <Section title={t("admin.settings")} id="set">
        <AdminTable
          caption={t("admin.settings")}
          rows={s.settings}
          rowKey={(x) => x.key}
          empty={t("admin.emptyList")}
          columns={[
            { key: "k", label: t("admin.setting"), cell: (x) => t(`admin.set_${x.key}` as TKey) },
            { key: "v", label: t("admin.value"), cell: (x) => <Ref>{String(x.value)}</Ref> },
            { key: "d", label: t("admin.default"), cell: (x) => <Ref>{String(x.default)}</Ref> },
            {
              key: "x",
              label: t("admin.actions"),
              cell: (x) =>
                can!("configuration.update") ? (
                  <AdminAction label={t("admin.change")} title={t(`admin.set_${x.key}` as TKey)} consequence={t("admin.settingEffect")} path={`/api/admin/settings/${x.key}`} method="PUT" fields={[{ name: "value", label: t("admin.value"), type: "text", initial: String(x.value), required: true }]} confirm done={t("admin.done")} />
                ) : (
                  "—"
                ),
            },
          ]}
        />
        <p className="cap">{t("admin.settingNumbersNote")}</p>
      </Section>
      <Section title={t("admin.featureFlags")} id="flags">
        <AdminTable
          caption={t("admin.featureFlags")}
          rows={flags}
          rowKey={(f) => f.key}
          empty={t("admin.emptyList")}
          columns={[
            { key: "k", label: t("admin.flag"), cell: (f) => <><strong>{t(`admin.flag_${f.key}` as TKey)}</strong><div className="cap">{t(`admin.flagdesc_${f.key}` as TKey)}</div></> },
            { key: "d", label: t("admin.default"), cell: (f) => (f.default ? t("admin.on") : t("admin.off")) },
            { key: "sc", label: t("admin.scope"), cell: (f) => f.scope.map((x) => t(`admin.scope_${x}` as TKey)).join(", ") },
            { key: "s", label: t("admin.status"), cell: (f) => <Pill tone={f.status ? "pay" : "warn"}>{f.status ? t("admin.on") : t("admin.off")}</Pill> },
            { key: "o", label: t("admin.shopOverrides"), end: true, cell: (f) => f.shopOverrides.length },
            {
              key: "x",
              label: t("admin.actions"),
              cell: (f) =>
                can!("flags.update") ? (
                  <AdminAction
                    label={t("admin.change")}
                    title={t(`admin.flag_${f.key}` as TKey)}
                    consequence={t("admin.flagEffect")}
                    path="/api/admin/flags"
                    method="PUT"
                    body={{ flag: f.key }}
                    fields={[
                      { name: "enabled", label: t("admin.on"), type: "checkbox", initial: String(f.status) },
                      { name: "shopId", label: t("admin.shopIdOptional"), type: "text" },
                    ]}
                    confirm
                    done={t("admin.done")}
                  />
                ) : (
                  "—"
                ),
            },
          ]}
        />
      </Section>
    </>
  );
}
