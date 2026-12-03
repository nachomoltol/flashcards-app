import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import type { Database } from '@/types/database';
import { getEndOfLocalDay, isCardDueForStudy } from '@/lib/fsrs';
import { ensureQuickGuideDeck } from '@/lib/onboarding/seedGuideDeck';
import { getValidClientSession } from '@/lib/supabase/clientSession';
import { getClientDeviceId } from '@/lib/deviceId';
import {
  activateDeckShareAction,
  revokeDeckShareAction,
  type ActivateDeckShareResult,
  type RevokeDeckShareResult,
} from '@/app/actions/sharedDeck';
import { useTutorialStore } from './useTutorialStore';

export type DeckRow = Database['public']['Tables']['decks']['Row'];

export interface DeckWithStats extends DeckRow {
  cardsCount: number;
  dueCount: number;
  childrenCount?: number;
}

export interface CreateDeckOptions {
  title: string;
  description?: string;
  color?: string;
  isFolder?: boolean;
  is_folder?: boolean;
  parentId?: string | null;
  parent_id?: string | null;
}

export interface FetchDecksOptions {
  force?: boolean;
  userId?: string | null;
}

export interface FetchDeckByIdOptions {
  skipCardsJoin?: boolean;
  force?: boolean;
}

const DECK_METADATA_COLUMNS =
  'id, user_id, title, description, color, is_public, is_collaborative, created_at, updated_at, parent_id, is_folder, share_id';
const DECKS_CACHE_TTL_MS = 60_000;

interface DeckState {
  decks: DeckWithStats[];
  currentDeck: DeckWithStats | null;
  isLoading: boolean;
  error: string | null;
  lastFetchedAt: number | null;
  lastFetchedUserId: string | null;
  fetchDecks: (options?: FetchDecksOptions) => Promise<void>;
  fetchDeckById: (id: string, options?: FetchDeckByIdOptions) => Promise<DeckWithStats | null>;
  invalidateDecksCache: () => void;
  syncDeckCardStats: (
    deckId: string,
    cards: Array<{ due?: string; state?: number; reps?: number; last_review?: string | null }>
  ) => void;
  createDeck: (
    titleOrOptions: string | CreateDeckOptions,
    description?: string,
    color?: string,
    isFolder?: boolean,
    parentId?: string | null
  ) => Promise<DeckWithStats | null>;
  deleteDeck: (id: string) => Promise<boolean>;
  updateDeck: (id: string, updates: Partial<DeckRow>) => Promise<boolean>;
  moveDeck: (deckId: string, newParentId: string | null) => Promise<boolean>;
  shareDeck: (deckId: string) => Promise<string | null>;
  activateShareDeck: (deckId: string) => Promise<ActivateDeckShareResult>;
  revokeShareDeck: (deckId: string) => Promise<RevokeDeckShareResult>;
  reset: () => void;
}

interface DeckWithCardsQuery extends DeckRow {
  cards: { id: string; due: string; state?: number; reps?: number; last_review?: string | null }[];
}

interface DeckStatsRpcRow {
  id: string;
  user_id: string;
  title: string;
  description: string | null;
  color: string | null;
  is_public: boolean;
  is_collaborative: boolean;
  created_at: string;
  updated_at: string;
  parent_id: string | null;
  is_folder: boolean;
  share_id: string | null;
  cards_count: number;
  due_count: number;
}

export const useDeckStore = create<DeckState>((set, get) => ({
  decks: [],
  currentDeck: null,
  isLoading: false,
  error: null,
  lastFetchedAt: null,
  lastFetchedUserId: null,

  reset: () => {
    set({
      decks: [],
      currentDeck: null,
      isLoading: false,
      error: null,
      lastFetchedAt: null,
      lastFetchedUserId: null,
    });
  },

  invalidateDecksCache: () => {
    set({ lastFetchedAt: null });
  },

  syncDeckCardStats: (deckId, cards) => {
    if (!deckId) return;
    const now = new Date();
    const cardsCount = cards.length;
    const dueCount = cards.filter((c) => isCardDueForStudy(c, now)).length;
    set((state) => ({
      decks: state.decks.map((d) => (d.id === deckId ? { ...d, cardsCount, dueCount } : d)),
      currentDeck:
        state.currentDeck?.id === deckId
          ? { ...state.currentDeck, cardsCount, dueCount }
          : state.currentDeck,
    }));
  },

  fetchDecks: async (options) => {
    const force = Boolean(options?.force);

    // Resolver usuario desde memoria/sesión local sin disparar HTTP /auth/v1/user innecesario
    let resolvedUserId = options?.userId || null;
    let userMetadata: Record<string, unknown> | undefined;

    if (!resolvedUserId) {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.user) {
          resolvedUserId = session.user.id;
          userMetadata = session.user.user_metadata as Record<string, unknown> | undefined;
        }
      } catch {
        // Fallback abajo si getSession falla
      }
    }

    if (!resolvedUserId) {
      try {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        if (user) {
          resolvedUserId = user.id;
          userMetadata = user.user_metadata as Record<string, unknown> | undefined;
        }
      } catch {
        // Silencioso
      }
    }

    if (!resolvedUserId) {
      set({ decks: [], isLoading: false, lastFetchedAt: null, lastFetchedUserId: null });
      return;
    }

    const { lastFetchedAt, lastFetchedUserId, decks } = get();
    if (
      !force &&
      lastFetchedUserId === resolvedUserId &&
      lastFetchedAt !== null &&
      Date.now() - lastFetchedAt < DECKS_CACHE_TTL_MS &&
      decks.length > 0
    ) {
      return;
    }

    set({ isLoading: true, error: null });
    try {
      // Asegurar que el nuevo usuario cuente con el mazo de demostración "Guía Rápida" y el tutorial de bienvenida
      try {
        const seededKey = `flashcards_guide_seeded_${resolvedUserId}`;
        const dismissedKey = `flashcards_guide_dismissed_${resolvedUserId}`;
        const isDismissed =
          (typeof window !== 'undefined' &&
            (localStorage.getItem(dismissedKey) === 'true' ||
              localStorage.getItem('flashcards_guide_dismissed_global') === 'true')) ||
          userMetadata?.guide_deck_dismissed === true ||
          userMetadata?.tutorial_dismissed === true;

        if (isDismissed) {
          if (typeof window !== 'undefined') {
            localStorage.setItem(dismissedKey, 'true');
            localStorage.setItem(seededKey, 'true');
          }
        } else if (typeof window !== 'undefined' && !localStorage.getItem(seededKey)) {
          await ensureQuickGuideDeck(resolvedUserId);
          localStorage.setItem(seededKey, 'true');
          try {
            localStorage.removeItem('flashcards_welcome_tutorial_seen');
          } catch {}
          useTutorialStore.getState().openTutorial(0);
        }
      } catch (seedErr) {
        console.warn('No se pudo verificar el mazo demo:', seedErr);
      }

      const now = new Date();
      const endOfLocalDayIso = getEndOfLocalDay(now).toISOString();

      // Prioridad 2 Egress: usar RPC agregada en SQL (sin descargar filas de cards ni summary_guide)
      const { data: rpcData, error: rpcError } = await supabase.rpc('get_user_decks_with_stats', {
        p_now: now.toISOString(),
        p_end_of_local_day: endOfLocalDayIso,
      });

      if (!rpcError && Array.isArray(rpcData)) {
        const rawRows = rpcData as unknown as DeckStatsRpcRow[];
        const childrenByParent = new Map<string, number>();
        for (const row of rawRows) {
          if (row.parent_id) {
            childrenByParent.set(row.parent_id, (childrenByParent.get(row.parent_id) || 0) + 1);
          }
        }

        const decksWithStats: DeckWithStats[] = rawRows.map((row) => ({
          id: row.id,
          user_id: row.user_id,
          title: row.title,
          description: row.description,
          color: row.color,
          is_public: Boolean(row.is_public),
          is_collaborative: Boolean(row.is_collaborative),
          created_at: row.created_at,
          updated_at: row.updated_at,
          parent_id: row.parent_id || null,
          is_folder: Boolean(row.is_folder),
          share_id: row.share_id,
          cardsCount: Number(row.cards_count) || 0,
          dueCount: Number(row.due_count) || 0,
          childrenCount: childrenByParent.get(row.id) || 0,
        }));

        set({
          decks: decksWithStats,
          isLoading: false,
          lastFetchedAt: Date.now(),
          lastFetchedUserId: resolvedUserId,
        });
        return;
      }

      if (rpcError) {
        console.warn('[useDeckStore] Fallback a consulta estándar tras aviso en RPC get_user_decks_with_stats:', rpcError.message);
      }

      const { data, error } = await supabase
        .from('decks')
        .select(`${DECK_METADATA_COLUMNS}, cards(id, due, state, reps, last_review)`)
        .eq('user_id', resolvedUserId)
        .order('created_at', { ascending: false });

      if (error) throw error;

      const rawDecks = (data || []) as unknown as DeckWithCardsQuery[];
      const childrenByParent = new Map<string, number>();
      for (const d of rawDecks) {
        if (d.parent_id) {
          childrenByParent.set(d.parent_id, (childrenByParent.get(d.parent_id) || 0) + 1);
        }
      }

      const decksWithStats: DeckWithStats[] = rawDecks.map((deck) => {
        const cardsList = Array.isArray(deck.cards) ? deck.cards : [];
        const cardsCount = cardsList.length;
        const dueCount = cardsList.filter((c) => isCardDueForStudy(c, now)).length;
        const deckCopy = { ...deck } as Record<string, unknown>;
        delete deckCopy.cards;

        const isFolder = Boolean(deck.is_folder || (deck as unknown as Record<string, unknown>).isFolder);

        return {
          ...(deckCopy as unknown as DeckRow),
          is_folder: isFolder,
          parent_id: deck.parent_id || null,
          cardsCount,
          dueCount,
          childrenCount: childrenByParent.get(deck.id) || 0,
        };
      });

      set({
        decks: decksWithStats,
        isLoading: false,
        lastFetchedAt: Date.now(),
        lastFetchedUserId: resolvedUserId,
      });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al cargar los mazos';
      console.error('Error fetching decks:', err);
      set({ error: message, isLoading: false });
    }
  },

  fetchDeckById: async (id: string, options) => {
    // Comprobación de resiliencia: si el ID no es válido, salir sin disparar consulta ni log
    if (!id || id === 'undefined' || id === 'null' || !id.trim()) {
      return null;
    }

    const cleanId = id.trim();
    const skipCardsJoin = Boolean(options?.skipCardsJoin);
    const force = Boolean(options?.force);

    if (!force && skipCardsJoin) {
      const state = get();
      if (state.currentDeck?.id === cleanId) {
        return state.currentDeck;
      }
      const cachedInList = state.decks.find((d) => d.id === cleanId);
      if (cachedInList) {
        set({ currentDeck: cachedInList, isLoading: false, error: null });
        return cachedInList;
      }
    }

    set({ isLoading: true, error: null });
    try {
      if (skipCardsJoin) {
        const { data, error } = await supabase
          .from('decks')
          .select(DECK_METADATA_COLUMNS)
          .eq('id', cleanId)
          .single();

        if (error) throw error;

        const rawDeck = data as unknown as DeckRow;
        const existing =
          get().currentDeck?.id === cleanId
            ? get().currentDeck
            : get().decks.find((d) => d.id === cleanId);

        const deckWithStats: DeckWithStats = {
          ...rawDeck,
          is_folder: Boolean(rawDeck.is_folder || (rawDeck as unknown as Record<string, unknown>).isFolder),
          parent_id: rawDeck.parent_id || null,
          cardsCount: existing?.cardsCount ?? 0,
          dueCount: existing?.dueCount ?? 0,
          childrenCount: existing?.childrenCount,
        };

        set({ currentDeck: deckWithStats, isLoading: false });
        return deckWithStats;
      }

      const { data, error } = await supabase
        .from('decks')
        .select(`${DECK_METADATA_COLUMNS}, cards(id, due, state, reps, last_review)`)
        .eq('id', cleanId)
        .single();

      if (error) throw error;

      const now = new Date();
      const rawDeck = data as unknown as DeckWithCardsQuery;
      const cardsList = Array.isArray(rawDeck.cards) ? rawDeck.cards : [];
      const cardsCount = cardsList.length;
      const dueCount = cardsList.filter((c) => isCardDueForStudy(c, now)).length;
      const deckCopy = { ...rawDeck } as Record<string, unknown>;
      delete deckCopy.cards;

      const deckWithStats: DeckWithStats = {
        ...(deckCopy as unknown as DeckRow),
        is_folder: Boolean(rawDeck.is_folder || (rawDeck as unknown as Record<string, unknown>).isFolder),
        parent_id: rawDeck.parent_id || null,
        cardsCount,
        dueCount,
      };

      set((state) => ({
        currentDeck: deckWithStats,
        decks: state.decks.map((d) => (d.id === cleanId ? { ...d, ...deckWithStats } : d)),
        isLoading: false,
      }));
      return deckWithStats;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al cargar el mazo';

      // Evitar volcar console.error alarmante si el error es un objeto vacío {} o un estado en tránsito
      const isTransientOrEmpty =
        (typeof err === 'object' && err !== null && Object.keys(err).length === 0) ||
        (typeof err === 'object' && err !== null && 'code' in err && (err as { code: string }).code === 'PGRST116');

      if (!isTransientOrEmpty) {
        console.warn('[useDeckStore] Aviso transitorio al cargar mazo:', message);
      }

      set({ error: message, isLoading: false });
      return null;
    }
  },

  createDeck: async (
    titleOrOptions: string | CreateDeckOptions,
    description = '',
    color = '#6366f1',
    isFolder = false,
    parentId: string | null = null
  ) => {
    set({ isLoading: true, error: null });
    try {
      let finalTitle = '';
      let finalDescription: string | null = null;
      let finalColor = '#6366f1';
      let finalIsFolder = false;
      let finalParentId: string | null = null;

      if (typeof titleOrOptions === 'object' && titleOrOptions !== null) {
        finalTitle = titleOrOptions.title || '';
        finalDescription = titleOrOptions.description || null;
        finalColor = titleOrOptions.color || '#6366f1';
        finalIsFolder = Boolean(titleOrOptions.isFolder ?? titleOrOptions.is_folder);
        finalParentId = titleOrOptions.parentId ?? titleOrOptions.parent_id ?? null;
      } else {
        finalTitle = titleOrOptions;
        finalDescription = description ? description.trim() : null;
        finalColor = color;
        finalIsFolder = Boolean(isFolder);
        finalParentId = parentId || null;
      }

      let userId: string | undefined;
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        userId = session?.user?.id;
      } catch {
        // Fallback a getUser
      }
      if (!userId) {
        const {
          data: { user },
        } = await supabase.auth.getUser();
        userId = user?.id;
      }

      const insertPayload: Database['public']['Tables']['decks']['Insert'] = {
        title: finalTitle.trim(),
        description: finalDescription ? finalDescription.trim() : null,
        color: finalColor,
        is_folder: Boolean(finalIsFolder),
        parent_id: finalParentId,
        ...(userId ? { user_id: userId } : {}),
      };

      const { data, error } = await supabase
        .from('decks')
        .insert(insertPayload)
        .select(DECK_METADATA_COLUMNS)
        .single();

      if (error) {
        console.error('[useDeckStore.createDeck] Error de Supabase:', error);
        throw error;
      }

      const newDeckWithStats: DeckWithStats = {
        ...data,
        is_folder: typeof data?.is_folder === 'boolean' ? data.is_folder : Boolean(finalIsFolder),
        parent_id: data?.parent_id !== undefined ? data.parent_id : finalParentId,
        cardsCount: 0,
        dueCount: 0,
        childrenCount: 0,
      };

      set((state) => {
        const updatedDecks = state.decks.map((d) =>
          finalParentId && d.id === finalParentId
            ? { ...d, childrenCount: (d.childrenCount || 0) + 1 }
            : d
        );
        return {
          decks: [newDeckWithStats, ...updatedDecks],
          isLoading: false,
        };
      });

      return newDeckWithStats;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al crear el elemento';
      console.error('Error creating deck:', err);
      set({ error: message, isLoading: false });
      return null;
    }
  },

  deleteDeck: async (id: string) => {
    try {
      // Si el usuario elimina voluntariamente la "Guía Rápida", persistir la marca para que no vuelva a crearse
      const deckToDelete = get().decks.find((d) => d.id === id);
      const isGuideDeck =
        deckToDelete &&
        (deckToDelete.title.trim().toLowerCase() === 'guía rápida' ||
          deckToDelete.title.trim().toLowerCase() === 'guia rapida');

      if (isGuideDeck) {
        try {
          const {
            data: { user },
          } = await supabase.auth.getUser();

          if (user) {
            if (typeof window !== 'undefined') {
              localStorage.setItem(`flashcards_guide_dismissed_${user.id}`, 'true');
              localStorage.setItem(`flashcards_guide_seeded_${user.id}`, 'true');
              localStorage.setItem('flashcards_guide_dismissed_global', 'true');
            }

            // Persistir de forma permanente en los metadatos de Supabase Auth
            await supabase.auth.updateUser({
              data: { guide_deck_dismissed: true, tutorial_dismissed: true },
            });
          }
        } catch (metaErr) {
          console.warn('No se pudo guardar la marca de persistencia del mazo demo:', metaErr);
        }
      }

      const { error } = await supabase.from('decks').delete().eq('id', id);
      if (error) throw error;

      set((state) => {
        // En cascada ON DELETE CASCADE de Postgres se borran los descendientes
        const toDeleteIds = new Set<string>([id]);
        let added = true;
        while (added) {
          added = false;
          for (const d of state.decks) {
            if (d.parent_id && toDeleteIds.has(d.parent_id) && !toDeleteIds.has(d.id)) {
              toDeleteIds.add(d.id);
              added = true;
            }
          }
        }

        // Actualizar childrenCount en el padre si aplica
        const deletedDeck = state.decks.find((d) => d.id === id);
        const parentId = deletedDeck?.parent_id;

        const updatedDecks = state.decks
          .filter((d) => !toDeleteIds.has(d.id))
          .map((d) =>
            parentId && d.id === parentId
              ? { ...d, childrenCount: Math.max(0, (d.childrenCount || 1) - 1) }
              : d
          );

        return {
          decks: updatedDecks,
          currentDeck: state.currentDeck && toDeleteIds.has(state.currentDeck.id) ? null : state.currentDeck,
        };
      });
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al eliminar el elemento';
      console.error('Error deleting deck:', err);
      set({ error: message });
      return false;
    }
  },

  updateDeck: async (id: string, updates: Partial<DeckRow>) => {
    try {
      const { error } = await supabase.from('decks').update(updates).eq('id', id);
      if (error) throw error;

      set((state) => ({
        decks: state.decks.map((d) => (d.id === id ? { ...d, ...updates } : d)),
        currentDeck: state.currentDeck?.id === id ? { ...state.currentDeck, ...updates } : state.currentDeck,
      }));
      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al actualizar el mazo';
      console.error('Error updating deck:', err);
      set({ error: message });
      return false;
    }
  },

  moveDeck: async (deckId: string, newParentId: string | null) => {
    try {
      const { error } = await supabase
        .from('decks')
        .update({ parent_id: newParentId })
        .eq('id', deckId);

      if (error) {
        console.error('[useDeckStore.moveDeck] Error de Supabase:', error);
        throw error;
      }

      set((state) => {
        const oldDeck = state.decks.find((d) => d.id === deckId);
        const oldParentId = oldDeck?.parent_id || null;

        const updatedDecks = state.decks.map((d) => {
          if (d.id === deckId) {
            return { ...d, parent_id: newParentId };
          }
          if (oldParentId && d.id === oldParentId && newParentId !== oldParentId) {
            return { ...d, childrenCount: Math.max(0, (d.childrenCount || 1) - 1) };
          }
          if (newParentId && d.id === newParentId && newParentId !== oldParentId) {
            return { ...d, childrenCount: (d.childrenCount || 0) + 1 };
          }
          return d;
        });

        return {
          decks: updatedDecks,
          currentDeck:
            state.currentDeck?.id === deckId
              ? { ...state.currentDeck, parent_id: newParentId }
              : state.currentDeck,
        };
      });

      return true;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al mover el elemento';
      console.error('Error moving deck:', err);
      set({ error: message });
      return false;
    }
  },

  activateShareDeck: async (deckId: string) => {
    try {
      const [{ accessToken }, clientDeviceId] = await Promise.all([
        getValidClientSession(),
        getClientDeviceId(),
      ]);
      const result = await activateDeckShareAction(deckId, accessToken, clientDeviceId);

      if (result.success && result.shareId) {
        set((state) => ({
          decks: state.decks.map((d) =>
            d.id === deckId ? { ...d, is_public: true, share_id: result.shareId! } : d
          ),
          currentDeck:
            state.currentDeck?.id === deckId
              ? { ...state.currentDeck, is_public: true, share_id: result.shareId! }
              : state.currentDeck,
        }));
      }

      return result;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al compartir el mazo';
      console.error('Error activating deck share:', err);
      set({ error: message });
      return { success: false, error: 'UNEXPECTED_ERROR', message };
    }
  },

  revokeShareDeck: async (deckId: string) => {
    try {
      const { accessToken } = await getValidClientSession();
      const result = await revokeDeckShareAction(deckId, accessToken);

      if (result.success) {
        set((state) => ({
          decks: state.decks.map((d) => (d.id === deckId ? { ...d, is_public: false } : d)),
          currentDeck:
            state.currentDeck?.id === deckId
              ? { ...state.currentDeck, is_public: false }
              : state.currentDeck,
        }));
      }

      return result;
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al desactivar el enlace público';
      console.error('Error revoking deck share:', err);
      set({ error: message });
      return { success: false, error: 'UNEXPECTED_ERROR', message };
    }
  },

  shareDeck: async (deckId: string) => {
    const res = await get().activateShareDeck(deckId);
    return res.success && res.shareId ? res.shareId : null;
  },
}));
