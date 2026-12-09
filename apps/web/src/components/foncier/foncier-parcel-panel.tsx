"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { ExternalLink, MapPin, X } from "lucide-react";
import type { FoncierObservation, FoncierParcelDetail, FoncierProspect, FoncierQualificationStatus, FoncierVerificationStatus } from "@/lib/foncier-contract";
import { mergeCrmDraft } from "@/lib/crm-draft";
import { FoncierComparables } from "./foncier-comparables";
import { FoncierPriceEstimate } from "./foncier-price-estimate";
import { HousingVacancy, vacancyMatchNames } from "./foncier-vacancy-workspace";
import { area, buildingNames, euro, matchNames, qualificationNames, ratio, safePublicUrl, sourceDate, sourceNames, sourceState, verificationNames } from "./foncier-presentation";
import styles from "./foncier-workspace.module.css";

type Props = { parcelId: string | null; active: boolean; onClose: () => void; onPrivateAccess: (allowed: boolean) => void; onChanged?: () => void };
type Draft = { status: FoncierQualificationStatus; notes: string; propertyVerification: FoncierVerificationStatus; indivisionVerification: FoncierVerificationStatus; evidenceTitle: string; evidenceUrl: string; evidenceDate: string };
const draftFor = (prospect: FoncierProspect): Draft => ({ status: prospect.status, notes: prospect.notes, propertyVerification: prospect.propertyVerification, indivisionVerification: prospect.indivisionVerification, evidenceTitle: "", evidenceUrl: "", evidenceDate: "" });
const meaningfulProperties: Record<string, string> = {
  label: "Libellé", name: "Nom", libelle: "Libellé", typezone: "Type de zone", zone_type: "Type de zone", libelle_zone: "Zone", libelong: "Libellé détaillé", description: "Description", lib_id: "Référence", lib_risque: "Risque", risk_name: "Risque", type_risque: "Type de risque", regulation_chapter: "Chapitre réglementaire", procedure_label: "Procédure",
  nature: "Nature", date: "Date de mutation", date_mutation: "Date de mutation", valeur_fonciere: "Valeur de la mutation entière", valueEur: "Valeur de la mutation entière", value_eur: "Valeur de la mutation entière", parcel_count: "Parcelles concernées",
  status: "État dans la source", statut: "État dans la source", state_label: "État déclaré dans la source", date_decision: "Date de décision", authorization_date: "Date d’autorisation", works_started_date: "Déclaration d’ouverture de chantier", works_completed_declaration_date: "Déclaration d’achèvement", current_validity: "Validité actuelle", etat: "État de l’autorisation", authorization_id: "Référence d’autorisation", category: "Catégorie", address: "Adresse", reported_land_area_m2: "Surface de terrain déclarée",
  numero: "Référence", reference: "Référence", document: "Document", document_reference: "Référence du document", document_date: "Date du document", title: "Intitulé", rnb_id: "Identifiant RNB"
};
const dateProperties = new Set(["date", "date_mutation", "date_decision", "authorization_date", "works_started_date", "works_completed_declaration_date", "document_date"]);
const pprnHazardProperties: Record<string, string> = { a_inond: "Inondation", a_mouv_ter: "Mouvements de terrain", a_liquefac: "Liquéfaction", a_sub_mar: "Submersion marine" };
function scalar(value: unknown) { return typeof value === "string" || typeof value === "number" ? String(value) : null; }
function observationValue(key: string, value: unknown, source: FoncierObservation["source"]) {
  if (value == null || value === "") return "Non renseignée";
  if (["valeur_fonciere", "valueEur", "value_eur"].includes(key)) return euro(Number(value));
  if (dateProperties.has(key)) return sourceDate(scalar(value));
  if (key === "reported_land_area_m2") return area(Number(value));
  if (key === "current_validity" && value === "not_verified") return "Non vérifiée";
  if (key === "category") return ({ amenagement: "Aménagement", demolition: "Démolition", locaux: "Locaux", logements: "Logements" } as Record<string, string>)[String(value)] || scalar(value);
  if (key === "status" && source === "rnb") return ({ constructed: "Construit (état RNB)", notUsable: "Inexploitable (état RNB)", demolished: "Démoli (état RNB)" } as Record<string, string>)[String(value)] || scalar(value);
  return scalar(value);
}

function Observations({ title, items, empty }: { title: string; items: FoncierObservation[]; empty: string }) {
  return <details className={`panel-section ${styles.observations}`}><summary>{title}{items.length ? ` · ${items.length}` : ""}</summary>{items.length ? <ul className={styles.observationList}>{items.map(item => {
    const properties = Object.entries(item.properties).filter(([key, value]) => meaningfulProperties[key] && (scalar(value) !== null || value == null));
    const attributes = item.source === "deal_pprn" && item.properties.source_attributes && typeof item.properties.source_attributes === "object" && !Array.isArray(item.properties.source_attributes) ? item.properties.source_attributes as Record<string, unknown> : null;
    const pprnHazards = attributes ? Object.entries(pprnHazardProperties).flatMap(([key, label]) => { const value = scalar(attributes[key]); return value !== null && value.trim() !== "" ? [{ key, label, value }] : []; }) : [];
    const limitation = scalar(item.properties.limitation);
    const documentUrl = [item.properties.document_url, item.properties.documentUrl, item.properties.urlfic].map(safePublicUrl).find(Boolean);
    const url = documentUrl || [item.properties.url, item.properties.source_url, item.resourceUrl].map(safePublicUrl).find(Boolean);
    return <li key={item.id}>
      <strong>{scalar(item.properties.label ?? item.properties.name ?? item.properties.libelle ?? item.properties.libelong ?? item.properties.title ?? item.properties.rnb_id) || sourceNames[item.source]}</strong>
      <span className={styles.scope}>{item.scope === "commune" ? "Information communale · non attribuée à toute la parcelle" : matchNames[item.method] || "Association à la parcelle"}</span>
      {item.intersectionAreaM2 != null ? <p>Recouvrement : {area(item.intersectionAreaM2)}{item.overlapRatio != null ? ` · ${ratio(item.overlapRatio)} de la parcelle` : ""}</p> : null}
      <dl className={styles.observationFacts}>{properties.map(([key, value]) => <div key={key}><dt>{meaningfulProperties[key]}</dt><dd>{observationValue(key, value, item.source)}</dd></div>)}</dl>
      {pprnHazards.length ? <><p className="small"><strong>Attributs du zonage PPRN</strong></p><dl className={styles.observationFacts} aria-label="Attributs du zonage PPRN">{pprnHazards.map(item => <div key={item.key}><dt>{item.label}</dt><dd>{item.value}</dd></div>)}</dl><p className="small muted">Valeurs reproduites de la source, sans interprétation.</p></> : null}
      {limitation ? <p className={styles.note}>{limitation}</p> : null}
      {item.source === "dvf" ? <p>Montant de la mutation entière, sans répartition entre les parcelles.</p> : null}
      {item.geometry && ["Point", "MultiPoint"].includes(item.geometry.type) ? <p>Géométrie ponctuelle · aucune surface d’emprise déduite.</p> : null}
      {url ? <a href={url} target="_blank" rel="noreferrer">{documentUrl ? "Consulter le document réglementaire" : "Consulter la source"} <ExternalLink size={12} aria-hidden="true" /></a> : null}
      <small>{sourceNames[item.source]} · méthode : {matchNames[item.method] || item.method}</small>
      <small>Millésime : {item.vintage || "non renseigné"} · import : {sourceDate(item.importedAt)}{item.calculatedAt ? ` · calcul : ${sourceDate(item.calculatedAt)}` : ""}</small>
      <details className={styles.raw}><summary>Données et référence source</summary><p>Version : {item.versionId || "non renseignée"} · référence : {item.id}</p><pre>{JSON.stringify(item.properties, null, 2)}</pre></details>
    </li>;
  })}</ul> : <p className="small muted">{empty}</p>}</details>;
}

export function FoncierParcelPanel({ parcelId, active, onClose, onPrivateAccess, onChanged }: Props) {
  const [details, setDetails] = useState<Record<string, FoncierParcelDetail>>({});
  const [prospects, setProspects] = useState<Record<string, FoncierProspect>>({});
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [loading, setLoading] = useState(false);
  const [access, setAccess] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [privateError, setPrivateError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);
  const busyRef = useRef<string | null>(null);
  const prospectsRef = useRef(prospects);
  useEffect(() => { prospectsRef.current = prospects; }, [prospects]);
  const detail = parcelId ? details[parcelId] : null;
  const prospect = parcelId ? prospects[parcelId] : null;
  const draft = parcelId && prospect ? drafts[parcelId] ?? draftFor(prospect) : null;
  const isDirty = (key: string) => Boolean(prospects[key] && drafts[key] && JSON.stringify(drafts[key]) !== JSON.stringify(draftFor(prospects[key])));
  const hasDrafts = Object.keys(drafts).some(isDirty);
  useEffect(() => {
    if (!hasDrafts) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", protect);
    return () => window.removeEventListener("beforeunload", protect);
  }, [hasDrafts]);
  useEffect(() => {
    if (!active || !parcelId) return;
    const controller = new AbortController();
    queueMicrotask(() => { if (!controller.signal.aborted) { setLoading(true); setError(null); setPrivateError(null); setAccess(null); setNotice(null); } });
    void fetch(`/api/foncier/parcels/${encodeURIComponent(parcelId)}`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      const result = await response.json();
      if (!response.ok) throw new Error(response.status === 404 ? "Cette parcelle n’est pas disponible dans le jeu publié." : result.error || "Chargement de la parcelle impossible.");
      if (!controller.signal.aborted) setDetails(current => ({ ...current, [parcelId]: result }));
    }).catch(caught => { if (!controller.signal.aborted) setError(caught.message); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    void fetch(`/api/foncier/prospection?parcelId=${encodeURIComponent(parcelId)}`, { signal: controller.signal, cache: "no-store" }).then(async response => {
      if (response.status === 401 || response.status === 403) { if (!controller.signal.aborted) { setAccess(false); onPrivateAccess(false); } return; }
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Chargement du suivi privé impossible.");
      if (!controller.signal.aborted) {
        setAccess(true); onPrivateAccess(true);
        const item = (result.items as FoncierProspect[]).find(item => item.parcelId === parcelId);
        if (item) {
          const before = prospectsRef.current[parcelId];
          if (before) setDrafts(current => current[parcelId] ? { ...current, [parcelId]: mergeCrmDraft(current[parcelId], draftFor(before), draftFor(item)) } : current);
          setProspects(current => ({ ...current, [parcelId]: item }));
        }
      }
    }).catch(caught => { if (!controller.signal.aborted) setPrivateError(caught.message); });
    return () => controller.abort();
  }, [active, parcelId, retry, onPrivateAccess]);

  function change<K extends keyof Draft>(key: K, value: Draft[K]) {
    if (!parcelId || !prospect) return;
    setDrafts(current => ({ ...current, [parcelId]: { ...(current[parcelId] ?? draftFor(prospect)), [key]: value } }));
  }
  async function add() {
    if (!parcelId || busyRef.current) return;
    busyRef.current = parcelId; setBusy(parcelId); setPrivateError(null); setNotice(null);
    try {
      const response = await fetch("/api/foncier/prospection", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ parcelId }) });
      const result = await response.json();
      if (response.status === 401 || response.status === 403) { setAccess(false); onPrivateAccess(false); throw new Error("Connexion au CRM requise pour ajouter une parcelle au suivi."); }
      if (!response.ok) throw new Error(result.error || "Ajout au suivi impossible.");
      setProspects(current => ({ ...current, [parcelId]: result.prospect })); setNotice(result.created ? "Parcelle ajoutée au suivi foncier." : "Cette parcelle est déjà dans le suivi foncier."); onChanged?.();
    } catch (caught) { setPrivateError(caught instanceof Error ? caught.message : "Ajout au suivi impossible."); }
    finally { busyRef.current = null; setBusy(null); }
  }
  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!parcelId || !prospect || !draft || busyRef.current) return;
    busyRef.current = parcelId; setBusy(parcelId); setPrivateError(null); setNotice(null);
    const patch: Record<string, unknown> = { expectedVersion: prospect.version };
    for (const key of ["status", "notes", "propertyVerification", "indivisionVerification"] as const) if (draft[key] !== prospect[key]) patch[key] = draft[key];
    if (draft.evidenceTitle.trim()) patch.evidence = [{ title: draft.evidenceTitle.trim(), url: draft.evidenceUrl.trim() || null, date: draft.evidenceDate || null }];
    try {
      const response = await fetch(`/api/foncier/prospection/${encodeURIComponent(prospect.id)}`, { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(patch) });
      const result = await response.json();
      if (response.status === 409) throw new Error("Cette qualification a été modifiée ailleurs. Vos modifications sont conservées. Actualiser le suivi avant de confirmer un nouvel enregistrement.");
      if (!response.ok) throw new Error(result.error || "Enregistrement de la qualification impossible.");
      setProspects(current => ({ ...current, [parcelId]: result.prospect })); setDrafts(current => { const next = { ...current }; delete next[parcelId]; return next; }); setNotice("Qualification foncière enregistrée."); onChanged?.();
    } catch (caught) { setPrivateError(caught instanceof Error ? caught.message : "Enregistrement impossible."); }
    finally { busyRef.current = null; setBusy(null); }
  }

  if (!active || !parcelId) return null;
  const properties = detail?.parcel.properties;
  return <aside className={`detail-panel ${styles.detail}`} aria-label="Détail de la parcelle" aria-busy={loading}>
    <div className="panel-section"><div className="detail-heading-actions"><span className="detail-eyebrow">Parcelle cadastrale</span><button type="button" className="icon-button" aria-label="Fermer le détail de la parcelle" onClick={onClose}><X size={17} /></button></div><h2 className="title">{properties?.reference || parcelId}</h2>{properties ? <p className="small muted"><MapPin size={14} /> {properties.communeName} · INSEE {properties.communeCode}</p> : null}{loading ? <p className="small muted" role="status">Chargement de la parcelle…</p> : null}{error ? <div className={styles.error} role="alert"><p>{error}</p><button className="button" type="button" onClick={() => setRetry(value => value + 1)}>Réessayer la parcelle</button></div> : null}</div>
    {properties && detail ? <>
      <div className="panel-section"><h3 className="title">Surface et bâti</h3><dl className={styles.facts}><div><dt>Surface géométrique</dt><dd>{area(properties.geometricAreaM2)}</dd></div><div><dt>Contenance cadastrale</dt><dd>{area(properties.declaredAreaM2)}</dd></div><div><dt>Bâtiments identifiés</dt><dd>{properties.buildingCount ?? "Couverture insuffisante"}</dd></div><div><dt>Union des emprises bâties</dt><dd>{area(properties.builtAreaM2)}</dd></div><div><dt>Emprise bâtie</dt><dd>{ratio(properties.builtRatio)}</dd></div></dl><p className={styles.buildingState}>{buildingNames[properties.buildingState]}</p><p className={styles.note}>Aucun bâtiment identifié ne signifie ni terrain disponible à la vente, ni constructibilité confirmée, ni absence d’usage.</p>{properties.calculatedAt ? <p className="small muted">Calcul : {sourceDate(properties.calculatedAt)}</p> : null}</div>
      <Observations title="Observations sur les bâtiments" items={detail.observations.buildings} empty="Aucune observation complémentaire de bâtiment consultable dans les sources publiées." />
      <FoncierPriceEstimate key={`price:${parcelId}`} parcelContext communeCode={properties.communeCode} communeName={properties.communeName} declaredAreaM2={properties.declaredAreaM2} geometricAreaM2={properties.geometricAreaM2} active={active} />
      <Observations title="Zonages, prescriptions et servitudes" items={detail.observations.zones} empty="Aucun zonage consultable dans les sources publiées. Vérifier leur couverture." />
      <p className={styles.sectionNote}>Les documents d’urbanisme sont des informations réglementaires à interpréter ; ils ne garantissent pas la constructibilité.</p>
      <Observations title="Risques documentés" items={detail.observations.risks} empty="Aucun périmètre de risque consultable. L’absence de donnée ne signifie pas absence de risque." />
      <Observations title="Mutations associées" items={detail.observations.transactions} empty="Aucune mutation associée dans les livraisons publiées." />
      <FoncierComparables key={parcelId} communeCode={properties.communeCode} parcelId={parcelId} active={active} />
      <Observations title="Sites Cartofriches associés" items={detail.observations.friches} empty="Aucun site inventorié associé dans les sources publiées. L’inventaire n’est pas exhaustif." />
      <Observations title="Autorisations d’urbanisme" items={detail.observations.authorizations} empty="Aucune autorisation associée dans les livraisons publiées." />
      {detail.vacancy ? <>
        <details className={`panel-section ${styles.observations}`}><summary>Locaux signalés sur la parcelle{detail.vacancy.commercialTotal ? ` · ${detail.vacancy.commercialTotal}` : ""}</summary><p className={styles.note}>Signaux de vacance fiscale CANGT. L’occupation actuelle et la disponibilité du bien restent à vérifier.</p>{detail.vacancy.commercial.length ? <ul className={styles.observationList}>{detail.vacancy.commercial.map(record => <li key={record.id}><strong>{record.address || "Adresse non renseignée"}</strong><p>{record.categoryLabel || record.categoryCode || "Catégorie non renseignée"} · {record.year}</p><span className={styles.scope}>{vacancyMatchNames[record.matchQuality]}</span><small>Cadastre : {record.parcelVintage || "non renseigné"} · import du signal : {sourceDate(record.importedAt)}</small>{safePublicUrl(record.resourceUrl) ? <a href={record.resourceUrl!} target="_blank" rel="noreferrer">Consulter la source <ExternalLink size={12} aria-hidden="true" /></a> : null}</li>)}</ul> : <p className={styles.empty}>Aucun signal associé dans les données disponibles. Cela ne confirme pas l’occupation du bien.</p>}{detail.vacancy.commercialTruncated ? <p className={styles.note}>Les 100 premiers locaux associés sont affichés. Consulter la vue Locaux signalés pour poursuivre la recherche.</p> : null}</details>
        <HousingVacancy rows={detail.vacancy.housing} communeSelected />
      </> : null}
      <p className={styles.sectionNote}>L’état d’une autorisation ne prouve ni le démarrage ni l’achèvement d’un chantier, ni sa validité actuelle.</p>
      <details className={`panel-section ${styles.sources}`}><summary>Couverture et provenance de la parcelle</summary>{detail.calculation ? <article><strong>Méthode de calcul</strong><p>{detail.calculation.method}</p><small>Calculé le {sourceDate(detail.calculation.computedAt)}.</small><small>Faible emprise bâtie : seuil {ratio(detail.calculation.lowBuiltRatioThreshold)}.</small></article> : null}{detail.coverage.map(item => <article key={item.source}><strong>{sourceNames[item.source]}</strong><span>{sourceState(item.status, item.completeness)}</span><small>Millésime : {item.vintage || "non renseigné"} · import : {sourceDate(item.importedAt)}</small>{item.limitation ? <p>{item.limitation}</p> : null}{item.method ? <small>Méthode : {item.method}</small> : null}</article>)}</details>
      <section className="panel-section" aria-label="Suivi foncier privé"><h3 className="title">Prospection foncière</h3>{prospect?.sourceVersionId && prospect.sourceVersionId !== properties.versionId ? <p className={styles.note} role="status">Le jeu cadastral a été actualisé depuis l’ajout au suivi. La continuité de cette parcelle reste à vérifier avant de poursuivre la qualification.</p> : null}{notice ? <p className={styles.success} role="status">{notice}</p> : null}{privateError ? <div className={styles.error} role="alert"><p>{privateError}</p><button type="button" className={styles.textButton} onClick={() => setRetry(value => value + 1)}>Actualiser le suivi</button></div> : null}
        {access === false ? <p className="small muted">Les données publiques restent consultables. <a href="/prospects">Ouvrir une session CRM pour le suivi privé</a>.</p> : access === null ? privateError ? null : <p className="small muted" role="status">Vérification du suivi privé…</p> : !prospect ? <><p className="small muted">Notes, qualification et justificatifs sont privés à cet espace de travail.</p><button type="button" className="button primary" disabled={Boolean(busy)} onClick={() => void add()}>Ajouter à la prospection foncière</button></> : draft ? <form onSubmit={event => void save(event)}><p className="small muted">Dans le suivi depuis le {sourceDate(prospect.createdAt)}.</p>{isDirty(parcelId) ? <p className={styles.note} role="status">Modifications non enregistrées · brouillon conservé pendant la navigation.</p> : null}<fieldset className={styles.privateFields} disabled={Boolean(busy)}>
          <label className="filter-row"><span className="label">Qualification commerciale</span><select className="input" value={draft.status} onChange={event => change("status", event.target.value as FoncierQualificationStatus)}>{Object.entries(qualificationNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          <label className="filter-row"><span className="label">Notes privées</span><textarea className="input" rows={4} maxLength={20000} value={draft.notes} onChange={event => change("notes", event.target.value)} /></label>
          <label className="filter-row"><span className="label">Vérification de la propriété</span><select className="input" value={draft.propertyVerification} onChange={event => change("propertyVerification", event.target.value as FoncierVerificationStatus)}>{Object.entries(verificationNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          <label className="filter-row"><span className="label">Vérification de l’indivision</span><select className="input" value={draft.indivisionVerification} onChange={event => change("indivisionVerification", event.target.value as FoncierVerificationStatus)}>{Object.entries(verificationNames).map(([value, label]) => <option value={value} key={value}>{label}</option>)}</select></label>
          <p className={styles.note}>Qualifications manuelles, distinctes des données publiques importées. Les justificatifs restent privés à cet espace de travail.</p>
          <details><summary>Ajouter une référence documentaire</summary><label className="filter-row"><span className="label">Intitulé du justificatif</span><input className="input" maxLength={240} value={draft.evidenceTitle} onChange={event => change("evidenceTitle", event.target.value)} /></label><label className="filter-row"><span className="label">Lien du justificatif</span><input className="input" type="url" value={draft.evidenceUrl} onChange={event => change("evidenceUrl", event.target.value)} /></label><label className="filter-row"><span className="label">Date du justificatif</span><input className="input" type="date" value={draft.evidenceDate} onChange={event => change("evidenceDate", event.target.value)} /></label></details>
          <button type="submit" className="button primary" disabled={!isDirty(parcelId)}>{busy ? "Enregistrement…" : "Enregistrer la qualification"}</button>
        </fieldset>{prospect.evidence.length ? <details className={styles.evidence}><summary>Justificatifs enregistrés · {prospect.evidence.length}</summary>{prospect.evidence.map((item, index) => <article key={`${item.recordedAt}:${index}`}><strong>{item.title}</strong><small>{sourceDate(item.date)} · enregistré par {item.author} le {sourceDate(item.recordedAt)}</small>{safePublicUrl(item.url) ? <a href={item.url!} target="_blank" rel="noreferrer">Consulter le justificatif ↗</a> : null}</article>)}</details> : null}</form> : null}
      </section>
    </> : null}
  </aside>;
}
