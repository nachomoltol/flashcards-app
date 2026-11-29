'use client';

import { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useSearchParams, useRouter, usePathname } from 'next/navigation';
import { useDeckStore, useAuthStore, useStreakStore, useLanguageStore, useAtlasStore, useTutorialStore, type DeckWithStats } from '@/stores';
import { verifyStripeCheckoutSessionAction } from '@/app/actions/verifyStripeCheckout';
import { ShareDeckModal } from './ShareDeckModal';
import { NewMenuDropdown } from '@/components/ui/NewMenuDropdown';
import { getDeckColorStyles, COLOR_PALETTE } from '@/lib/colors';
import {
  ChevronLeft,
  ChevronDown,
  Plus,
  Folder,
  Clock,
  FileText,
  Flame,
  Search,
  X,
  Settings,
  Check,
  Play,
  Map,
  Award,
  Zap,
  GraduationCap,
  Layers,
} from 'lucide-react';



export function DecksSkeleton() {
  return (
    <div className="space-y-7 animate-pulse">
      {/* Top Header Skeleton */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-neutral-200 dark:border-neutral-800/80">
        <div className="space-y-2">
          <div className="h-8 w-64 bg-neutral-200 dark:bg-neutral-800 rounded-xl" />
          <div className="h-4 w-80 bg-neutral-200/60 dark:bg-neutral-800/60 rounded-lg" />
        </div>
        <div className="flex items-center gap-2.5">
          <div className="h-10 w-32 bg-neutral-200 dark:bg-neutral-800 rounded-xl" />
          <div className="h-10 w-32 bg-neutral-200 dark:bg-neutral-800 rounded-xl" />
        </div>
      </div>

      {/* Breadcrumbs Skeleton */}
      <div className="h-9 w-52 bg-neutral-100 dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-800/60" />

      {/* Metrics Row Skeleton */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {[...Array(4)].map((_, i) => (
          <div
            key={i}
            className="p-5 rounded-2xl bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800/80 space-y-3"
          >
            <div className="flex justify-between items-center">
              <div className="h-3 w-24 bg-neutral-200 dark:bg-neutral-800 rounded" />
              <div className="h-8 w-8 bg-neutral-200 dark:bg-neutral-800 rounded-lg" />
            </div>
            <div className="h-8 w-16 bg-neutral-200 dark:bg-neutral-800 rounded-lg" />
            <div className="h-3 w-32 bg-neutral-200/60 dark:bg-neutral-800/60 rounded" />
          </div>
        ))}
      </div>

      {/* Controls Bar Skeleton */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2">
        <div className="h-10 w-72 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-800" />
        <div className="h-10 w-64 bg-white dark:bg-neutral-900 rounded-xl border border-neutral-200 dark:border-neutral-800" />
      </div>

      {/* Grid Cards Skeleton */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
        {[...Array(6)].map((_, i) => (
          <div
            key={i}
            className="rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900/60 p-5 space-y-4"
          >
            <div className="flex justify-between items-center">
              <div className="h-6 w-20 bg-neutral-200 dark:bg-neutral-800 rounded-full" />
              <div className="h-6 w-12 bg-neutral-200 dark:bg-neutral-800 rounded-lg" />
            </div>
            <div className="space-y-2">
              <div className="h-5 w-3/4 bg-neutral-200 dark:bg-neutral-800 rounded" />
              <div className="h-3 w-full bg-neutral-200/60 dark:bg-neutral-800/60 rounded" />
            </div>
            <div className="pt-3 border-t border-neutral-200 dark:border-neutral-800/60 flex justify-between items-center">
              <div className="h-4 w-24 bg-neutral-200/60 dark:bg-neutral-800/60 rounded" />
              <div className="h-4 w-16 bg-neutral-200/60 dark:bg-neutral-800/60 rounded" />
            </div>
            <div className="pt-3 border-t border-neutral-200 dark:border-neutral-800/80 flex justify-between items-center">
              <div className="h-8 w-28 bg-neutral-200 dark:bg-neutral-800 rounded-xl" />
              <div className="h-6 w-16 bg-neutral-200/60 dark:bg-neutral-800/60 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

function DecksViewContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const pathname = usePathname();
  const { user, session, isLoading: authLoading } = useAuthStore();
  const { decks, isLoading, error, fetchDecks, createDeck, deleteDeck, updateDeck, moveDeck } = useDeckStore();
  const { atlasItems, fetchAtlasItems } = useAtlasStore();
  const { streak, fetchStreak } = useStreakStore();
  const { t } = useLanguageStore();
  const { openTutorial } = useTutorialStore();

  // Navegación jerárquica por carpetas (Adjacency List)
  const [currentFolderId, setCurrentFolderId] = useState<string | null>(() => {
    return searchParams.get('folder') || null;
  });

  // Modales y Menús
  const [isCreateModalOpen, setIsCreateModalOpen] = useState(false);
  const [createType, setCreateType] = useState<'deck' | 'folder'>('folder');
  const [createParentId, setCreateParentId] = useState<string>('');
  const [editingDeck, setEditingDeck] = useState<DeckWithStats | null>(null);

  // Reubicación (Mover elemento a otra carpeta o raíz)
  const [movingDeck, setMovingDeck] = useState<DeckWithStats | null>(null);
  const [targetFolderId, setTargetFolderId] = useState<string>('');
  const [isMoving, setIsMoving] = useState(false);

  // Compartir Mazo
  const [sharingDeckId, setSharingDeckId] = useState<string | null>(null);

  // Formulario Crear
  const [newTitle, setNewTitle] = useState('');
  const [newDescription, setNewDescription] = useState('');
  const [newColor, setNewColor] = useState('#f59e0b');
  const [isCreating, setIsCreating] = useState(false);

  // Formulario Editar
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editColor, setEditColor] = useState('#6366f1');
  const [isUpdating, setIsUpdating] = useState(false);

  // Confirmación Eliminar
  const [deletingDeck, setDeletingDeck] = useState<DeckWithStats | null>(null);
  const [isDeleting, setIsDeleting] = useState(false);

  // Búsqueda y Filtro
  const [searchQuery, setSearchQuery] = useState('');
  const [filterMode, setFilterMode] = useState<'all' | 'due' | 'empty' | 'folders'>('all');

  // Modo Selección Múltiple para Estudio Combinado
  const [isMultiSelectMode, setIsMultiSelectMode] = useState(false);
  const [selectedDeckIds, setSelectedDeckIds] = useState<Set<string>>(new Set());

  // Conmutador de selección individual de mazo
  const toggleDeckSelection = (deckId: string) => {
    setSelectedDeckIds((prev) => {
      const next = new Set(prev);
      if (next.has(deckId)) {
        next.delete(deckId);
      } else {
        next.add(deckId);
      }
      return next;
    });
  };

  // Estado del banner de retorno de Stripe
  const [stripeBanner, setStripeBanner] = useState<'success' | 'cancelled' | null>(null);

  useEffect(() => {
    const status = searchParams.get('stripe_status');
    const sessionId = searchParams.get('session_id');
    if (status === 'success') {
      setStripeBanner('success');
      if (sessionId) {
        verifyStripeCheckoutSessionAction(sessionId, session?.access_token).catch((err) => {
          console.warn('[DecksView] Error en verificación síncrona de Stripe:', err);
        });
      }
    } else if (status === 'cancelled') {
      setStripeBanner('cancelled');
    }
  }, [searchParams, session?.access_token]);

  useEffect(() => {
    setCurrentFolderId(searchParams.get('folder') || null);
  }, [searchParams]);

  useEffect(() => {
    if (!authLoading) {
      fetchDecks();
      fetchAtlasItems();
      if (user?.id) {
        fetchStreak(user.id);
      }
    }
  }, [authLoading, user?.id, fetchDecks, fetchStreak, fetchAtlasItems]);

  // Menú contextual de opciones por tarjeta (⋮)
  const [activeDropdownDeckId, setActiveDropdownDeckId] = useState<string | null>(null);

  // Menú flotante de modo de estudio por tarjeta (Estudiar / Simulacro)
  const [activeStudyMenuDeckId, setActiveStudyMenuDeckId] = useState<string | null>(null);

  // Cerrar menús contextuales al hacer clic fuera
  useEffect(() => {
    if (!activeDropdownDeckId && !activeStudyMenuDeckId) return;
    const handleClose = () => {
      setActiveDropdownDeckId(null);
      setActiveStudyMenuDeckId(null);
    };
    window.addEventListener('click', handleClose);
    return () => window.removeEventListener('click', handleClose);
  }, [activeDropdownDeckId, activeStudyMenuDeckId]);

  // Sincronizar hacia atrás/adelante en el historial del navegador
  useEffect(() => {
    const handlePopState = () => {
      const params = new URLSearchParams(window.location.search);
      setCurrentFolderId(params.get('folder'));
    };
    window.addEventListener('popstate', handlePopState);
    return () => window.removeEventListener('popstate', handlePopState);
  }, []);

  // Abrir modal de creación sincronizando el tipo y la carpeta de destino
  const openCreateModal = (type: 'deck' | 'folder', parentFolderId?: string | null) => {
    setCreateType(type);
    setNewColor(type === 'folder' ? '#f59e0b' : '#6366f1');
    setNewTitle('');
    setNewDescription('');
    const resolvedParent = parentFolderId !== undefined
      ? (parentFolderId || '')
      : (currentFolderId || searchParams.get('folder') || '');
    setCreateParentId(resolvedParent);
    setIsCreateModalOpen(true);
  };

  // Cerrar modal de creación limpiando el parámetro ?create de la URL
  const handleCloseCreateModal = () => {
    setIsCreateModalOpen(false);
    if (searchParams.get('create')) {
      const activeFolder = currentFolderId || searchParams.get('folder');
      const targetUrl = activeFolder
        ? `/decks?folder=${encodeURIComponent(activeFolder)}`
        : (pathname.startsWith('/decks') ? '/decks' : '/');
      router.replace(targetUrl);
    }
  };

  // Escuchar parámetro de creación (?create=deck o ?create=folder)
  useEffect(() => {
    const createParam = searchParams.get('create');
    const folderParam = searchParams.get('folder');
    if (createParam === 'deck') {
      openCreateModal('deck', folderParam || currentFolderId);
    } else if (createParam === 'folder') {
      openCreateModal('folder', folderParam || currentFolderId);
    }
  }, [searchParams, currentFolderId]);

  // Resolver carpeta activa actual (priorizando estado y con fallback en searchParams)
  const activeFolderId = currentFolderId ?? searchParams.get('folder');

  // Función para navegar entre carpetas actualizando la URL de forma suave y mediante router
  const navigateToFolder = (folderId: string | null) => {
    setCurrentFolderId(folderId);
    setSearchQuery('');
    setFilterMode('all');
    setIsMultiSelectMode(false);
    setSelectedDeckIds(new Set());
    const targetUrl = folderId ? `/decks?folder=${encodeURIComponent(folderId)}` : '/';
    router.push(targetUrl);
    window.history.pushState(null, '', targetUrl);
  };

  // Carpeta activa actual
  const currentFolder = useMemo(() => {
    if (!activeFolderId) return null;
    return decks.find((d) => d.id === activeFolderId) || null;
  }, [decks, activeFolderId]);

  // Construcción dinámica de la cadena de Migas de Pan (Breadcrumbs)
  const breadcrumbs = useMemo(() => {
    const trail: { id: string | null; title: string }[] = [];
    let currId: string | null = activeFolderId;
    const visited = new Set<string>();

    while (currId && !visited.has(currId)) {
      visited.add(currId);
      const found = decks.find((d) => d.id === currId);
      if (!found) break;
      trail.unshift({ id: found.id, title: found.title });
      currId = found.parent_id || null;
    }

    trail.unshift({ id: null, title: 'Inicio' });
    return trail;
  }, [decks, activeFolderId]);

  // Elementos pertenecientes al nivel actual
  const currentLevelDecks = useMemo(() => {
    return decks.filter((deck) => {
      if (!activeFolderId) {
        return !deck.parent_id;
      }
      return deck.parent_id === activeFolderId;
    });
  }, [decks, activeFolderId]);

  // Carpetas disponibles en la base de datos para reubicar elementos
  const availableFoldersForMove = useMemo(() => {
    let result: DeckWithStats[] = [];
    if (!movingDeck) return [];
    if (movingDeck.is_folder) {
      // Evitar ciclos: una carpeta no puede moverse dentro de sí misma ni de sus descendientes
      const descendantIds = new Set<string>([movingDeck.id]);
      let added = true;
      while (added) {
        added = false;
        for (const d of decks) {
          if (d.parent_id && descendantIds.has(d.parent_id) && !descendantIds.has(d.id)) {
            descendantIds.add(d.id);
            added = true;
          }
        }
      }
      result = decks.filter((d) => Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder) && !descendantIds.has(d.id));
    } else {
      result = decks.filter((d) => Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder));
    }
    return [...result].sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
  }, [decks, movingDeck]);

  // Carpetas disponibles en la base de datos para la creación de nuevos elementos
  const availableFoldersForCreate = useMemo(() => {
    return decks
      .filter((d) => Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder))
      .sort((a, b) => a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }));
  }, [decks]);

  // Obtener ruta legible de una carpeta (ej: "Asignatura / Tema 1")
  const getFolderPath = (folderId: string): string => {
    const parts: string[] = [];
    let curr: DeckWithStats | undefined = decks.find((d) => d.id === folderId);
    const visited = new Set<string>();
    while (curr && !visited.has(curr.id)) {
      visited.add(curr.id);
      parts.unshift(curr.title);
      curr = curr.parent_id ? decks.find((d) => d.id === curr!.parent_id) : undefined;
    }
    return parts.join(' / ');
  };

  // Totales globales y de nivel
  const dueCardsTotal = useMemo(
    () => decks.filter((d) => !Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder)).reduce((acc, d) => acc + d.dueCount, 0),
    [decks]
  );
  const totalCards = useMemo(
    () => decks.filter((d) => !Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder)).reduce((acc, d) => acc + d.cardsCount, 0),
    [decks]
  );
  const totalFolders = useMemo(() => decks.filter((d) => Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder)).length, [decks]);
  const totalStudyDecks = useMemo(() => decks.filter((d) => !Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder)).length, [decks]);

  const foldersInLevel = useMemo(
    () => currentLevelDecks.filter((d) => Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder)).length,
    [currentLevelDecks]
  );
  const decksInLevel = useMemo(
    () => currentLevelDecks.filter((d) => !Boolean(d.is_folder || (d as unknown as Record<string, unknown>).isFolder)).length,
    [currentLevelDecks]
  );

  // Métricas de los mazos seleccionados para estudio combinado
  const selectedDecksData = useMemo(() => {
    return decks.filter((d) => selectedDeckIds.has(d.id));
  }, [decks, selectedDeckIds]);

  const selectedDueCount = useMemo(() => {
    return selectedDecksData.reduce((acc, d) => acc + (d.dueCount || 0), 0);
  }, [selectedDecksData]);

  const selectedCardsCount = useMemo(() => {
    return selectedDecksData.reduce((acc, d) => acc + (d.cardsCount || 0), 0);
  }, [selectedDecksData]);

  // Elementos filtrados y ordenados en el nivel actual:
  // 1. Mostrar siempre primero las Carpetas y después los Mazos.
  // 2. Ordenación alfanumérica por título con localeCompare(..., { numeric: true }) para que "Tema 2" preceda a "Tema 10".
  const filteredDecks = useMemo(() => {
    const list = currentLevelDecks.filter((deck) => {
      const isFolder = Boolean(deck.is_folder || (deck as unknown as Record<string, unknown>).isFolder);
      const matchesSearch =
        deck.title.toLowerCase().includes(searchQuery.toLowerCase()) ||
        (deck.description && deck.description.toLowerCase().includes(searchQuery.toLowerCase()));

      if (!matchesSearch) return false;

      if (filterMode === 'due') return !isFolder && deck.dueCount > 0;
      if (filterMode === 'empty') return !isFolder && deck.cardsCount === 0;
      if (filterMode === 'folders') return isFolder;
      return true;
    });

    return [...list].sort((a, b) => {
      const aIsFolder = Boolean(a.is_folder || (a as unknown as Record<string, unknown>).isFolder);
      const bIsFolder = Boolean(b.is_folder || (b as unknown as Record<string, unknown>).isFolder);

      // Mostrar siempre primero las Carpetas y después los Mazos
      if (aIsFolder && !bIsFolder) return -1;
      if (!aIsFolder && bIsFolder) return 1;

      // Ordenación alfanumérica natural por título ("Tema 2" antes que "Tema 10")
      return a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' });
    });
  }, [currentLevelDecks, searchQuery, filterMode]);

  // Manejar Crear Mazo o Carpeta con herencia contextual de parent_id
  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();

    // 1. Determinar explícitamente si es carpeta basado en createType
    const isFolder = createType === 'folder';

    // Log interceptor explícito requerido
    console.log("🛠️ FRONTEND ENVÍA:", { createType, isFolder });

    if (!newTitle.trim()) return;

    setIsCreating(true);

    // 2. Determinar el parent_id activo según la carpeta seleccionada en el modal
    const activeParentId = createParentId.trim() ? createParentId.trim() : null;

    const created = await createDeck({
      title: newTitle.trim(),
      description: newDescription.trim() || undefined,
      color: newColor,
      isFolder: isFolder,
      is_folder: isFolder,
      parentId: activeParentId,
      parent_id: activeParentId,
    });
    setIsCreating(false);

    if (created) {
      setNewTitle('');
      setNewDescription('');
      setNewColor(isFolder ? '#f59e0b' : '#6366f1');
      handleCloseCreateModal();
      // Re-consultar los mazos inmediatamente para garantizar reflejo en UI
      await fetchDecks();
    }
  };

  // Abrir Modal de Edición
  const handleOpenEdit = (e: React.MouseEvent, deck: DeckWithStats) => {
    e.preventDefault();
    e.stopPropagation();
    setEditingDeck(deck);
    setEditTitle(deck.title);
    setEditDescription(deck.description || '');
    setEditColor(deck.color || '#6366f1');
  };

  // Guardar Cambios de Edición
  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingDeck || !editTitle.trim()) return;

    setIsUpdating(true);
    const success = await updateDeck(editingDeck.id, {
      title: editTitle.trim(),
      description: editDescription.trim() || null,
      color: editColor,
    });
    setIsUpdating(false);

    if (success) {
      setEditingDeck(null);
      await fetchDecks();
    }
  };

  // Confirmar Eliminación (en cascada para carpetas)
  const handleConfirmDelete = async () => {
    if (!deletingDeck) return;
    setIsDeleting(true);
    await deleteDeck(deletingDeck.id);
    setIsDeleting(false);
    setDeletingDeck(null);
  };

  // Abrir Modal de Reubicación (Mover a...)
  const handleOpenMove = (deck: DeckWithStats) => {
    setMovingDeck(deck);
    setTargetFolderId(deck.parent_id || '');
  };

  // Abrir Modal de Compartir Mazo
  const handleOpenShare = (deck: DeckWithStats) => {
    setSharingDeckId(deck.id);
  };

  // Confirmar Reubicación (Mover elemento)
  const handleConfirmMove = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!movingDeck) return;

    setIsMoving(true);
    const newParentId = targetFolderId.trim() ? targetFolderId.trim() : null;
    const success = await moveDeck(movingDeck.id, newParentId);
    setIsMoving(false);

    if (success) {
      setMovingDeck(null);
      // Recargar la vista para que el elemento desaparezca del nivel actual y se refleje en su nuevo destino
      await fetchDecks();
    }
  };

  return (
    <div className="flex flex-col gap-6 animate-in fade-in duration-300">
      {/* Banner de retorno de pasarela Stripe */}
      {stripeBanner === 'success' && (
        <div className="order-0 p-4 rounded-2xl bg-gradient-to-r from-emerald-50 via-purple-50 to-white dark:from-emerald-950/60 dark:via-purple-950/40 dark:to-neutral-900 border border-emerald-300 dark:border-emerald-500/40 text-neutral-900 dark:text-white text-xs sm:text-sm flex items-center justify-between gap-3 shadow-md shadow-emerald-500/10 dark:shadow-emerald-950/30 animate-in fade-in">
          <div className="flex items-center gap-3">
            <span className="text-xl shrink-0">🎉</span>
            <div>
              <p className="font-bold text-emerald-700 dark:text-emerald-300">
                {t('dashboard.stripe_success_title', '¡Suscripción PRO Activada con Éxito!')}
              </p>
              <p className="text-neutral-600 dark:text-neutral-300 text-xs mt-0.5">
                {t(
                  'dashboard.stripe_success_desc',
                  'Tu cuenta ha sido ascendida al plan PRO. Ya tienes generaciones de tarjetas ilimitadas con IA y todas las ventajas activadas.'
                )}
              </p>
            </div>
          </div>
          <button
            onClick={() => {
              setStripeBanner(null);
              router.replace('/');
            }}
            className="p-1.5 rounded-lg text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer shrink-0"
            title="Cerrar aviso"
          >
            ✕
          </button>
        </div>
      )}

      {stripeBanner === 'cancelled' && (
        <div className="order-0 p-3.5 rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-neutral-700 dark:text-neutral-300 text-xs flex items-center justify-between gap-3 shadow-sm animate-in fade-in">
          <div className="flex items-center gap-2.5">
            <span className="text-base shrink-0">ℹ️</span>
            <p>
              {t(
                'dashboard.stripe_cancelled_msg',
                'Proceso de suscripción cancelado en Stripe. No se ha realizado ningún cobro.'
              )}
            </p>
          </div>
          <button
            onClick={() => {
              setStripeBanner(null);
              router.replace('/');
            }}
            className="p-1 rounded text-neutral-400 hover:text-neutral-900 dark:hover:text-white transition cursor-pointer shrink-0"
            title="Cerrar aviso"
          >
            ✕
          </button>
        </div>
      )}

      {/* Top Welcome & Actions Header */}
      <div className="order-1 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-neutral-200 dark:border-neutral-800/80">
        <div>
          <div className="flex items-center gap-3">
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-neutral-900 dark:text-white flex items-center gap-2.5">
              {currentFolder ? (
                <>
                  <span className="text-amber-500 dark:text-amber-400">📁</span>
                  <span>{currentFolder.title}</span>
                </>
              ) : (
                <>
                  <span>{t('dashboard.title', 'Tus Mazos y Carpetas')}</span>
                </>
              )}
            </h1>
            <span className="text-xs px-2.5 py-0.5 rounded-full bg-indigo-500/10 border border-indigo-500/30 text-indigo-600 dark:text-indigo-400 font-mono font-medium">
              FSRS v5
            </span>
            {!currentFolderId && (
              <button
                type="button"
                onClick={() => openTutorial(0)}
                className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-medium bg-neutral-100 hover:bg-neutral-200 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-neutral-600 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white transition-colors cursor-pointer"
                title={t('settings.tutorial_button', 'Ver tutorial')}
              >
                <GraduationCap className="w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400" />
                <span>{t('settings.tutorial_pill', 'Ver tutorial')}</span>
              </button>
            )}
          </div>
          <p className="text-sm text-slate-600 dark:text-neutral-400 mt-1">
            {currentFolder
              ? `${t('dashboard.folder_title_prefix', 'Explorando carpeta actual')} • ${foldersInLevel} ${foldersInLevel === 1 ? t('dashboard.item_singular', 'subcarpeta') : 'subcarpetas'} y ${decksInLevel} ${decksInLevel === 1 ? t('dashboard.cards_count_singular', 'mazo') : 'mazos'}.`
              : t('dashboard.subtitle', 'Estructura tu temario en Asignaturas > Temas > Mazos y repasa con repetición espaciada.')}
          </p>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-2 shrink-0 flex-wrap relative w-full sm:w-auto justify-between sm:justify-start">
          {currentFolderId && (
            <button
              onClick={() => {
                const parentId = currentFolder?.parent_id || null;
                navigateToFolder(parentId);
              }}
              className="inline-flex items-center justify-center gap-1 px-2.5 py-1.5 sm:px-3.5 sm:py-2.5 rounded-xl bg-white hover:bg-neutral-100 dark:bg-neutral-900 dark:hover:bg-neutral-800 border border-neutral-200 dark:border-neutral-800 text-slate-800 dark:text-neutral-300 hover:text-black dark:hover:text-white text-xs font-medium transition active:scale-95 shrink-0 shadow-sm"
            >
              <ChevronLeft className="w-3.5 h-3.5 sm:w-4 sm:h-4" />
              <span>{t('dashboard.up_level', 'Subir nivel')}</span>
            </button>
          )}

          {/* En móvil (< sm): Botón toggle Combinar Mazos sin desbordar */}
          {currentFolderId && decksInLevel >= 2 && (
            <button
              type="button"
              onClick={() => {
                setIsMultiSelectMode((prev) => {
                  if (prev) {
                    setSelectedDeckIds(new Set());
                  }
                  return !prev;
                });
              }}
              className={`sm:hidden inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl border text-xs font-semibold transition active:scale-95 shrink-0 shadow-sm cursor-pointer ${
                isMultiSelectMode
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-indigo-600/25 ring-2 ring-indigo-500/30'
                  : 'bg-white hover:bg-neutral-100 dark:bg-neutral-900 dark:hover:bg-neutral-800 border-neutral-200 dark:border-neutral-800 text-slate-800 dark:text-neutral-300'
              }`}
              title={isMultiSelectMode ? t('dashboard.cancel_combine', 'Cancelar selección') : t('dashboard.combine_decks', 'Combinar mazos')}
            >
              <Layers className={`w-3.5 h-3.5 ${isMultiSelectMode ? 'text-white' : 'text-indigo-500'}`} />
              <span>{isMultiSelectMode ? t('dashboard.cancel_combine', 'Cancelar') : t('dashboard.combine_decks', 'Combinar')}</span>
            </button>
          )}

          {/* Botón Principal "Crear" con Menú Desplegable (Visible SOLO en Móvil; se oculta en carpetas vacías para priorizar el empty state) */}
          {(!currentFolderId || filteredDecks.length > 0) && (
            <NewMenuDropdown
              className="flex md:hidden ml-auto"
              onSelectDeck={() => openCreateModal('deck')}
              onSelectFolder={() => openCreateModal('folder')}
            />
          )}
        </div>
      </div>

      {error && (
        <div className="order-2 p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-500 dark:text-rose-400 text-xs flex items-center justify-between animate-in fade-in">
          <span>{error}</span>
          <button onClick={() => fetchDecks()} className="underline hover:text-rose-600 dark:hover:text-rose-300 font-medium ml-2">
            {t('common.retry', 'Reintentar')}
          </button>
        </div>
      )}

      {/* Migas de pan (Breadcrumbs) Dinámicas y Discretas */}
      <nav
        aria-label="Migas de pan"
        className={`order-2 ${!currentFolder ? 'hidden md:flex' : 'flex'} items-center gap-1 p-1.5 px-3 rounded-xl bg-white/80 dark:bg-neutral-900/70 border border-neutral-200 dark:border-neutral-800/90 text-xs overflow-x-auto shadow-sm`}
      >
        <span className="text-neutral-500 dark:text-neutral-400 font-mono text-[11px] uppercase mr-1.5 flex items-center gap-1 shrink-0">
          <Folder className="w-3.5 h-3.5 text-neutral-400 dark:text-neutral-500" />
          {t('dashboard.location', 'Ubicación:')}
        </span>

        {breadcrumbs.map((crumb, idx) => {
          const isLast = idx === breadcrumbs.length - 1;
          return (
            <div key={crumb.id ?? 'root'} className="flex items-center gap-1 shrink-0">
              {idx > 0 && <span className="text-neutral-400 dark:text-neutral-600 font-bold px-0.5">›</span>}
              <button
                type="button"
                onClick={() => navigateToFolder(crumb.id)}
                disabled={isLast}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg transition-all ${
                  isLast
                    ? 'bg-neutral-100 dark:bg-neutral-800 text-neutral-900 dark:text-white font-semibold cursor-default border border-neutral-300/80 dark:border-neutral-700/60 shadow-sm'
                    : 'text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800/80 active:scale-95'
                }`}
              >
                {crumb.id === null ? (
                  <>
                    <span>🏠</span>
                    <span>{t('dashboard.home', 'Inicio')}</span>
                  </>
                ) : (
                  <>
                    <span>📁</span>
                    <span className="max-w-[170px] truncate">{crumb.title}</span>
                  </>
                )}
              </button>
            </div>
          );
        })}
      </nav>

      {/* Metrics Row: 4 Metric Cards */}
      {!currentFolder && (
        <div className="order-5 md:order-3 hidden md:grid md:grid-cols-2 lg:grid-cols-4 gap-4">
          {/* Stat 1: Tarjetas a Repasar Hoy */}
          <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800/80 backdrop-blur-sm relative overflow-hidden group hover:border-neutral-300 dark:hover:border-neutral-700/80 transition-all duration-200 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
                {t('dashboard.stats_due', 'Repasos para Hoy')}
              </span>
              <div className="w-8 h-8 rounded-lg bg-rose-500/10 text-rose-500 dark:text-rose-400 border border-rose-500/20 flex items-center justify-center">
                <Clock className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-extrabold text-neutral-900 dark:text-white">{dueCardsTotal}</span>
              <span className="text-xs text-neutral-500 dark:text-neutral-400">{t('dashboard.stats_due_sub', 'tarjetas debidas')}</span>
            </div>
            <div className="mt-2 text-xs font-medium">
              {dueCardsTotal > 0 ? (
                <span className="text-rose-500 dark:text-rose-400 flex items-center gap-1.5">
                  <span className="w-2 h-2 rounded-full bg-rose-500 animate-pulse" />
                  {t('dashboard.stats_due_pending', 'Pendientes de estudio')}
                </span>
              ) : (
                <span className="text-emerald-600 dark:text-emerald-400">{t('dashboard.stats_due_all_done', 'Todo al día')}</span>
              )}
            </div>
          </div>

          {/* Stat 2: Total de Tarjetas Registradas */}
          <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800/80 backdrop-blur-sm relative overflow-hidden group hover:border-neutral-300 dark:hover:border-neutral-700/80 transition-all duration-200 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
                {t('dashboard.stats_total_cards', 'Total Tarjetas')}
              </span>
              <div className="w-8 h-8 rounded-lg bg-blue-500/10 text-blue-600 dark:text-blue-400 border border-blue-500/20 flex items-center justify-center">
                <FileText className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-extrabold text-neutral-900 dark:text-white">{totalCards}</span>
              <span className="text-xs text-neutral-500 dark:text-neutral-400">{t('dashboard.stats_total_cards_sub', 'en mazos de estudio')}</span>
            </div>
            <div className="mt-2 text-xs text-neutral-500 dark:text-neutral-400 font-medium">
              {t('dashboard.stats_total_cards_note', 'Almacenadas en PostgreSQL')}
            </div>
          </div>

          {/* Stat 3: Organización Actual */}
          <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800/80 backdrop-blur-sm relative overflow-hidden group hover:border-neutral-300 dark:hover:border-neutral-700/80 transition-all duration-200 shadow-sm">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
                {currentFolder ? t('dashboard.stats_structure_folder', 'En esta Carpeta') : t('dashboard.stats_structure_global', 'Estructura Global')}
              </span>
              <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-500 dark:text-amber-400 border border-amber-500/20 flex items-center justify-center">
                <Folder className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-extrabold text-neutral-900 dark:text-white">
                {currentFolder ? currentLevelDecks.length : decks.length}
              </span>
              <span className="text-xs text-neutral-500 dark:text-neutral-400">
                {currentFolder ? t('dashboard.stats_items_here', 'elementos aquí') : t('dashboard.stats_items_total', 'elementos en total')}
              </span>
            </div>
            <div className="mt-2 text-xs text-amber-600 dark:text-amber-400 font-medium">
              {currentFolder
                ? `${foldersInLevel} ${t('dashboard.filter_folders', 'carpetas').toLowerCase()} • ${decksInLevel} ${t('nav.decks', 'mazos').toLowerCase()}`
                : `${totalFolders} ${t('dashboard.filter_folders', 'carpetas').toLowerCase()} • ${totalStudyDecks} ${t('nav.decks', 'mazos').toLowerCase()}`}
            </div>
          </div>

          {/* Stat 4: 🔥 Racha Activa */}
          <Link
            href="/stats"
            className="p-5 rounded-2xl bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800/80 backdrop-blur-sm relative overflow-hidden group hover:border-amber-400/60 dark:hover:border-amber-500/40 transition-all duration-200 block shadow-sm"
          >
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider group-hover:text-amber-600 dark:group-hover:text-amber-300 transition flex items-center gap-1.5">
                <span>🔥</span>
                <span>{t('dashboard.stats_streak', 'Racha Activa')}</span>
              </span>
              <div className="w-8 h-8 rounded-lg bg-amber-500/10 text-amber-500 dark:text-amber-400 border border-amber-500/20 flex items-center justify-center group-hover:scale-110 transition-transform">
                <Flame className="w-4 h-4" />
              </div>
            </div>
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-extrabold text-neutral-900 dark:text-white group-hover:text-amber-600 dark:group-hover:text-amber-400 transition">
                {streak.current}
              </span>
              <span className="text-xs text-neutral-500 dark:text-neutral-400 font-medium">
                {streak.current === 1 ? t('dashboard.stats_streak_day', 'día consecutivo') : t('dashboard.stats_streak_days', 'días consecutivos')}
              </span>
            </div>
            <div className="mt-2 text-xs font-medium flex items-center justify-between">
              <span className={streak.studiedToday ? 'text-amber-600 dark:text-amber-400 font-medium' : 'text-neutral-500 dark:text-neutral-400'}>
                {streak.studiedToday
                  ? t('dashboard.stats_streak_active_today', '🔥 Racha activa hoy')
                  : streak.current > 0
                  ? t('dashboard.stats_streak_study_today', '⚡ Estudia hoy para mantenerla')
                  : t('dashboard.stats_streak_ignite', '¡Repasa hoy para encenderla!')}
              </span>
              {streak.max > 0 && (
                <span className="text-[11px] font-mono text-neutral-400 dark:text-neutral-500">
                  {t('dashboard.stats_streak_record', 'Récord:')} {streak.max}d
                </span>
              )}
            </div>
          </Link>
        </div>
      )}

      {/* Controls Bar: Search & Filters */}
      <div className="order-3 md:order-4 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-2">
        {/* Search Input & Desktop Combinar Mazos */}
        <div className="flex items-center gap-2 flex-1 max-w-lg">
          <div className="relative flex-1">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder={
                currentFolder
                  ? t('dashboard.search_placeholder_folder', `Buscar en "${currentFolder.title}"...`).replace('{folder}', currentFolder.title)
                  : t('dashboard.search_placeholder_root', 'Buscar por título o descripción...')
              }
              className="w-full text-xs font-medium pl-9 pr-4 py-2.5 rounded-xl bg-white dark:bg-neutral-900/80 border border-neutral-300 dark:border-neutral-800 text-slate-800 dark:text-white placeholder-slate-400 dark:placeholder-neutral-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition shadow-sm"
            />
            <Search className="w-4 h-4 text-slate-400 dark:text-neutral-500 absolute left-3 top-3 pointer-events-none" />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-2.5 text-slate-400 hover:text-slate-900 dark:hover:text-white p-0.5 rounded transition cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Reubicación en Escritorio: Botón Combinar Mazos junto a la búsqueda */}
          {currentFolderId && decksInLevel >= 2 && (
            <button
              type="button"
              onClick={() => {
                setIsMultiSelectMode((prev) => {
                  if (prev) {
                    setSelectedDeckIds(new Set());
                  }
                  return !prev;
                });
              }}
              className={`hidden sm:inline-flex items-center justify-center gap-1.5 px-3.5 py-2.5 rounded-xl border text-xs font-semibold transition active:scale-95 shrink-0 shadow-sm cursor-pointer ${
                isMultiSelectMode
                  ? 'bg-indigo-600 text-white border-indigo-600 shadow-indigo-600/25 ring-2 ring-indigo-500/30'
                  : 'bg-white hover:bg-neutral-100 dark:bg-neutral-900 dark:hover:bg-neutral-800 border-neutral-200 dark:border-neutral-800 text-slate-800 dark:text-neutral-300 hover:text-black dark:hover:text-white'
              }`}
              title={isMultiSelectMode ? t('dashboard.cancel_combine', 'Cancelar selección') : t('dashboard.combine_decks', 'Combinar mazos')}
            >
              <Layers className={`w-4 h-4 ${isMultiSelectMode ? 'text-white' : 'text-indigo-500'}`} />
              <span>{isMultiSelectMode ? t('dashboard.cancel_combine', 'Cancelar selección') : t('dashboard.combine_decks', 'Combinar mazos')}</span>
            </button>
          )}
        </div>

        {/* Filter Pills */}
        <div className={`${currentFolder ? 'hidden md:flex' : 'flex'} items-center gap-1.5 self-start sm:self-auto p-1 rounded-xl bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 text-xs flex-wrap`}>
          <button
            onClick={() => setFilterMode('all')}
            className={`px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${
              filterMode === 'all'
                ? 'bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-sm font-semibold'
                : 'text-slate-600 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {t('dashboard.filter_all', 'Todos')} ({currentLevelDecks.length})
          </button>
          <button
            onClick={() => setFilterMode('folders')}
            className={`px-3 py-1.5 rounded-lg font-medium transition flex items-center gap-1.5 cursor-pointer ${
              filterMode === 'folders'
                ? 'bg-amber-500/20 text-amber-800 dark:text-amber-300 border border-amber-500/30 font-semibold'
                : 'text-slate-600 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <span>📁 {t('dashboard.filter_folders', 'Carpetas')} ({foldersInLevel})</span>
          </button>
          <button
            onClick={() => setFilterMode('due')}
            className={`px-3 py-1.5 rounded-lg font-medium transition flex items-center gap-1.5 cursor-pointer ${
              filterMode === 'due'
                ? 'bg-rose-500/20 text-rose-800 dark:text-rose-300 border border-rose-500/30 font-semibold'
                : 'text-slate-600 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            <span className="w-1.5 h-1.5 rounded-full bg-rose-500" />
            {t('dashboard.filter_due', 'Pendientes')} ({currentLevelDecks.filter((d) => !d.is_folder && d.dueCount > 0).length})
          </button>
          <button
            onClick={() => setFilterMode('empty')}
            className={`px-3 py-1.5 rounded-lg font-medium transition cursor-pointer ${
              filterMode === 'empty'
                ? 'bg-white dark:bg-neutral-800 text-slate-900 dark:text-white shadow-sm font-semibold'
                : 'text-slate-600 dark:text-neutral-400 hover:text-slate-900 dark:hover:text-white'
            }`}
          >
            {t('dashboard.filter_empty', 'Vacíos')} ({currentLevelDecks.filter((d) => !d.is_folder && d.cardsCount === 0).length})
          </button>
        </div>
      </div>

      {/* Grid de Elementos (Carpetas y Mazos) */}
      <section className="order-4 md:order-5 space-y-4">
        {isLoading && decks.length === 0 ? (
          <div className="p-16 text-center text-neutral-500 dark:text-neutral-400 text-sm">
            <div className="w-6 h-6 border-2 border-indigo-500 border-t-transparent rounded-full animate-spin mx-auto mb-3" />
            {t('dashboard.loading_supabase', 'Cargando tus elementos desde Supabase...')}
          </div>
        ) : filteredDecks.length === 0 ? (
          /* Empty State */
          <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 bg-white/50 dark:bg-neutral-900/30 px-4 py-7 sm:py-9 md:p-12 text-center flex flex-col items-center justify-center space-y-3 sm:space-y-4 shadow-sm">
            <div className="w-11 h-11 sm:w-14 sm:h-14 md:w-16 md:h-16 rounded-xl sm:rounded-2xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 flex items-center justify-center text-neutral-400 dark:text-neutral-500 shadow-inner text-xl sm:text-2xl shrink-0">
              {currentFolder ? '📁' : '🗂️'}
            </div>
            <div>
              <h3 className="text-sm sm:text-base font-semibold text-neutral-900 dark:text-white leading-tight">
                {searchQuery || filterMode !== 'all'
                  ? t('dashboard.empty_search_title', 'No se encontraron elementos con los filtros actuales')
                  : currentFolder
                  ? t('dashboard.empty_folder_title', `La carpeta "${currentFolder.title}" está vacía`).replace('{folder}', currentFolder.title)
                  : t('dashboard.empty_root_title', 'No tienes elementos creados en el nivel raíz')}
              </h3>
              <p className="mt-1 text-[11px] sm:text-xs text-neutral-500 dark:text-neutral-400 max-w-sm mx-auto leading-relaxed">
                {searchQuery || filterMode !== 'all'
                  ? t('dashboard.empty_search_desc', 'Prueba a cambiar tu búsqueda o selecciona otro filtro.')
                  : currentFolder
                  ? t('dashboard.empty_folder_desc', 'Organiza esta sección añadiendo subcarpetas (ej. temas) o mazos de estudio con tarjetas.')
                  : t('dashboard.empty_root_desc', 'Crea tu primera asignatura o mazo de estudio para comenzar.')}
              </p>
            </div>

            {!searchQuery && filterMode === 'all' && (
              <div className="flex items-center gap-2 sm:gap-3 pt-1 sm:pt-2 flex-wrap justify-center w-full max-w-xs sm:max-w-none">
                <button
                  onClick={() => openCreateModal('folder')}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 sm:px-4 sm:py-2 rounded-xl bg-white hover:bg-neutral-100 dark:bg-neutral-900 dark:hover:bg-neutral-800 text-amber-600 dark:text-amber-300 font-medium text-xs transition active:scale-95 border border-neutral-300 dark:border-neutral-700/80 shadow-sm cursor-pointer"
                >
                  <span>📁</span>
                  <span>{currentFolder ? t('dashboard.create_subfolder', 'Crear Subcarpeta') : t('dashboard.create_folder', 'Crear Carpeta')}</span>
                </button>
                <button
                  onClick={() => openCreateModal('deck')}
                  className="inline-flex items-center justify-center gap-1.5 px-3.5 py-1.5 sm:px-4 sm:py-2 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-medium text-xs shadow-md sm:shadow-lg shadow-indigo-600/25 transition active:scale-95 cursor-pointer"
                >
                  <span>🃏</span>
                  <span>{currentFolder ? t('dashboard.create_deck_here', 'Crear Mazo aquí') : t('dashboard.create_deck', 'Crear Mazo de Estudio')}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          /* Cuadrícula de Carpetas y Mazos */
          <div className="grid grid-cols-2 md:grid-cols-2 lg:grid-cols-3 gap-2.5 sm:gap-4 md:gap-5">
            {filteredDecks.map((deck, idx) => {
              const isFolder = Boolean(deck.is_folder || (deck as unknown as Record<string, unknown>).isFolder);
              const accentColor = deck.color || (isFolder ? '#f59e0b' : '#6366f1');
              const hasDue = deck.dueCount > 0;
              const hasCards = deck.cardsCount > 0;
              const isMobileRight = idx % 2 === 1;
              const isDesktopRight = (idx + 1) % 3 === 0;
              const popoverPositionClass = isMobileRight
                ? isDesktopRight
                  ? 'right-0'
                  : 'right-0 sm:left-0 sm:right-auto'
                : isDesktopRight
                ? 'left-0 lg:left-auto lg:right-0'
                : 'left-0';

              // Renderizado para CARPETA
              if (isFolder) {
                return (
                  <div
                    key={deck.id}
                    onClick={isMultiSelectMode ? undefined : () => navigateToFolder(deck.id)}
                    style={getDeckColorStyles(accentColor)}
                    className={`group rounded-xl sm:rounded-2xl border border-neutral-200/90 dark:border-neutral-800 bg-white dark:bg-neutral-900/60 p-3 sm:p-5 transition-all duration-200 flex flex-col justify-between relative shadow-sm hover:shadow-md hover:shadow-neutral-950/5 dark:hover:shadow-black/50 hover:-translate-y-0.5 ${
                      isMultiSelectMode
                        ? 'opacity-40 pointer-events-none cursor-not-allowed'
                        : 'hover:border-[var(--deck-accent)]/50 cursor-pointer'
                    }`}
                  >
                    <div>
                      {/* Top Bar: Icono de Carpeta dinámico según su color, Badge de Carpeta y Menú Desplegable (⋮) */}
                      <div className="flex items-center justify-between gap-1.5 sm:gap-2 mb-2 sm:mb-3">
                        <div className="flex items-center gap-1.5 sm:gap-2.5 min-w-0">
                          <div
                            className="w-7 h-7 sm:w-8 sm:h-8 rounded-lg sm:rounded-xl flex items-center justify-center text-xs sm:text-sm shadow-sm border shrink-0 transition-colors bg-[var(--deck-accent-10)] border-[var(--deck-accent-40)] text-[var(--deck-accent)]"
                          >
                            <Folder
                              className="w-4 h-4 sm:w-4.5 sm:h-4.5 text-[var(--deck-accent)] fill-[var(--deck-accent-20)]"
                            />
                          </div>
                          <span
                            className="text-[10px] sm:text-xs px-2 sm:px-2.5 py-0.5 rounded-full font-mono font-medium border truncate transition-colors bg-[var(--deck-accent-10)] border-[var(--deck-accent-40)] text-[var(--deck-accent)]"
                          >
                            {t('dashboard.folder_badge', 'Carpeta')}
                          </span>
                        </div>

                        {/* Menú Desplegable de Tres Puntos (⋮) */}
                        <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setActiveDropdownDeckId(activeDropdownDeckId === deck.id ? null : deck.id);
                            }}
                            title={t('dashboard.options_folder', 'Opciones de la carpeta')}
                            className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition flex items-center justify-center font-bold text-xs sm:text-sm tracking-wider cursor-pointer"
                          >
                            ⋮
                          </button>

                          {activeDropdownDeckId === deck.id && (
                            <div
                              className="absolute right-0 top-8 w-44 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl p-1 z-30 animate-in fade-in zoom-in-95 duration-100 text-xs"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setActiveDropdownDeckId(null);
                                  handleOpenMove(deck);
                                }}
                                className="w-full text-left px-3 py-2 rounded-lg text-neutral-700 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2 transition cursor-pointer"
                              >
                                <span className="text-sm">📁</span>
                                <span>{t('dashboard.move_to', 'Mover a...')}</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setActiveDropdownDeckId(null);
                                  handleOpenEdit(e, deck);
                                }}
                                className="w-full text-left px-3 py-2 rounded-lg text-neutral-700 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2 transition cursor-pointer"
                              >
                                <span className="text-sm">✏️</span>
                                <span>{t('dashboard.edit_name', 'Editar nombre')}</span>
                              </button>
                              <div className="my-1 border-t border-neutral-200 dark:border-neutral-800/80" />
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setActiveDropdownDeckId(null);
                                  setDeletingDeck(deck);
                                }}
                                className="w-full text-left px-3 py-2 rounded-lg text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 hover:bg-rose-500/10 flex items-center gap-2 transition cursor-pointer"
                              >
                                <span className="text-sm">🗑️</span>
                                <span>{t('dashboard.delete_folder', 'Eliminar carpeta')}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Folder Title & Description */}
                      <h3 className="text-xs sm:text-base font-bold text-neutral-900 dark:text-white tracking-tight line-clamp-1 group-hover:text-[var(--deck-accent)] transition flex items-center gap-1.5">
                        <span>{deck.title}</span>
                      </h3>
                      <p className="text-[10px] sm:text-xs text-slate-600 dark:text-neutral-400 mt-0.5 sm:mt-1 line-clamp-1 sm:line-clamp-2 leading-tight sm:leading-relaxed min-h-0 sm:min-h-[2rem]">
                        {deck.description || 'Carpeta organizadora de temas y mazos.'}
                      </p>

                      {/* Recuento de Elementos Contenidos */}
                      <div className="mt-2.5 sm:mt-3.5 pt-2 sm:pt-3 border-t border-neutral-200 dark:border-neutral-800/60">
                        <div className="flex items-center justify-between text-[10px] sm:text-xs">
                          <span className="text-slate-600 dark:text-neutral-400 font-medium hidden sm:inline">{t('dashboard.folder_content', 'Contenido:')}</span>
                          <span className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 font-medium text-[10px] sm:text-xs border border-neutral-200 dark:border-neutral-700/50">
                            <span>📁</span>
                            <span>
                              {deck.childrenCount ?? 0} {deck.childrenCount === 1 ? t('dashboard.item_singular', 'elem.') : t('dashboard.item_plural', 'elem.')}
                            </span>
                          </span>
                        </div>
                      </div>
                    </div>

                    {/* Pie de la Carpeta */}
                    <div className="mt-3 sm:mt-5 pt-2 sm:pt-3 border-t border-neutral-200 dark:border-neutral-800/80 flex items-center justify-between gap-1 sm:gap-2">
                      <button
                        type="button"
                        onClick={() => navigateToFolder(deck.id)}
                        className="inline-flex items-center justify-center gap-1 text-[11px] sm:text-xs font-medium px-2 sm:px-4 py-1.5 sm:py-2 rounded-lg sm:rounded-xl bg-[var(--deck-accent)] text-white border-2 border-[var(--deck-accent)] hover:brightness-110 transition-all duration-150 active:scale-95 flex-1 min-w-0 cursor-pointer"
                      >
                        <span className="truncate">{t('dashboard.open_folder', 'Abrir')}</span>
                        <span className="shrink-0">→</span>
                      </button>
                      <button
                        type="button"
                        onClick={(e) => handleOpenEdit(e, deck)}
                        title={t('dashboard.manage', 'Gestionar')}
                        className="inline-flex items-center justify-center gap-1 text-[11px] sm:text-xs font-medium bg-transparent hover:bg-[var(--deck-accent-10)] text-[var(--deck-accent)] border-2 border-[var(--deck-accent)] px-2 py-1.5 sm:px-3 sm:py-2 rounded-lg sm:rounded-xl transition-colors shrink-0 active:scale-95 cursor-pointer"
                      >
                        <Settings className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[var(--deck-accent)]" />
                        <span className="hidden sm:inline">{t('dashboard.manage', 'Gestionar')}</span>
                        <span className="hidden sm:inline">→</span>
                      </button>
                    </div>
                  </div>
                );
              }

              // Renderizado para MAZO DE ESTUDIO
              return (
                <div
                  key={deck.id}
                  onClick={isMultiSelectMode ? () => toggleDeckSelection(deck.id) : undefined}
                  style={getDeckColorStyles(accentColor)}
                  className={`group rounded-xl sm:rounded-2xl border bg-white dark:bg-neutral-900/60 p-3 sm:p-5 transition-all duration-200 flex flex-col justify-between relative shadow-sm hover:shadow-md hover:shadow-neutral-950/5 dark:hover:shadow-black/40 hover:-translate-y-0.5 ${
                    isMultiSelectMode
                      ? selectedDeckIds.has(deck.id)
                        ? 'ring-2 ring-[var(--deck-accent)] border-[var(--deck-accent)] bg-[var(--deck-accent-10)] cursor-pointer shadow-sm'
                        : 'border-neutral-200/90 dark:border-neutral-800 hover:border-[var(--deck-accent)]/60 cursor-pointer'
                      : 'border-neutral-200/90 dark:border-neutral-800 hover:border-[var(--deck-accent)]/60'
                  }`}
                >
                  <div>
                    {/* Top Bar */}
                    <div className="flex items-center justify-between gap-1.5 sm:gap-2 mb-2 sm:mb-3">
                      <div className="flex items-center gap-1.5 sm:gap-2 min-w-0">
                        {isMultiSelectMode && (
                          <div
                            className={`w-5 h-5 rounded-full flex items-center justify-center border-2 transition-all shrink-0 ${
                              selectedDeckIds.has(deck.id)
                                ? 'bg-[var(--deck-accent)] border-[var(--deck-accent)] text-white shadow-sm scale-105'
                                : 'border-neutral-300 dark:border-neutral-600 bg-white/50 dark:bg-neutral-800/50'
                            }`}
                          >
                            {selectedDeckIds.has(deck.id) && <Check className="w-3 h-3 stroke-[3]" />}
                          </div>
                        )}
                        <span
                          className="w-2.5 h-2.5 sm:w-3 sm:h-3 rounded-full shrink-0 shadow-sm bg-[var(--deck-accent)]"
                        />
                        <span className="text-[10px] sm:text-xs px-2 sm:px-2.5 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-800/80 text-neutral-700 dark:text-neutral-300 font-mono font-medium border border-neutral-200 dark:border-neutral-700/40 truncate">
                          {deck.cardsCount} <span className="hidden sm:inline">{deck.cardsCount === 1 ? t('dashboard.cards_count_singular', 'tarjeta') : t('dashboard.cards_count_plural', 'tarjetas')}</span><span className="sm:hidden">t.</span>
                        </span>
                      </div>

                      {/* Menú Desplegable de Tres Puntos (⋮) - Oculto en modo selección */}
                      {!isMultiSelectMode && (
                        <div className="relative shrink-0" onClick={(e) => e.stopPropagation()}>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.preventDefault();
                              e.stopPropagation();
                              setActiveDropdownDeckId(activeDropdownDeckId === deck.id ? null : deck.id);
                            }}
                            title={t('dashboard.options_deck', 'Opciones del mazo')}
                            className="w-6 h-6 sm:w-7 sm:h-7 rounded-lg text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 transition flex items-center justify-center font-bold text-xs sm:text-sm tracking-wider cursor-pointer"
                          >
                            ⋮
                          </button>

                          {activeDropdownDeckId === deck.id && (
                            <div
                              className="absolute right-0 top-8 w-44 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 shadow-2xl p-1 z-30 animate-in fade-in zoom-in-95 duration-100 text-xs"
                              onClick={(e) => e.stopPropagation()}
                            >
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setActiveDropdownDeckId(null);
                                  handleOpenShare(deck);
                                }}
                                className="w-full text-left px-3 py-2 rounded-lg text-neutral-700 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2 transition cursor-pointer"
                              >
                                <span className="text-sm">🔗</span>
                                <span>{t('dashboard.share_deck', 'Compartir Mazo')}</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setActiveDropdownDeckId(null);
                                  handleOpenMove(deck);
                                }}
                                className="w-full text-left px-3 py-2 rounded-lg text-neutral-700 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2 transition cursor-pointer"
                              >
                                <span className="text-sm">📁</span>
                                <span>{t('dashboard.move_to', 'Mover a...')}</span>
                              </button>
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setActiveDropdownDeckId(null);
                                  handleOpenEdit(e, deck);
                                }}
                                className="w-full text-left px-3 py-2 rounded-lg text-neutral-700 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800 flex items-center gap-2 transition cursor-pointer"
                              >
                                <span className="text-sm">✏️</span>
                                <span>{t('dashboard.edit_deck', 'Editar Mazo')}</span>
                              </button>
                              <div className="my-1 border-t border-neutral-200 dark:border-neutral-800/80" />
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.preventDefault();
                                  e.stopPropagation();
                                  setActiveDropdownDeckId(null);
                                  setDeletingDeck(deck);
                                }}
                                className="w-full text-left px-3 py-2 rounded-lg text-rose-600 dark:text-rose-400 hover:text-rose-700 dark:hover:text-rose-300 hover:bg-rose-500/10 flex items-center gap-2 transition cursor-pointer"
                              >
                                <span className="text-sm">🗑️</span>
                                <span>{t('dashboard.delete_deck', 'Eliminar Mazo')}</span>
                              </button>
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Mazo Title & Description */}
                    {isMultiSelectMode ? (
                      <div className="block select-none">
                        <h3 className="text-xs sm:text-base font-bold text-neutral-900 dark:text-white tracking-tight line-clamp-1">
                          {deck.title}
                        </h3>
                      </div>
                    ) : (
                      <Link href={`/decks/${deck.id}`} className="block group-hover:text-[var(--deck-accent)] transition">
                        <h3 className="text-xs sm:text-base font-bold text-neutral-900 dark:text-white tracking-tight line-clamp-1 group-hover:text-[var(--deck-accent)] transition">
                          {deck.title}
                        </h3>
                      </Link>
                    )}
                    <p className="text-[10px] sm:text-xs text-slate-600 dark:text-neutral-400 mt-0.5 sm:mt-1 line-clamp-1 sm:line-clamp-2 leading-tight sm:leading-relaxed min-h-0 sm:min-h-[2rem]">
                      {deck.description || 'Sin descripción añadida.'}
                    </p>

                    {/* Indicador Numérico de Tarjetas a Repasar Hoy (FSRS due_date) */}
                    <div className="mt-2.5 sm:mt-3.5 pt-2 sm:pt-3 border-t border-neutral-200 dark:border-neutral-800/60">
                      <div className="flex items-center justify-between text-[10px] sm:text-xs">
                        <span className="text-slate-600 dark:text-neutral-400 font-medium hidden sm:inline">{t('dashboard.fsrs_review', 'Repaso FSRS:')}</span>
                        {hasDue ? (
                          <span className="inline-flex items-center gap-1 sm:gap-1.5 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full bg-rose-500/15 border border-rose-500/30 text-rose-600 dark:text-rose-300 font-semibold text-[10px] sm:text-xs animate-in fade-in">
                            <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
                            <span>{deck.dueCount}</span>
                            <span className="hidden sm:inline">{t('dashboard.due_today', 'para repasar hoy')}</span>
                            <span className="sm:hidden">hoy</span>
                          </span>
                        ) : hasCards ? (
                          <span className="inline-flex items-center gap-1 px-2 sm:px-2.5 py-0.5 sm:py-1 rounded-full bg-emerald-500/10 border border-emerald-500/25 text-emerald-600 dark:text-emerald-400 font-medium text-[10px] sm:text-xs">
                            <Check className="w-3 h-3 sm:w-3.5 sm:h-3.5" />
                            <span className="hidden sm:inline">{t('dashboard.all_caught_up', 'Al día (0 pendientes)')}</span>
                            <span className="sm:hidden">Al día</span>
                          </span>
                        ) : (
                          <span className="text-neutral-400 dark:text-neutral-500 text-[10px] sm:text-xs font-mono">
                            <span className="hidden sm:inline">{t('dashboard.no_cards', 'Mazo sin tarjetas')}</span>
                            <span className="sm:hidden">Vacío</span>
                          </span>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Pie del Mazo */}
                  {isMultiSelectMode ? (
                    <div className="mt-3 sm:mt-5 pt-2 sm:pt-3 border-t border-neutral-200 dark:border-neutral-800/80 flex items-center justify-between text-xs select-none">
                      <span className="text-[11px] font-medium">
                        {selectedDeckIds.has(deck.id) ? (
                          <span className="text-[var(--deck-accent)] font-semibold flex items-center gap-1">
                            <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                            <span>{t('dashboard.deck_selected', 'Seleccionado')}</span>
                          </span>
                        ) : (
                          <span className="text-neutral-400 dark:text-neutral-500">
                            {t('dashboard.click_to_select', 'Toca para seleccionar')}
                          </span>
                        )}
                      </span>
                      <span className="text-[10px] sm:text-[11px] font-mono text-neutral-400">
                        {deck.dueCount > 0 ? (
                          <span className="text-rose-500 dark:text-rose-400 font-semibold">{deck.dueCount} pendientes</span>
                        ) : (
                          <span>0 pendientes</span>
                        )}
                      </span>
                    </div>
                  ) : (
                    <div className="mt-3 sm:mt-5 pt-2 sm:pt-3 border-t border-neutral-200 dark:border-neutral-800/80 flex items-center justify-between gap-1 sm:gap-2">
                      <div className="relative flex-1 min-w-0">
                        <button
                          type="button"
                          disabled={!hasCards}
                          onClick={(e) => {
                            e.preventDefault();
                            e.stopPropagation();
                            setActiveDropdownDeckId(null);
                            setActiveStudyMenuDeckId((prev) => (prev === deck.id ? null : deck.id));
                          }}
                          className={`w-full inline-flex items-center justify-center gap-1.5 text-[11px] sm:text-xs font-semibold px-2 sm:px-4 py-1.5 sm:py-2 rounded-lg sm:rounded-xl transition-all duration-150 cursor-pointer ${
                            !hasCards
                              ? 'bg-neutral-100 dark:bg-neutral-800/50 text-neutral-400 dark:text-neutral-500 pointer-events-none'
                              : hasDue
                              ? 'bg-gradient-to-r from-rose-600 to-[var(--deck-accent)] hover:brightness-110 text-white shadow-md shadow-rose-900/30 active:scale-95'
                              : 'bg-[var(--deck-accent)] text-white border-2 border-[var(--deck-accent)] hover:brightness-110 font-medium active:scale-95'
                          }`}
                        >
                          <Play className="w-3 h-3 sm:w-3.5 sm:h-3.5 shrink-0 fill-current" />
                          <span className="truncate">{t('dashboard.study_button', 'Estudiar')} {hasDue ? `(${deck.dueCount})` : ''}</span>
                          <ChevronDown className={`w-3 h-3 shrink-0 transition-transform duration-150 ${activeStudyMenuDeckId === deck.id ? 'rotate-180' : ''}`} />
                        </button>

                        {/* Popover Menú Flotante: Repaso Diario vs Simulacro */}
                        {activeStudyMenuDeckId === deck.id && (
                          <div
                            className={`absolute bottom-full mb-2 w-64 sm:w-72 max-w-[calc(100vw-2rem)] rounded-2xl bg-white/95 dark:bg-neutral-900/95 backdrop-blur-xl border border-neutral-200 dark:border-neutral-800 shadow-2xl p-1.5 z-40 animate-in fade-in zoom-in-95 duration-150 space-y-1 text-left ${popoverPositionClass}`}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <div className="px-2.5 py-1.5 border-b border-neutral-100 dark:border-neutral-800/80">
                              <span className="text-[10px] font-bold uppercase tracking-wider text-neutral-400 dark:text-neutral-500 font-mono">
                                {t('dashboard.select_mode', 'Elige cómo estudiar')}
                              </span>
                            </div>

                            {/* Opción A: Repaso Diario (FSRS) */}
                            <Link
                              href={`/study/${deck.id}`}
                              onClick={() => setActiveStudyMenuDeckId(null)}
                              className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800/70 transition group text-left cursor-pointer"
                            >
                              <div className="w-8 h-8 rounded-lg bg-[var(--deck-accent-10)] text-[var(--deck-accent)] flex items-center justify-center shrink-0 border border-[var(--deck-accent-40)] group-hover:scale-105 transition-transform">
                                <Play className="w-4 h-4 fill-current" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1">
                                  <p className="text-xs font-bold text-neutral-900 dark:text-white group-hover:text-[var(--deck-accent)] transition-colors">
                                    {t('dashboard.fsrs_review_title', 'Repaso Diario (FSRS)')}
                                  </p>
                                  {hasDue && (
                                    <span className="px-1.5 py-0.5 rounded-full text-[9px] font-bold bg-rose-500/15 text-rose-600 dark:text-rose-400 shrink-0">
                                      {deck.dueCount}
                                    </span>
                                  )}
                                </div>
                                <p className="text-[10px] text-neutral-500 dark:text-neutral-400 leading-tight">
                                  {t('dashboard.fsrs_review_desc', 'Memorización con repetición espaciada')}
                                </p>
                              </div>
                            </Link>

                            {/* Opción B: Simulacro de Examen */}
                            <Link
                              href={`/exam/${deck.id}`}
                              onClick={() => setActiveStudyMenuDeckId(null)}
                              className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-purple-500/10 dark:hover:bg-purple-500/15 transition group text-left border border-transparent hover:border-purple-500/25 cursor-pointer"
                            >
                              <div className="w-8 h-8 rounded-lg bg-purple-500/15 text-purple-600 dark:text-purple-400 flex items-center justify-center shrink-0 border border-purple-500/30 group-hover:scale-105 transition-transform">
                                <Award className="w-4 h-4" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1.5">
                                  <p className="text-xs font-bold text-purple-700 dark:text-purple-300 group-hover:text-purple-600 dark:group-hover:text-purple-200 transition-colors">
                                    {t('dashboard.exam_mode_title', 'Simulacro de Examen')}
                                  </p>
                                  <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase bg-purple-500/20 text-purple-700 dark:text-purple-300 shrink-0">
                                    TEST
                                  </span>
                                </div>
                                <p className="text-[10px] text-neutral-500 dark:text-neutral-400 leading-tight">
                                  {t('dashboard.exam_mode_desc', 'Test formal evaluativo con cronómetro')}
                                </p>
                              </div>
                            </Link>

                            {/* Opción C: Repaso de Emergencia (Modo Pánico ⚡) */}
                            <Link
                              href={`/panic/${deck.id}`}
                              onClick={() => setActiveStudyMenuDeckId(null)}
                              className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-amber-500/10 dark:hover:bg-amber-500/15 transition group text-left border border-transparent hover:border-amber-500/25 cursor-pointer"
                            >
                              <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 border border-amber-500/30 group-hover:scale-105 transition-transform">
                                <Zap className="w-4 h-4 fill-current" />
                              </div>
                              <div className="min-w-0 flex-1">
                                <div className="flex items-center justify-between gap-1.5">
                                  <p className="text-xs font-bold text-amber-700 dark:text-amber-300 group-hover:text-amber-600 dark:group-hover:text-amber-200 transition-colors">
                                    {t('dashboard.panic_mode_title', 'Modo Pánico ⚡')}
                                  </p>
                                  <span className="px-1.5 py-0.5 rounded text-[9px] font-extrabold uppercase bg-amber-500/20 text-amber-700 dark:text-amber-300 shrink-0">
                                    SOS
                                  </span>
                                </div>
                                <p className="text-[10px] text-neutral-500 dark:text-neutral-400 leading-tight">
                                  {t('dashboard.panic_mode_desc', 'Repaso intensivo de puntos débiles')}
                                </p>
                              </div>
                            </Link>
                          </div>
                        )}
                      </div>

                      <Link
                        href={`/decks/${deck.id}`}
                        title={t('dashboard.manage', 'Gestionar')}
                        className="inline-flex items-center justify-center gap-1 text-[11px] sm:text-xs font-medium bg-transparent hover:bg-[var(--deck-accent-10)] text-[var(--deck-accent)] border-2 border-[var(--deck-accent)] px-2 py-1.5 sm:px-3 sm:py-2 rounded-lg sm:rounded-xl transition-colors shrink-0 active:scale-95 cursor-pointer"
                      >
                        <Settings className="w-3.5 h-3.5 sm:w-4 sm:h-4 text-[var(--deck-accent)]" />
                        <span className="hidden sm:inline">{t('dashboard.manage', 'Gestionar')}</span>
                        <span className="hidden sm:inline">→</span>
                      </Link>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* Sección: Tus Atlas Visuales (Visible únicamente en el dashboard raíz) */}
      {!currentFolderId && (
        <section className="order-5 md:order-6 pt-6 border-t border-neutral-200 dark:border-neutral-800/80 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-8 h-8 sm:w-9 sm:h-9 rounded-xl bg-emerald-500/15 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 flex items-center justify-center shrink-0">
                <Map className="w-4 h-4 sm:w-4.5 sm:h-4.5" />
              </div>
              <div>
                <h2 className="text-base sm:text-lg font-bold text-neutral-900 dark:text-white tracking-tight flex items-center gap-2">
                  <span>{t('atlas.your_visual_atlases', 'Tus Atlas Visuales')}</span>
                  {atlasItems.length > 0 && (
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded-full bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/25">
                      {atlasItems.length}
                    </span>
                  )}
                </h2>
                <p className="text-xs text-neutral-500 dark:text-neutral-400">
                  {t('atlas.your_visual_atlases_sub', 'Esquemas y diagramas con oclusiones interactivas')}
                </p>
              </div>
            </div>

            <Link
              href="/atlas/new"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/10 hover:bg-emerald-500/20 border border-emerald-500/30 text-emerald-700 dark:text-emerald-300 font-semibold text-xs transition active:scale-95 shrink-0 self-start sm:self-auto cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{t('atlas.new_visual_atlas', 'Nuevo Atlas Visual')}</span>
            </Link>
          </div>

          {atlasItems.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-neutral-300 dark:border-neutral-800 bg-white/50 dark:bg-neutral-900/30 p-8 text-center flex flex-col items-center justify-center space-y-3 shadow-sm">
              <div className="w-12 h-12 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 flex items-center justify-center text-emerald-500 text-xl shadow-inner">
                🗺️
              </div>
              <div>
                <h3 className="text-sm font-semibold text-neutral-900 dark:text-white">
                  {t('atlas.no_atlases_created', 'Aún no tienes Atlas Visuales creados')}
                </h3>
                <p className="mt-0.5 text-xs text-neutral-500 dark:text-neutral-400 max-w-sm mx-auto leading-relaxed">
                  {t(
                    'atlas.no_atlases_desc',
                    'Sube un esquema o imagen anatómica y tapa conceptos para memorizarlos visualmente.'
                  )}
                </p>
              </div>
              <Link
                href="/atlas/new"
                className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-medium text-xs shadow-md shadow-emerald-950/20 transition active:scale-95 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>{t('atlas.create_first_atlas', 'Crear mi primer Atlas Visual')}</span>
              </Link>
            </div>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5 sm:gap-4 md:gap-5">
              {atlasItems.map((atlas) => {
                const boxCount = Array.isArray(atlas.boxes) ? atlas.boxes.length : 0;
                return (
                  <Link
                    key={atlas.id}
                    href={`/atlas/${atlas.id}`}
                    className="group rounded-2xl overflow-hidden border border-neutral-200/90 dark:border-neutral-800 bg-white dark:bg-neutral-900/70 hover:border-emerald-500/50 hover:shadow-xl hover:shadow-emerald-950/15 hover:-translate-y-1 transition-all duration-200 flex flex-col justify-between cursor-pointer"
                  >
                    {/* Thumbnail con imagen de fondo */}
                    <div className="relative aspect-video w-full overflow-hidden bg-white flex items-center justify-center">
                      <img
                        src={atlas.image_url}
                        alt={atlas.title}
                        className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-300"
                      />
                      <div className="absolute inset-0 bg-gradient-to-t from-black/85 via-black/25 to-transparent" />

                      {/* Badge superior derecho: Oclusiones */}
                      <div className="absolute top-2.5 right-2.5 px-2.5 py-1 rounded-full bg-black/75 backdrop-blur-md border border-white/15 text-white font-mono text-[10px] font-semibold flex items-center gap-1.5 shadow-md">
                        <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-pulse" />
                        <span>
                          {boxCount} {boxCount === 1 ? 'oclusión' : 'oclusiones'}
                        </span>
                      </div>

                      {/* Título sobre el thumbnail */}
                      <div className="absolute bottom-2.5 left-3 right-3">
                        <h3 className="text-sm sm:text-base font-bold text-white tracking-tight line-clamp-1 drop-shadow-md group-hover:text-emerald-300 transition-colors">
                          {atlas.title}
                        </h3>
                      </div>
                    </div>

                    {/* Pie de la tarjeta */}
                    <div className="p-3 sm:p-3.5 flex items-center justify-between text-xs border-t border-neutral-100 dark:border-neutral-800/60 bg-white dark:bg-neutral-900/40">
                      <span className="text-[11px] text-neutral-400 font-mono">
                        {new Date(atlas.created_at).toLocaleDateString()}
                      </span>
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-semibold text-xs group-hover:translate-x-0.5 transition-transform">
                        <span>{t('atlas.study_atlas_button', 'Estudiar Atlas')}</span>
                        <span>→</span>
                      </span>
                    </div>
                  </Link>
                );
              })}
            </div>
          )}
        </section>
      )}

      {/* Modal: Creación Contextual Inteligente (Carpeta vs Mazo) */}
      {isCreateModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-4 bg-black/60 dark:bg-black/75 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md max-h-[92vh] sm:max-h-[85vh] overflow-y-auto overscroll-contain pr-1 rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-3.5 sm:p-6 shadow-2xl relative space-y-2.5 sm:space-y-4 scrollbar-thin scrollbar-thumb-neutral-300 dark:scrollbar-thumb-neutral-800">
            <div className="flex items-center justify-between">
              <h3 className="text-sm sm:text-lg font-bold text-neutral-900 dark:text-white tracking-tight flex items-center gap-1.5 sm:gap-2">
                <span>{createType === 'folder' ? t('dashboard.modal_create_folder_title', '📁 Crear Nueva Carpeta') : t('dashboard.modal_create_deck_title', '🃏 Crear Mazo de Estudio')}</span>
              </h3>
              <button
                onClick={handleCloseCreateModal}
                className="text-neutral-400 hover:text-neutral-900 dark:hover:text-white p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
              >
                <X className="w-4 h-4 sm:w-5 sm:h-5" />
              </button>
            </div>

            <form onSubmit={handleCreate} className="space-y-2.5 sm:space-y-4">
              {/* Entradas ocultas de respaldo para garantizar sincronización de datos */}
              <input type="hidden" name="isFolder" value={createType === 'folder' ? 'true' : 'false'} />
              <input type="hidden" name="parentId" value={createParentId || ''} />

              {/* Selector Visual de Tipo (Oculto cuando el tipo ya viene predefinido desde el menú Crear) */}
              {(!createType || ((createType as string) !== 'deck' && (createType as string) !== 'folder')) && (
                <>
                  <div className="grid grid-cols-2 gap-2 sm:gap-3" role="radiogroup" aria-label="Tipo de elemento">
                    <button
                      type="button"
                      role="radio"
                      aria-checked={createType === 'folder'}
                      onClick={() => {
                        setCreateType('folder');
                      }}
                      className={`p-2 sm:p-3.5 rounded-xl sm:rounded-2xl border text-left transition-all duration-150 flex flex-col justify-between relative cursor-pointer ${
                        createType === 'folder'
                          ? 'border-amber-500 bg-amber-500/15 shadow-lg shadow-amber-500/10 ring-2 ring-amber-500/30'
                          : 'border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950/60 hover:border-neutral-300 dark:hover:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-900/60'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1 sm:mb-2">
                        <span className="text-lg sm:text-2xl">📁</span>
                        <span
                          className={`w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-full border flex items-center justify-center transition ${
                            createType === 'folder'
                              ? 'border-amber-500 bg-amber-500'
                              : 'border-neutral-300 dark:border-neutral-600'
                          }`}
                        >
                          {createType === 'folder' && (
                            <span className="w-1 h-1 sm:w-1.5 sm:h-1.5 rounded-full bg-white dark:bg-neutral-950" />
                          )}
                        </span>
                      </div>
                      <div className="font-bold text-neutral-900 dark:text-white text-xs sm:text-sm">{t('dashboard.modal_create_folder_title', '📁 Crear Carpeta')}</div>
                      <div className="text-[9.5px] sm:text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5 sm:mt-1 leading-tight sm:leading-snug">
                        {t('dashboard.new_folder_desc', 'Agrupa asignaturas o temas')}
                      </div>
                    </button>

                    <button
                      type="button"
                      role="radio"
                      aria-checked={createType === 'deck'}
                      onClick={() => {
                        setCreateType('deck');
                      }}
                      className={`p-2 sm:p-3.5 rounded-xl sm:rounded-2xl border text-left transition-all duration-150 flex flex-col justify-between relative cursor-pointer ${
                        createType === 'deck'
                          ? 'border-indigo-500 bg-indigo-500/15 shadow-lg shadow-indigo-500/10 ring-2 ring-indigo-500/30'
                          : 'border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950/60 hover:border-neutral-300 dark:hover:border-neutral-700 hover:bg-neutral-100 dark:hover:bg-neutral-900/60'
                      }`}
                    >
                      <div className="flex items-center justify-between mb-1 sm:mb-2">
                        <span className="text-lg sm:text-2xl">🃏</span>
                        <span
                          className={`w-3.5 h-3.5 sm:w-4 sm:h-4 rounded-full border flex items-center justify-center transition ${
                            createType === 'deck'
                              ? 'border-indigo-500 bg-indigo-500'
                              : 'border-neutral-300 dark:border-neutral-600'
                          }`}
                        >
                          {createType === 'deck' && (
                            <span className="w-1 h-1 sm:w-1.5 sm:h-1.5 rounded-full bg-white dark:bg-neutral-950" />
                          )}
                        </span>
                      </div>
                      <div className="font-bold text-neutral-900 dark:text-white text-xs sm:text-sm">{t('dashboard.modal_create_deck_title', '🃏 Crear Mazo')}</div>
                      <div className="text-[9.5px] sm:text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5 sm:mt-1 leading-tight sm:leading-snug">
                        {t('dashboard.new_deck_desc', 'Tarjetas con repasos FSRS')}
                      </div>
                    </button>
                  </div>

                  {/* Enlace directo a Nuevo Atlas Visual */}
                  <Link
                    href="/atlas/new"
                    onClick={handleCloseCreateModal}
                    className="flex items-center justify-between p-2 sm:p-3 rounded-xl sm:rounded-2xl border border-emerald-500/25 bg-emerald-500/10 hover:bg-emerald-500/15 text-emerald-800 dark:text-emerald-300 transition text-xs font-medium cursor-pointer"
                  >
                    <div className="flex items-center gap-2 sm:gap-2.5">
                      <span className="text-base sm:text-xl">🗺️</span>
                      <div>
                        <div className="font-semibold text-emerald-950 dark:text-emerald-200 text-xs sm:text-sm">
                          {t('dashboard.new_visual_atlas', 'Nuevo Atlas Visual')}
                        </div>
                        <div className="text-[9px] sm:text-[10px] text-emerald-700/80 dark:text-emerald-300/80">
                          {t('dashboard.new_visual_atlas_desc', 'Oclusión de imágenes y diagramas interactivos')}
                        </div>
                      </div>
                    </div>
                    <span className="text-xs font-bold text-emerald-600 dark:text-emerald-400">→</span>
                  </Link>
                </>
              )}

              {/* 1. Nombre / Título del elemento */}
              <div>
                <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-1 sm:mb-1.5">
                  {createType === 'folder'
                    ? t('dashboard.modal_folder_name_label', 'Nombre de la Carpeta o Asignatura')
                    : t('dashboard.modal_deck_name_label', 'Título del Mazo')}{' '}
                  <span className={createType === 'folder' ? 'text-amber-500 dark:text-amber-400' : 'text-indigo-500 dark:text-indigo-400'}>*</span>
                </label>
                <input
                  type="text"
                  required
                  autoFocus
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder={
                    createType === 'folder'
                      ? t('dashboard.modal_folder_placeholder', 'ej. Biología, Derecho Constitucional, Tema 1...')
                      : t('dashboard.modal_deck_placeholder', 'ej. Mitosis y Meiosis, Artículos 1 al 10...')
                  }
                  className={`w-full text-xs sm:text-sm px-3 py-1.5 sm:py-2.5 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 text-neutral-900 dark:text-white placeholder-neutral-400 dark:placeholder-neutral-500 focus:outline-none transition ${
                    createType === 'folder'
                      ? 'focus:border-amber-500 focus:ring-1 focus:ring-amber-500'
                      : 'focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500'
                  }`}
                />
              </div>

              {/* 2. Selector de Ubicación de Destino */}
              <div>
                <label
                  htmlFor="create-parent-folder-select"
                  className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-1 sm:mb-1.5"
                >
                  {t('dashboard.modal_dest_location', '📍 Ubicación de destino')}
                </label>
                <div className="relative">
                  <select
                    id="create-parent-folder-select"
                    value={createParentId}
                    onChange={(e) => setCreateParentId(e.target.value)}
                    className="w-full text-xs sm:text-sm px-3 py-1.5 sm:py-2.5 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition appearance-none cursor-pointer pr-10 font-medium"
                  >
                    <option value="">
                      🏠 {t('dashboard.modal_dest_root', 'Nivel raíz (Inicio)')}
                    </option>
                    {availableFoldersForCreate.map((folder) => {
                      const path = getFolderPath(folder.id);
                      return (
                        <option key={folder.id} value={folder.id}>
                          📁 {path || folder.title}
                        </option>
                      );
                    })}
                  </select>
                  <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-neutral-400">
                    <ChevronDown className="w-4 h-4" />
                  </div>
                </div>
                <p className="text-[10px] sm:text-[11px] text-neutral-500 dark:text-neutral-400 mt-0.5 sm:mt-1">
                  {createParentId
                    ? t('dashboard.modal_dest_folder_hint', 'El elemento se creará dentro de la carpeta seleccionada.')
                    : t('dashboard.modal_dest_root_hint', 'El elemento se creará en el nivel principal (biblioteca general).')}
                </p>
              </div>

              {/* Descripción del elemento (Mazo o Carpeta) */}
              <div>
                <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-slate-800 dark:text-neutral-300 mb-1 sm:mb-1.5">
                  {createType === 'folder'
                    ? t('dashboard.modal_folder_desc_label', 'Descripción de la Carpeta (Opcional)')
                    : t('dashboard.modal_deck_desc_label', 'Descripción del Mazo (Opcional)')}
                </label>
                <textarea
                  rows={2}
                  value={newDescription}
                  onChange={(e) => setNewDescription(e.target.value)}
                  placeholder={
                    createType === 'folder'
                      ? t('dashboard.modal_folder_desc_placeholder', 'Temario, asignatura o notas de esta carpeta...')
                      : t('dashboard.modal_deck_desc_placeholder', 'Objetivos o temario de este mazo...')
                  }
                  className="w-full text-xs px-3 py-1.5 sm:py-2.5 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 text-slate-800 dark:text-white placeholder-slate-400 dark:placeholder-neutral-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition resize-none"
                />
              </div>

              {/* Selector de Color */}
              <div>
                <label className="block text-[11px] sm:text-xs font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-1 sm:mb-1.5">
                  {t('dashboard.modal_color_label', 'Color Distintivo')}
                </label>
                <div className="flex flex-wrap items-center gap-2 sm:gap-3">
                  {COLOR_PALETTE.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      onClick={() => setNewColor(c.hex)}
                      className={`w-5 h-5 sm:w-7 sm:h-7 rounded-full transition-transform cursor-pointer ${
                        newColor === c.hex
                          ? 'scale-125 ring-2 ring-offset-2 ring-offset-white dark:ring-offset-neutral-900 shadow-md ring-neutral-800 dark:ring-white'
                          : 'hover:scale-110 opacity-70 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c.hex }}
                      title={c.name}
                    />
                  ))}
                </div>
              </div>

              <div className="pt-1.5 sm:pt-3 flex items-center justify-end gap-2 sm:gap-3">
                <button
                  type="button"
                  onClick={handleCloseCreateModal}
                  className="px-3 py-1.5 sm:px-4 sm:py-2 text-xs text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
                >
                  {t('common.cancel', 'Cancelar')}
                </button>
                <button
                  type="submit"
                  disabled={isCreating || !newTitle.trim()}
                  className={`px-3.5 py-1.5 sm:px-5 sm:py-2.5 text-xs font-medium text-white disabled:opacity-50 rounded-xl transition shadow-lg active:scale-95 cursor-pointer ${
                    createType === 'folder'
                      ? 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/25'
                      : 'bg-indigo-600 hover:bg-indigo-500 shadow-indigo-600/25'
                  }`}
                >
                  {isCreating
                    ? t('dashboard.modal_creating', 'Creando...')
                    : createType === 'folder'
                    ? t('dashboard.create_folder', '📁 Crear Carpeta')
                    : t('dashboard.create_deck', '🃏 Crear Mazo de Estudio')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Editar Mazo o Carpeta */}
      {editingDeck && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/75 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 shadow-2xl relative space-y-5">
            <div className="flex items-center justify-between">
              <h3 className="text-lg font-bold text-neutral-900 dark:text-white tracking-tight flex items-center gap-2">
                <span>{editingDeck.is_folder ? t('dashboard.modal_edit_folder_title', 'Editar Carpeta') : t('dashboard.modal_edit_deck_title', 'Editar Mazo')}</span>
              </h3>
              <button
                onClick={() => setEditingDeck(null)}
                className="text-neutral-400 hover:text-neutral-900 dark:hover:text-white p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleSaveEdit} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-1.5">
                  {editingDeck.is_folder ? t('dashboard.modal_folder_name_label', 'Nombre de la Carpeta') : t('dashboard.modal_deck_name_label', 'Título del Mazo')}{' '}
                  <span className="text-indigo-500 dark:text-indigo-400">*</span>
                </label>
                <input
                  type="text"
                  required
                  value={editTitle}
                  onChange={(e) => setEditTitle(e.target.value)}
                  className="w-full text-sm px-3.5 py-2.5 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 text-neutral-900 dark:text-white placeholder-neutral-400 dark:placeholder-neutral-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-1.5">
                  {t('dashboard.modal_edit_desc_label', 'Descripción')}
                </label>
                <textarea
                  rows={2}
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  placeholder={t('dashboard.modal_edit_desc_placeholder', 'Detalles sobre este elemento...')}
                  className="w-full text-xs px-3.5 py-2.5 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 text-neutral-900 dark:text-white placeholder-neutral-400 dark:placeholder-neutral-500 focus:outline-none focus:border-indigo-500 focus:ring-1 focus:ring-indigo-500 transition resize-none"
                />
              </div>

              {/* Selector de Color */}
              <div>
                <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-2">
                  {t('dashboard.modal_color_label', 'Color Distintivo')}
                </label>
                <div className="flex flex-wrap items-center gap-2.5 sm:gap-3">
                  {COLOR_PALETTE.map((c) => (
                    <button
                      key={c.hex}
                      type="button"
                      onClick={() => setEditColor(c.hex)}
                      className={`w-7 h-7 rounded-full transition-transform cursor-pointer ${
                        editColor === c.hex
                          ? 'scale-125 ring-2 ring-offset-2 ring-offset-white dark:ring-offset-neutral-900 shadow-md ring-neutral-800 dark:ring-white'
                          : 'hover:scale-110 opacity-70 hover:opacity-100'
                      }`}
                      style={{ backgroundColor: c.hex }}
                      title={c.name}
                    />
                  ))}
                </div>
              </div>

              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setEditingDeck(null)}
                  className="px-4 py-2 text-xs text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
                >
                  {t('common.cancel', 'Cancelar')}
                </button>
                <button
                  type="submit"
                  disabled={isUpdating || !editTitle.trim()}
                  className="px-5 py-2.5 text-xs font-medium text-white bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 rounded-xl transition shadow-lg shadow-indigo-600/25 active:scale-95 cursor-pointer"
                >
                  {isUpdating ? t('settings.saving', 'Guardando...') : t('common.save', 'Guardar Cambios')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Confirmar Eliminación */}
      {deletingDeck && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/75 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-sm rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 shadow-2xl relative space-y-4">
            <div className="w-12 h-12 rounded-xl bg-rose-500/15 text-rose-500 dark:text-rose-400 border border-rose-500/30 flex items-center justify-center mx-auto text-xl">
              {deletingDeck.is_folder ? '📁' : '🗑️'}
            </div>

            <div className="text-center space-y-1.5">
              <h3 className="text-base font-bold text-neutral-900 dark:text-white">
                {deletingDeck.is_folder ? t('dashboard.modal_delete_folder_title', '¿Eliminar carpeta') : t('dashboard.modal_delete_deck_title', '¿Eliminar mazo')} &ldquo;{deletingDeck.title}&rdquo;?
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400 leading-relaxed">
                {deletingDeck.is_folder
                  ? t('dashboard.modal_delete_folder_warning', 'Esta carpeta contiene {count} elemento(s). Si la eliminas, todos sus mazos, subcarpetas y tarjetas asociadas se eliminarán permanentemente en Supabase (borrado en cascada).').replace('{count}', String(deletingDeck.childrenCount || 0))
                  : t('dashboard.modal_delete_deck_warning', 'Esta acción eliminará el mazo permanentemente junto con sus {count} tarjetas en Supabase.').replace('{count}', String(deletingDeck.cardsCount))}
              </p>
            </div>

            <div className="pt-2 flex items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setDeletingDeck(null)}
                className="px-4 py-2 text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
              >
                {t('common.cancel', 'Cancelar')}
              </button>
              <button
                type="button"
                disabled={isDeleting}
                onClick={handleConfirmDelete}
                className="px-4 py-2 text-xs font-medium text-white bg-rose-600 hover:bg-rose-500 disabled:opacity-50 rounded-xl transition shadow-lg shadow-rose-600/25 active:scale-95 cursor-pointer"
              >
                {isDeleting
                  ? t('dashboard.modal_deleting', 'Eliminando...')
                  : deletingDeck.is_folder
                  ? t('dashboard.modal_confirm_delete_folder', 'Sí, eliminar carpeta')
                  : t('dashboard.modal_confirm_delete_deck', 'Sí, eliminar mazo')}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Reubicar Elemento (Mover a...) */}
      {movingDeck && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/60 dark:bg-black/75 backdrop-blur-sm animate-in fade-in">
          <div className="w-full max-w-md rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-6 shadow-2xl relative space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-amber-500/15 border border-amber-500/30 flex items-center justify-center text-amber-500 dark:text-amber-400 text-sm">
                  📁
                </div>
                <div>
                  <h3 className="text-base font-bold text-neutral-900 dark:text-white tracking-tight">
                    {t('dashboard.modal_move_title', 'Mover a...')}
                  </h3>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400 line-clamp-1">
                    {movingDeck.is_folder ? `${t('dashboard.folder_badge', 'Carpeta')}:` : `${t('nav.decks', 'Mazo')}:`} &ldquo;{movingDeck.title}&rdquo;
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMovingDeck(null)}
                className="text-neutral-400 hover:text-neutral-900 dark:hover:text-white p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmMove} className="space-y-4">
              <div>
                <label
                  htmlFor="target-folder-select"
                  className="block text-xs font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300 mb-2"
                >
                  {t('dashboard.modal_move_target_label', 'Seleccionar Carpeta de Destino')}
                </label>
                <div className="relative">
                  <select
                    id="target-folder-select"
                    value={targetFolderId}
                    onChange={(e) => setTargetFolderId(e.target.value)}
                    className="w-full text-sm px-3.5 py-2.5 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:border-amber-500 focus:ring-1 focus:ring-amber-500 transition appearance-none cursor-pointer pr-10"
                  >
                    <option value="">🏠 {t('dashboard.modal_dest_root', 'Nivel Raíz (Inicio)')}</option>
                    {availableFoldersForMove.map((folder) => {
                      const path = getFolderPath(folder.id);
                      return (
                        <option key={folder.id} value={folder.id}>
                          📁 {path || folder.title}
                        </option>
                      );
                    })}
                  </select>
                  <div className="pointer-events-none absolute inset-y-0 right-0 flex items-center px-3 text-neutral-400">
                    <ChevronDown className="w-4 h-4" />
                  </div>
                </div>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-2">
                  {movingDeck.is_folder
                    ? t('dashboard.modal_move_folder_desc', 'La carpeta y todos sus contenidos se trasladarán a la ubicación seleccionada.')
                    : t('dashboard.modal_move_deck_desc', 'El mazo se reubicará inmediatamente en la carpeta seleccionada.')}
                </p>
              </div>

              {/* Botones Cancelar y Confirmar Mover */}
              <div className="pt-2 flex items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setMovingDeck(null)}
                  className="px-4 py-2 text-xs font-medium text-neutral-600 dark:text-neutral-400 hover:text-neutral-950 dark:hover:text-white rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
                >
                  {t('common.cancel', 'Cancelar')}
                </button>
                <button
                  type="submit"
                  disabled={isMoving}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 text-xs font-medium text-white bg-amber-600 hover:bg-amber-500 disabled:opacity-50 rounded-xl transition shadow-lg shadow-amber-600/25 active:scale-95 cursor-pointer"
                >
                  {isMoving ? (
                    <>
                      <div className="w-3.5 h-3.5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                      <span>{t('dashboard.modal_moving', 'Moviendo...')}</span>
                    </>
                  ) : (
                    <>
                      <span>📁</span>
                      <span>{t('dashboard.modal_move_button', 'Mover a este destino')}</span>
                    </>
                  )}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Barra Flotante Inferior de Estudio Combinado */}
      {isMultiSelectMode && selectedDeckIds.size >= 2 && (
        <aside
          aria-label="Barra de estudio combinado"
          className="fixed bottom-6 left-1/2 -translate-x-1/2 z-50 w-[94%] sm:w-auto min-w-[320px] sm:min-w-[480px] max-w-xl animate-in slide-in-from-bottom-5 duration-200 shadow-2xl"
        >
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 p-3 sm:px-5 sm:py-3.5 rounded-2xl bg-neutral-900/95 dark:bg-neutral-950/95 text-white border border-neutral-700/80 backdrop-blur-xl shadow-2xl">
            {/* Información de selección */}
            <div className="flex items-center gap-3 w-full sm:w-auto justify-between sm:justify-start">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-indigo-500/20 border border-indigo-500/30 flex items-center justify-center text-indigo-400 shrink-0">
                  <Layers className="w-4 h-4" />
                </div>
                <div>
                  <div className="text-xs sm:text-sm font-bold flex items-center gap-1.5 text-white">
                    <span>{selectedDeckIds.size} {t('dashboard.decks_selected', 'mazos seleccionados')}</span>
                  </div>
                  <div className="text-[11px] text-neutral-400 flex items-center gap-1.5">
                    <span className="inline-block w-1.5 h-1.5 rounded-full bg-rose-500" />
                    <span className="font-medium text-rose-400">
                      {selectedDueCount} {selectedDueCount === 1 ? t('dashboard.card_due_singular', 'pendiente') : t('dashboard.cards_due_plural', 'pendientes')}
                    </span>
                    <span className="text-neutral-600">•</span>
                    <span>{selectedCardsCount} {t('dashboard.cards_unit', 'tarjetas')}</span>
                  </div>
                </div>
              </div>

              {/* Botón cerrar para móvil */}
              <button
                type="button"
                onClick={() => {
                  setIsMultiSelectMode(false);
                  setSelectedDeckIds(new Set());
                }}
                className="sm:hidden p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-neutral-800 transition cursor-pointer"
                title={t('common.cancel', 'Cancelar')}
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Acciones */}
            <div className="flex items-center gap-2 w-full sm:w-auto justify-end">
              <button
                type="button"
                onClick={() => {
                  setIsMultiSelectMode(false);
                  setSelectedDeckIds(new Set());
                }}
                className="hidden sm:inline-flex items-center gap-1 px-3 py-2 rounded-xl text-xs font-medium text-neutral-300 hover:text-white hover:bg-neutral-800 transition cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
                <span>{t('common.cancel', 'Cancelar')}</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  const ids = Array.from(selectedDeckIds).join(',');
                  router.push(`/study/combined?decks=${encodeURIComponent(ids)}`);
                }}
                className="w-full sm:w-auto inline-flex items-center justify-center gap-2 px-4 py-2 sm:py-2.5 rounded-xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-500 hover:to-violet-500 text-white font-bold text-xs sm:text-sm shadow-lg shadow-indigo-600/30 transition active:scale-95 cursor-pointer"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>
                  {t('dashboard.study_together_btn', 'Repasar juntos')} ({selectedDueCount > 0 ? selectedDueCount : selectedCardsCount})
                </span>
              </button>
            </div>
          </div>
        </aside>
      )}

      {/* Modal: Compartir Mazo */}
      <ShareDeckModal
        isOpen={sharingDeckId !== null}
        onClose={() => setSharingDeckId(null)}
        deck={sharingDeckId ? decks.find((d) => d.id === sharingDeckId) || null : null}
      />
    </div>
  );
}

export default function DecksView() {
  return <DecksViewContent />;
}

export { DecksView };
