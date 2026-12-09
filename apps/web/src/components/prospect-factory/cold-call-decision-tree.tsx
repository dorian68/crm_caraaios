"use client";

import { type ReactNode, useState } from "react";
import { ArrowLeft, ArrowRight, Bookmark, Check, ChevronDown, History, LoaderCircle, Search, Sparkles } from "lucide-react";
import type { CallSegment, CallSession, CallSuggestion } from "@/lib/cold-call-contract";
import { getCallPromptQuestion } from "@/lib/cold-call-prompt";
import styles from "./cold-call-decision-tree.module.css";

type Props = {
  session: CallSession;
  scenarioId: string;
  phrase: string;
  question?: string;
  locked: boolean;
  onSelect: (id: string) => void;
  onPrevious: () => void;
  onRewind: (historyIndex: number) => void;
  onPin: () => void;
  onQuestionAsked: (question: string) => void;
  onReview: () => void;
  suggestion?: CallSuggestion | null;
  aiBusy?: boolean;
  autoSuggest?: boolean;
  onAutoSuggestChange?: (enabled: boolean) => void;
  onRequestSuggestion?: (mode: "rules" | "ai") => void;
  aiConfigured?: boolean;
  onReadSuggestion?: (suggestion: CallSuggestion) => void;
  notesSlot?: ReactNode;
  latestTranscript?: CallSegment | null;
  compact?: boolean;
};

function searchText(value: string) {
  return value.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLocaleLowerCase("fr-FR");
}

/** Choosing a reaction is explicit; a detected reaction can only highlight a branch. */
export function ColdCallDecisionTree({ session, scenarioId, phrase, question: questionOverride, locked, onSelect, onPrevious, onRewind, onPin, onQuestionAsked, onReview, suggestion = null, aiBusy = false, autoSuggest = false, onAutoSuggestChange, onRequestSuggestion, aiConfigured = false, onReadSuggestion, notesSlot, latestTranscript = null, compact = false }: Props) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [pathOpen, setPathOpen] = useState(false);
  const [query, setQuery] = useState("");
  const scenario = session.playbook.scenarios.find(item => item.id === scenarioId) || session.playbook.scenarios[0];
  if (!scenario) return null;
  const byId = new Map(session.playbook.scenarios.map(item => [item.id, item]));
  const branches = scenario.transitions.map(id => byId.get(id)).filter(item => item !== undefined);
  const alternatives = session.playbook.scenarios.filter(item => item.id !== scenario.id && !scenario.transitions.includes(item.id));
  const matchingAlternatives = alternatives.filter(item => !query.trim() || searchText(`${item.name} ${item.conditions} ${item.stage}`).includes(searchText(query.trim())));
  const path = session.scenarioHistory.map((id, index) => ({ scenario: byId.get(id), index })).filter(item => item.scenario !== undefined);
  const question = questionOverride ?? getCallPromptQuestion(session, scenario.id);
  const questionAsked = session.askedQuestions.includes(question);
  const liveSuggestion = suggestion && suggestion.basedOnChoiceRevision === session.choiceRevision && !session.pinnedPhrase ? suggestion : null;
  const detectedScenario = liveSuggestion ? byId.get(liveSuggestion.scenarioId) : null;
  const suggestedBranch = branches.some(branch => branch.id === liveSuggestion?.scenarioId);
  const unknownSuggestionSpeaker = Boolean(liveSuggestion && /^Locuteur inconnu\b/i.test(liveSuggestion.situation));
  const assistanceStatus = session.pinnedPhrase ? "Suggestions en pause · phrase épinglée" : aiBusy ? "Suggestion en cours…" : !autoSuggest ? "Sélection manuelle" : latestTranscript ? "À partir du dernier extrait" : "En attente de transcription";
  const selectBranch = (id: string) => { setPaletteOpen(false); setPathOpen(false); setQuery(""); onSelect(id); };

  return <section className={`${styles.cockpit} ${notesSlot ? styles.withNotes : ""} ${liveSuggestion && detectedScenario ? styles.hasSuggestion : ""} ${compact ? styles.compact : ""}`} aria-label="Arbre de conversation" data-testid="call-decision-tree">
    <div className={styles.scriptPane}>
      <div className={styles.scriptToolbar}>
        <button className={styles.iconAction} type="button" aria-label="Étape précédente" title="Étape précédente" disabled={locked || !session.scenarioHistory.length} onClick={onPrevious}><ArrowLeft size={16} aria-hidden="true" /><span>Retour</span></button>
        <details className={styles.pathMenu} open={pathOpen} onToggle={event => setPathOpen(event.currentTarget.open)} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setPathOpen(false); event.currentTarget.querySelector("summary")?.focus(); } }}>
          <summary><History size={13} aria-hidden="true" /> Parcours · {session.scenarioHistory.length + 1}<ChevronDown size={12} aria-hidden="true" /></summary>
          <nav aria-label="Chemin de conversation">
            <p>Parcours de cet appel</p>
            <ol>{path.map(item => <li key={`${item.index}:${item.scenario!.id}`}><button type="button" disabled={locked} aria-label={`Revenir à l’étape ${item.index + 1} : ${item.scenario!.name}`} onClick={() => { setPathOpen(false); onRewind(item.index); }}><span>{item.index + 1}</span>{item.scenario!.name}</button></li>)}<li aria-current="step" className={styles.currentPath}><span>{session.scenarioHistory.length + 1}</span>{scenario.name}</li></ol>
          </nav>
        </details>
        <button className={`${styles.iconAction} ${session.pinnedPhrase ? styles.pinActive : ""}`} type="button" aria-label={session.pinnedPhrase ? "Désépingler" : "Épingler la phrase"} aria-pressed={Boolean(session.pinnedPhrase)} disabled={locked} onClick={onPin}><Bookmark size={15} aria-hidden="true" /><span>{session.pinnedPhrase ? "Épinglée" : "Épingler"}</span></button>
      </div>

      <div className={styles.scriptBody}>
        <div className={styles.currentStep}><span className={styles.stepDot} aria-hidden="true" /><span>{scenario.stage}</span><span aria-hidden="true">/</span><strong>{scenario.name}</strong></div>
        <p className={styles.sayNow}>{session.pinnedPhrase ? "Phrase épinglée" : "Formulation proposée"}</p>
        <h2 className={styles.phrase} data-testid="call-script-current">{phrase}</h2>
        {question ? <div className={styles.questionBlock}>
          <span className={styles.questionLabel}>Puis demander</span>
          <p className={styles.question} data-testid="call-question-current">{question}</p>
          <button className={`${styles.questionDone} ${questionAsked ? styles.wasAsked : ""}`} type="button" disabled={locked || questionAsked} aria-label={questionAsked ? "Question posée" : "Marquer la question posée"} onClick={() => onQuestionAsked(question)}><Check size={13} aria-hidden="true" />{questionAsked ? "Question posée" : "Marquer comme posée"}</button>
        </div> : null}
        {latestTranscript ? <details className={styles.latestWords}>
          <summary><span>{latestTranscript.speakerRole === "prospect" ? "Prospect" : latestTranscript.speakerRole === "salesperson" ? "Vous" : "Locuteur à confirmer"}</span><span className={styles.latestPreview}>{latestTranscript.text}</span><ChevronDown size={12} aria-hidden="true" /></summary>
          <p>{latestTranscript.text}</p>
        </details> : null}
      </div>
    </div>

    <section className={styles.reactionPane} aria-label="Réactions du prospect" data-testid="call-reactions">
      <header className={styles.reactionHeader}><div><span className={styles.panelEyebrow}>Réactions du prospect</span><h3>Arbre de décision</h3></div><span className={styles.treeMarker} aria-hidden="true"><ArrowRight size={18} /></span></header>

      {liveSuggestion && detectedScenario ? <div className={`${styles.suggestion} ${suggestedBranch ? styles.inBranchSuggestion : styles.outsideSuggestion}`} role="status" data-testid="call-live-suggestion">
        <div className={styles.suggestionLine}>
          <div className={styles.suggestionHeading}><span><Sparkles size={11} aria-hidden="true" />Suggestion de formulation{unknownSuggestionSpeaker ? <span className={styles.uncertainSpeaker} data-testid="call-suggestion-uncertainty">· locuteur inconnu</span> : null}</span><strong title={detectedScenario.name}>{detectedScenario.name}</strong></div>
        </div>
        <p className={styles.suggestedPhrase} data-testid="call-suggested-phrase">{liveSuggestion.phrase}</p>
        {liveSuggestion.question ? <p className={styles.suggestedQuestion} data-testid="call-suggested-question">{liveSuggestion.question}</p> : null}
        <div className={styles.suggestionActions}><button type="button" className={styles.useSuggestion} data-testid="call-accept-suggestion" disabled={locked} onClick={() => selectBranch(liveSuggestion.scenarioId)}>Utiliser cette réponse <ArrowRight size={12} aria-hidden="true" /></button>{onReadSuggestion ? <button type="button" data-testid="call-pin-suggestion" disabled={locked} onClick={() => onReadSuggestion(liveSuggestion)}><Bookmark size={12} aria-hidden="true" /> Épingler la proposition</button> : null}</div>
        <details className={styles.suggestionText}><summary>Contexte de la proposition</summary><p>{liveSuggestion.situation}</p></details>
      </div> : null}

      {!liveSuggestion ? <p className={styles.promptStatus} data-testid="call-live-prompt-empty">{session.pinnedPhrase ? "Formulation épinglée. Les nouvelles suggestions sont suspendues." : !latestTranscript ? "Aucune transcription disponible. Les scénarios restent sélectionnables manuellement." : aiBusy ? "Lecture du dernier extrait…" : "Aucune situation reconnue dans le dernier extrait. Sélection manuelle disponible."}</p> : null}

      <div className={styles.branchArea}>
        {branches.length ? <ul className={styles.branchList} aria-label="Branches proposées">
          {branches.map(branch => <li key={branch.id}><button type="button" className={`${styles.branch} ${liveSuggestion?.scenarioId === branch.id ? styles.suggestedBranch : ""}`} data-testid={`scenario-node-${branch.id}`} data-suggested={liveSuggestion?.scenarioId === branch.id} aria-label={branch.name} aria-describedby={`branch-condition-${branch.id}`} disabled={locked} onClick={() => selectBranch(branch.id)}><span className={styles.branchHeading}><strong>{branch.name}</strong>{liveSuggestion?.scenarioId === branch.id ? <span className={styles.suggestionBadge}>Suggéré</span> : <ArrowRight size={15} aria-hidden="true" />}</span><span id={`branch-condition-${branch.id}`} className={styles.branchCondition} title={branch.conditions}>{branch.conditions}</span></button></li>)}
        </ul> : <div className={styles.terminalBranch}><Check size={23} aria-hidden="true" /><h3>Conclure l’échange</h3><p>Consignez le résultat et la suite convenue.</p><button className={styles.closeAction} type="button" onClick={onReview}>Passer à la clôture <ArrowRight size={14} aria-hidden="true" /></button></div>}
      </div>

      <footer className={styles.reactionFooter}>
        {alternatives.length ? <details className={styles.palette} open={paletteOpen} onToggle={event => setPaletteOpen(event.currentTarget.open)} onKeyDown={event => { if (event.key === "Escape") { event.preventDefault(); setPaletteOpen(false); event.currentTarget.querySelector("summary")?.focus(); } }} data-testid="call-other-scenarios">
          <summary><Search size={14} aria-hidden="true" /> Autres scénarios · {alternatives.length} <ChevronDown size={12} aria-hidden="true" /></summary>
          <div className={styles.palettePanel}><label><span>Chercher une réaction</span><input type="search" aria-label="Chercher une réaction" placeholder="Budget, e-mail, rappel…" value={query} onChange={event => setQuery(event.target.value)} /></label><div className={styles.paletteChoices}>{matchingAlternatives.length ? matchingAlternatives.map(item => <button key={item.id} type="button" className={styles.paletteChoice} data-testid={`scenario-node-${item.id}`} data-suggested={liveSuggestion?.scenarioId === item.id} aria-label={item.name} title={item.conditions} disabled={locked} onClick={() => selectBranch(item.id)}><span>{item.name}</span><ArrowRight size={13} aria-hidden="true" /></button>) : <p>Aucune situation correspondante.</p>}</div></div>
        </details> : null}
        {onRequestSuggestion ? <div className={styles.assistanceTools}><div className={styles.assistanceActions}><button type="button" className={styles.assistAction} aria-label="Proposer un scénario" disabled={locked || aiBusy || Boolean(session.pinnedPhrase)} onClick={() => onRequestSuggestion("rules")}>{aiBusy ? <LoaderCircle size={13} className={styles.spin} aria-hidden="true" /> : <Sparkles size={13} aria-hidden="true" />}Repérer la réaction</button><button type="button" className={styles.assistAction} aria-label="Reformuler avec l’IA" disabled={locked || aiBusy || !aiConfigured || Boolean(session.pinnedPhrase)} title={aiConfigured ? "Adapter la formulation au contexte" : "La génération IA doit être activée dans la configuration du CRM"} onClick={() => onRequestSuggestion("ai")}>Adapter la réponse</button></div><div className={styles.assistanceMeta}>{onAutoSuggestChange ? <label className={styles.automatic}><input type="checkbox" checked={autoSuggest} disabled={locked} aria-label="Proposer automatiquement un scénario après mise à jour de la transcription" onChange={event => onAutoSuggestChange(event.target.checked)} /><span>Suggestions automatiques</span></label> : null}<span className={styles.assistanceStatus} role="status" data-testid="call-assistance-status">{assistanceStatus}</span></div></div> : null}
      </footer>
    </section>

    {notesSlot ? <div className={styles.notesSlot} data-testid="call-notes-slot">{notesSlot}</div> : null}
  </section>;
}
