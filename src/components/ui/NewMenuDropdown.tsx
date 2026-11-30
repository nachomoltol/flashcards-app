'use client';

import { useState, useRef, useEffect } from 'react';
import Link from 'next/link';
import { useRouter, useSearchParams, usePathname } from 'next/navigation';
import { useLanguageStore } from '@/stores';
import { Plus, ChevronDown, Folder, FileText, Map, Link2, X } from 'lucide-react';

function extractShareId(rawInput: string): string | null {
  const trimmed = rawInput.trim();
  if (!trimmed) return null;

  const sharedMatch = trimmed.match(/\/shared\/([A-Za-z0-9_-]+)/i);
  if (sharedMatch?.[1]) {
    return sharedMatch[1];
  }

  // Si pegó únicamente el código (ej. b3c2735b1c44)
  if (/^[A-Za-z0-9_-]{6,64}$/.test(trimmed)) {
    return trimmed;
  }

  return null;
}

interface NewMenuDropdownProps {
  className?: string;
  buttonClassName?: string;
  onSelectDeck?: () => void;
  onSelectFolder?: () => void;
}

export function NewMenuDropdown({
  className = '',
  buttonClassName,
  onSelectDeck,
  onSelectFolder,
}: NewMenuDropdownProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const { t, language } = useLanguageStore();
  const isEn = language === 'en';
  const [isOpen, setIsOpen] = useState(false);
  const [isImportModalOpen, setIsImportModalOpen] = useState(false);
  const [shareInput, setShareInput] = useState('');
  const [importInputError, setImportInputError] = useState<string | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  // Cerrar al hacer clic fuera o presionar Escape
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setIsOpen(false);
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('keydown', handleKeyDown);
    }
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isOpen]);

  const handleDeckClick = () => {
    setIsOpen(false);
    if (onSelectDeck) {
      onSelectDeck();
    } else {
      const folderId = searchParams.get('folder');
      const basePath = pathname.startsWith('/decks') ? '/decks' : '/';
      const targetUrl = folderId
        ? `${basePath}?create=deck&folder=${encodeURIComponent(folderId)}`
        : `${basePath}?create=deck`;
      router.push(targetUrl);
    }
  };

  const handleFolderClick = () => {
    setIsOpen(false);
    if (onSelectFolder) {
      onSelectFolder();
    } else {
      const folderId = searchParams.get('folder');
      const basePath = pathname.startsWith('/decks') ? '/decks' : '/';
      const targetUrl = folderId
        ? `${basePath}?create=folder&folder=${encodeURIComponent(folderId)}`
        : `${basePath}?create=folder`;
      router.push(targetUrl);
    }
  };

  const handleImportSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const extracted = extractShareId(shareInput);
    if (!extracted) {
      setImportInputError(
        t(
          'dashboard.import_shared_invalid',
          isEn
            ? 'Paste a valid shared link (flashmente.com/shared/...) or deck code.'
            : 'Pega un enlace compartido válido (flashmente.com/shared/...) o el código del mazo.'
        )
      );
      return;
    }
    setImportInputError(null);
    setIsImportModalOpen(false);
    setShareInput('');
    router.push(`/shared/${encodeURIComponent(extracted)}`);
  };

  return (
    <div className={`relative ${className}`} ref={menuRef}>
      <button
        type="button"
        onClick={() => setIsOpen((prev) => !prev)}
        aria-expanded={isOpen}
        aria-haspopup="true"
        className={
          buttonClassName ||
          'inline-flex items-center justify-center gap-1.5 sm:gap-2 px-3.5 py-2 sm:px-4 sm:py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 via-indigo-500 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-semibold text-xs sm:text-sm transition-all duration-150 shadow-lg shadow-indigo-600/25 active:scale-95 border border-indigo-400/20 shrink-0 cursor-pointer'
        }
      >
        <Plus className="w-4 h-4" />
        <span>{t('dashboard.new_button', 'Crear')}</span>
        <ChevronDown
          className={`w-3.5 h-3.5 transition-transform duration-200 ${isOpen ? 'rotate-180' : ''}`}
        />
      </button>

      {isOpen && (
        <div
          className="absolute right-0 sm:right-auto sm:left-0 top-full mt-2 w-64 z-50 rounded-2xl bg-white/95 dark:bg-neutral-900/95 backdrop-blur-xl border border-neutral-200 dark:border-neutral-800 shadow-2xl shadow-neutral-950/10 dark:shadow-black/80 p-1.5 space-y-1 animate-in fade-in zoom-in-95"
          role="menu"
          aria-orientation="vertical"
        >
          {/* Opción 1: Nuevo Mazo de Estudio */}
          <button
            type="button"
            onClick={handleDeckClick}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-xl text-neutral-700 dark:text-neutral-200 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800/80 transition cursor-pointer text-left group"
            role="menuitem"
          >
            <div className="w-7 h-7 rounded-lg bg-indigo-500/15 border border-indigo-500/30 text-indigo-500 dark:text-indigo-400 flex items-center justify-center shrink-0">
              <FileText className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-neutral-900 dark:text-white truncate">
                {t('dashboard.new_deck', 'Nuevo Mazo de Estudio')}
              </div>
              <div className="text-[10px] text-neutral-400 dark:text-neutral-500 truncate">
                {t('dashboard.new_deck_desc', 'Tarjetas y repaso espaciado')}
              </div>
            </div>
          </button>

          {/* Opción 2: Nueva Carpeta */}
          <button
            type="button"
            onClick={handleFolderClick}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-xl text-neutral-700 dark:text-neutral-200 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800/80 transition cursor-pointer text-left group"
            role="menuitem"
          >
            <div className="w-7 h-7 rounded-lg bg-amber-500/15 border border-amber-500/30 text-amber-500 dark:text-amber-400 flex items-center justify-center shrink-0">
              <Folder className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-neutral-900 dark:text-white truncate">
                {t('dashboard.new_folder', 'Nueva Carpeta')}
              </div>
              <div className="text-[10px] text-neutral-400 dark:text-neutral-500 truncate">
                {t('dashboard.new_folder_desc', 'Agrupar asignaturas o temas')}
              </div>
            </div>
          </button>

          <div className="my-1 border-t border-neutral-200 dark:border-neutral-800" />

          {/* Opción 3: Nuevo Atlas Visual */}
          <Link
            href="/atlas/new"
            onClick={() => setIsOpen(false)}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-xl text-emerald-600 dark:text-emerald-400 hover:bg-emerald-50 dark:hover:bg-emerald-500/10 transition cursor-pointer text-left group"
            role="menuitem"
          >
            <div className="w-7 h-7 rounded-lg bg-emerald-500/15 border border-emerald-500/30 text-emerald-500 dark:text-emerald-400 flex items-center justify-center shrink-0">
              <Map className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-emerald-600 dark:text-emerald-400 truncate">
                {t('dashboard.new_visual_atlas', 'Nuevo Atlas Visual')}
              </div>
              <div className="text-[10px] text-emerald-600/70 dark:text-emerald-400/70 truncate">
                {t('dashboard.new_visual_atlas_desc', 'Oclusión de imágenes y diagramas')}
              </div>
            </div>
          </Link>

          {/* Opción 4: Importar mazo compartido (enlace o código) */}
          <button
            type="button"
            onClick={() => {
              setIsOpen(false);
              setImportInputError(null);
              setIsImportModalOpen(true);
            }}
            className="w-full flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-xl text-violet-600 dark:text-violet-400 hover:bg-violet-50 dark:hover:bg-violet-500/10 transition cursor-pointer text-left group"
            role="menuitem"
          >
            <div className="w-7 h-7 rounded-lg bg-violet-500/15 border border-violet-500/30 text-violet-500 dark:text-violet-400 flex items-center justify-center shrink-0">
              <Link2 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="font-semibold text-violet-700 dark:text-violet-300 truncate">
                {t('dashboard.import_shared_deck', isEn ? 'Import shared deck' : 'Importar mazo compartido')}
              </div>
              <div className="text-[10px] text-violet-600/75 dark:text-violet-400/75 truncate">
                {t('dashboard.import_shared_deck_desc', isEn ? 'Paste a link or code' : 'Pega un enlace o código')}
              </div>
            </div>
          </button>
        </div>
      )}

      {isImportModalOpen && (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center p-4 bg-black/70 backdrop-blur-sm animate-in fade-in"
          role="dialog"
          aria-modal="true"
          onClick={() => setIsImportModalOpen(false)}
        >
          <div
            className="w-full max-w-md rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <div className="w-8 h-8 rounded-lg bg-violet-500/15 border border-violet-500/30 text-violet-600 dark:text-violet-400 flex items-center justify-center">
                  <Link2 className="w-4 h-4" />
                </div>
                <h3 className="text-sm font-bold text-neutral-900 dark:text-white">
                  {t('dashboard.import_shared_deck', isEn ? 'Import shared deck' : 'Importar mazo compartido')}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setIsImportModalOpen(false)}
                aria-label={t('common.close', 'Cerrar')}
                className="p-1.5 rounded-lg text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleImportSubmit} className="space-y-3">
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-neutral-700 dark:text-neutral-300">
                  {t(
                    'dashboard.import_shared_label',
                    isEn ? 'Shared link or deck code' : 'Enlace compartido o código del mazo'
                  )}
                </label>
                <input
                  type="text"
                  autoFocus
                  value={shareInput}
                  onChange={(e) => {
                    setShareInput(e.target.value);
                    if (importInputError) setImportInputError(null);
                  }}
                  placeholder="https://flashmente.com/shared/..."
                  className="w-full px-3 py-2.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 text-xs text-neutral-900 dark:text-white focus:outline-none focus:border-violet-500 transition"
                />
                {importInputError && (
                  <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">{importInputError}</p>
                )}
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  onClick={() => setIsImportModalOpen(false)}
                  className="px-3.5 py-2 rounded-xl text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
                >
                  {t('common.cancel', isEn ? 'Cancel' : 'Cancelar')}
                </button>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-violet-600 hover:bg-violet-500 text-white text-xs font-bold shadow-md shadow-violet-600/25 transition cursor-pointer"
                >
                  {t('dashboard.import_shared_open', isEn ? 'Open shared deck' : 'Abrir mazo compartido')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
