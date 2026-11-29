import { create } from 'zustand';
import { supabase } from '@/lib/supabase';
import type { Database } from '@/types/database';
import { isCardDueForStudy } from '@/lib/fsrs';
import { ensureQuickGuideDeck } from '@/lib/onboarding/seedGuideDeck';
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

interface DeckState {
  decks: DeckWithStats[];
  currentDeck: DeckWithStats | null;
  isLoading: boolean;
  error: string | null;
  fetchDecks: () => Promise<void>;
  fetchDeckById: (id: string) => Promise<DeckWithStats | null>;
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

export const useDeckStore = create<DeckState>((set, get) => ({
  decks: [],
  currentDeck: null,
  isLoading: false,
  error: null,

  reset: () => {
    set({ decks: [], currentDeck: null, isLoading: false, error: null });
  },

  fetchDecks: async () => {
    set({ isLoading: true, error: null });
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();

      if (!user) {
        set({ decks: [], isLoading: false });
        return;
      }

      // Asegurar que el nuevo usuario cuente con el mazo de demostración "Guía Rápida" y el tutorial de bienvenida
      try {
        const seededKey = `flashcards_guide_seeded_${user.id}`;
        const dismissedKey = `flashcards_guide_dismissed_${user.id}`;
        const isDismissed =
          (typeof window !== 'undefined' &&
            (localStorage.getItem(dismissedKey) === 'true' ||
              localStorage.getItem('flashcards_guide_dismissed_global') === 'true')) ||
          user.user_metadata?.guide_deck_dismissed === true ||
          user.user_metadata?.tutorial_dismissed === true;

        if (isDismissed) {
          if (typeof window !== 'undefined') {
            localStorage.setItem(dismissedKey, 'true');
            localStorage.setItem(seededKey, 'true');
          }
        } else if (typeof window !== 'undefined' && !localStorage.getItem(seededKey)) {
          await ensureQuickGuideDeck(user.id);
          localStorage.setItem(seededKey, 'true');
          try {
            localStorage.removeItem('flashcards_welcome_tutorial_seen');
          } catch {}
          useTutorialStore.getState().openTutorial(0);
        }
      } catch (seedErr) {
        console.warn('No se pudo verificar el mazo demo:', seedErr);
      }

      const { data, error } = await supabase
        .from('decks')
        .select('*, cards(id, due, state, reps, last_review)')
        .eq('user_id', user.id)
        .order('created_at', { ascending: false });

      if (error) throw error;

      const now = new Date();
      const rawDecks = (data || []) as unknown as DeckWithCardsQuery[];

      const decksWithStats: DeckWithStats[] = rawDecks.map((deck) => {
        const cardsList = Array.isArray(deck.cards) ? deck.cards : [];
        const cardsCount = cardsList.length;
        const dueCount = cardsList.filter((c) => isCardDueForStudy(c, now)).length;
        // Calcular la cantidad de elementos hijos que tiene si es carpeta o si otros mazos la referencian
        const childrenCount = rawDecks.filter((d) => d.parent_id === deck.id).length;
        const deckCopy = { ...deck } as Record<string, unknown>;
        delete deckCopy.cards;

        const isFolder = Boolean(deck.is_folder || (deck as unknown as Record<string, unknown>).isFolder);

        return {
          ...(deckCopy as unknown as DeckRow),
          is_folder: isFolder,
          parent_id: deck.parent_id || null,
          cardsCount,
          dueCount,
          childrenCount,
        };
      });

      set({ decks: decksWithStats, isLoading: false });
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Error al cargar los mazos';
      console.error('Error fetching decks:', err);
      set({ error: message, isLoading: false });
    }
  },

  fetchDeckById: async (id: string) => {
    // Comprobación de resiliencia: si el ID no es válido, salir sin disparar consulta ni log
    if (!id || id === 'undefined' || id === 'null' || !id.trim()) {
      return null;
    }

    set({ isLoading: true, error: null });
    try {
      const { data, error } = await supabase
        .from('decks')
        .select('*, cards(id, due, state, reps, last_review)')
        .eq('id', id.trim())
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

      set({ currentDeck: deckWithStats, isLoading: false });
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

      const {
        data: { user },
      } = await supabase.auth.getUser();

      const insertPayload: Database['public']['Tables']['decks']['Insert'] = {
        title: finalTitle.trim(),
        description: finalDescription ? finalDescription.trim() : null,
        color: finalColor,
        is_folder: Boolean(finalIsFolder),
        parent_id: finalParentId,
        ...(user?.id ? { user_id: user.id } : {}),
      };

      console.log("🚀 PAYLOAD HACIA SUPABASE:", insertPayload);

      const { data, error } = await supabase
        .from('decks')
        .insert(insertPayload)
        .select()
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
      const [{ data: sessionData }, clientDeviceId] = await Promise.all([
        supabase.auth.getSession(),
        getClientDeviceId(),
      ]);
      const token = sessionData?.session?.access_token;
      const result = await activateDeckShareAction(deckId, token, clientDeviceId);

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
      const { data: sessionData } = await supabase.auth.getSession();
      const token = sessionData?.session?.access_token;
      const result = await revokeDeckShareAction(deckId, token);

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
