"use client";

import { type CSSProperties, type PointerEvent as ReactPointerEvent, useCallback, useEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, Check, CheckCircle2, CircleAlert, Clock3, ExternalLink, Linkedin, LoaderCircle, Mail, Pencil, RefreshCw, RotateCcw, Save, Search, Upload, X } from "lucide-react";
import type { EmailReviewCard, EmailReviewEdit, EmailReviewQueue, GmailConnectionStatus } from "@/lib/prospect-email-review-contract";
import { EMAIL_REVIEW_RESTORE_BATCH_SIZE, type EmailReviewRestoreResult } from "@/lib/prospect-email-review-contract";
import { emailBodyWithoutRedundantSignoff, emailHasSignature } from "@/lib/prospect-email-message";
import { emailEnrichmentResult, emailReviewStateLabel } from "@/lib/prospect-email-presentation";
import type { EmailListSearch } from "@/lib/prospect-email-list-contract";
import { EmailListManager } from "./email-list-manager";
import { EmailReadingDialog } from "./email-reading-dialog";
import styles from "./email-review-workspace.module.css";

type Tab = "ready" | "review" | "scheduled" | "sent";
type Props = { refreshToken: number; onChanged: () => void; onPendingChange?: (count:number) => void };
type EditorState = EmailReviewEdit & { card: EmailReviewCard };
type Decision = {card:EmailReviewCard;action:"review"|"schedule";state:"pending"|"checking"|"attention";hidden:boolean;message:string};
type DecisionError = Error & {card?:EmailReviewCard};
const maxConcurrentDecisions=3;
const endpoint = "/api/prospect-factory/crm/email-review";
const date = new Intl.DateTimeFormat("fr-FR",{dateStyle:"medium",timeStyle:"short",timeZone:"Europe/Paris"});
function when(value: string) { const parsed = new Date(value); return Number.isNaN(parsed.getTime()) ? "" : date.format(parsed); }
const scheduledStates = ["scheduling","scheduled","schedule_unknown","schedule_failed"];
const frozenStates = ["sending","unknown","sent",...scheduledStates];
function scheduleStateLabel(card:EmailReviewCard) { return emailReviewStateLabel(card.state); }
function initialLetters(name: string) { return name.split(/\s+/).filter(Boolean).slice(0,2).map((word) => word[0]).join("").toUpperCase(); }
function deliveryFingerprint(queue:EmailReviewQueue) {
  return JSON.stringify(queue.cards.filter((card)=>card.schedule || card.deliveryId || card.state === "sent").map((card)=>[card.id,card.state,card.sentAt,card.activityRecorded,card.deliveryId,card.schedule?.state,card.schedule?.providerMessageId]).sort((left,right)=>String(left[0]).localeCompare(String(right[0]))));
}
function nextScheduleRefresh(queue:EmailReviewQueue) {
  const pending=queue.cards.filter((card)=>["scheduling","scheduled","schedule_unknown"].includes(card.state) || card.state === "sent" && card.activityRecorded === false);
  if (!pending.length && !queue.reconciliation?.pending) return null;
  const suggested=queue.reconciliation?.nextCheckAt ? Date.parse(queue.reconciliation.nextCheckAt) : NaN;
  const dates=pending.map((card)=>card.state === "scheduled" ? Date.parse(card.schedule?.scheduledAt ?? "") : NaN);
  const next=Number.isFinite(suggested) ? suggested : dates.length && dates.every(Number.isFinite) ? Math.min(...dates) : Date.now()+30_000;
  return Math.max(5_000,Math.min(300_000,next-Date.now() > 0 ? next-Date.now() : 30_000));
}
async function api<T>(url: string, method = "GET", body?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url,{method,cache:"no-store",signal,...(method !== "GET" ? {headers:{"Content-Type":"application/json"},body:JSON.stringify(body ?? {})} : {})});
  const result = await response.json().catch(() => null);
  if (!response.ok) {
    const error:DecisionError=new Error(result?.error || "Cette action n’a pas abouti. Réessayez.");
    if(result?.card && typeof result.card.id==="string" && typeof result.card.state==="string") error.card=result.card;
    throw error;
  }
  return result;
}
export function EmailReviewWorkspace({refreshToken,onChanged,onPendingChange}: Props) {
  const [queue,setQueue] = useState<EmailReviewQueue | null>(null);
  const [loading,setLoading] = useState(true);
  const [readError,setReadError] = useState("");
  const [error,setError] = useState("");
  const [notice,setNotice] = useState("");
  const [tab,setTab] = useState<Tab>("ready");
  const [batchId,setBatchId] = useState("");
  const [query,setQuery] = useState("");
  const [withEmail,setWithEmail] = useState(false);
  const [selectedReviewIds,setSelectedReviewIds] = useState<Set<string>>(() => new Set());
  const [bulkRestore,setBulkRestore] = useState<{completed:number;total:number} | null>(null);
  const [activeId,setActiveId] = useState<string | null>(null);
  const [editing,setEditing] = useState<EditorState | null>(null);
  const [reading,setReading] = useState<{card: EmailReviewCard; opener: HTMLButtonElement} | null>(null);
  const [busy,setBusy] = useState(false);
  const [connecting,setConnecting] = useState(false);
  const [syncingSignature,setSyncingSignature] = useState(false);
  const [contactChoices,setContactChoices] = useState<{cardId:string;contacts:{id:string;name:string}[]} | null>(null);
  const [listManagerOpen,setListManagerOpen] = useState(false);
  const [localSearch,setLocalSearch] = useState<{cardId:string;query:string;result:EmailListSearch|null}|null>(null);
  const [drag,setDrag] = useState(0);
  const [exit,setExit] = useState<"left" | "right" | null>(null);
  const [exitingCard,setExitingCard]=useState<EmailReviewCard|null>(null);
  const [decisions,setDecisions]=useState<Record<string,Decision>>({});
  const [showDecisions,setShowDecisions]=useState(false);
  const [scheduledThisSession,setScheduledThisSession] = useState(0);
  const decisionsRef=useRef<Record<string,Decision>>({});
  const exitTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const changeTimer=useRef<ReturnType<typeof setTimeout>|null>(null);
  const changing=useRef(false);
  const mounted=useRef(true);
  const locked = useRef(false);
  const gesture = useRef<{x:number;y:number;active:boolean} | null>(null);
  const cardRef = useRef<HTMLElement>(null);
  const focusNextCard=useRef(false);
  const attachCard=useCallback((element:HTMLElement|null)=>{
    cardRef.current=element;
    if(element && focusNextCard.current) {focusNextCard.current=false;element.focus({preventScroll:true});}
  },[]);
  const actionRef = useRef<(action:"review" | "schedule") => void>(() => {});
  const queueRef = useRef<EmailReviewQueue | null>(null);
  const changeRef = useRef(onChanged);
  const readVersion = useRef(0);
  const readRequest = useRef<Promise<{result:EmailReviewQueue;version:number}> | null>(null);
  const appliedRead = useRef<{result:EmailReviewQueue;version:number} | null>(null);
  useEffect(()=>{changeRef.current=onChanged;},[onChanged]);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;if(exitTimer.current) clearTimeout(exitTimer.current);if(changeTimer.current) clearTimeout(changeTimer.current);};},[]);
  const updateDecision=useCallback((id:string,decision:Decision|null)=>{
    const next={...decisionsRef.current};
    if(decision) next[id]=decision;else delete next[id];
    decisionsRef.current=next;
    if(mounted.current) setDecisions(next);
  },[]);
  const notifyChanged=useCallback(()=>{
    if(changeTimer.current) clearTimeout(changeTimer.current);
    const notify=()=>{
      if(!mounted.current) return;
      if(Object.values(decisionsRef.current).some(item=>item.state!=="attention")) {changeTimer.current=setTimeout(notify,600);return;}
      changeTimer.current=null;changeRef.current();
    };
    changeTimer.current=setTimeout(notify,600);
  },[]);
  const commitQueue = useCallback((result:EmailReviewQueue) => {
    queueRef.current=result;setQueue(result);
    const reviewIds=new Set(result.cards.filter(card=>card.state==="review").map(card=>card.id));
    setSelectedReviewIds(current=>{
      const next=new Set([...current].filter(id=>reviewIds.has(id)));
      return next.size===current.size ? current : next;
    });
  },[]);
  const reload = useCallback(async (signal?: AbortSignal) => {
    // A mutation's final refresh must not reuse a read started before it finished.
    if (locked.current && !signal) readVersion.current+=1;
    while (!signal?.aborted) {
      if(signal && (locked.current || Object.values(decisionsRef.current).some(item=>item.state!=="attention"))) return;
      if (!readRequest.current) {
        const version=readVersion.current;
        const request=api<EmailReviewQueue>(endpoint).then((result)=>({result,version}));
        readRequest.current=request;
        void request.finally(()=>{if(readRequest.current===request) readRequest.current=null;}).catch(()=>{});
      }
      const response=await readRequest.current;
      const {result,version}=response;
      if(signal?.aborted || signal && (locked.current || Object.values(decisionsRef.current).some(item=>item.state!=="attention"))) return;
      if(version!==readVersion.current) continue;
      if(appliedRead.current===response) return;
      appliedRead.current=response;
      const previous=queueRef.current;
      commitQueue(result);
      setReadError("");
      if((result.reconciliation?.changed ?? 0)>0 || previous && deliveryFingerprint(previous)!==deliveryFingerprint(result)) changeRef.current();
      return;
    }
  },[commitQueue]);
  const refreshQueue = async () => {
    setLoading(true);
    try {await reload();}
    catch (caught) {if(mounted.current) setReadError(caught instanceof Error ? caught.message : "Chargement des e-mails impossible.");}
    finally {if(mounted.current) setLoading(false);}
  };
  useEffect(() => {
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void reload(controller.signal).catch((caught: unknown) => { if (!controller.signal.aborted) setReadError(caught instanceof Error ? caught.message : "Chargement des e-mails impossible."); })
        .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    },0);
    return () => {window.clearTimeout(timer);controller.abort();};
  },[reload,refreshToken]);
  const pendingCount=Object.values(decisions).filter(item=>item.state!=="attention").length;
  const totalPendingCount=pendingCount+(bulkRestore ? Math.max(1,bulkRestore.total-bulkRestore.completed) : 0);
  useEffect(()=>{onPendingChange?.(totalPendingCount);},[totalPendingCount,onPendingChange]);
  useEffect(()=>()=>{onPendingChange?.(0);},[onPendingChange]);
  const atDecisionLimit=pendingCount>=maxConcurrentDecisions;
  useEffect(()=>{
    if(!queue || busy || editing || listManagerOpen || pendingCount) return;
    const controller=new AbortController();
    let timer:ReturnType<typeof setTimeout> | undefined;
    let refreshing=false;
    const poll=async()=>{
      if(refreshing || document.visibilityState!=="visible" || locked.current || controller.signal.aborted) return;
      refreshing=true;
      try {await reload(controller.signal);}
      catch (caught) {if (!controller.signal.aborted) setReadError(caught instanceof Error ? caught.message : "Actualisation des e-mails impossible.");}
      finally {refreshing=false;}
      if(!controller.signal.aborted) {
        const delay=nextScheduleRefresh(queueRef.current ?? queue);
        if(delay!==null) timer=setTimeout(()=>void poll(),delay);
      }
    };
    const resume=()=>{
      if(document.visibilityState!=="visible") {clearTimeout(timer);return;}
      clearTimeout(timer);void poll();
    };
    const delay=nextScheduleRefresh(queue);
    if(delay!==null && document.visibilityState==="visible") timer=setTimeout(()=>void poll(),delay);
    window.addEventListener("focus",resume);
    document.addEventListener("visibilitychange",resume);
    return ()=>{controller.abort();clearTimeout(timer);window.removeEventListener("focus",resume);document.removeEventListener("visibilitychange",resume);};
  },[queue,busy,editing,listManagerOpen,reload,pendingCount]);
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const parameters = new URLSearchParams(window.location.search);
      if (parameters.get("gmail") === "failed") setError("La connexion Gmail n’a pas abouti. Vous pouvez la relancer.");
      if (parameters.get("gmail") === "connected") setNotice("Votre compte Gmail est connecté.");
      const emailTab = parameters.get("crmEmailTab");
      const emailQuery = parameters.get("crmEmailQuery");
      const emailBatch = parameters.get("crmEmailBatch");
      if (emailBatch && /^[0-9a-f-]{36}$/i.test(emailBatch)) { setBatchId(emailBatch); setTab("review"); }
      if (emailTab === "ready" || emailTab === "review" || emailTab === "scheduled" || emailTab === "sent") setTab(emailTab);
      if (emailQuery) setQuery(emailQuery.slice(0,240));
      if (parameters.has("gmail")) { parameters.delete("gmail"); window.history.replaceState(window.history.state,"",`${window.location.pathname}?${parameters}`); }
    },0);
    return () => window.clearTimeout(timer);
  },[]);

  const cards = (queue?.cards ?? []).filter(card=>!decisions[card.id]?.hidden).filter((card) => tab === "ready" ? ["ready","failed","sending","unknown"].includes(card.state) : tab === "scheduled" ? scheduledStates.includes(card.state) : card.state === tab)
    .filter((card) => !batchId || card.preparationBatchIds?.includes(batchId))
    .filter((card) => !withEmail || Boolean(card.recipientEmail))
    .filter((card) => !query.trim() || `${card.companyName} ${card.contactName} ${card.recipientEmail} ${card.subject} ${card.context} ${card.reviewNote}`.toLocaleLowerCase("fr").includes(query.trim().toLocaleLowerCase("fr")));
  const selectedReviewCards=tab==="review" ? cards.filter(card=>selectedReviewIds.has(card.id)) : [];
  const allReviewSelected=cards.length>0 && selectedReviewCards.length===cards.length;
  const active = exitingCard ?? editing?.card ?? cards.find((card) => card.id === activeId) ?? (tab === "ready" ? cards[0] : null);
  const frozen = Boolean(active && frozenStates.includes(active.state));
  const readingIndex = reading ? cards.findIndex((card) => card.id === reading.card.id) : -1;
  const readingFrozen = Boolean(reading && frozenStates.includes(reading.card.state));
  const readingSignature = readingFrozen || reading?.card.preparation ? {html:reading?.card.signatureHtml ?? "",text:reading?.card.signatureText ?? ""} : queue?.mailbox.signature;
  const readingBody = readingFrozen ? reading?.card.body ?? "" : emailBodyWithoutRedundantSignoff(reading?.card.body ?? "",readingSignature);
  const enriching = Boolean(active?.enrichment && ["starting","pending"].includes(active.enrichment.state));
  const signatureNeedsReconnect = Boolean(queue?.mailbox.signature?.needsReconnect);
  const activeSignature = frozen || active?.preparation ? {html:active?.signatureHtml ?? "",text:active?.signatureText ?? ""} : queue?.mailbox.signature;
  const activeBody = frozen ? active?.body ?? "" : emailBodyWithoutRedundantSignoff(active?.body ?? "",activeSignature);
  const schedulerReady = Boolean(queue?.scheduler?.configured && queue.scheduler.connected === true && queue.scheduler.nextScheduledAt);
  const scheduleDate = queue?.scheduler?.nextScheduledAt ? when(queue.scheduler.nextScheduledAt) : "";
  const canSchedule = Boolean(active && !active.blockers.length && queue?.mailbox.connected && schedulerReady && !signatureNeedsReconnect && !syncingSignature && !frozen && !enriching && !busy && !editing && !listManagerOpen && !exit && !atDecisionLimit && tab === "ready");
  const localResult=localSearch?.cardId===active?.id ? localSearch : null;
  const remaining = cards.filter((card) => card.id !== active?.id);
  const hasDirtyEdit = Boolean(editing && active && (editing.subject !== active.subject || editing.body !== activeBody || editing.recipientEmail !== active.recipientEmail || editing.reviewNote !== active.reviewNote));
  useEffect(() => {
    if (!hasDirtyEdit && !totalPendingCount) return;
    const protect = (event: BeforeUnloadEvent) => { event.preventDefault();event.returnValue=""; };
    const protectLink=(event:MouseEvent)=>{
      if(!bulkRestore && !Object.values(decisionsRef.current).some(item=>item.state!=="attention") || event.defaultPrevented || event.button!==0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      const link=(event.target as HTMLElement)?.closest<HTMLAnchorElement>("a[href]");
      if(!link || link.target==="_blank" || link.hasAttribute("download") || link.href===window.location.href) return;
      if(!window.confirm("Des validations sont encore en cours. Attendez leur confirmation pour quitter cette page sans perdre leur suivi. Quitter quand même ?")) {event.preventDefault();event.stopPropagation();}
    };
    window.addEventListener("beforeunload",protect);
    document.addEventListener("click",protectLink,true);
    return () => {window.removeEventListener("beforeunload",protect);document.removeEventListener("click",protectLink,true);};
  },[hasDirtyEdit,totalPendingCount,bulkRestore]);
  const replaceCards = (cards: EmailReviewCard[]) => {
    const current=queueRef.current;
    const replacements=new Map(cards.map(card=>[card.id,card]));
    if(current) {readVersion.current+=1;commitQueue({...current,cards:current.cards.map(item=>replacements.get(item.id) ?? item)});}
  };
  const replaceCard = (card: EmailReviewCard) => replaceCards([card]);
  const pendingEnrichments = JSON.stringify((queue?.cards ?? []).filter((card) => card.enrichment && ["starting","pending"].includes(card.enrichment.state)).map((card) => ({key:card.id,id:card.enrichment!.id})));
  useEffect(() => {
    const jobs = JSON.parse(pendingEnrichments) as {key:string;id:string}[];
    if (!jobs.length) return;
    const controller = new AbortController();
    let attempts = 0;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      const results = await Promise.allSettled(jobs.map(async (job) => {
        const result = await api<{card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(job.key)}/enrich?job=${encodeURIComponent(job.id)}`,"GET",undefined,controller.signal);
        if (!controller.signal.aborted) {
          const current=queueRef.current;
          if(current) {readVersion.current+=1;commitQueue({...current,cards:current.cards.map((card)=>card.id===result.card.id ? result.card : card)});}
        }
        return result.card.enrichment?.state;
      }));
      if (controller.signal.aborted) return;
      if (results.some((result) => result.status === "fulfilled" && result.value === "completed")) onChanged();
      if (++attempts < 40 && results.some((result) => result.status === "rejected" || (result.value && ["starting","pending"].includes(result.value)))) timer=setTimeout(() => void poll(),3000);
    };
    timer=setTimeout(() => void poll(),1500);
    return () => {controller.abort();clearTimeout(timer);};
  },[pendingEnrichments,onChanged,commitQueue]);
  const sourceAction = async (variant:"P4"|"P5"|"confirm_identity") => {
    if (!active || locked.current || editing) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");
    try {
      const result=await api<{card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(active.id)}`,"PATCH",{expectedRevision:active.revision,action:"variant",variant});
      replaceCard(result.card);setNotice(variant === "confirm_identity" ? "Vérification de l’identité et du rattachement enregistrée." : `Variante « ${variant === "P4" ? "Intérêt métier" : "Signal précis"} » sélectionnée.`);
    } catch (caught) {setError(caught instanceof Error ? caught.message : "Changement de variante impossible.");}
    finally {setBusy(false);locked.current=false;}
  };
  const enrich = async () => {
    if (!active || locked.current || editing || frozen) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setActiveId(active.id);setError("");setNotice("");
    try {
      const running=active.enrichment && ["starting","pending"].includes(active.enrichment.state);
      const result=await api<{card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(active.id)}/enrich${running ? `?job=${encodeURIComponent(active.enrichment!.id)}` : ""}`,running ? "GET" : "POST",running ? undefined : {expectedRevision:active.revision});
      replaceCard(result.card);setNotice(result.card.enrichment?.message ?? "Recherche lemlist en cours…");
    } catch (caught) {setError(caught instanceof Error ? caught.message : "Recherche lemlist impossible.");await reload().catch(() => {});}
    finally {setBusy(false);locked.current=false;}
  };
  const chooseContact = async (contactId?:string) => {
    if (!active || locked.current) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");
    try {
      if (!contactId) {
        const result=await api<{prospect:{contacts:{id:string;name:string}[]}}>(`/api/prospect-factory/crm/prospects/${encodeURIComponent(active.prospectId)}`);
        setContactChoices({cardId:active.id,contacts:result.prospect.contacts});
      } else {
        const result=await api<{card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(active.id)}`,"PATCH",{expectedRevision:active.revision,action:"link_contact",contactId});
        replaceCard(result.card);setContactChoices(null);setNotice("E-mail associé au contact sélectionné. Vérifiez le destinataire et le message avant validation.");
      }
    } catch (caught) {setError(caught instanceof Error ? caught.message : "Rattachement du contact impossible.");}
    finally {setBusy(false);locked.current=false;}
  };
  const searchLocalList = async (query="",entryId?:string) => {
    if(!active || locked.current || editing || frozen) return;
    if(!queue?.emailList?.totalEntries) {setListManagerOpen(true);return;}
    readVersion.current+=1;locked.current=true;setBusy(true);setActiveId(active.id);setError("");setNotice("");
    try {
      const result=await api<Partial<EmailListSearch>&{card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(active.id)}/email-list`,"POST",{expectedRevision:active.revision,...(entryId ? {action:"use",entryId} : {action:"search",query})});
      replaceCard(result.card);
      setLocalSearch({cardId:active.id,query,result:{candidates:result.candidates ?? [],total:result.total ?? 0,applied:Boolean(result.applied),message:result.message ?? "Recherche terminée."}});
      setNotice(result.message ?? "Recherche terminée.");
      if(result.applied) onChanged();
    } catch(caught) {setError(caught instanceof Error ? caught.message : "Recherche dans la liste impossible.");}
    finally {setBusy(false);locked.current=false;}
  };
  const changeTab = (next: Tab) => {
    if (busy || changing.current) return;
    if (hasDirtyEdit) { setError("Enregistrez ou annulez vos modifications avant de changer de liste."); return; }
    setTab(next);setActiveId(null);setEditing(null);setError("");setNotice("");setDrag(0);setShowDecisions(false);setSelectedReviewIds(new Set());
  };
  const persist = async (card: EmailReviewCard, action:"review" | "ready" | "edit", content?:EmailReviewEdit) => {
    const result = await api<{card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(card.id)}`,"PATCH",{expectedRevision:card.revision,action,...(content ? {content} : {})});
    return result.card;
  };
  const finishDecision = async (card: EmailReviewCard, action:"review" | "schedule") => {
    if (locked.current || changing.current || editing || listManagerOpen || decisionsRef.current[card.id]?.hidden || Object.values(decisionsRef.current).filter(item=>item.state!=="attention").length>=maxConcurrentDecisions || (action === "schedule" && !canSchedule) || (action === "review" && frozen)) return;
    readVersion.current+=1;changing.current=true;setError("");setNotice("");setDrag(0);
    updateDecision(card.id,{card,action,state:"pending",hidden:true,message:action==="schedule" ? "Programmation en cours…" : "Déplacement en cours…"});
    setActiveId(cards.find(item=>item.id!==card.id && !decisionsRef.current[item.id]?.hidden)?.id ?? null);
    setExitingCard(card);setExit(action==="schedule" ? "right" : "left");
    const duration=window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 160;
    exitTimer.current=setTimeout(()=>{
      exitTimer.current=null;changing.current=false;
      if(!mounted.current) return;
      focusNextCard.current=Boolean(cardRef.current?.contains(document.activeElement) || document.activeElement===document.body);
      setExitingCard(null);setExit(null);
    },duration);
    try {
      const moved = action === "review" ? await persist(card,"review") : null;
      const receipt = action === "schedule" ? await api<{scheduled:boolean;card:EmailReviewCard;scheduledAt?:string}>(`${endpoint}/${encodeURIComponent(card.id)}`,"POST",{expectedRevision:card.revision,scheduledAt:queue?.scheduler?.nextScheduledAt}) : null;
      if(!mounted.current) return;
      if(receipt) {
        replaceCard(receipt.card);
        if(receipt.scheduled && receipt.card.state==="scheduled") {
          setScheduledThisSession(count=>count+1);updateDecision(card.id,null);
          setNotice(`${card.companyName} · Programmation confirmée pour ${card.contactName}. Envoi prévu le ${when(receipt.card.schedule?.scheduledAt ?? receipt.scheduledAt ?? "")} · heure de Paris.`);
        } else if(receipt.card.state==="sent") {
          updateDecision(card.id,null);setNotice(`${card.companyName} · Envoi déjà confirmé par Google.`);
        } else {
          updateDecision(card.id,{card:receipt.card,action,state:"attention",hidden:false,message:receipt.card.schedule?.error || "La confirmation de programmation est en attente. Vérifiez son état avant toute nouvelle validation."});
        }
        notifyChanged();
      } else if(moved) {
        replaceCard(moved);updateDecision(card.id,null);setNotice(`${card.companyName} ajouté à « À revoir ».`);
      }
    } catch (caught) {
      if(!mounted.current) return;
      const confirmed=caught instanceof Error ? (caught as DecisionError).card : undefined;
      if(confirmed?.id===card.id) replaceCard(confirmed);
      updateDecision(card.id,{card:confirmed?.id===card.id ? confirmed : card,action,state:"attention",hidden:!confirmed || confirmed.id!==card.id,message:caught instanceof Error ? caught.message : "L’action n’a pas abouti. Vérifiez son état."});
    }
  };
  const verifyDecision=async(decision:Decision)=>{
    if(decisionsRef.current[decision.card.id]?.state!=="attention" || Object.values(decisionsRef.current).filter(item=>item.state!=="attention").length>=maxConcurrentDecisions) return;
    readVersion.current+=1;updateDecision(decision.card.id,{...decision,state:"checking"});
    try {
      const result=await api<{card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(decision.card.id)}`);
      if(!mounted.current) return;
      replaceCard(result.card);
      if(result.card.state==="scheduled" || result.card.state==="sent" || decision.action==="review" && result.card.state==="review") {
        if(decision.action==="schedule" && result.card.state==="scheduled") setScheduledThisSession(count=>count+1);
        updateDecision(decision.card.id,null);
        setNotice(`${result.card.companyName} · ${result.card.state==="scheduled" ? "Programmation confirmée par Google." : result.card.state==="sent" ? "Envoi confirmé par Google." : "Déplacement dans « À revoir » confirmé."}`);
        notifyChanged();
      } else {
        updateDecision(decision.card.id,{...decision,card:result.card,state:"attention",hidden:false,message:scheduledStates.includes(result.card.state) ? result.card.schedule?.error || "La confirmation Google est encore en attente. Cet e-mail reste verrouillé." : "Vérification terminée : cette carte est disponible pour une nouvelle relecture."});
      }
    } catch(caught) {
      if(mounted.current) updateDecision(decision.card.id,{...decision,state:"attention",message:caught instanceof Error ? caught.message : "Vérification impossible pour le moment. Aucun nouvel envoi n’a été demandé."});
    }
  };
  const openDecision=(decision:Decision)=>{
    if(busy || changing.current || hasDirtyEdit) {setError("Terminez ou annulez vos modifications avant d’ouvrir cette carte.");return;}
    const card=queueRef.current?.cards.find(item=>item.id===decision.card.id) ?? decision.card;
    setQuery("");setWithEmail(false);setSelectedReviewIds(new Set());setTab(scheduledStates.includes(card.state) ? "scheduled" : card.state==="sent" ? "sent" : card.state==="review" ? "review" : "ready");setActiveId(card.id);setEditing(null);
    setShowDecisions(false);
    if(!scheduledStates.includes(card.state)) updateDecision(card.id,null);
  };
  useEffect(() => { actionRef.current = (action) => { if (active && tab === "ready") void finishDecision(active,action); }; });
  useEffect(() => {
    const shortcuts = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey || event.repeat || !(event.key === "ArrowLeft" || event.key === "ArrowRight")) return;
      if ((event.target as HTMLElement)?.closest("input,textarea,select,[contenteditable=true]")) return;
      event.preventDefault();actionRef.current(event.key === "ArrowLeft" ? "review" : "schedule");
    };
    window.addEventListener("keydown",shortcuts);
    return () => window.removeEventListener("keydown",shortcuts);
  },[]);
  const saveEdit = async () => {
    if (!active || !editing || locked.current) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");
    try { const {card:original,...content}=editing;replaceCard(await persist(original,"edit",content));setEditing(null);setNotice("Modifications enregistrées pour cet e-mail.");await reload(); }
    catch (caught) {setError(caught instanceof Error ? caught.message : "Enregistrement impossible.");}
    finally {setBusy(false);locked.current=false;}
  };
  const restoreToQueue = async (card:EmailReviewCard) => {
    if (locked.current) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");
    try { await persist(card,"ready");setActiveId(null);setEditing(null);setNotice(`${card.companyName} remis en validation.`);await reload(); }
    catch (caught) {setError(caught instanceof Error ? caught.message : "L’action n’a pas abouti.");}
    finally {setBusy(false);locked.current=false;}
  };
  const restoreSelectedToQueue = async () => {
    if (locked.current || editing || pendingCount || !selectedReviewCards.length) return;
    const selection=[...selectedReviewCards];
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");setNotice("");
    setBulkRestore({completed:0,total:selection.length});
    const failedIds=new Set<string>();
    let restored=0;
    let firstError="";
    try {
      for (let offset=0;offset<selection.length;offset+=EMAIL_REVIEW_RESTORE_BATCH_SIZE) {
        const batch=selection.slice(offset,offset+EMAIL_REVIEW_RESTORE_BATCH_SIZE);
        try {
          const {results}=await api<{results:EmailReviewRestoreResult[]}>(`${endpoint}/restore`,"POST",{cards:batch.map(card=>({id:card.id,expectedRevision:card.revision}))});
          if (!mounted.current) return;
          replaceCards(results.flatMap(result=>result.card ? [result.card] : []));
          for (const result of results) {
            if (result.ok) restored+=1;
            else {failedIds.add(result.id);firstError ||= result.error;}
          }
        } catch (caught) {
          if (!mounted.current) return;
          for (const card of batch) failedIds.add(card.id);
          firstError ||= caught instanceof Error ? caught.message : "Le déplacement n’a pas abouti.";
        }
        setBulkRestore({completed:Math.min(offset+batch.length,selection.length),total:selection.length});
      }
      setSelectedReviewIds(failedIds);
      if (restored) setNotice(`${restored} e-mail${restored>1 ? "s remis" : " remis"} en validation.`);
      if (failedIds.size) setError(`${failedIds.size} e-mail${failedIds.size>1 ? "s n’ont pas pu être déplacés et restent sélectionnés" : " n’a pas pu être déplacé et reste sélectionné"}. ${firstError}`);
      await reload().catch(()=>{
        if(mounted.current) setError(current=>`${current ? `${current} ` : ""}L’actualisation de la liste a échoué. Actualisez-la pour vérifier l’état des e-mails.`);
      });
      if(mounted.current && restored) changeRef.current();
    } finally {
      if(mounted.current) {setBulkRestore(null);setBusy(false);}
      locked.current=false;
    }
  };
  const cancelSchedule = async (card:EmailReviewCard) => {
    if (locked.current || !["scheduled","schedule_failed"].includes(card.state)) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");setNotice("");
    try {
      const result=await api<{cancelled:boolean;card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(card.id)}/schedule`,"DELETE",{expectedRevision:card.revision});
      if (!result.cancelled) throw new Error("L’annulation doit encore être confirmée. Actualisez la liste avant toute autre action.");
      replaceCard(result.card);setActiveId(null);setNotice(`Programmation annulée pour ${card.contactName}. L’e-mail est de nouveau à valider.`);await reload();onChanged();
    } catch (caught) {setError(caught instanceof Error ? caught.message : "L’annulation n’a pas abouti.");await reload().catch(() => {});}
    finally {setBusy(false);locked.current=false;}
  };
  const refreshSchedule = async (card:EmailReviewCard) => {
    if (locked.current || !scheduledStates.includes(card.state)) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");setNotice("");
    try {
      const result=await api<{card:EmailReviewCard}>(`${endpoint}/${encodeURIComponent(card.id)}/schedule`);
      replaceCard(result.card);setNotice(result.card.state === "sent" ? "Envoi confirmé par Google et enregistré dans l’activité." : result.card.state === "scheduled" ? "La programmation est confirmée par Google." : result.card.state === "schedule_failed" ? "Google confirme que cet envoi a échoué. Annulez sa programmation pour corriger le message puis le valider de nouveau." : "La confirmation Google est encore en attente. Ne validez pas de nouveau cet e-mail.");await reload();onChanged();
    } catch (caught) {setError(caught instanceof Error ? caught.message : "La vérification n’a pas abouti.");}
    finally {setBusy(false);locked.current=false;}
  };
  const connect = async () => {
    if(Object.values(decisionsRef.current).some(item=>item.state!=="attention")) return;
    setConnecting(true);setError("");
    try { const result = await api<{url:string}>(`${endpoint}/gmail/connect`,"POST"); window.location.assign(result.url); }
    catch (caught) {setError(caught instanceof Error ? caught.message : "Connexion Gmail impossible.");setConnecting(false);}
  };
  const syncSignature = async () => {
    if (locked.current || editing) return;
    readVersion.current+=1;locked.current=true;setSyncingSignature(true);setError("");
    try {
      const result = await api<{mailbox:GmailConnectionStatus}>(`${endpoint}/gmail/signature`,"POST");
      if(queueRef.current) {readVersion.current+=1;commitQueue({...queueRef.current,mailbox:result.mailbox});}
      setNotice(result.mailbox.signature?.html ? "Votre signature Gmail est à jour." : "Aucune signature n’est définie pour cette adresse dans Gmail.");
    } catch (caught) {setError(caught instanceof Error ? caught.message : "Actualisation de la signature impossible.");}
    finally {setSyncingSignature(false);locked.current=false;}
  };
  const repairActivity = async (card:EmailReviewCard) => {
    if (locked.current) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");
    try {await api(`${endpoint}/${encodeURIComponent(card.id)}`,"POST",{expectedRevision:card.revision,action:"repair_activity"});await reload();onChanged();setNotice("L’envoi est enregistré dans l’activité.");}
    catch (caught) {setError(caught instanceof Error ? caught.message : "Journalisation momentanément indisponible.");}
    finally {setBusy(false);locked.current=false;}
  };
  const resolveDelivery = async (card:EmailReviewCard,outcome:"sent"|"not_sent") => {
    if (locked.current || !card.deliveryId) return;
    readVersion.current+=1;locked.current=true;setBusy(true);setError("");
    try {await api(`${endpoint}/${encodeURIComponent(card.id)}/resolve`,"POST",{deliveryId:card.deliveryId,outcome});setActiveId(null);await reload();onChanged();setNotice(outcome === "sent" ? "Envoi confirmé et enregistré dans l’activité." : "E-mail remis en validation après votre vérification.");}
    catch (caught) {setError(caught instanceof Error ? caught.message : "Vérification momentanément indisponible.");}
    finally {setBusy(false);locked.current=false;}
  };
  const pointerDown = (event: ReactPointerEvent<HTMLElement>) => {
    if (!active || tab !== "ready" || busy || changing.current || atDecisionLimit || editing || frozen || listManagerOpen || event.button !== 0 || (event.target as HTMLElement).closest("button,a,input,textarea,select,label,summary")) return;
    gesture.current={x:event.clientX,y:event.clientY,active:false};
  };
  const pointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    const start=gesture.current;
    if (!start) return;
    const dx=event.clientX-start.x;const dy=event.clientY-start.y;
    if (!start.active && Math.abs(dy)>20 && Math.abs(dy)>Math.abs(dx)) {gesture.current=null;return;}
    if (!start.active && Math.abs(dx)>14 && Math.abs(dx)>Math.abs(dy)*1.4) {start.active=true;event.currentTarget.setPointerCapture(event.pointerId);}
    if (start.active) setDrag(Math.max(-220,Math.min(canSchedule ? 220 : 35,dx)));
  };
  const pointerUp = (event: ReactPointerEvent<HTMLElement>) => {
    const start=gesture.current;
    gesture.current=null;setDrag(0);
    if (!start?.active || !active) return;
    const dx=event.clientX-start.x;
    const threshold=Math.min(135,event.currentTarget.clientWidth*0.28);
    if (dx <= -threshold) void finishDecision(active,"review");
    else if (dx >= threshold && canSchedule) void finishDecision(active,"schedule");
  };
  const counts = queue ? {ready:queue.cards.filter((card) => !decisions[card.id]?.hidden && ["ready","failed","sending","unknown"].includes(card.state)).length,review:queue.cards.filter((card) => card.state === "review").length,scheduled:queue.cards.filter((card) => scheduledStates.includes(card.state)).length,sent:queue.cards.filter((card) => card.state === "sent").length} : {ready:0,review:0,scheduled:0,sent:0};
  const attentionCount=Object.values(decisions).filter(item=>item.state==="attention").length;
  const firstAttention=Object.values(decisions).find(item=>item.state==="attention");
  if (!queue) return <section className={styles.workspace} aria-labelledby="email-review-title" aria-busy={loading}>
    <header className={styles.heading}><h2 id="email-review-title">E-mails</h2></header>
    {loading ? <div className={styles.empty} role="status"><LoaderCircle className={styles.spin} size={25} aria-hidden="true" /><h3>Chargement des e-mails…</h3></div> : <div className={styles.loadError} role="alert"><CircleAlert size={24} aria-hidden="true" /><h3>Chargement des e-mails impossible</h3><p>{readError || "La file d’e-mails n’est pas disponible."}</p><button type="button" className={styles.primary} onClick={()=>void refreshQueue()}><RefreshCw size={16} aria-hidden="true" />Réessayer le chargement</button></div>}
  </section>;
  return <><section className={styles.workspace} aria-labelledby="email-review-title" aria-busy={loading} inert={Boolean(reading)}>
    <header className={styles.heading}><h2 id="email-review-title">E-mails</h2>{scheduledThisSession ? <span className={styles.sessionSummary}><CheckCircle2 size={15} aria-hidden="true" />{scheduledThisSession} programmé{scheduledThisSession>1 ? "s" : ""} cette session</span> : null}</header>
    <div className={styles.deliverySetup}>
      <div className={styles.deliveryOverview}><Mail size={17} aria-hidden="true" /><div><strong>{queue.mailbox.connected ? queue.mailbox.email : "Gmail non connecté"}</strong><span>{queue.mailbox.connected ? signatureNeedsReconnect ? "Import de la signature Gmail requis avant programmation." : queue.mailbox.signature?.html ? "Signature Gmail ajoutée aux messages." : "Aucune signature définie pour cette adresse dans Gmail." : "Connexion requise pour programmer les e-mails."}</span></div>{!queue.mailbox.connected || signatureNeedsReconnect ? <button type="button" className={styles.secondary} onClick={()=>void connect()} disabled={connecting || busy || syncingSignature || Boolean(editing) || pendingCount>0}>{connecting ? <LoaderCircle size={15} className={styles.spin} aria-hidden="true" /> : null}{signatureNeedsReconnect ? "Importer ma signature Gmail" : "Connecter Gmail"}<ArrowRight size={15} aria-hidden="true" /></button> : null}</div>
      <div className={`${styles.scheduleBanner} ${schedulerReady ? styles.scheduleReady : ""}`} aria-label="Programmation des e-mails"><Clock3 size={16} aria-hidden="true" /><div><strong>{schedulerReady ? `Prochain créneau : ${scheduleDate} · heure de Paris` : "Programmation Google à connecter"}</strong>{!schedulerReady ? <span>{queue.scheduler?.message || "Connexion Google requise pour programmer les e-mails."}</span> : queue.scheduler?.quotaRemaining === 0 ? <span>Quota Google disponible : 0 destinataire. Les envois attendront le renouvellement du quota.</span> : null}</div></div>
      <details className={styles.deliverySettings}><summary>Paramètres d’envoi</summary><div className={`${styles.connection} ${queue.mailbox.connected ? styles.connected : ""}`}><div><strong>Compte d’expédition</strong><span>{queue.mailbox.email || "Aucun compte Gmail connecté"}</span></div>{queue.mailbox.connected && !signatureNeedsReconnect ? <><button type="button" onClick={()=>void syncSignature()} disabled={busy || connecting || syncingSignature || Boolean(editing)} aria-label="Actualiser la signature Gmail"><RefreshCw size={14} className={syncingSignature ? styles.spin : undefined} aria-hidden="true" />Signature Gmail</button><button type="button" onClick={()=>void connect()} disabled={connecting || busy || syncingSignature || Boolean(editing) || pendingCount>0}>{connecting ? <LoaderCircle size={15} className={styles.spin} aria-hidden="true" /> : null}Changer de compte<ArrowRight size={15} aria-hidden="true" /></button></> : null}</div><p>Expéditeur des envois programmés : {queue.scheduler?.email ?? queue.mailbox.email ?? "non connecté"}. Fuseau : Europe/Paris. Les envois confirmés sont exécutés par Google, même lorsque cette page est fermée.</p><p className={styles.quotaNote}>{typeof queue.scheduler?.quotaRemaining === "number" ? `Quota quotidien Google restant : ${queue.scheduler.quotaRemaining} destinataire${queue.scheduler.quotaRemaining === 1 ? "" : "s"}.` : "Quota Google restant : momentanément indisponible."} Les messages programmés au-delà du quota disponible attendront son renouvellement.</p></details>
    </div>
    {readError ? <div className={`${styles.error} ${styles.readError}`} role="alert"><CircleAlert size={18} aria-hidden="true" /><span>Actualisation impossible. Les dernières données chargées restent affichées. {readError}</span><button type="button" onClick={()=>void refreshQueue()} disabled={loading || busy || pendingCount>0}><RefreshCw size={15} aria-hidden="true" />Réessayer l’actualisation</button></div> : null}
    <div className={styles.controls}>
    <div className={styles.toolbar}><div role="tablist" aria-label="Files des e-mails" className={styles.tabs}>{([["ready","À valider"],["review","À revoir"],["scheduled","Programmés"],["sent","Envoyés"]] as const).map(([key,label]) => <button key={key} id={`email-review-tab-${key}`} type="button" role="tab" aria-selected={tab === key} aria-controls="email-review-panel" onClick={() => changeTab(key)} disabled={busy || Boolean(exit)}>{label}<span>{counts[key]}</span></button>)}</div><button type="button" className={styles.refresh} onClick={()=>void refreshQueue()} disabled={busy || loading || pendingCount>0} aria-label="Actualiser les e-mails"><RefreshCw size={17} className={loading ? styles.spin : undefined} aria-hidden="true" /></button></div>
    <div className={styles.filters}><label className={styles.search}><Search size={16} aria-hidden="true" /><input type="search" value={query} onChange={(event) => {setQuery(event.target.value);setActiveId(null);setSelectedReviewIds(new Set());}} placeholder="Entreprise, contact, objet…" aria-label="Rechercher un e-mail" disabled={busy || Boolean(editing)} /></label><label className={styles.checkbox}><input type="checkbox" checked={withEmail} onChange={(event) => {setWithEmail(event.target.checked);setSelectedReviewIds(new Set());}} disabled={busy || Boolean(editing)} /> Avec une adresse e-mail</label>{batchId ? <button type="button" className={styles.secondary} disabled={busy || Boolean(editing)} onClick={() => {
      const url = new URL(window.location.href);
      url.searchParams.delete("crmEmailBatch");
      window.history.replaceState(window.history.state,"",url);
      setBatchId("");setActiveId(null);setSelectedReviewIds(new Set());
    }}>Retirer le filtre du lot</button> : null}</div>
    </div>
    <div className={styles.listToolbar}><div><strong>Listes de contacts</strong><span>{queue?.emailList?.totalEntries ? `${queue.emailList.totalEntries} adresses disponibles · recherche sans crédits` : "Importer des adresses e-mail pour compléter les destinataires."}</span></div><button type="button" className={styles.secondary} disabled={busy || Boolean(editing)} onClick={()=>setListManagerOpen(true)}><Upload size={15}/> {queue?.emailList?.totalEntries ? "Gérer mes listes" : "Importer ma liste"}</button></div>
    {error ? <div className={styles.error} role="alert"><CircleAlert size={18} aria-hidden="true" /><span>{error}</span><button type="button" aria-label="Fermer le message d’erreur" onClick={() => setError("")}><X size={15} /></button></div> : null}
    <p className={styles.notice} data-empty={!notice && !loading} role="status" aria-live="polite">{notice || (loading ? "Actualisation des e-mails…" : "")}</p>
    {Object.keys(decisions).length ? <section className={styles.decisionStatus} aria-label="Validations en cours">
      <details className={styles.decisionDetails} open={showDecisions && Boolean(Object.keys(decisions).length)} onToggle={event=>setShowDecisions(event.currentTarget.open)}>
        <summary aria-label="Suivi des validations"><span aria-live="polite">{pendingCount ? <LoaderCircle size={15} className={styles.spin}/> : attentionCount ? <CircleAlert size={15}/> : <CheckCircle2 size={15}/>}<strong>{pendingCount ? `${pendingCount} validation${pendingCount>1 ? "s" : ""} en cours` : attentionCount ? `${attentionCount} validation${attentionCount>1 ? "s" : ""} à vérifier` : "Aucune validation en cours"}</strong>{pendingCount && attentionCount ? <span> · {attentionCount} à vérifier</span> : null}</span>{Object.keys(decisions).length ? <small>Voir le suivi</small> : null}</summary>
        {Object.keys(decisions).length ? <div className={styles.decisionList}>{Object.values(decisions).map(decision=><div key={decision.card.id} className={`${styles.decisionItem} ${decision.state==="attention" ? styles.decisionAttention : ""}`}>
          {decision.state==="attention" ? <CircleAlert size={16}/> : <LoaderCircle size={16} className={styles.spin}/>}
          <div><strong>{decision.card.companyName}</strong><span>{decision.state==="checking" ? "Vérification en cours…" : decision.state==="pending" ? decision.message : `À vérifier · ${decision.message}`}</span></div>
          {decision.state==="attention" ? <div className={styles.decisionActions}>{decision.hidden || scheduledStates.includes(decision.card.state) ? <button type="button" className={styles.secondary} aria-label={`Vérifier ${decision.card.companyName}`} disabled={atDecisionLimit} onClick={()=>void verifyDecision(decision)}><RefreshCw size={14}/> Vérifier</button> : null}{!decision.hidden ? <button type="button" className={styles.secondary} aria-label={`Reprendre ${decision.card.companyName}`} disabled={busy || Boolean(exit) || Boolean(editing)} onClick={()=>{openDecision(decision);setShowDecisions(false);}}>Reprendre <ArrowRight size={14}/></button> : null}</div> : null}
        </div>)}</div> : null}
      </details>
      <span className={styles.decisionHint} aria-live="polite">{firstAttention ? `${firstAttention.card.companyName}${attentionCount>1 ? ` et ${attentionCount-1} autre${attentionCount>2 ? "s" : ""}` : ""} : ouvrez le suivi pour vérifier.` : atDecisionLimit ? "3 validations en attente de confirmation." : pendingCount ? "Continuez votre lecture. Gardez cette page ouverte jusqu’à confirmation." : ""}</span>
    </section> : null}
    <div id="email-review-panel" role="tabpanel" aria-labelledby={`email-review-tab-${tab}`}>
      {tab==="review" && !active && cards.length ? <div className={styles.bulkToolbar} role="region" aria-label="Sélection des e-mails à revoir" aria-busy={Boolean(bulkRestore)}>
        <label className={styles.selectAll}><input type="checkbox" checked={allReviewSelected} ref={element=>{if(element) element.indeterminate=selectedReviewCards.length>0 && !allReviewSelected;}} disabled={busy} onChange={event=>setSelectedReviewIds(event.target.checked ? new Set(cards.map(card=>card.id)) : new Set())} />Tout sélectionner <small>({cards.length} affiché{cards.length>1 ? "s" : ""})</small></label>
        <span className={styles.selectionCount} role="status" aria-live="polite">{bulkRestore ? `Déplacement : ${bulkRestore.completed} / ${bulkRestore.total}` : `${selectedReviewCards.length} e-mail${selectedReviewCards.length>1 ? "s sélectionnés" : " sélectionné"}`}</span>
        <div className={styles.bulkActions}>{selectedReviewCards.length ? <button type="button" className={styles.secondary} disabled={busy} onClick={()=>setSelectedReviewIds(new Set())}>Désélectionner</button> : null}<button type="button" className={styles.primary} disabled={busy || pendingCount>0 || !selectedReviewCards.length} onClick={()=>void restoreSelectedToQueue()}>{bulkRestore ? <LoaderCircle size={16} className={styles.spin} aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}{bulkRestore ? "Déplacement en cours…" : selectedReviewCards.length ? `Remettre ${selectedReviewCards.length>1 ? `les ${selectedReviewCards.length}` : "l’e-mail"} en validation` : "Remettre la sélection en validation"}</button></div>
      </div> : null}
      {loading && !queue ? <div className={styles.empty}><LoaderCircle className={styles.spin} size={25} /><h3>Préparation de votre file…</h3></div> : active ? <>
        {tab !== "ready" ? <button type="button" className={styles.back} disabled={busy} onClick={() => {if (hasDirtyEdit) {setError("Enregistrez ou annulez vos modifications avant de revenir à la liste.");return;}setActiveId(null);setEditing(null);}}><ArrowLeft size={16} /> Revenir à la liste</button> : null}
        <div className={styles.layout}><div className={styles.deck}><div className={styles.cardPosition}><span>{tab === "ready" ? `E-mail ${Math.max(1,cards.findIndex((card) => card.id === active.id)+1)} sur ${cards.length}` : tab === "review" ? "À retravailler" : tab === "scheduled" ? scheduleStateLabel(active) : "E-mail envoyé"}</span><span>{activeBody.trim().split(/\s+/).filter(Boolean).length} mots</span></div>
          <article key={active.id} ref={attachCard} tabIndex={-1} className={`${styles.card} ${drag ? styles.dragging : ""} ${exit === "left" ? styles.exitLeft : exit === "right" ? styles.exitRight : ""}`} style={{"--drag-x":`${drag}px`,"--drag-angle":`${drag/28}deg`} as CSSProperties} aria-label={`E-mail pour ${active.companyName}`} onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={() => {gesture.current=null;setDrag(0);}}>
            {Math.abs(drag)>45 ? <span className={`${styles.swipeStamp} ${drag>0 ? styles.stampSend : styles.stampReview}`} aria-hidden="true">{drag>0 ? "Programmer" : "À revoir"}</span> : null}
            <header className={styles.cardHeader}><span className={styles.avatar}>{initialLetters(active.companyName)}</span><div><span className={styles.company}>{active.companyName}</span><h3>{active.contactName}</h3>{active.contactTitle ? <p>{active.contactTitle}</p> : null}</div><div className={styles.cardBadges}><span className={styles.badge} data-state={active.state}>{emailReviewStateLabel(active.state)}</span>{active.priority === "high" ? <span className={styles.priorityBadge}>Priorité haute</span> : null}</div></header>
            {active.companySummary?.trim() ? <section className={styles.companyBrief} aria-label="L’entreprise en bref"><span>L’entreprise en bref</span><p>{active.companySummary}</p></section> : null}
            {active.source && !editing ? <div className={styles.sourceBar}>
              <div className={styles.variantHeading}><span>Document importé · fiche {String(active.source.number).padStart(3,"0")}</span><div role="group" aria-label="Variante de l’e-mail" className={styles.variants}>
                {(["P4","P5"] as const).map((variant) => <button type="button" key={variant} aria-pressed={active.source!.variant === variant} disabled={busy || frozen} onClick={() => void sourceAction(variant)}>{variant === "P4" ? "Intérêt métier" : "Signal précis"}</button>)}
              </div></div>
              <p className={styles.sourceEvidence}>{active.source.evidence}</p>
              {active.source.attention.length ? <details className={styles.sourceWarnings} open={Boolean(active.source.blocked)}><summary>{active.source.blocked ? "Échange déjà engagé — premier contact bloqué" : `${active.source.attention.length} point${active.source.attention.length>1 ? "s" : ""} à vérifier dans le dossier`}</summary>{active.source.attention.map((item,index) => <p key={index}>{item}</p>)}</details> : null}
              {active.source.identityNeedsConfirmation && !active.source.blocked && !frozen ? <button type="button" className={styles.confirmIdentity} disabled={busy || Boolean(active.enrichmentBlocker)} onClick={() => void sourceAction("confirm_identity")}><Check size={14} /> Confirmer l’identité et le rattachement</button> : null}
            </div> : null}
            {!editing && !frozen ? <section className={styles.enrichment} aria-label="Coordonnées du destinataire">
              <div className={styles.enrichmentHeading}><span className={styles.lemlistMark} aria-hidden="true">@</span><div><strong>Coordonnées du destinataire</strong><span>{enriching ? "La recherche lemlist continue, même si vous changez de carte." : "Liste de contacts et recherche lemlist."}</span></div>
                <button type="button" className={`${styles.enrichButton} ${styles.localSearchButton}`} disabled={busy} onClick={()=>void searchLocalList()}><Search size={15}/> Rechercher dans les listes</button>
                <button type="button" className={styles.enrichButton} onClick={() => void enrich()} disabled={busy || Boolean(active.enrichmentBlocker) || !queue?.lemlist?.configured || active.enrichment?.state === "unknown" || active.enrichment?.state === "completed" || Boolean(active.recipientEmail && active.contactLinkedin)}>
                  {enriching ? <LoaderCircle size={15} className={styles.spin} /> : <Search size={15} />}{enriching ? "Actualiser la recherche" : active.enrichment?.state === "completed" ? "Recherche terminée" : active.enrichment?.state === "failed" ? "Réessayer avec lemlist" : "Rechercher avec lemlist"}
                </button>
              </div>
              {active.emailListMatch ? <p className={styles.localSource}><Mail size={13}/><span>Adresse issue de « {active.emailListMatch.name} » · vérification de délivrabilité non effectuée</span></p> : null}
              {localResult?.result && !localResult.result.applied ? <section className={styles.localResults} aria-label="Résultats dans ma liste"><p role="status">{localResult.result.message}</p><form className={styles.localSearchForm} onSubmit={(event)=>{event.preventDefault();void searchLocalList(localResult.query);}}><label className={styles.search}><Search size={14}/><input aria-label="Affiner la recherche dans ma liste" placeholder="Nom, entreprise ou email…" value={localResult.query} maxLength={160} disabled={busy} onChange={(event)=>setLocalSearch({...localResult,query:event.target.value})}/></label><button type="submit" className={styles.secondary} disabled={busy}>Rechercher</button></form>{localResult.result.candidates.length ? <ul className={styles.localCandidates}>{localResult.result.candidates.map((candidate)=><li key={candidate.id}><div><strong>{candidate.name || "Nom non renseigné"}{candidate.company ? ` · ${candidate.company}` : ""}</strong><span>{candidate.email}</span><small>{candidate.reason} · {candidate.listName}</small></div><button type="button" className={styles.secondary} disabled={busy} aria-label={`Utiliser ${candidate.email}`} onClick={()=>void searchLocalList(localResult.query,candidate.id)}>Utiliser cet email</button></li>)}</ul> : null}{localResult.result.total>localResult.result.candidates.length ? <small>{localResult.result.candidates.length} résultats affichés sur {localResult.result.total}. Affinez votre recherche.</small> : null}</section> : null}
              <div className={styles.contactCoordinates}>{active.contactLinkedin ? <a href={active.contactLinkedin} target="_blank" rel="noreferrer"><Linkedin size={13} /> Profil LinkedIn <ExternalLink size={12} /></a> : <span><Linkedin size={13} /> LinkedIn à retrouver</span>}<small>{active.enrichment?.state === "completed" ? emailEnrichmentResult(active) : active.enrichment ? active.enrichment.message : active.enrichmentBlocker || (!queue?.lemlist?.configured ? "Connexion lemlist à configurer." : active.recipientEmail && active.contactLinkedin ? "Coordonnées déjà présentes dans le CRM." : "Jusqu’à 6 crédits lemlist pour une recherche complète.")}</small></div>
              {active.source && !active.contactId ? <div className={styles.contactPicker}>{contactChoices?.cardId === active.id ? <label>Contact à associer<select aria-label="Contact à associer" value="" disabled={busy} onChange={(event) => {if (event.target.value) void chooseContact(event.target.value);}}><option value="">Choisir un contact de cette entreprise…</option>{contactChoices.contacts.map((contact) => <option key={contact.id} value={contact.id}>{contact.name}</option>)}</select></label> : <button type="button" className={styles.secondary} disabled={busy} onClick={() => void chooseContact()}>Choisir le bon contact dans le CRM</button>}</div> : null}
              {active.enrichment?.email && active.enrichment.email !== active.recipientEmail ? <p className={styles.candidateEmail}><Mail size={13} /> {active.enrichment.email}<strong>{["deliverable","valid","verified","safe"].includes(active.enrichment.emailStatus) ? "Trouvé · destinataire actuel conservé" : "À vérifier avant utilisation"}</strong></p> : null}
              {active.enrichment?.email && active.enrichment.email === active.recipientEmail && ["deliverable","valid","verified","safe"].includes(active.enrichment.emailStatus) ? <span className={styles.verifiedEmail}><CheckCircle2 size={13} /> Email vérifié par lemlist</span> : null}
            </section> : null}
            {editing ? <form className={styles.editor} onSubmit={(event) => {event.preventDefault();void saveEdit();}}><label>Adresse du destinataire<input type="email" autoFocus value={editing.recipientEmail} onChange={(event) => setEditing({...editing,recipientEmail:event.target.value})} maxLength={320} placeholder="prenom@entreprise.fr" /></label><label>Objet<input value={editing.subject} onChange={(event) => setEditing({...editing,subject:event.target.value})} maxLength={2000} /></label><label>Message<textarea value={editing.body} onChange={(event) => setEditing({...editing,body:event.target.value})} rows={12} maxLength={200000} /></label><label>Note pour la relecture <small>facultatif</small><input value={editing.reviewNote ?? ""} onChange={(event) => setEditing({...editing,reviewNote:event.target.value})} maxLength={2000} placeholder="Ex. Préciser l’angle avant de contacter…" /></label><div className={styles.editorActions}><button type="button" className={styles.secondary} onClick={() => setEditing(null)} disabled={busy}>Annuler</button><button type="submit" className={styles.primary} disabled={busy}><Save size={16} />{busy ? "Enregistrement…" : "Enregistrer"}</button></div></form> : <>
              <div className={styles.recipient}><span>À</span><strong>{active.recipientEmail || "Adresse e-mail à compléter"}</strong>{!frozen ? <button type="button" disabled={busy} onClick={() => {setEditing({card:active,subject:active.subject,body:activeBody,recipientEmail:active.recipientEmail,reviewNote:active.reviewNote});setNotice("");}} aria-label="Modifier cet e-mail"><Pencil size={15} /> Modifier</button> : null}</div>
              <div className={styles.subject}><span>Objet</span><h4>{active.subject || "Objet à compléter"}</h4><button type="button" className={styles.readingTrigger} onClick={(event) => setReading({card:active,opener:event.currentTarget})}><Mail size={15} aria-hidden="true" /> Lire l’e-mail</button></div><div className={styles.message} tabIndex={0} role="region" aria-label="Message"><div>{activeBody || "Message à compléter"}</div>{activeSignature?.html && !emailHasSignature(activeBody,activeSignature.text) ? <div className={styles.signatureHtml} role="region" aria-label="Signature Gmail" dangerouslySetInnerHTML={{__html:activeSignature.html}} /> : null}</div>
              {active.blockers.length && active.state !== "sent" ? <div className={styles.incomplete}><CircleAlert size={15} aria-hidden="true" /><span>{active.blockers.join(" · ")}</span></div> : null}
              {active.state === "unknown" || active.state === "sending" ? <div className={styles.incomplete}><Clock3 size={16} /><span>{active.state === "sending" ? "Envoi en cours. Le message reste verrouillé pendant la confirmation." : "État d’envoi inconnu. Vérifiez les messages envoyés dans Gmail avant toute autre action."}</span><a href={`https://mail.google.com/mail/?authuser=${encodeURIComponent(queue?.mailbox.email ?? "")}#sent`} target="_blank" rel="noreferrer">Ouvrir Gmail <ExternalLink size={13} /></a>{active.state === "unknown" && active.deliveryId ? <div className={styles.resolution}><strong>Après vérification dans Gmail :</strong><button type="button" className={styles.secondary} disabled={busy} onClick={() => void resolveDelivery(active,"sent")}>Je confirme l’envoi</button><button type="button" className={styles.secondary} disabled={busy} onClick={() => void resolveDelivery(active,"not_sent")}>Je confirme l’absence d’envoi</button></div> : null}</div> : null}
              {active.state === "sent" && active.sentAt ? <div className={styles.sentNote}><CheckCircle2 size={17} /><span>Envoyé le {when(active.sentAt)} · {active.activityRecorded === false ? "historique à compléter" : "enregistré dans l’activité"}</span>{active.activityRecorded === false ? <button type="button" className={styles.secondary} disabled={busy} onClick={() => void repairActivity(active)}>Compléter l’historique</button> : null}</div> : null}
              {scheduledStates.includes(active.state) ? <div className={styles.scheduledNote}><Clock3 size={19} /><div><strong>{active.state === "scheduled" ? `Envoi prévu le ${when(active.schedule?.scheduledAt ?? "")} · heure de Paris` : scheduleStateLabel(active)}</strong><span>Expéditeur : {active.schedule?.senderEmail ?? queue?.scheduler?.email ?? queue?.mailbox.email}</span><p>{active.state === "scheduled" ? "La programmation est confirmée par Google. Pour modifier le message, annulez d’abord sa programmation." : active.schedule?.error || (active.state === "schedule_failed" ? "L’envoi n’a pas eu lieu. Annulez la programmation pour corriger le message puis le valider de nouveau." : "La réponse de Google doit encore être vérifiée. Cet e-mail reste verrouillé pour éviter un envoi en double.")}</p></div></div> : null}
              {tab === "ready" ? <footer className={styles.cardActions}><button type="button" className={styles.defer} onClick={() => void finishDecision(active,"review")} disabled={busy || frozen || Boolean(exit) || atDecisionLimit}><RotateCcw size={18} /><span>À revoir<small>Glisser à gauche</small></span></button><button type="button" className={styles.send} onClick={() => void finishDecision(active,"schedule")} disabled={!canSchedule}>{busy ? <LoaderCircle className={styles.spin} size={19} /> : <Clock3 size={19} />}<span>{busy ? "Action en cours…" : atDecisionLimit ? "Confirmation des 3 cartes…" : "Programmer l’envoi"}<small>{scheduleDate ? `${scheduleDate} · Paris · glisser à droite` : "Glisser à droite"}</small></span><ArrowRight size={18} /></button></footer> : tab === "review" ? <footer className={styles.cardActions}><button type="button" className={styles.primary} onClick={() => void restoreToQueue(active)} disabled={busy}><ArrowRight size={17} /> Remettre en validation</button></footer> : tab === "scheduled" ? <footer className={styles.cardActions}><button type="button" className={styles.secondary} disabled={busy} onClick={() => void refreshSchedule(active)}><RefreshCw size={16} /> Vérifier la programmation</button>{["scheduled","schedule_failed"].includes(active.state) ? <button type="button" className={styles.secondary} disabled={busy} onClick={() => void cancelSchedule(active)}><X size={16} /> Annuler la programmation</button> : null}</footer> : null}
            </>}
          </article>
          {tab === "ready" && !editing ? <p className={styles.gestureHint}>Glissez la carte ou utilisez les boutons.<span><kbd>Alt</kbd> + <kbd>←</kbd> à revoir · <kbd>Alt</kbd> + <kbd>→</kbd> programmer</span></p> : null}
        </div><aside className={styles.sidebar} aria-label="Suite de la file"><div className={styles.nextHeading}><span>À suivre</span><small>{remaining.length} restant{remaining.length>1 ? "s" : ""}</small></div>{remaining.slice(0,3).map((card) => <button type="button" key={card.id} className={styles.nextCard} disabled={busy || Boolean(editing) || Boolean(exit)} onClick={() => {setActiveId(card.id);setError("");}}><span className={styles.miniAvatar}>{initialLetters(card.companyName)}</span><span><strong>{card.companyName}</strong><small>{card.contactName}</small><span>{card.subject}</span></span><ArrowRight size={14} /></button>)}{!remaining.length ? <p className={styles.nextEmpty}>Dernier e-mail de cette liste.</p> : null}
          <details className={styles.context}><summary>Contexte du message</summary><p>{active.context || "Message préparé depuis la fiche de ce prospect."}</p>{active.source ? <><p><strong>Document importé</strong><br />{active.source.name}<br />Les variantes « Intérêt métier » et « Signal précis » correspondent au même premier contact.</p>{active.source.references.map((reference,index) => <p key={index}><a href={reference.url} target="_blank" rel="noreferrer">{reference.title} <ExternalLink size={12} /></a></p>)}</> : null}{active.reviewNote ? <p><strong>Note de relecture</strong><br />{active.reviewNote}</p> : null}<a href={`/prospects?${new URLSearchParams({workspace:"tracking",crmView:"emails",crmDrawer:active.prospectId,crmDrawerTab:"strategy"})}`}>Voir la stratégie du compte <ExternalLink size={13} /></a></details>
        </aside></div>
      </> : cards.length ? <div className={styles.backlog} role="list" aria-label={tab === "review" ? "E-mails à revoir" : tab === "scheduled" ? "E-mails programmés" : "E-mails envoyés"}>{cards.map((card) => <article key={card.id} role="listitem" className={`${styles.backlogItem} ${tab==="review" ? styles.backlogSelectable : ""} ${tab==="review" && selectedReviewIds.has(card.id) ? styles.backlogSelected : ""}`}>
        {tab==="review" ? <label className={styles.reviewSelection}><input type="checkbox" checked={selectedReviewIds.has(card.id)} disabled={busy} aria-label={`Sélectionner l’e-mail pour ${card.companyName} · ${card.contactName}`} onChange={event=>{const checked=event.target.checked;setSelectedReviewIds(current=>{const next=new Set(current);if(checked) next.add(card.id);else next.delete(card.id);return next;});}} /></label> : null}
        <span className={styles.miniAvatar}>{initialLetters(card.companyName)}</span><div className={styles.backlogInfo}><strong>{card.companyName}</strong><span>{card.contactName}{card.recipientEmail ? ` · ${card.recipientEmail}` : " · Adresse à compléter"}</span><h3>{card.subject || "Sans objet"}</h3>{card.reviewNote ? <p>{card.reviewNote}</p> : null}{tab === "sent" && card.sentAt ? <small>Envoyé le {when(card.sentAt)}</small> : null}{tab === "scheduled" ? <><small>{card.state === "scheduled" ? `Envoi prévu le ${when(card.schedule?.scheduledAt ?? "")} · heure de Paris` : scheduleStateLabel(card)}</small><small>Depuis {card.schedule?.senderEmail ?? queue?.scheduler?.email ?? queue?.mailbox.email}</small></> : null}</div>
        <div className={styles.backlogActions}>{tab === "review" ? <><button type="button" className={styles.readingTrigger} aria-label={`Lire l’e-mail pour ${card.companyName} · ${card.contactName}`} onClick={(event) => setReading({card,opener:event.currentTarget})}><Mail size={15} aria-hidden="true" /> Lire l’e-mail</button><button type="button" className={styles.secondary} disabled={busy} onClick={() => {setActiveId(card.id);setEditing({card,subject:card.subject,body:card.body,recipientEmail:card.recipientEmail,reviewNote:card.reviewNote});}}><Pencil size={15} /> Modifier</button><button type="button" className={styles.primary} disabled={busy} onClick={() => void restoreToQueue(card)}><ArrowRight size={15} /> Remettre en validation</button></> : <><button type="button" className={styles.secondary} disabled={busy} onClick={() => setActiveId(card.id)}>Voir l’e-mail <ArrowRight size={15} /></button>{tab === "scheduled" && ["scheduled","schedule_failed"].includes(card.state) ? <button type="button" className={styles.secondary} disabled={busy} onClick={() => void cancelSchedule(card)}><X size={15} /> Annuler la programmation</button> : null}</>}</div>
      </article>)}</div> : !loading ? <div className={styles.empty}><span className={styles.emptyIcon}>{tab === "scheduled" ? <Clock3 size={29} /> : tab === "sent" ? <Mail size={29} /> : <CheckCircle2 size={29} />}</span><h3>{query || withEmail ? "Aucun e-mail ne correspond" : tab === "review" ? "Aucun e-mail à revoir" : tab === "scheduled" ? "Aucun e-mail programmé" : tab === "sent" ? "Aucun e-mail envoyé" : pendingCount ? "Dernières validations en cours" : attentionCount ? "Des validations restent à vérifier" : "Aucun e-mail à valider"}</h3><p>{query || withEmail ? "Essayez un autre terme ou retirez le filtre d’adresse." : tab === "ready" && pendingCount ? "Vos choix sont en cours d’enregistrement. Gardez cette page ouverte jusqu’à leur confirmation dans le suivi ci-dessus." : tab === "ready" && attentionCount ? "Consultez le suivi des validations pour retrouver les cartes qui demandent votre attention." : tab === "ready" && counts.review ? `${counts.review} e-mail${counts.review>1 ? "s vous attendent" : " vous attend"} dans « À revoir ».` : tab === "ready" ? "Les messages préparés dans vos fiches prospects apparaissent automatiquement ici." : tab === "review" ? "Glissez une carte à gauche pour la reprendre plus tard." : tab === "scheduled" ? "Les e-mails validés sont programmés au créneau affiché, heure de Paris." : "Chaque e-mail envoyé depuis cette vue est également enregistré dans l’activité du prospect."}</p>{query || withEmail ? <button type="button" className={styles.secondary} onClick={() => {setQuery("");setWithEmail(false);}}>Effacer les filtres</button> : tab === "ready" && counts.review ? <button type="button" className={styles.primary} onClick={() => changeTab("review")}>Ouvrir « À revoir » <ArrowRight size={15} /></button> : null}</div> : null}
    </div>
    <EmailListManager open={listManagerOpen} status={queue?.emailList} onClose={()=>setListManagerOpen(false)} onImported={(status)=>{if(queueRef.current) {readVersion.current+=1;commitQueue({...queueRef.current,emailList:status});}setLocalSearch(null);}}/>
  </section>
    {reading ? <EmailReadingDialog
      card={reading.card}
      body={readingBody}
      signature={readingSignature}
      navigation={readingIndex < 0 ? undefined : {
        position: readingIndex + 1,
        total: cards.length,
        onNavigate: (direction) => {
          const card = cards[readingIndex + direction];
          if (card) setReading({...reading,card});
        },
      }}
      onClose={() => {
        setReading(null);
        requestAnimationFrame(() => reading.opener.focus({preventScroll:true}));
      }}
    /> : null}
  </>;
}
