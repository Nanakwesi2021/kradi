"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api } from "@/client/api";
import { Button } from "@/components/ui/Button";
import { Switch, TextField } from "@/components/ui/Fields";
import { useToast } from "@/components/ui/Toast";
import { useI18n } from "@/i18n/client";
import type { TKey } from "@/i18n/translate";

const CATEGORIES = ["grocery", "bakery", "butcher", "pharmacy", "hardware", "clothing", "electronics", "restaurant", "cafe", "services", "other"] as const;
const SERVICES = ["credit_book", "online_payment", "delivery", "phone_orders", "whatsapp_orders"] as const;
const SCOPES = ["shop:read", "customer:read", "transaction:read", "report:read", "webhook:receive"] as const;

export interface NetworkData {
  membership: { status: string };
  profile: { slug: string; displayName: string; category: string; city: string; area: string | null; services: string[]; languages: string[]; openingHours: string | null; isPublic: boolean; indexable: boolean } | null;
  connections: { id: string; name: string | null; status: string; requestedAt: string }[];
  partners: { id: string; partner: string; organization: string | null; scopes: string[]; status: string }[];
}

/** Merchant network centre (Phase 19 §47): join/leave, public profile, connect QR, connections, partners, export. */
export function MerchantNetwork({ data, shopName, canManage }: { data: NetworkData; shopName: string; canManage: boolean }) {
  const { t } = useI18n();
  const toast = useToast();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const p = data.profile;
  const [f, setF] = useState({ slug: p?.slug ?? "", displayName: p?.displayName ?? shopName, category: p?.category ?? "grocery", city: p?.city ?? "", area: p?.area ?? "", services: p?.services ?? ["credit_book"], languages: p?.languages ?? ["fr", "ar"], openingHours: p?.openingHours ?? "", isPublic: p?.isPublic ?? false, indexable: p?.indexable ?? false });
  const [install, setInstall] = useState({ clientId: "", scopes: ["shop:read"] as string[] });
  const member = data.membership.status === "active";
  const fail = (r: { network?: boolean; code?: string; message?: string }) => toast(r.network ? t("errors.NETWORK") : (r.message ?? t(`errors.${r.code}` as TKey)), "error");
  const run = async (path: string, init: { method?: "POST" | "PUT"; body?: unknown }, done: TKey) => {
    setBusy(true);
    const r = await api(path, { method: init.method ?? "POST", body: init.body ?? {} });
    setBusy(false);
    if (r.ok) {
      toast(t(done));
      router.refresh();
    } else fail(r);
  };
  const toggle = <T extends string>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  return (
    <div className="stack-sm" style={{ gap: 14 }}>
      <section className="card pad stack-sm" aria-labelledby="net-member">
        <h2 id="net-member" className="t1" style={{ margin: 0 }}>{t("net.membership")}</h2>
        <p className="t2" style={{ margin: 0 }}>{t(member ? "net.memberYes" : data.membership.status === "suspended" ? "net.memberSuspended" : "net.memberNo")}</p>
        <p className="cap" style={{ margin: 0 }}>{t("net.memberHelp")}</p>
        {canManage && data.membership.status !== "suspended" ? (
          <Button variant={member ? "ghost" : "ink"} loading={busy} onClick={() => void run("/api/m/network/membership", { method: "PUT", body: { status: member ? "revoked" : "active" } }, member ? "net.left" : "net.joined")}>
            {t(member ? "net.leave" : "net.join")}
          </Button>
        ) : null}
      </section>

      {member ? (
        <section className="card pad stack-sm" aria-labelledby="net-qr">
          <h2 id="net-qr" className="t1" style={{ margin: 0 }}>{t("net.connectTitle")}</h2>
          <p className="t2" style={{ margin: 0 }}>{t("net.connectHelp")}</p>
          <div className="row2">
            <Link className="btn b-ink" href="/m/more/network/qr?mode=single">{t("net.qrSingle")}</Link>
            <Link className="btn b-ghost" href="/m/more/network/qr?mode=poster">{t("net.qrPoster")}</Link>
          </div>
        </section>
      ) : null}

      {canManage ? (
        <section className="card pad stack-sm" aria-labelledby="net-profile">
          <h2 id="net-profile" className="t1" style={{ margin: 0 }}>{t("net.profile")}</h2>
          <p className="cap" style={{ margin: 0 }}>{t("net.profileHelp")}</p>
          <TextField label={t("net.displayName")} value={f.displayName} maxLength={60} onChange={(e) => setF({ ...f, displayName: e.target.value })} />
          <TextField label={t("net.slug")} help={t("net.slugHelp")} dir="ltr" value={f.slug} maxLength={48} onChange={(e) => setF({ ...f, slug: e.target.value.toLowerCase() })} />
          <label className="lbl" htmlFor="net-cat">{t("net.category")}</label>
          <select id="net-cat" value={f.category} onChange={(e) => setF({ ...f, category: e.target.value })}>
            {CATEGORIES.map((c) => <option key={c} value={c}>{t(`net.cat_${c}` as TKey)}</option>)}
          </select>
          <TextField label={t("net.city")} value={f.city} maxLength={60} onChange={(e) => setF({ ...f, city: e.target.value })} />
          <TextField label={t("net.area")} help={t("net.areaHelp")} value={f.area} maxLength={60} onChange={(e) => setF({ ...f, area: e.target.value })} />
          <TextField label={t("net.hours")} value={f.openingHours} maxLength={120} onChange={(e) => setF({ ...f, openingHours: e.target.value })} />
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="lbl">{t("net.services")}</legend>
            {SERVICES.map((s) => <Switch key={s} checked={f.services.includes(s)} label={t(`net.svc_${s}` as TKey)} onChange={() => setF({ ...f, services: toggle(f.services, s) })} />)}
          </fieldset>
          <Switch checked={f.isPublic} disabled={!member} label={t("net.isPublic")} help={t(member ? "net.isPublicHelp" : "net.isPublicNeedsMember")} onChange={(v) => setF({ ...f, isPublic: v, indexable: v ? f.indexable : false })} />
          <Switch checked={f.indexable} disabled={!f.isPublic} label={t("net.indexable")} help={t("net.indexableHelp")} onChange={(v) => setF({ ...f, indexable: v })} />
          <Button loading={busy} onClick={() => void run("/api/m/network/profile", { method: "PUT", body: { ...f, area: f.area || null, openingHours: f.openingHours || null } }, "net.saved")}>{t("net.save")}</Button>
        </section>
      ) : null}

      <section className="card pad stack-sm" aria-labelledby="net-conns">
        <h2 id="net-conns" className="t1" style={{ margin: 0 }}>{t("net.connections")}</h2>
        {data.connections.length ? (
          <ul className="list" style={{ listStyle: "none", padding: 0, margin: 0 }}>
            {data.connections.map((c) => (
              <li key={c.id} className="row">
                <span className="grow t2">{c.name ?? "—"}</span>
                <span className="cap">{t(`net.st_${c.status}` as TKey)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <p className="cap" style={{ margin: 0 }}>{t("net.noConnections")}</p>
        )}
      </section>

      {canManage ? (
        <section className="card pad stack-sm" aria-labelledby="net-partners">
          <h2 id="net-partners" className="t1" style={{ margin: 0 }}>{t("net.partners")}</h2>
          <p className="cap" style={{ margin: 0 }}>{t("net.partnersHelp")}</p>
          {data.partners.map((x) => (
            <div key={x.id} className="row" style={{ gap: 8, flexWrap: "wrap" }}>
              <span className="grow t2">{x.partner}{x.organization ? ` · ${x.organization}` : ""}<span className="cap mono" dir="ltr" style={{ display: "block" }}>{x.scopes.join(" ")}</span></span>
              {x.status === "active" ? <Button variant="danger" size="sm" loading={busy} onClick={() => { if (window.confirm(t("net.revokePartnerConfirm"))) void run(`/api/m/network/partners/${x.id}/revoke`, {}, "net.partnerRevoked"); }}>{t("net.revoke")}</Button> : <span className="cap">{t("net.st_revoked")}</span>}
            </div>
          ))}
          <TextField label={t("net.clientId")} dir="ltr" value={install.clientId} maxLength={60} onChange={(e) => setInstall({ ...install, clientId: e.target.value.trim() })} />
          <fieldset className="stack-sm" style={{ border: 0, padding: 0, margin: 0 }}>
            <legend className="lbl">{t("net.scopes")}</legend>
            {SCOPES.map((s) => <Switch key={s} checked={install.scopes.includes(s)} label={t(`net.scope_${s.replace(":", "_")}` as TKey)} onChange={() => setInstall({ ...install, scopes: toggle(install.scopes, s) })} />)}
          </fieldset>
          <Button variant="ghost" loading={busy} disabled={!install.clientId || !install.scopes.length} onClick={() => void run("/api/m/network/partners", { body: { clientId: install.clientId, scopes: install.scopes, confirm: true } }, "net.partnerInstalled")}>{t("net.install")}</Button>
        </section>
      ) : null}

      {canManage ? (
        <section className="card pad stack-sm" aria-labelledby="net-export">
          <h2 id="net-export" className="t1" style={{ margin: 0 }}>{t("net.export")}</h2>
          <p className="cap" style={{ margin: 0 }}>{t("net.exportHelp")}</p>
          <a className="btn b-ghost" href="/api/m/export" download>{t("net.exportButton")}</a>
        </section>
      ) : null}
    </div>
  );
}
