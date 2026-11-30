'use client';

import { useEffect, useState, useRef, useCallback } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';
import {
  getCase, updateCase, addCaseComment, getClients, createClientDoc,
  type CaseDoc, type ClientDoc,
} from '@/lib/firestore';
import {
  saveDocumentToStorage, getUserDocuments, getCaseDocuments, updateDocumentMeta, watchCaseDocuments,
  type DocumentRecord,
} from '@/lib/storage-client';
import AppHeader from '@/components/layout/AppHeader';
import CaseAssignees from '@/components/orgs/CaseAssignees';
import { Button } from '@/components/ui/Button';
import type { Timestamp } from 'firebase/firestore';
import type { OcrPdfProgress } from '@/lib/ocr-pdf-client';
import SignaturePanel from '@/components/signatures/SignaturePanel';
import SignDocumentSheet from '@/components/signatures/SignDocumentSheet';
import { canSendForSignature } from '@/lib/signatures/eligibility';
import { canUseDocusign } from '@/lib/docusign/config';
import { inferOrigin, statusChip } from '@/components/documents/helpers';
import MicrosoftImportFlow from '@/components/integrations/MicrosoftImportFlow';
import { canUseMicrosoft } from '@/lib/integrations/microsoft/config';
import { useImportJobs } from '@/contexts/ImportJobsContext';
import { FileTypeIcon } from '@/components/ui/FileTypeIcon';
import DocViewerModal from '@/components/documents/DocViewerModal';
import { ArrowRight, CalendarDays, FilePenLine, ListChecks, MessageSquare, Sparkle, TriangleAlert } from 'lucide-react';
import CaseAgentPanel, { type CaseAgentPanelHandle } from '@/components/cases/CaseAgentPanel';
import ClientAssign, { newClientFrom, newClientPayload, type ClientAssignment } from '@/components/clients/ClientAssign';
import { confidentMatch } from '@/lib/clients/match';
import { askPrompt, generateHref, nextStepsFor } from '@/lib/cases/next-steps';
import { escritoByValue } from '@/lib/escritos-catalog';

// ── Constants ──────────────────────────────────────────────────────

const STATUS_OPTIONS = [
  { value: 'active',   label: 'Activo' },
  { value: 'urgent',   label: 'Urgente' },
  { value: 'closed',   label: 'Cerrado' },
  { value: 'archived', label: 'Archivado' },
] as const;

const STATUS_STYLE: Record<string, string> = {
  active:   'bg-success-subtle text-success-text border-status-a-tiempo-border',
  urgent:   'bg-danger-subtle text-danger-text border-status-urgente-border',
  closed:   'bg-surface-raised text-text-muted border-border',
  archived: 'bg-bg text-text-muted border-border',
};

const TYPE_LABELS: Record<string, string> = {
  civil: 'Civil', laboral: 'Laboral', contractual: 'Contractual',
  familia: 'Familia', penal: 'Penal', sucesoral: 'Sucesoral', otro: 'Otro',
};

const STRATEGY_LABEL: Record<string, string> = {
  'text-pdf': 'PDF con texto', ocr: 'PDF escaneado (OCR)',
  txt: 'Texto plano', docx: 'Word', unsupported: 'Formato no soportado',
};


const MIN_USEFUL_CHARS = 150;

// ── Helpers ────────────────────────────────────────────────────────

function formatDate(ts: Timestamp | null | undefined): string {
  if (!ts) return '—';
  const secs = (ts as unknown as { seconds: number }).seconds ?? 0;
  return new Date(secs * 1000).toLocaleDateString('es-ES', {
    day: '2-digit', month: 'long', year: 'numeric',
  });
}

function formatDateTime(ts: Timestamp): string {
  const secs = (ts as unknown as { seconds: number }).seconds ?? 0;
  return new Date(secs * 1000).toLocaleString('es-ES', {
    day: '2-digit', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}

function formatBytes(bytes: number): string {
  if (bytes < 1024)        return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}


function usefulChars(text: string): number {
  return (text.match(/[a-zA-ZáéíóúÁÉÍÓÚñÑüÜ0-9]/g) ?? []).length;
}

async function extractPdfTextLayer(file: File): Promise<string> {
  const pdfjsLib = await import('pdfjs-dist/legacy/build/pdf.mjs');
  if (!pdfjsLib.GlobalWorkerOptions.workerSrc) {
    pdfjsLib.GlobalWorkerOptions.workerSrc =
      `https://unpkg.com/pdfjs-dist@5.4.296/legacy/build/pdf.worker.mjs`;
  }
  const ab  = await file.arrayBuffer();
  const pdf = await pdfjsLib.getDocument({ data: ab, verbosity: 0 }).promise;
  let text = '';
  for (let i = 1; i <= pdf.numPages; i++) {
    const page    = await pdf.getPage(i);
    const content = await page.getTextContent();
    text += (content.items as { str: string }[]).map(it => it.str).join(' ') + '\n';
  }
  return text;
}

// ── Component ──────────────────────────────────────────────────────

export default function CaseDetailPage() {
  const { user, userDoc } = useAppAuth();
  const { ownerKey } = useSpace();
  const params  = useParams<{ id: string }>() ?? { id: '' };
  const router  = useRouter();

  const [caseDoc,       setCaseDoc]       = useState<CaseDoc | null>(null);
  const agentRef = useRef<CaseAgentPanelHandle>(null);
  const agentSectionRef = useRef<HTMLElement>(null);
  const goToAgent = (text?: string) => {
    if (text) agentRef.current?.ask(text);
    agentSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  const [clients,       setClients]       = useState<ClientDoc[]>([]);
  const [loading,       setLoading]       = useState(true);
  const [saving,        setSaving]        = useState(false);
  const [notFound,      setNotFound]      = useState(false);

  // Comments
  const [commentText,   setCommentText]   = useState('');
  const [addingComment, setAddingComment] = useState(false);
  const [commentError,  setCommentError]  = useState('');
  // Full-screen viewer for the case's documents (‹ › moves through the list).
  const [viewing,       setViewing]       = useState<DocumentRecord | null>(null);

  // Document upload
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadMsg, setUploadMsg] = useState('');

  // Case documents (new documents collection)
  const [caseDocs, setCaseDocs] = useState<DocumentRecord[]>([]);
  const [sigOpen, setSigOpen] = useState<string | null>(null);
  const [signDoc, setSignDoc] = useState<DocumentRecord | null>(null);

  // Doc picker (Mis documentos)
  const [showDocPicker,    setShowDocPicker]    = useState(false);
  const [pickerDocs,       setPickerDocs]       = useState<DocumentRecord[]>([]);
  const [loadingPickerDocs,setLoadingPickerDocs]= useState(false);
  const [pickerDocSearch,  setPickerDocSearch]  = useState('');

  // F1: import from OneDrive / SharePoint straight into this case.
  const msEnabled = canUseMicrosoft(userDoc.plan, user);
  const [msImportOpen, setMsImportOpen] = useState(false);
  const importJobs = useImportJobs();
  const importsDone = (importJobs?.jobs ?? []).reduce((n, j) => n + (j.counts?.done ?? 0), 0);
  useEffect(() => {
    // Back from the Microsoft sign-in started here (?ms=connected&intent=import) → reopen the import.
    const q = new URLSearchParams(window.location.search);
    if (q.get('ms') === 'connected' && q.get('intent') === 'import') setMsImportOpen(true);
  }, []);
  useEffect(() => {
    // Live list: files still uploading from "Nuevo caso", imports and uploads from other tabs appear on their own.
    if (!params.id || !userDoc.uid) return;
    return watchCaseDocuments(ownerKey, params.id, setCaseDocs);
  }, [params.id, userDoc.uid]);
  void importsDone;

  // Client picker
  const [showClientPicker, setShowClientPicker] = useState(false);
  const [clientAssign,     setClientAssign]     = useState<ClientAssignment>({ kind: 'none' });
  const [clientError,      setClientError]      = useState('');
  const [savingClient,     setSavingClient]     = useState(false);

  useEffect(() => {
    if (!params.id) return;
    Promise.all([
      getCase(params.id),
      getClients(ownerKey),
      getCaseDocuments(ownerKey, params.id),
    ])
      .then(([c, cls, cdocs]) => {
        if (!c || c.userId !== ownerKey) { setNotFound(true); return; }
        setCaseDoc(c);
        setClients(cls);
        setCaseDocs(cdocs);
      })
      .catch(() => setNotFound(true))
      .finally(() => setLoading(false));
  }, [params.id, userDoc.uid]);

  const handleStatusChange = async (status: string) => {
    if (!caseDoc) return;
    setSaving(true);
    try {
      await updateCase(caseDoc.id, { status: status as CaseDoc['status'] });
      setCaseDoc(prev => prev ? { ...prev, status: status as CaseDoc['status'] } : prev);
    } catch {}
    setSaving(false);
  };

  const handleAddComment = async () => {
    if (!commentText.trim() || !caseDoc) return;
    setAddingComment(true);
    try {
      await addCaseComment(caseDoc.id, commentText.trim());
      const updated = await getCase(caseDoc.id);
      if (updated) setCaseDoc(updated);
      setCommentText('');
      setCommentError('');
    } catch (err) {
      console.error('[case] comment', err);
      setCommentError('No se pudo guardar el comentario. Inténtalo de nuevo.');
    }
    setAddingComment(false);
  };

  const handleFileUpload = useCallback(async (files: FileList | null) => {
    if (!files || !files.length || !caseDoc) return;
    setUploading(true);
    setUploadMsg('');
    const arr = Array.from(files);
    try {
      for (const file of arr) {
        const nameLc = file.name.toLowerCase();
        let text = '';
        let strategy = 'unsupported';

        if (nameLc.endsWith('.txt') || nameLc.endsWith('.md') || file.type.startsWith('text/')) {
          text = await file.text(); strategy = 'txt';
        } else if (nameLc.endsWith('.pdf') || file.type === 'application/pdf') {
          try {
            const t = await extractPdfTextLayer(file);
            if (usefulChars(t) >= MIN_USEFUL_CHARS) { text = t; strategy = 'text-pdf'; }
            else {
              const { extractTextFromPdfWithOcr } = await import('@/lib/ocr-pdf-client');
              text = await extractTextFromPdfWithOcr(file, (_p: OcrPdfProgress) => {});
              strategy = 'ocr';
            }
          } catch { strategy = 'text-pdf'; }
        } else if (nameLc.endsWith('.docx')) {
          strategy = 'docx';
        }

        const record = await saveDocumentToStorage({
          userId: ownerKey,
          plan:   userDoc.plan ?? 'Abogados',
          blob:   file,
          name:   file.name,
          caseId: caseDoc.id,
          source: 'uploaded',
        });

        // Embed for RAG
        if (text) {
          const idToken = await user.getIdToken();
          fetch('/api/documents/embed', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
            body: JSON.stringify({ docId: record.id, text }),
          }).catch(() => {});
        }

        setCaseDocs(prev => [record, ...prev]);
      }
      setUploadMsg(`${arr.length} archivo${arr.length !== 1 ? 's' : ''} subido${arr.length !== 1 ? 's' : ''}`);
      setTimeout(() => setUploadMsg(''), 4000);
    } catch (err) {
      setUploadMsg('Error al subir el archivo.');
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  }, [caseDoc, user, userDoc]);

  const openDocPicker = async () => {
    setShowDocPicker(true);
    if (pickerDocs.length) return;
    setLoadingPickerDocs(true);
    try { setPickerDocs(await getUserDocuments(ownerKey)); }
    catch { /* ignore */ }
    setLoadingPickerDocs(false);
  };

  const handlePickDoc = async (doc: DocumentRecord) => {
    if (!caseDoc) return;
    setShowDocPicker(false);
    setUploading(true);
    setUploadMsg('');
    try {
      await updateDocumentMeta(doc.id, { caseId: caseDoc.id });
      setCaseDocs(prev => [{ ...doc, caseId: caseDoc.id }, ...prev.filter(d => d.id !== doc.id)]);
      setUploadMsg('Documento vinculado');
      setTimeout(() => setUploadMsg(''), 4000);
    } catch {
      setUploadMsg('Error al vincular el documento.');
    } finally {
      setUploading(false);
    }
  };

  const handleLinkClient = async (client: ClientDoc) => {
    if (!caseDoc) return;
    setSavingClient(true);
    const label = client.company || client.name;
    await updateCase(caseDoc.id, { client: label, clientId: client.id });
    setCaseDoc(prev => prev ? { ...prev, client: label, clientId: client.id } : prev);
    setSavingClient(false);
    setShowClientPicker(false);
  };

  /** Open the picker; with no client linked, propose the case's client name (match it, or create it). */
  const openClientPicker = () => {
    setClientError('');
    const name = caseDoc?.clientId ? '' : (caseDoc?.client ?? '').trim();
    const m = name ? confidentMatch(name, clients) : null;
    setClientAssign(m ? { kind: 'existing', client: m, auto: true } : name ? { kind: 'new', data: newClientFrom(name), proposed: true } : { kind: 'none' });
    setShowClientPicker(true);
  };

  const saveClientAssign = async () => {
    if (!caseDoc) return;
    setClientError('');
    if (clientAssign.kind === 'none') return setClientError('Elige un cliente o crea uno nuevo.');
    if (clientAssign.kind === 'new' && !clientAssign.data.displayName.trim()) return setClientError('Indica el nombre del nuevo cliente.');
    try {
      setSavingClient(true);
      const client = clientAssign.kind === 'existing' ? clientAssign.client : await createClientDoc(ownerKey, newClientPayload(clientAssign.data));
      if (clientAssign.kind === 'new') setClients(cs => [client, ...cs]);
      await handleLinkClient(client);
    } catch {
      setClientError('No se pudo guardar el cliente. Inténtalo de nuevo.');
      setSavingClient(false);
    }
  };

  const handleUnlinkClient = async () => {
    if (!caseDoc) return;
    setSavingClient(true);
    await updateCase(caseDoc.id, { clientId: undefined, client: '' });
    setCaseDoc(prev => prev ? { ...prev, clientId: undefined, client: '' } : prev);
    setSavingClient(false);
  };

  if (loading) {
    return (
      <div className="flex flex-col h-full">
        <AppHeader title="Caso" />
        <div className="flex-1 flex items-center justify-center">
          <div className="h-6 w-6 rounded-full border-2 border-accent border-t-transparent animate-spin" />
        </div>
      </div>
    );
  }

  if (notFound || !caseDoc) {
    return (
      <div className="flex flex-col h-full">
        <AppHeader title="Caso no encontrado" />
        <div className="flex-1 flex flex-col items-center justify-center gap-4">
          <p className="text-small text-text-muted">Este caso no existe o no tienes acceso.</p>
          <Link href="/cases" className="text-accent-text text-small hover:underline">← Volver a casos</Link>
        </div>
      </div>
    );
  }

  const { assessment, comments } = caseDoc;
  const linkedClient = caseDoc.clientId ? clients.find(c => c.id === caseDoc.clientId) : null;

  const INPUT = 'w-full bg-bg border border-border rounded-lg px-3 py-2 text-small font-sans text-text  focus:border-accent-border';

  return (
    <div className="flex flex-col h-full">
      <AppHeader
        title={caseDoc.title}
        subtitle={`${caseDoc.ref}${caseDoc.client ? ` · ${caseDoc.client}` : ''}`}
        actions={
          <div className="flex items-center gap-2">
            <button type="button" onClick={() => goToAgent()}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-accent-subtle border border-accent-border text-accent-text text-caption font-sans font-medium hover:bg-accent-subtle transition-colors">
              <Sparkle size={14} aria-hidden />
              Consultar con IA
            </button>
            <button onClick={() => router.push('/cases')} className="px-3 py-1.5 rounded-lg text-caption font-sans text-text-muted hover:text-text hover:bg-surface-muted transition-colors">
              ← Casos
            </button>
          </div>
        }
      />

      <div className="flex-1 overflow-y-auto p-4 md:p-6">
        <div className="max-w-4xl mx-auto space-y-5">

          {/* ── Empresa: who works on this case (owner/admin assign; scope "Solo casos asignados") ── */}
          {caseDoc.orgId && <CaseAssignees caseId={caseDoc.id} assignees={caseDoc.assignees ?? []} />}

          {/* ── Case info ─────────────────────────────────── */}
          <div className="bg-surface border border-border rounded-xl p-5">
            <div className="flex flex-wrap items-start gap-4 mb-5">
              <div className="flex-1 min-w-0">
                <h2 className="font-display text-h3 text-text-heading leading-snug">{caseDoc.title}</h2>
                <p className="text-caption text-text-muted mt-1">{caseDoc.ref}</p>
              </div>
              <select
                value={caseDoc.status}
                onChange={e => handleStatusChange(e.target.value)}
                disabled={saving}
                className={`px-2.5 py-1 rounded-lg text-caption font-sans font-medium border cursor-pointer  ${STATUS_STYLE[caseDoc.status]} bg-transparent`}
              >
                {STATUS_OPTIONS.map(o => (
                  <option key={o.value} value={o.value} className="bg-surface text-text">{o.label}</option>
                ))}
              </select>
            </div>

            <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
              <div>
                <p className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-1">Tipo</p>
                <p className="text-small text-text">{TYPE_LABELS[caseDoc.type] ?? caseDoc.type}</p>
              </div>
              <div>
                <p className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-1">Cliente</p>
                <div className="flex items-center gap-2 flex-wrap">
                  {linkedClient ? (
                    <Link href={`/clients?cliente=${encodeURIComponent(linkedClient.id)}`} className="text-small text-accent-text hover:underline">{linkedClient.company || linkedClient.name}</Link>
                  ) : caseDoc.client ? (
                    <span className="text-small text-text">{caseDoc.client}</span>
                  ) : (
                    <span className="text-small text-text-muted">—</span>
                  )}
                  <button
                    onClick={() => (showClientPicker ? setShowClientPicker(false) : openClientPicker())}
                    className="text-caption text-text-muted hover:text-accent-text transition-colors"
                  >
                    {linkedClient ? '↔ cambiar' : caseDoc.client ? 'vincular a un cliente' : '+ vincular'}
                  </button>
                  {linkedClient && (
                    <button onClick={handleUnlinkClient} className="text-caption text-text-muted hover:text-danger-text transition-colors">desvincular</button>
                  )}
                </div>
              </div>
              <div>
                <p className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-1">Vencimiento</p>
                <p className="text-small text-text">{formatDate(caseDoc.deadline)}</p>
              </div>
              <div>
                <p className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-1">Actualizado</p>
                <p className="text-small text-text">{formatDate(caseDoc.updatedAt)}</p>
              </div>
            </div>

            {/* Not linked: the case only has a name typed in — propose linking it (or creating the client). */}
            {!linkedClient && caseDoc.client && !showClientPicker && (
              <div className="mt-4 rounded-lg border border-accent-border bg-accent-subtle px-3 py-2 flex flex-wrap items-center gap-2">
                <p className="flex-1 min-w-[14rem] text-caption text-text">
                  «{caseDoc.client}» no está vinculado a ningún cliente: el caso no aparece en su ficha.
                </p>
                <button type="button" onClick={openClientPicker} className="text-caption font-medium text-accent-text hover:underline min-h-touch sm:min-h-0">
                  {confidentMatch(caseDoc.client, clients) ? 'Vincular al cliente existente' : 'Crear el cliente y vincularlo'}
                </button>
              </div>
            )}

            {/* Client picker */}
            {showClientPicker && (
              <div className="mt-4 pt-4 border-t border-border space-y-3">
                <ClientAssign clients={clients} value={clientAssign} onChange={a => { setClientAssign(a); setClientError(''); }} idPrefix="case-client" />
                {clientError && <p role="alert" className="text-caption text-danger-text">{clientError}</p>}
                <div className="flex justify-end gap-2">
                  <Button variant="ghost" size="sm" onClick={() => setShowClientPicker(false)}>Cancelar</Button>
                  <Button variant="accent" size="sm" loading={savingClient} onClick={saveClientAssign}>
                    {clientAssign.kind === 'new' ? 'Crear cliente y vincular' : 'Vincular'}
                  </Button>
                </div>
              </div>
            )}

            {caseDoc.notes && (
              <div className="mt-5 pt-5 border-t border-border">
                <p className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-2">Notas</p>
                <p className="text-small text-text whitespace-pre-wrap leading-relaxed">{caseDoc.notes}</p>
              </div>
            )}
          </div>

          {/* ── Next steps ────────────────────────────────── */}
          {(() => {
            const { steps, fromAnalysis } = nextStepsFor(caseDoc);
            return (
              <section aria-labelledby="case-next" className="bg-surface border border-accent-border rounded-xl overflow-hidden">
                <div className="px-5 py-4 border-b border-border">
                  <h3 id="case-next" className="flex items-center gap-2 text-small font-sans font-semibold text-text-heading"><ListChecks size={16} aria-hidden /> Próximos pasos</h3>
                  <p className="text-caption text-text-muted">
                    {fromAnalysis ? 'Propuestos por el análisis de los documentos del caso.' : `Habituales en un caso ${caseDoc.type}. Revisa cuáles aplican.`}
                    {' '}Los escritos se generan con los datos del caso y se guardan en él.
                  </p>
                </div>
                <ol className="divide-y divide-border">
                  {steps.map((st, i) => {
                    const esc = st.escrito ? escritoByValue(st.escrito) : null;
                    return (
                      <li key={i} className="px-5 py-3 flex flex-wrap items-start gap-3">
                        <span aria-hidden className="mt-0.5 w-6 h-6 rounded-full bg-accent-subtle text-accent-text text-caption font-semibold flex items-center justify-center flex-shrink-0">{i + 1}</span>
                        <div className="flex-1 min-w-[12rem]">
                          <p className="text-small text-text font-medium">
                            {st.titulo}{st.urgente && <span className="ml-2 px-1.5 py-0.5 rounded text-caption font-medium border bg-danger-subtle text-danger-text border-status-urgente-border">Urgente</span>}
                          </p>
                          {st.detalle && <p className="text-caption text-text-muted mt-0.5">{st.detalle}</p>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                          {esc && (
                            <Link href={generateHref(esc.value, caseDoc.id)}
                              className="inline-flex items-center gap-1.5 min-h-touch sm:min-h-0 px-3 py-1.5 rounded-lg bg-accent text-text-on-accent text-caption font-medium hover:bg-accent-hover">
                              <FilePenLine size={16} aria-hidden /> Generar {esc.label.toLowerCase()}
                            </Link>
                          )}
                          <button type="button" onClick={() => goToAgent(askPrompt(st))}
                            className="inline-flex items-center gap-1.5 min-h-touch sm:min-h-0 px-3 py-1.5 rounded-lg border border-border-strong text-caption text-text hover:bg-surface-muted">
                            <MessageSquare size={16} aria-hidden /> Preguntar a la IA
                          </button>
                        </div>
                      </li>
                    );
                  })}
                </ol>
                <div className="px-5 py-3 border-t border-border">
                  <Link href={`/tools/generacion?caseId=${encodeURIComponent(caseDoc.id)}`} className="inline-flex items-center gap-1 text-caption text-accent-text hover:underline">
                    Otro escrito para este caso <ArrowRight size={16} aria-hidden />
                  </Link>
                </div>
              </section>
            );
          })()}

          {/* ── Documents ─────────────────────────────────── */}
          <div className="bg-surface border border-border rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <h3 className="text-small font-sans font-semibold text-text-heading">Documentos adjuntos</h3>
              <div className="flex items-center gap-2">
                {uploadMsg && <span className={`text-caption ${uploadMsg.startsWith('Error') ? 'text-danger-text' : 'text-success-text'}`}>{uploadMsg}</span>}
                <input
                  ref={fileRef}
                  type="file"
                  accept=".pdf,.docx,.doc,.txt,.md"
                  multiple
                  className="hidden"
                  onChange={e => handleFileUpload(e.target.files)}
                />
                <button onClick={openDocPicker} className="text-caption text-text-muted hover:text-accent-text transition-colors">
                  Mis documentos
                </button>
                {msEnabled && (
                  <button onClick={() => setMsImportOpen(true)} className="text-caption text-text-muted hover:text-accent-text transition-colors">
                    OneDrive / SharePoint
                  </button>
                )}
                <Button
                  variant="accent"
                  size="sm"
                  loading={uploading}
                  onClick={() => fileRef.current?.click()}
                >
                  {uploading ? 'Subiendo...' : '+ Adjuntar'}
                </Button>
              </div>
            </div>
            {caseDocs.length === 0 ? (
              <div className="px-5 py-6 text-center">
                <p className="text-caption text-text-muted">Sin documentos adjuntos.</p>
              </div>
            ) : (
              <div className="divide-y divide-border">
                {caseDocs.map(d => {
                  const ext = (d.pdfDownloadUrl ? 'pdf' : d.type).toLowerCase();
                  return (
                    <div key={d.id}>
                    <div className="flex items-center gap-3 px-5 py-3">
                      <FileTypeIcon name={`f.${ext}`} size={20} className="flex-shrink-0 text-text-muted" />
                      <div className="flex-1 min-w-0">
                        <p className="text-caption font-sans font-medium text-text truncate">
                          <button type="button" onClick={() => setViewing(d)} title="Ver documento"
                            className="text-left hover:text-accent-text hover:underline">{d.name}</button>
                          {d.signatureStatus && (
                            <button onClick={() => setSigOpen(o => o === d.id ? null : d.id)} title="Ver firma"
                              className={`ml-2 px-1.5 py-0.5 rounded text-caption font-medium border align-middle ${statusChip(d).className}`}>
                              {statusChip(d).label}
                            </button>
                          )}
                        </p>
                        <p className="text-caption text-text-muted mt-0.5">
                          {ext.toUpperCase()} · {formatBytes(d.size)} · {d.source === 'generated' ? 'Generado' : inferOrigin(d)}
                        </p>
                      </div>
                      <div className="flex items-center gap-2 flex-shrink-0">
                        <button type="button" onClick={() => setViewing(d)} aria-label={`Ver ${d.name}`}
                          className="text-caption text-text-muted hover:text-accent-text transition-colors">Ver</button>
                        <a href={d.pdfDownloadUrl ?? d.downloadUrl} target="_blank" rel="noopener noreferrer" aria-label={`Descargar ${d.name}`}
                          className="text-caption text-text-muted hover:text-accent-text transition-colors">↓</a>
                        <button onClick={() => router.push(`/tools/analisis?docId=${d.id}`)}
                          className="text-caption text-text-muted hover:text-accent-text transition-colors">IA</button>
                        {canUseDocusign(userDoc.plan, user) && canSendForSignature(d) && (
                          <button onClick={() => setSignDoc(d)} title="Firmar y enviar"
                            className="text-caption text-text-muted hover:text-accent-text transition-colors">Firmar</button>
                        )}
                      </div>
                    </div>
                    {sigOpen === d.id && d.signatureRequestId && <SignaturePanel requestId={d.signatureRequestId} />}
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {msImportOpen && caseDoc && (
            <MicrosoftImportFlow
              returnTo={`/cases/${caseDoc.id}`}
              caseId={caseDoc.id}
              cases={[caseDoc]}
              clients={clients}
              onClose={() => setMsImportOpen(false)}
            />
          )}
          {signDoc && (
            <SignDocumentSheet doc={signDoc} clients={clients} cases={caseDoc ? [caseDoc] : []} onClose={() => setSignDoc(null)} />
          )}

          {/* ── Comments ──────────────────────────────────── */}
          <div className="bg-surface border border-border rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-border">
              <h3 className="text-small font-sans font-semibold text-text-heading">Comentarios</h3>
            </div>
            <div className="px-5 py-4 space-y-3">
              <textarea
                rows={3}
                value={commentText}
                onChange={e => setCommentText(e.target.value)}
                placeholder="Añade una nota o comentario al caso..."
                className="w-full bg-bg border border-border rounded-lg px-3 py-2 text-small font-sans text-text  focus:border-accent-border resize-none leading-relaxed"
              />
              <div className="flex items-center justify-end gap-3">
                {commentError && <p role="alert" className="text-caption text-danger-text mr-auto">{commentError}</p>}
                <Button
                  variant="accent"
                  size="sm"
                  loading={addingComment}
                  disabled={!commentText.trim()}
                  onClick={handleAddComment}
                >
                  Añadir comentario
                </Button>
              </div>
            </div>
            {comments && comments.length > 0 && (
              <div className="divide-y divide-border border-t border-border">
                {[...comments].reverse().map((c, i) => (
                  <div key={i} className="px-5 py-3">
                    <p className="text-caption text-text whitespace-pre-wrap leading-relaxed">{c.text}</p>
                    <p className="text-caption text-text-muted mt-1.5">
                      {c.createdAt ? formatDateTime(c.createdAt) : 'Ahora'}
                    </p>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── AI Assessment ──────────────────────────────── */}
          {assessment && (
            <div className="space-y-3">
              <h3 className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted">Assessment de documentos</h3>
              <div className="bg-surface border border-border rounded-xl p-5">
                <p className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-2">Resumen ejecutivo</p>
                <p className="text-small text-text leading-relaxed">{assessment.resumen}</p>
                {assessment.partes.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {assessment.partes.map((p, i) => (
                      <span key={i} className="px-2 py-0.5 rounded-full bg-surface-raised border border-border text-caption text-text-muted">{p}</span>
                    ))}
                  </div>
                )}
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {assessment.riesgos.length > 0 && (
                  <div className="bg-danger-subtle border border-status-urgente-border rounded-xl p-5">
                    <p className="text-label font-sans font-semibold uppercase tracking-widest text-danger-text mb-3 flex items-center gap-1.5"><TriangleAlert size={14} aria-hidden /> Riesgos y puntos de atención</p>
                    <ul className="space-y-2">{assessment.riesgos.map((r, i) => (
                      <li key={i} className="flex items-start gap-2"><span className="text-danger-text mt-0.5 flex-shrink-0 text-caption">•</span><span className="text-caption text-danger-text leading-snug">{r}</span></li>
                    ))}</ul>
                  </div>
                )}
                {assessment.puntosClave.length > 0 && (
                  <div className="bg-accent-subtle border border-accent-border rounded-xl p-5">
                    <p className="text-label font-sans font-semibold uppercase tracking-widest text-accent-text mb-3 flex items-center gap-1.5"><Sparkle size={14} aria-hidden /> Puntos jurídicos clave</p>
                    <ul className="space-y-2">{assessment.puntosClave.map((p, i) => (
                      <li key={i} className="flex items-start gap-2"><span className="text-accent-text mt-0.5 flex-shrink-0 text-caption">•</span><span className="text-caption text-text leading-snug">{p}</span></li>
                    ))}</ul>
                  </div>
                )}
              </div>
              {assessment.fechasClave.length > 0 && (
                <div className="bg-surface border border-border rounded-xl p-5">
                  <p className="text-label font-sans font-semibold uppercase tracking-widest text-text-muted mb-3 flex items-center gap-1.5"><CalendarDays size={14} aria-hidden /> Fechas y plazos relevantes</p>
                  <ul className="space-y-1.5">{assessment.fechasClave.map((f, i) => (
                    <li key={i} className="text-caption text-text">• {f}</li>
                  ))}</ul>
                </div>
              )}
            </div>
          )}

          {/* ── Conversations: the agent inside the case ──── */}
          <section ref={agentSectionRef} id="ia" aria-labelledby="case-ia" className="bg-surface border border-border rounded-xl overflow-hidden scroll-mt-4">
            <div className="px-5 py-4 border-b border-border flex items-center justify-between">
              <h3 id="case-ia" className="text-small font-sans font-semibold text-text-heading">Conversaciones con IA</h3>
              <span className="text-caption text-text-muted">Con el contexto y los documentos del caso</span>
            </div>
            <CaseAgentPanel ref={agentRef} user={user} userDoc={userDoc} caseDoc={caseDoc} caseDocs={caseDocs} />
          </section>

        </div>
      </div>

      {viewing && (
        <DocViewerModal doc={viewing} list={caseDocs} onNavigate={setViewing} onClose={() => setViewing(null)} />
      )}

      {/* ── Mis documentos picker modal ─────────────────────── */}
      {showDocPicker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-black/60" onClick={() => setShowDocPicker(false)} />
          <div className="relative bg-surface border border-border rounded-2xl p-5 w-full max-w-md shadow-xl space-y-3">
            <h2 className="font-sans font-semibold text-body-sm text-text-heading">Vincular documento existente</h2>
            <p className="text-caption text-text-muted -mt-1">El documento se vinculará a este caso sin volver a subirse.</p>
            <input
              className={INPUT}
              placeholder="Buscar..."
              value={pickerDocSearch}
              onChange={e => setPickerDocSearch(e.target.value)}
            />
            <div className="space-y-1 max-h-72 overflow-y-auto">
              {loadingPickerDocs && (
                <div className="py-6 flex justify-center">
                  <div className="h-5 w-5 rounded-full border-2 border-accent border-t-transparent animate-spin" />
                </div>
              )}
              {!loadingPickerDocs && pickerDocs.filter(d => !pickerDocSearch || d.name.toLowerCase().includes(pickerDocSearch.toLowerCase())).length === 0 && (
                <p className="text-caption text-text-muted py-6 text-center">Sin documentos guardados.</p>
              )}
              {pickerDocs
                .filter(d => !pickerDocSearch || d.name.toLowerCase().includes(pickerDocSearch.toLowerCase()))
                .map(d => (
                  <button key={d.id} onClick={() => handlePickDoc(d)}
                    className="w-full text-left px-3 py-2.5 rounded-lg bg-bg border border-border hover:border-accent-border transition-colors">
                    <p className="text-caption font-medium text-text truncate">{d.name}</p>
                    <p className="text-label text-text-muted uppercase mt-0.5">{d.type}</p>
                  </button>
                ))}
            </div>
            <div className="flex justify-end pt-1">
              <Button variant="ghost" size="sm" onClick={() => setShowDocPicker(false)}>Cerrar</Button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
