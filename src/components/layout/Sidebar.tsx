'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { db } from '@/lib/firebase';
import type { UserDoc } from '@/lib/auth';
import { useSidebar } from '@/contexts/SidebarContext';
import { useDocumentsWorkspace } from '@/contexts/DocumentsWorkspaceContext';
import FolderTree from '@/components/documents/FolderTree';
import { useSpace } from '@/contexts/SpaceContext';
import { watchOwnedDocs } from '@/lib/space/client';

interface CaseItem {
  id: string;
  title: string;
  ref: string;
  status: 'active' | 'urgent' | 'closed' | 'archived';
  client: string;
}

const STATUS_DOT: Record<string, string> = {
  active:   'bg-status-pagado-bg',
  urgent:   'bg-danger',
  closed:   'bg-text-muted',
  archived: 'bg-border',
};

interface SidebarProps {
  userDoc: UserDoc;
}

export default function Sidebar({ userDoc }: SidebarProps) {
  const [cases, setCases] = useState<CaseItem[]>([]);
  const [search, setSearch] = useState('');
  const pathname = usePathname();
  const { open, close } = useSidebar();
  const workspace = useDocumentsWorkspace();
  const { ownerKey } = useSpace();

  const isLawyer = userDoc.plan === 'Abogados';
  // On /documents the panel shows the folder tree instead of the cases list.
  const showFolders = workspace.enabled && (pathname === '/documents' || !!pathname?.startsWith('/documents/'));

  useEffect(() => {
    if (!isLawyer || !db || !ownerKey) return;
    // Live: a case created (or renamed) elsewhere appears here without reloading. Active space only.
    return watchOwnedDocs('cases', ownerKey, [], ds => {
      const docs = ds.map(d => ({ id: d.id, ...d.data() } as CaseItem));
      setCases(docs.sort((a, b) => (a.title ?? '').localeCompare(b.title ?? '')));
    });
  }, [ownerKey, isLawyer]);

  // Non-Abogados: render nothing (no sidebar panel)
  if (!isLawyer) return null;

  const filtered = cases.filter(
    c =>
      !search ||
      c.title?.toLowerCase().includes(search.toLowerCase()) ||
      c.ref?.toLowerCase().includes(search.toLowerCase())
  );

  const folderPanel = (
    <>
      <div className="px-4 pt-4 pb-3 border-b border-border">
        <div className="flex items-center justify-between">
          <span className="text-label font-sans font-semibold tracking-widest uppercase text-text-muted">Carpetas</span>
          <button
            title="Nueva carpeta (Shift+N)"
            onClick={() => { close(); workspace.openDialog({ type: 'new-folder', parentId: workspace.currentFolderId }); }}
            className="w-6 h-6 flex items-center justify-center rounded text-text-muted hover:text-accent-text hover:bg-surface-muted transition-colors"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
          </button>
        </div>
      </div>
      <FolderTree onNavigate={close} />
    </>
  );

  const casesPanel = (
    <>
      <div className="px-4 pt-4 pb-3 border-b border-border">
        <div className="flex items-center justify-between mb-3">
          <span className="text-label font-sans font-semibold tracking-widest uppercase text-text-muted">Casos</span>
          <Link
            href="/cases/new"
            title="Nuevo caso"
            onClick={close}
            className="w-6 h-6 flex items-center justify-center rounded text-text-muted hover:text-accent-text hover:bg-surface-muted transition-colors"
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="w-3.5 h-3.5">
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 4.5v15m7.5-7.5h-15" />
            </svg>
          </Link>
        </div>
        <input
          type="text"
          placeholder="Buscar..."
          value={search}
          onChange={e => setSearch(e.target.value)}
          className="w-full bg-bg border border-border rounded-md px-2.5 py-1.5 text-caption font-sans text-text  focus:border-accent-border transition-colors"
        />
      </div>

      <div className="flex-1 overflow-y-auto py-2">
        {filtered.length === 0 ? (
          <div className="px-4 py-8 text-center">
            <p className="text-caption text-text-muted">{search ? 'Sin resultados' : 'Sin casos aún'}</p>
          </div>
        ) : (
          filtered.map(c => {
            const active = pathname === `/cases/${c.id}`;
            return (
              <Link
                key={c.id}
                href={`/cases/${c.id}`}
                onClick={close}
                className={['flex items-start gap-2.5 px-4 py-2.5 transition-colors group', active ? 'bg-surface-raised' : 'hover:bg-bg'].join(' ')}
              >
                <span className={`mt-[5px] w-1.5 h-1.5 rounded-full flex-shrink-0 ${STATUS_DOT[c.status] ?? STATUS_DOT.active}`} />
                <div className="min-w-0">
                  <p className={`text-caption font-sans font-medium truncate leading-snug ${active ? 'text-text-heading' : 'text-text group-hover:text-text-heading'}`}>
                    {c.title}
                  </p>
                  <p className="text-caption text-text-muted truncate mt-0.5">{c.ref}</p>
                </div>
              </Link>
            );
          })
        )}
      </div>
    </>
  );

  const sidebarInner = (
    <aside className="w-[220px] h-full bg-surface border-r border-border flex flex-col flex-shrink-0">
      {showFolders ? folderPanel : casesPanel}

      <div className="px-4 py-3 border-t border-border">
        <Link
          href="/agent"
          onClick={close}
          className={[
            'flex items-center gap-2 w-full px-3 py-2 rounded-lg text-caption font-sans font-medium transition-colors',
            pathname === '/agent' ? 'bg-accent text-text-on-accent' : 'text-text-muted hover:text-text hover:bg-surface-muted',
          ].join(' ')}
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" className="w-3.5 h-3.5">
            <path strokeLinecap="round" strokeLinejoin="round" d="M9.813 15.904L9 18.75l-.813-2.846a4.5 4.5 0 00-3.09-3.09L2.25 12l2.846-.813a4.5 4.5 0 003.09-3.09L9 5.25l.813 2.846a4.5 4.5 0 003.09 3.09L15.75 12l-2.846.813a4.5 4.5 0 00-3.09 3.09z" />
          </svg>
          Agente IA
        </Link>
      </div>
    </aside>
  );

  return (
    <>
      {/* Desktop: inline */}
      <div className="hidden md:flex h-full">
        {sidebarInner}
      </div>

      {/* Mobile: slide-in overlay */}
      {open && (
        <div className="md:hidden fixed inset-0 z-50 flex">
          <div className="absolute inset-0 bg-black/60" onClick={close} />
          <div className="relative z-10 h-full">
            {sidebarInner}
          </div>
        </div>
      )}
    </>
  );
}
