'use client';

import { Suspense, useEffect, useMemo, useRef, useState, useCallback } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useAppAuth } from '@/contexts/AppAuthContext';
import { useSpace } from '@/contexts/SpaceContext';
import { useDocumentsWorkspace } from '@/contexts/DocumentsWorkspaceContext';
import {
  uploadDocument, updateDocumentMeta, deleteDocumentRecord, getDocumentById,
  type DocumentRecord,
} from '@/lib/storage-client';
import AppHeader from '@/components/layout/AppHeader';
import { Button } from '@/components/ui/Button';
import DocFiltersBar, { type SearchScope } from '@/components/documents/DocFiltersBar';
import DocTable, { type DocAction, type FolderAction, type FolderRow } from '@/components/documents/DocTable';
import DocPreviewPanel from '@/components/documents/DocPreviewPanel';
import DocViewerModal from '@/components/documents/DocViewerModal';
import Breadcrumb from '@/components/documents/Breadcrumb';
import FolderDialogs from '@/components/documents/FolderDialogs';
import { IconFolder } from '@/components/documents/FolderTree';
import { LinkCaseModal, LinkClientModal, DeleteConfirmModal } from '@/components/documents/modals';
import {
  EMPTY_FILTERS, activeFilterCount, applyFilters, getClientForDoc, sortDocs, tsSeconds,
  type DocFilters, type SortCol, type SortDir,
} from '@/components/documents/helpers';
import {
  ROOT_LOCATION, SMART_VIEWS, isFileDrag, parseLocation, type DragPayload,
} from '@/components/documents/workspace';
import {
  childrenOf, effectiveFolderId, folderPathLabel, planAutoOrganize,
} from '@/lib/folders/tree';
import { sanitizeFolderName } from '@/lib/folders/types';
import { canUseMicrosoft } from '@/lib/integrations/microsoft/config';
import { microsoftInfo } from '@/lib/integrations/microsoft/client';
import MicrosoftImportFlow from '@/components/integrations/MicrosoftImportFlow';
import { canUseDocusign } from '@/lib/docusign/config';
import { takeSignResume, watchSignatureStatuses, type LiveSignature } from '@/lib/signatures/client';
import { canSendForSignature } from '@/lib/signatures/eligibility';
import SignDocumentSheet from '@/components/signatures/SignDocumentSheet';
import ContractConfirmSheet from '@/components/contracts/ContractConfirmSheet';
import { ANALYZABLE_TYPES } from '@/components/contracts/ContractCard';
import { canUseContracts } from '@/lib/contracts/config';
import { analyzeAsContract, watchContract } from '@/lib/contracts/client';
import { madridToday, nextContractEvent } from '@/lib/contracts/dates';
import type { Contract } from '@/lib/contracts/types';
import LegalCheckRunner, { type CheckTarget } from '@/components/legal/LegalCheckRunner';
import { X } from 'lucide-react';

async function triggerEmbed(docId: string, idToken: string) {
  fetch('/api/documents/embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${idToken}` },
    body: JSON.stringify({ docId }),
  }).catch(() => {});
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
const AUTO_ORGANIZE_DISMISSED = 'avocat:autoOrganizeDismissed';

export default function DocumentsPage() {
  // useSearchParams needs a Suspense boundary (same pattern as /tools/analisis).
  return (
    <Suspense fallback={
      <div className="flex items-center justify-center h-40">
        <div className="h-6 w-6 rounded-full border-2 border-accent border-t-transparent animate-spin" />
      </div>
    }>
      <DocumentsView />
    </Suspense>
  );
}

function DocumentsView() {
  const { user, userDoc } = useAppAuth();
  const { ownerKey } = useSpace();
  const router = useRouter();
  const searchParams = useSearchParams();
  const ws = useDocumentsWorkspace();
  const { docs, setDocs, folders, foldersById, cases, clients, loading, enabled, currentFolderId } = ws;

  // ── Location (URL is the source of truth; published to the Sidebar tree) ──
  const searchKey = searchParams?.toString() ?? '';
  const location = useMemo(
    () => (enabled ? parseLocation(new URLSearchParams(searchKey)) : ROOT_LOCATION),
    [enabled, searchKey],
  );
  const { setLocation } = ws;
  useEffect(() => { setLocation(location); }, [location, setLocation]);

  const [error, setError] = useState('');

  // Live DocuSign status (Phase 3): the webhook updates signature_requests; chips follow it here.
  const docusignOn = canUseDocusign(userDoc.plan, user);
  const [sigMap, setSigMap] = useState<Map<string, LiveSignature> | null>(null);
  const fetchedSigned = useRef(new Set<string>());
  useEffect(() => {
    if (!docusignOn) return;
    return watchSignatureStatuses(ownerKey, setSigMap);
  }, [docusignOn, user.uid]);
  useEffect(() => {
    if (!sigMap) return;
    const differs = (d: DocumentRecord) => {
      const s = sigMap.get(d.id);
      return !!s && (s.status !== d.signatureStatus || s.requestId !== d.signatureRequestId);
    };
    if (docs.some(differs)) {
      setDocs(prev => prev.map(d => {
        const s = sigMap.get(d.id);
        return s ? { ...d, signatureStatus: s.status, signatureRequestId: s.requestId } : d;
      }));
    }
    // Phase 4: the signed PDF is created server-side — add it to the list as soon as it's filed.
    const known = new Set(docs.map(d => d.id));
    sigMap.forEach(s => {
      const id = s.signedDocumentId;
      if (!id || known.has(id) || fetchedSigned.current.has(id)) return;
      fetchedSigned.current.add(id);
      getDocumentById(id).then(rec => {
        if (rec) setDocs(prev => prev.some(d => d.id === rec.id) ? prev : [rec, ...prev]);
      }).catch(() => fetchedSigned.current.delete(id));
    });
  }, [sigMap, docs, setDocs]);

  // Phase 5a: "Firmar y enviar" for saved documents. Back from connecting DocuSign (?ds=…), the
  // sheet reopens for the document parked by SignAndSendSheet.
  type Party = { name: string; email: string };
  const [signTarget, setSignTarget] = useState<{ doc: DocumentRecord; counterparty?: Party; signers?: Party[]; cc?: Party[] } | null>(null);
  const canSign = useCallback((d: DocumentRecord) => docusignOn && canSendForSignature(d), [docusignOn]);

  // F0: contracts — "Analizar como contrato" and the confirmation sheet.
  const contractsOn = canUseContracts(userDoc.plan, user);
  const [contractSheet, setContractSheet] = useState<Contract | null>(null);
  const [contractNotice, setContractNotice] = useState<{ docId: string; text: string } | null>(null);
  const canContract = useCallback((d: DocumentRecord) =>
    contractsOn && d.kind !== 'certificate' && !d.signedFromDocumentId && ANALYZABLE_TYPES.has((d.type ?? '').toLowerCase()), [contractsOn]);
  /** Reflect a saved contract on the local row (badge, "Contratos por vencer") without a reload. */
  const applyContract = useCallback((c: Contract) => {
    setDocs(prev => prev.map(d => d.id !== c.documentId ? d : {
      ...d, contractId: c.id, contractConfirmed: c.confirmedByUser, contractLifecycle: c.lifecycle,
      contractNextDate: nextContractEvent(c.dates, madridToday())?.date ?? null,
    }));
  }, [setDocs]);
  // F2: "Revisar cambios legales" for the selected NDAs (confirmed contracts only).
  const [legalTargets, setLegalTargets] = useState<CheckTarget[] | null>(null);
  const openContract = useCallback(async (doc: DocumentRecord) => {
    if (!user) return;
    setContractNotice({ docId: doc.id, text: doc.contractId ? 'Abriendo el contrato…' : 'Leyendo el contrato…' });
    try {
      const c = doc.contractId
        ? await new Promise<Contract | null>(res => { const off = watchContract(doc.contractId!, x => { off(); res(x); }); })
        : null;
      const contract = c ?? await analyzeAsContract(user, doc.id);
      applyContract(contract);
      setContractSheet(contract);
      setContractNotice(null);
    } catch (e) {
      setContractNotice({ docId: doc.id, text: (e as Error).message || 'No se pudo analizar el documento.' });
    }
  }, [user, applyContract]);
  useEffect(() => {
    const ds = new URLSearchParams(searchKey).get('ds');
    if (!ds) return;
    const resume = takeSignResume();
    if (ds === 'connected' && resume) {
      getDocumentById(resume.documentId).then(rec => {
        if (rec) setSignTarget({ doc: rec, counterparty: resume.counterparty, signers: resume.signers, cc: resume.cc });
      }).catch(() => {});
    } else if (ds !== 'connected') {
      ws.notify({ kind: 'ok', text: ds === 'cancelled' ? 'Conexión con DocuSign cancelada' : 'No pudimos conectar con DocuSign' });
    }
    router.replace('/documents');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchKey]);

  // F3 "Ver documento" from /notifications: /documents?doc=<id> opens its preview once loaded.
  useEffect(() => {
    const id = new URLSearchParams(searchKey).get('doc');
    if (!id || loading) return;
    if (docs.some(d => d.id === id)) setPreviewId(id);
    router.replace('/documents');
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchKey, loading]);

  // Microsoft import (F1). After sign-in Microsoft returns here with ?ms=connected|cancelled|error.
  const msEnabled = canUseMicrosoft(userDoc.plan, user);
  const [msImportOpen, setMsImportOpen] = useState(false);
  const [msError, setMsError] = useState(false);
  const { notify } = ws;
  useEffect(() => {
    const params = new URLSearchParams(searchKey);
    const ms = params.get('ms');
    if (!ms) return;
    const intent = params.get('intent');
    if (ms === 'connected') {
      notify({ kind: 'ok', text: `Conectado como ${microsoftInfo(userDoc)?.email ?? 'Microsoft'}` });
      if (intent === 'import') setMsImportOpen(true);
    } else if (ms === 'cancelled') {
      notify({ kind: 'ok', text: 'Conexión cancelada' });
    } else if (ms === 'admin_granted') {
      notify({ kind: 'ok', text: 'Avocat ha sido aprobado. Ya puedes conectar tu cuenta.' });
    } else {
      setMsError(true);
    }
    params.delete('ms'); params.delete('intent');
    const rest = params.toString();
    router.replace(`/documents${rest ? `?${rest}` : ''}`);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once per arrival with ?ms
  }, [searchKey]);
  const currentHref = `/documents${searchKey ? `?${searchKey}` : ''}`;

  // View & sort
  const [sortCol, setSortCol] = useState<SortCol>('fecha');
  const [sortDir, setSortDir] = useState<SortDir>('desc');

  // Filters & search scope
  const [filters, setFilters] = useState<DocFilters>(EMPTY_FILTERS);
  const [scope, setScope] = useState<SearchScope>('folder');

  // ?cliente=<id> (from Clientes → "Ver en Documentos"): that client's documents, in every folder.
  const clienteParam = searchParams?.get('cliente') ?? '';
  useEffect(() => {
    if (!clienteParam) return;
    setFilters(f => ({ ...f, clientId: clienteParam }));
    setScope('all');
  }, [clienteParam]);

  // Selection (documents only) — cleared when the location changes
  const [selected, setSelected] = useState<Set<string>>(new Set());
  useEffect(() => { setSelected(new Set()); }, [searchKey, scope]);

  // Preview (by id, so moves/renames are reflected)
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [viewerId, setViewerId] = useState<string | null>(null);
  const previewDoc = previewId ? docs.find(d => d.id === previewId) ?? null : null;

  // Upload
  const fileRef   = useRef<HTMLInputElement>(null);
  const [uploading,  setUploading]  = useState(false);
  const [uploadToast, setUploadToast] = useState('');
  const [dragOver,   setDragOver]   = useState(false);
  const [addMenu,    setAddMenu]    = useState(false);

  // Modals
  const [modal, setModal] = useState<{
    type: 'link-case' | 'link-client' | 'delete';
    docs: DocumentRecord[];
  } | null>(null);

  // Indexing
  const [indexing, setIndexing] = useState(false);
  const [indexMsg, setIndexMsg] = useState('');

  // Auto-organize suggestion (per-viewer convenience → localStorage)
  const [organizeDismissed, setOrganizeDismissed] = useState(true);
  useEffect(() => {
    try { setOrganizeDismissed(localStorage.getItem(`${AUTO_ORGANIZE_DISMISSED}:${userDoc.uid}`) === '1'); }
    catch { setOrganizeDismissed(false); }
  }, [userDoc.uid]);
  const dismissOrganize = () => {
    setOrganizeDismissed(true);
    try { localStorage.setItem(`${AUTO_ORGANIZE_DISMISSED}:${userDoc.uid}`, '1'); } catch { /* ignore */ }
  };

  const { openDialog } = ws;
  const openNewFolder = useCallback(
    () => openDialog({ type: 'new-folder', parentId: currentFolderId }),
    [openDialog, currentFolderId],
  );

  // Shift+N → Nueva carpeta (ignored while typing)
  useEffect(() => {
    if (!enabled) return;
    const onKey = (e: KeyboardEvent) => {
      if (!e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.key.toLowerCase() !== 'n') return;
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (ws.dialog) return;
      e.preventDefault();
      openNewFolder();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [enabled, openNewFolder, ws.dialog]);

  // Outside-click close. Checks containment instead of relying on stopPropagation: in the App
  // Router React listens on `document` itself, so stopPropagation can't stop this listener.
  const addMenuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!addMenu) return;
    const close = (e: MouseEvent) => {
      if (!addMenuRef.current?.contains(e.target as Node)) setAddMenu(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, [addMenu]);

  // ── Upload (lands in the current folder) ───────────────────────

  const doUpload = useCallback(async (files: File[]) => {
    if (!files.length) return;
    setUploading(true);
    try {
      const activeCaseId = filters.caseId && filters.caseId !== '__none__' ? filters.caseId : undefined;
      const idToken = await user.getIdToken();
      let last: DocumentRecord | null = null;
      for (const file of files) {
        const record = await uploadDocument(ownerKey, file, activeCaseId ?? null, enabled ? currentFolderId : null);
        setDocs(prev => [record, ...prev]);
        triggerEmbed(record.id, idToken);
        last = record;
      }
      if (last) {
        setUploadToast(last.id);
        setTimeout(() => setUploadToast(''), 6000);
      }
    } catch { setError('Error al subir el documento.'); }
    finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  }, [user, userDoc.uid, filters.caseId, enabled, currentFolderId, setDocs]);

  const handleFileInput = (e: React.ChangeEvent<HTMLInputElement>) => {
    doUpload(Array.from(e.target.files ?? []));
  };

  const handleDrop = (e: React.DragEvent) => {
    if (!isFileDrag(e)) return;   // row drags are handled by folder/tree/breadcrumb targets
    e.preventDefault();
    setDragOver(false);
    doUpload(Array.from(e.dataTransfer.files ?? []));
  };

  // ── Sort ──────────────────────────────────────────────────────

  const handleSort = (col: SortCol) => {
    if (col === sortCol) setSortDir(d => d === 'asc' ? 'desc' : 'asc');
    else { setSortCol(col); setSortDir('desc'); }
  };

  // ── Derived: what this location shows ─────────────────────────

  const globalScope = enabled && location.kind === 'folder' && scope === 'all';
  const view = location.kind === 'view' ? SMART_VIEWS.find(v => v.id === location.view) ?? null : null;
  const otherFiltersActive = activeFilterCount({ ...filters, search: '' }) > 0;

  const docFolder = useCallback((d: DocumentRecord) => effectiveFolderId(d, foldersById), [foldersById]);

  const { baseDocs, folderRows, viewGroupLabel } = useMemo(() => {
    const search = filters.search.trim().toLowerCase();
    const countIn = (folderId: string) =>
      folders.filter(f => f.parentId === folderId).length + docs.filter(d => docFolder(d) === folderId).length;

    if (!enabled) return { baseDocs: docs, folderRows: [] as FolderRow[], viewGroupLabel: undefined };

    if (location.kind === 'view' && view) {
      if (view.id === 'casos') {
        if (!location.key) {
          const rows = cases
            .map(c => ({ c, n: docs.filter(d => d.caseId === c.id).length }))
            .filter(({ c, n }) => n > 0 && (!search || c.title.toLowerCase().includes(search)))
            .map(({ c, n }) => ({ id: c.id, name: c.title, itemCount: n, modified: c.updatedAt, virtual: true }));
          return { baseDocs: [], folderRows: rows, viewGroupLabel: undefined };
        }
        return {
          baseDocs: docs.filter(d => d.caseId === location.key),
          folderRows: [],
          viewGroupLabel: cases.find(c => c.id === location.key)?.title,
        };
      }
      if (view.id === 'clientes') {
        if (!location.key) {
          const rows = clients
            .map(c => ({ c, n: docs.filter(d => getClientForDoc(d, cases, clients)?.id === c.id).length }))
            .filter(({ c, n }) => n > 0 && (!search || c.name.toLowerCase().includes(search)))
            .map(({ c, n }) => ({ id: c.id, name: c.name, itemCount: n, modified: c.lastCaseDate, virtual: true }));
          return { baseDocs: [], folderRows: rows, viewGroupLabel: undefined };
        }
        return {
          baseDocs: docs.filter(d => getClientForDoc(d, cases, clients)?.id === location.key),
          folderRows: [],
          viewGroupLabel: clients.find(c => c.id === location.key)?.name,
        };
      }
      return { baseDocs: docs.filter(d => view.match!(d)), folderRows: [], viewGroupLabel: undefined };
    }

    if (globalScope) {
      const rows = search && !otherFiltersActive
        ? folders.filter(f => f.name.toLowerCase().includes(search)).map(f => ({
            id: f.id, name: f.name, itemCount: countIn(f.id), modified: f.updatedAt,
            path: folderPathLabel(f.parentId, foldersById),
          }))
        : [];
      return { baseDocs: docs, folderRows: rows, viewGroupLabel: undefined };
    }

    const rows = otherFiltersActive ? [] : childrenOf(folders, currentFolderId)
      .filter(f => !search || f.name.toLowerCase().includes(search))
      .map(f => ({ id: f.id, name: f.name, itemCount: countIn(f.id), modified: f.updatedAt }));
    return {
      baseDocs: docs.filter(d => docFolder(d) === currentFolderId),
      folderRows: rows,
      viewGroupLabel: undefined,
    };
  }, [enabled, location, view, docs, folders, foldersById, cases, clients, currentFolderId, globalScope, filters.search, otherFiltersActive, docFolder]);

  const filtered      = applyFilters(baseDocs, filters, cases, clients);
  const displayedDocs = sortDocs(filtered, sortCol, sortDir, cases, clients);
  const sortedFolderRows = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1;
    return [...folderRows].sort((a, b) => {
      if (sortCol === 'fecha') return (tsSeconds(a.modified) - tsSeconds(b.modified)) * dir;
      const byName = a.name.localeCompare(b.name, 'es', { sensitivity: 'base' });
      return sortCol === 'name' ? byName * dir : byName;
    });
  }, [folderRows, sortCol, sortDir]);

  const showPaths = globalScope || location.kind === 'view';
  const docPath = showPaths ? (d: DocumentRecord) => folderPathLabel(docFolder(d), foldersById) : undefined;

  const selectedDocs = displayedDocs.filter(d => selected.has(d.id));
  const uploadedDoc  = uploadToast ? docs.find(d => d.id === uploadToast) : null;

  const organizeGroups = useMemo(
    () => (enabled && folders.length === 0 && !organizeDismissed
      ? planAutoOrganize({ docs, cases, clients }, sanitizeFolderName) : []),
    [enabled, folders.length, organizeDismissed, docs, cases, clients],
  );
  const showOrganizeBanner = !loading && organizeGroups.length > 0 && location.kind === 'folder' && !currentFolderId;

  // ── Selection ────────────────────────────────────────────────

  const toggleSelect = (id: string) => setSelected(prev => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });

  const selectAll = () => {
    if (displayedDocs.every(d => selected.has(d.id))) setSelected(new Set());
    else setSelected(new Set(displayedDocs.map(d => d.id)));
  };

  // ── Actions ──────────────────────────────────────────────────

  const openMove = (payload: DragPayload) => ws.openDialog({ type: 'move', payload });

  const handleAction = (action: DocAction, doc: DocumentRecord) => {
    switch (action) {
      case 'sign':
        setSignTarget({ doc });
        break;
      case 'contract':
        openContract(doc);
        break;
      case 'preview':
        setPreviewId(prev => prev === doc.id ? null : doc.id);
        break;
      case 'view':
        setViewerId(doc.id);
        setPreviewId(doc.id);
        break;
      case 'move':
        openMove({ docIds: [doc.id], folderIds: [] });
        break;
      case 'link-case':
        setModal({ type: 'link-case', docs: [doc] });
        break;
      case 'link-client':
        setModal({ type: 'link-client', docs: [doc] });
        break;
      case 'rename':
        // name is pre-set on the doc object by DocTable
        updateDocumentMeta(doc.id, { name: doc.name }).then(() => {
          setDocs(prev => prev.map(d => d.id === doc.id ? { ...d, name: doc.name } : d));
        }).catch(() => {});
        break;
      case 'download':
        window.open(doc.pdfDownloadUrl ?? doc.downloadUrl, '_blank');
        break;
      case 'analyze':
        router.push(`/tools/analisis?docId=${doc.id}`);
        break;
      case 'delete':
        setModal({ type: 'delete', docs: [doc] });
        break;
    }
  };

  const openRow = (row: FolderRow) => {
    if (row.virtual && location.kind === 'view') ws.navigate({ kind: 'view', view: location.view, key: row.id });
    else ws.navigate({ kind: 'folder', folderId: row.id });
  };

  const handleFolderAction = (action: FolderAction, row: FolderRow) => {
    const folder = foldersById.get(row.id);
    if (action === 'open') return openRow(row);
    if (!folder) return;
    if (action === 'rename') ws.openDialog({ type: 'rename-folder', folder });
    if (action === 'move')   openMove({ docIds: [], folderIds: [folder.id] });
    if (action === 'delete') ws.openDialog({ type: 'delete-folder', folder });
  };

  const handleLinkCase = async (caseId: string | null) => {
    if (!modal) return;
    const docIds = modal.docs.map(d => d.id);
    await Promise.all(docIds.map(id => updateDocumentMeta(id, { caseId })));
    setDocs(prev => prev.map(d => docIds.includes(d.id) ? { ...d, caseId } : d));
    setModal(null);
    setSelected(new Set());
  };

  const handleLinkClient = async (clientId: string | null) => {
    if (!modal) return;
    const docIds = modal.docs.map(d => d.id);
    await Promise.all(docIds.map(id => updateDocumentMeta(id, { clientId })));
    setDocs(prev => prev.map(d => docIds.includes(d.id) ? { ...d, clientId } : d));
    setModal(null);
    setSelected(new Set());
  };

  const [deleting, setDeleting] = useState(false);
  const handleDelete = async () => {
    if (!modal) return;
    setDeleting(true);
    try {
      await Promise.all(modal.docs.map(d => deleteDocumentRecord(d.id, d.storagePath)));
      const deletedIds = new Set(modal.docs.map(d => d.id));
      setDocs(prev => prev.filter(d => !deletedIds.has(d.id)));
      if (previewId && deletedIds.has(previewId)) setPreviewId(null);
      setSelected(prev => { const next = new Set(prev); deletedIds.forEach(id => next.delete(id)); return next; });
      setModal(null);
    } catch { setError('Error al eliminar.'); }
    finally { setDeleting(false); }
  };

  const handleBulkLinkCase = () => { if (selectedDocs.length) setModal({ type: 'link-case', docs: selectedDocs }); };
  const handleBulkDelete   = () => { if (selectedDocs.length) setModal({ type: 'delete',    docs: selectedDocs }); };
  const handleBulkMove     = () => { if (selectedDocs.length) openMove({ docIds: selectedDocs.map(d => d.id), folderIds: [] }); };

  const handleBulkZip = async () => {
    const JSZip = (await import('jszip')).default;
    const zip   = new JSZip();
    await Promise.all(selectedDocs.map(async d => {
      try {
        const url  = d.pdfDownloadUrl ?? d.downloadUrl;
        const res  = await fetch(url);
        const blob = await res.blob();
        zip.file(d.name, blob);
      } catch { /* skip failed */ }
    }));
    const content = await zip.generateAsync({ type: 'blob' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(content);
    a.download = `documentos_${new Date().toISOString().slice(0,10)}.zip`;
    a.click();
    URL.revokeObjectURL(a.href);
  };

  const handleIndexAll = async () => {
    setIndexing(true); setIndexMsg('');
    try {
      const idToken = await user.getIdToken();
      const res  = await fetch('/api/documents/embed-all', { method: 'POST', headers: { Authorization: `Bearer ${idToken}` } });
      const data = await res.json() as { ok: boolean; embedded: number; failed: number };
      setIndexMsg(data.ok ? `${data.embedded} indexado${data.embedded !== 1 ? 's' : ''}` : 'Error al indexar.');
    } catch { setIndexMsg('Error de red.'); }
    finally  { setIndexing(false); }
  };

  // ── Header text ──────────────────────────────────────────────

  let subtitle: string;
  if (!enabled) {
    subtitle = `${displayedDocs.length}${docs.length !== displayedDocs.length ? ` de ${docs.length}` : ''} archivo${docs.length !== 1 ? 's' : ''}`;
  } else if (globalScope) {
    subtitle = `${plural(displayedDocs.length, 'archivo', 'archivos')} en todas las carpetas`;
  } else if (location.kind === 'view' && !location.key && view?.grouped) {
    subtitle = plural(sortedFolderRows.length, view.id === 'casos' ? 'caso' : 'cliente', view.id === 'casos' ? 'casos' : 'clientes');
  } else if (location.kind === 'view') {
    subtitle = plural(displayedDocs.length, 'archivo', 'archivos');
  } else {
    subtitle = `${plural(displayedDocs.length, 'archivo', 'archivos')} · ${plural(sortedFolderRows.length, 'carpeta', 'carpetas')}`;
  }

  const folderIsEmpty = enabled && location.kind === 'folder' && !globalScope && !!currentFolderId
    && baseDocs.length === 0 && childrenOf(folders, currentFolderId).length === 0;

  const emptyFolder = (
    <div className="flex flex-col items-center justify-center py-20 text-center px-4">
      <span className="text-text-muted mb-3"><IconFolder className="w-10 h-10" /></span>
      <p className="text-small text-text font-medium">Carpeta vacía</p>
      <p className="text-caption text-text-muted mt-1 mb-4">Arrastra archivos aquí o súbelos desde tu equipo.</p>
      <div className="flex gap-2">
        <Button variant="accent" size="sm" onClick={() => fileRef.current?.click()}>Subir</Button>
        <Button variant="secondary" size="sm" onClick={openNewFolder}>Nueva carpeta</Button>
      </div>
      {msEnabled && (
        <button onClick={() => setMsImportOpen(true)} className="mt-4 text-caption text-accent-text hover:underline">
          ¿Tus contratos están en OneDrive o SharePoint? Impórtalos aquí.
        </button>
      )}
    </div>
  );

  // ── Render ───────────────────────────────────────────────────

  return (
    <div
      className="flex flex-col h-full relative"
      onDragOver={e => { if (!isFileDrag(e)) return; e.preventDefault(); setDragOver(true); }}
      onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setDragOver(false); }}
      onDrop={handleDrop}
    >
      {/* Drag overlay (files from the OS only) */}
      {dragOver && (
        <div className="absolute inset-0 z-40 flex items-center justify-center pointer-events-none">
          <div className="absolute inset-0 bg-accent-subtle border-4 border-dashed border-accent-border rounded-2xl m-4" />
          <div className="relative bg-surface border border-accent-border rounded-xl px-8 py-5 text-center shadow-xl">
            <p className="text-body-sm font-sans font-semibold text-accent-text">Suelta para subir</p>
            <p className="text-caption text-text-muted mt-1">
              {enabled ? `A ${currentFolderId ? `«${foldersById.get(currentFolderId)?.name}»` : 'Mis documentos'} · ` : ''}PDF, DOCX, XLSX, imágenes
            </p>
          </div>
        </div>
      )}

      <AppHeader
        title="Documentos"
        titleNode={enabled ? <Breadcrumb viewGroupLabel={viewGroupLabel} /> : undefined}
        subtitle={loading ? undefined : subtitle}
        actions={
          <div className="flex items-center gap-2">
            {indexMsg && <span className="hidden sm:inline text-caption text-text-muted">{indexMsg}</span>}
            <button onClick={handleIndexAll} disabled={indexing}
              className="hidden sm:inline text-caption text-text-muted hover:text-accent-text transition-colors disabled:opacity-40">
              {indexing ? 'Indexando…' : 'Reindexar'}
            </button>
            <input ref={fileRef} type="file" multiple
              accept=".pdf,.doc,.docx,.xls,.xlsx,.jpg,.jpeg,.png,.webp"
              onChange={handleFileInput} className="hidden" />
            {enabled ? (
              <div className="relative" ref={addMenuRef}>
                <Button variant="accent" size="sm" loading={uploading} onClick={() => setAddMenu(o => !o)}>
                  Añadir ▾
                </Button>
                {addMenu && (
                  <div className="absolute right-0 top-full mt-1 z-50 bg-surface border border-border rounded-xl shadow-2xl py-1 w-56">
                    <button onClick={() => { setAddMenu(false); fileRef.current?.click(); }}
                      className="w-full text-left px-4 py-2.5 text-caption text-text hover:bg-surface-muted hover:text-text-heading transition-colors">
                      Subir desde mi equipo
                    </button>
                    {msEnabled && (
                      <button onClick={() => { setAddMenu(false); setMsImportOpen(true); }}
                        className="w-full text-left px-4 py-2.5 text-caption text-text hover:bg-surface-muted hover:text-text-heading transition-colors">
                        Importar desde OneDrive / SharePoint
                      </button>
                    )}
                    <button onClick={() => { setAddMenu(false); openNewFolder(); }}
                      className="w-full flex items-center justify-between px-4 py-2.5 text-caption text-text hover:bg-surface-muted hover:text-text-heading transition-colors">
                      Nueva carpeta <kbd className="text-caption text-text-muted font-sans">⇧N</kbd>
                    </button>
                  </div>
                )}
              </div>
            ) : (
              <Button variant="accent" size="sm" loading={uploading} onClick={() => fileRef.current?.click()}>
                Subir documento
              </Button>
            )}
          </div>
        }
      />

      {error && (
        <div className="mx-4 mt-3 rounded-lg bg-danger-subtle border border-status-urgente-border px-4 py-2 text-caption text-danger-text">{error}</div>
      )}

      {msError && (
        <div className="mx-4 mt-3 rounded-lg bg-danger-subtle border border-status-urgente-border px-4 py-2 flex items-center justify-between text-caption text-danger-text">
          <span>No pudimos conectar con Microsoft</span>
          <span className="flex gap-3 flex-shrink-0">
            <button onClick={() => { setMsError(false); setMsImportOpen(true); }} className="text-accent-text hover:underline">Reintentar</button>
            <button onClick={() => setMsError(false)} aria-label="Cerrar"><X size={14} aria-hidden /></button>
          </span>
        </div>
      )}

      {/* Workspace notices (moves, folder ops) */}
      {ws.notice && (
        <div className={`mx-4 mt-3 rounded-lg px-4 py-2 text-caption border ${ws.notice.kind === 'ok' ? 'bg-success-subtle border-status-a-tiempo-border text-success-text' : 'bg-danger-subtle border-status-urgente-border text-danger-text'}`}>
          {ws.notice.text}
        </div>
      )}

      {/* Upload toast */}
      {uploadedDoc && (
        <div className="mx-4 mt-3 rounded-lg bg-success-subtle border border-status-a-tiempo-border px-4 py-2 flex items-center justify-between text-caption">
          <span className="text-success-text truncate">Documento subido — <span className="font-medium">{uploadedDoc.name}</span></span>
          <button onClick={() => setModal({ type: 'link-case', docs: [uploadedDoc] })}
            className="text-accent-text hover:underline ml-4 flex-shrink-0">
            Vincular a caso →
          </button>
        </div>
      )}

      {/* One-time suggestion: Organizar automáticamente */}
      {showOrganizeBanner && (
        <div className="mx-4 mt-3 rounded-lg bg-accent-subtle border border-accent-border px-4 py-2.5 flex items-center gap-3 text-caption">
          <span className="text-accent-text flex-shrink-0"><IconFolder className="w-4 h-4" /></span>
          <span className="text-text flex-1 min-w-0">
            ¿Organizamos tus documentos en carpetas <span className="text-text-heading">Casos</span> y <span className="text-text-heading">Clientes</span> según sus vínculos?
          </span>
          <button onClick={() => ws.openDialog({ type: 'auto-organize' })} className="text-accent-text hover:underline flex-shrink-0">
            Ver propuesta
          </button>
          <button onClick={dismissOrganize} aria-label="Descartar" className="text-text-muted hover:text-text flex-shrink-0"><X size={14} aria-hidden /></button>
        </div>
      )}

      {/* Filters bar */}
      <DocFiltersBar
        filters={filters}
        onChange={setFilters}
        cases={cases}
        clients={clients}
        scope={enabled && location.kind === 'folder' ? scope : undefined}
        onScopeChange={setScope}
      />

      {/* Content — split pane */}
      <div className="flex-1 overflow-hidden flex min-h-0">
        {/* Table area */}
        <div className={`flex-1 min-w-0 overflow-y-auto ${previewDoc ? 'hidden md:block' : ''}`}>
          {loading ? (
            <div className="flex items-center justify-center h-40">
              <div className="h-6 w-6 rounded-full border-2 border-accent border-t-transparent animate-spin" />
            </div>
          ) : docs.length === 0 && folders.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-20 text-center">
              <p className="text-small text-text-muted mb-4">No hay documentos subidos aún.</p>
              <div className="flex gap-2">
                <Button variant="accent" size="md" onClick={() => fileRef.current?.click()}>
                  Subir primer documento
                </Button>
                {enabled && <Button variant="secondary" size="md" onClick={openNewFolder}>Nueva carpeta</Button>}
              </div>
            </div>
          ) : (
            <DocTable
              docs={displayedDocs}
              folderRows={sortedFolderRows}
              cases={cases}
              clients={clients}
              selected={selected}
              onToggleSelect={toggleSelect}
              onSelectAll={selectAll}
              sortCol={sortCol}
              sortDir={sortDir}
              onSort={handleSort}
              previewDocId={previewDoc?.id ?? null}
              onAction={handleAction}
              canMove={enabled}
              canSign={canSign}
              canContract={canContract}
              docPath={docPath}
              onOpenFolder={openRow}
              onFolderAction={handleFolderAction}
              onRenameFolder={ws.renameFolder}
              onDropOnFolder={ws.moveItems}
              emptyState={folderIsEmpty && activeFilterCount(filters) === 0 ? emptyFolder : undefined}
            />
          )}
        </div>

        {/* Preview panel — desktop split pane */}
        {previewDoc && (
          <>
            <div className="hidden md:flex w-[360px] flex-shrink-0 border-l border-border flex-col overflow-hidden">
              <DocPreviewPanel
                doc={previewDoc}
                cases={cases}
                clients={clients}
                folderLabel={enabled ? folderPathLabel(docFolder(previewDoc), foldersById) : undefined}
                onClose={() => setPreviewId(null)}
                onAction={handleAction}
                canSign={canSign(previewDoc)}
                onContract={contractsOn ? c => { applyContract(c); setContractSheet(c); } : undefined}
                onSignedCopy={r => setDocs(prev => [r.uploaded, ...prev.map(x => x.id === r.original.id ? r.original : x)])}
              />
            </div>
            {/* Mobile: full overlay */}
            <div className="md:hidden fixed inset-0 z-40 flex items-end">
              <div className="absolute inset-0 bg-black/70" onClick={() => setPreviewId(null)} />
              <div className="relative bg-surface border-t border-border rounded-t-2xl w-full max-h-[85vh] flex flex-col">
                <DocPreviewPanel
                  doc={previewDoc}
                  cases={cases}
                  clients={clients}
                  folderLabel={enabled ? folderPathLabel(docFolder(previewDoc), foldersById) : undefined}
                  onClose={() => setPreviewId(null)}
                  onAction={handleAction}
                  canSign={canSign(previewDoc)}
                  onContract={contractsOn ? c => { applyContract(c); setContractSheet(c); } : undefined}
                  onSignedCopy={r => setDocs(prev => [r.uploaded, ...prev.map(x => x.id === r.original.id ? r.original : x)])}
                />
              </div>
            </div>
          </>
        )}
      </div>

      {/* Full-screen viewer (‹ › follow the table order) */}
      {viewerId && (() => {
        const viewed = docs.find(d => d.id === viewerId);
        return viewed && (
          <DocViewerModal
            doc={viewed}
            list={displayedDocs}
            onNavigate={d => { setViewerId(d.id); setPreviewId(d.id); }}
            onClose={() => setViewerId(null)}
          />
        );
      })()}

      {/* Bulk action bar */}
      {selectedDocs.length > 0 && (
        <div className="border-t border-border bg-bg px-4 py-3 flex items-center gap-3 flex-wrap">
          <span className="text-caption text-accent-text font-medium">{selectedDocs.length} seleccionado{selectedDocs.length !== 1 ? 's' : ''}</span>
          {enabled && <Button variant="secondary" size="sm" onClick={handleBulkMove}>Mover a…</Button>}
          <Button variant="secondary" size="sm" onClick={handleBulkLinkCase}>Vincular a caso</Button>
          <Button variant="secondary" size="sm" onClick={handleBulkZip}>Descargar ZIP</Button>
          {contractsOn && (
            <Button variant="secondary" size="sm" onClick={() => {
              const t = selectedDocs.filter(d => d.contractId && d.contractConfirmed).map(d => ({ contractId: d.contractId!, title: d.name.replace(/\.[^.]+$/, '') }));
              if (t.length) setLegalTargets(t);
              else ws.notify({ kind: 'ok', text: 'Ninguno de los seleccionados tiene datos de contrato confirmados. Usa «Analizar como contrato» primero.' });
            }}>Revisar cambios legales</Button>
          )}
          <Button variant="secondary" size="sm" onClick={handleBulkDelete}>Eliminar</Button>
          <button onClick={() => setSelected(new Set())} className="ml-auto text-caption text-text-muted hover:text-text transition-colors">
            Deseleccionar todo
          </button>
        </div>
      )}

      {signTarget && (
        <SignDocumentSheet doc={signTarget.doc} clients={clients} cases={cases}
          counterparty={signTarget.counterparty} signers={signTarget.signers} cc={signTarget.cc}
          onClose={() => setSignTarget(null)} />
      )}

      {legalTargets && <LegalCheckRunner targets={legalTargets} onClose={() => setLegalTargets(null)} />}
      {contractSheet && (
        <ContractConfirmSheet contract={contractSheet} onClose={() => setContractSheet(null)} onSaved={applyContract} />
      )}
      {contractNotice && (
        <div className="fixed z-[60] left-1/2 -translate-x-1/2 bottom-20 md:bottom-6 bg-surface border border-border rounded-xl px-4 py-2.5 shadow-lg flex items-center gap-3 max-w-[calc(100vw-32px)]" role="status">
          <p className="text-caption text-text">{contractNotice.text}</p>
          <button onClick={() => setContractNotice(null)} aria-label="Cerrar" className="text-text-muted hover:text-text text-body-sm leading-none">×</button>
        </div>
      )}

      {/* Modals */}
      {modal?.type === 'link-case' && (
        <LinkCaseModal
          cases={cases}
          currentCaseId={modal.docs[0]?.caseId}
          onLink={handleLinkCase}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === 'link-client' && (
        <LinkClientModal
          clients={clients}
          currentClientId={modal.docs[0]?.clientId}
          onLink={handleLinkClient}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === 'delete' && (
        <DeleteConfirmModal
          names={modal.docs.map(d => d.name)}
          loading={deleting}
          onConfirm={handleDelete}
          onClose={() => setModal(null)}
        />
      )}
      {enabled && <FolderDialogs />}
      {msEnabled && msImportOpen && (
        <MicrosoftImportFlow
          returnTo={currentHref}
          folderId={currentFolderId}
          folderLabel={enabled ? folderPathLabel(currentFolderId, foldersById) : undefined}
          cases={cases}
          clients={clients}
          onClose={() => setMsImportOpen(false)}
        />
      )}
    </div>
  );
}
