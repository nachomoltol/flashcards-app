'use client';

import { useState, useEffect, useMemo, useCallback } from 'react';
import { supabase } from '@/lib/supabase';
import { useAuthStore, useStreakStore, useLanguageStore } from '@/stores';
import { toLocalDateString } from '@/lib/stats/streak';
import type { Database } from '@/types/database';
import { RefreshCw, ShieldCheck, Flame, CheckCircle2 } from 'lucide-react';

type CardItem = Pick<
  Database['public']['Tables']['cards']['Row'],
  'id' | 'state' | 'reps' | 'stability' | 'difficulty' | 'lapses'
>;
type ReviewItem = Pick<Database['public']['Tables']['reviews']['Row'], 'rating' | 'created_at'>;
type DeckItem = Pick<Database['public']['Tables']['decks']['Row'], 'id'>;

const STATS_CARD_COLUMNS = 'id, state, reps, stability, difficulty, lapses';
const STATS_REVIEW_COLUMNS = 'rating, created_at';

export default function StatsPage() {
  const { user, isLoading: authLoading } = useAuthStore();
  const { t, language } = useLanguageStore();
  const isEn = language === 'en';

  const [cards, setCards] = useState<CardItem[]>([]);
  const [reviews, setReviews] = useState<ReviewItem[]>([]);
  const [decks, setDecks] = useState<DeckItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchData = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      let currentUserId = user?.id || null;
      if (!currentUserId) {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        currentUserId = session?.user?.id || null;
      }

      if (!currentUserId) {
        setCards([]);
        setReviews([]);
        setDecks([]);
        setIsLoading(false);
        return;
      }

      // 1. Obtener solo los IDs de los mazos del usuario actual (sin columnas pesadas)
      const { data: userDecks, error: decksErr } = await supabase
        .from('decks')
        .select('id')
        .eq('user_id', currentUserId);

      if (decksErr) throw decksErr;
      const loadedDecks = (userDecks || []) as DeckItem[];
      setDecks(loadedDecks);

      if (loadedDecks.length === 0) {
        // Si el usuario no tiene mazos, no tiene tarjetas ni repasos
        setCards([]);
        setReviews([]);
        setIsLoading(false);
        return;
      }

      // 2. Obtener solo las columnas numéricas/FSRS de tarjetas (sin front, back ni notes)
      const deckIds = loadedDecks.map((d) => d.id);
      let loadedCards: CardItem[] = [];

      const DECK_CHUNK_SIZE = 50;
      if (deckIds.length <= DECK_CHUNK_SIZE) {
        const { data: userCards, error: cardsErr } = await supabase
          .from('cards')
          .select(STATS_CARD_COLUMNS)
          .in('deck_id', deckIds);

        if (cardsErr) throw cardsErr;
        loadedCards = (userCards || []) as CardItem[];
      } else {
        const cardPromises = [];
        for (let i = 0; i < deckIds.length; i += DECK_CHUNK_SIZE) {
          const slice = deckIds.slice(i, i + DECK_CHUNK_SIZE);
          cardPromises.push(
            supabase.from('cards').select(STATS_CARD_COLUMNS).in('deck_id', slice)
          );
        }
        const cardResults = await Promise.all(cardPromises);
        for (const res of cardResults) {
          if (res.error) throw res.error;
          if (res.data) loadedCards.push(...(res.data as CardItem[]));
        }
      }

      setCards(loadedCards);

      if (loadedCards.length === 0) {
        setReviews([]);
        setIsLoading(false);
        return;
      }

      // 3. Obtener solo rating y created_at de repasos del usuario (hasta 2500 registros)
      let loadedReviews: ReviewItem[] = [];

      // Consulta directa por user_id: previene URLs gigantes y HTTP 414 de PostgREST
      const { data: directReviews, error: directReviewsErr } = await supabase
        .from('reviews')
        .select(STATS_REVIEW_COLUMNS)
        .eq('user_id', currentUserId)
        .order('created_at', { ascending: false })
        .limit(2500);

      if (!directReviewsErr && directReviews && directReviews.length > 0) {
        loadedReviews = directReviews as ReviewItem[];
      } else {
        // Fallback por lotes de card_id (máx 100 por lote para no exceder URI) si la consulta por user_id falla o viene vacía
        const cardIds = loadedCards.map((c) => c.id);
        const CARD_CHUNK_SIZE = 100;
        const reviewPromises = [];

        for (let i = 0; i < cardIds.length; i += CARD_CHUNK_SIZE) {
          const slice = cardIds.slice(i, i + CARD_CHUNK_SIZE);
          reviewPromises.push(
            supabase
              .from('reviews')
              .select(STATS_REVIEW_COLUMNS)
              .in('card_id', slice)
              .order('created_at', { ascending: false })
              .limit(500)
          );
        }

        const batchResults = await Promise.all(reviewPromises);
        const combined: ReviewItem[] = [];
        for (const res of batchResults) {
          if (!res.error && res.data) {
            combined.push(...(res.data as ReviewItem[]));
          }
        }
        // Ordenar descendentemente y limitar a 2500
        combined.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
        loadedReviews = combined.slice(0, 2500);
      }

      setReviews(loadedReviews);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : t('stats_page.error_loading', 'Error al cargar las estadísticas');
      console.error('Error fetching stats:', err);
      setError(msg);
    } finally {
      setIsLoading(false);
    }
  }, [user?.id, t]);

  useEffect(() => {
    if (!authLoading) {
      fetchData();
    }
  }, [authLoading, user?.id, fetchData]);

  // Cálculos de métricas FSRS
  const totalCards = cards.length;

  // Estados FSRS:
  // 0 = New (Nuevas)
  // 1 = Learning (En Aprendizaje)
  // 2 = Review (En Repaso / Maduras)
  // 3 = Relearning (En Reaprendizaje)
  const stateCounts = useMemo(() => {
    let newCards = 0;
    let learningCards = 0;
    let reviewCards = 0;

    cards.forEach((c) => {
      const s = c.state ?? 0;
      if (s === 0) newCards++;
      else if (s === 1 || s === 3) learningCards++;
      else if (s === 2) reviewCards++;
      else newCards++;
    });

    return {
      newCards,
      learningCards,
      reviewCards,
    };
  }, [cards]);

  // Racha Activa y Máxima: misma fuente única que el header (profiles vía useStreakStore)
  const streak = useStreakStore((s) => s.streak);

  // Tasa de Aciertos limpia (Good/Easy vs Again/Hard)
  const accuracyStats = useMemo(() => {
    if (reviews.length === 0) {
      return {
        accuracyRate: 100,
        goodOrEasyCount: 0,
        againOrHardCount: 0,
        total: 0,
        hasData: false,
      };
    }

    let goodOrEasy = 0;
    let againOrHard = 0;

    reviews.forEach((r) => {
      // Calificaciones FSRS: 1=Again, 2=Hard, 3=Good, 4=Easy
      if (r.rating === 3 || r.rating === 4) {
        goodOrEasy++;
      } else {
        againOrHard++;
      }
    });

    const total = goodOrEasy + againOrHard;
    const accuracyRate = total > 0 ? Math.round((goodOrEasy / total) * 100) : 100;

    return {
      accuracyRate,
      goodOrEasyCount: goodOrEasy,
      againOrHardCount: againOrHard,
      total,
      hasData: true,
    };
  }, [reviews]);

  // Desglose de calificaciones de los reviews
  const ratingDistribution = useMemo(() => {
    const counts = { again: 0, hard: 0, good: 0, easy: 0 };
    reviews.forEach((r) => {
      if (r.rating === 1) counts.again++;
      else if (r.rating === 2) counts.hard++;
      else if (r.rating === 3) counts.good++;
      else if (r.rating === 4) counts.easy++;
    });

    const total = reviews.length || 1;
    return {
      again: { count: counts.again, pct: Math.round((counts.again / total) * 100) },
      hard: { count: counts.hard, pct: Math.round((counts.hard / total) * 100) },
      good: { count: counts.good, pct: Math.round((counts.good / total) * 100) },
      easy: { count: counts.easy, pct: Math.round((counts.easy / total) * 100) },
    };
  }, [reviews]);

  // Repasos de los últimos 7 días (anclados en zona horaria local del cliente)
  const last7DaysData = useMemo(() => {
    // 1. Mapear conteo de repasos por fecha local (YYYY-MM-DD)
    const countsByDate = new Map<string, number>();
    for (const r of reviews) {
      if (!r.created_at) continue;
      const dStr = toLocalDateString(r.created_at);
      if (dStr) {
        countsByDate.set(dStr, (countsByDate.get(dStr) || 0) + 1);
      }
    }

    const days: {
      label: string;
      dateStr: string;
      count: number;
      initial: string;
      hasStudied: boolean;
      isToday: boolean;
    }[] = [];

    const dayNames = isEn
      ? ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
      : ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb'];
    const dayInitials = isEn
      ? ['S', 'M', 'T', 'W', 'T', 'F', 'S']
      : ['D', 'L', 'M', 'X', 'J', 'V', 'S'];

    // 2. Construir los 7 días cronológicamente (desde hace 6 días hasta hoy)
    for (let i = 6; i >= 0; i--) {
      const d = new Date();
      d.setDate(d.getDate() - i);
      const dateStr = toLocalDateString(d);
      const dayIdx = d.getDay();
      const label = dayNames[dayIdx];
      const initial = dayInitials[dayIdx];
      const count = countsByDate.get(dateStr) || 0;
      const isToday = i === 0;

      days.push({
        label,
        dateStr,
        count,
        initial,
        hasStudied: count > 0,
        isToday,
      });
    }

    const maxCount = Math.max(...days.map((d) => d.count), 1);
    return { days, maxCount };
  }, [reviews, isEn]);

  // Estabilidad y dificultad media
  const averageMetrics = useMemo(() => {
    const studied = cards.filter((c) => (c.reps ?? 0) > 0);
    if (studied.length === 0) return { stability: 0, difficulty: 0, totalLapses: 0 };

    const totalStability = studied.reduce((sum, c) => sum + (c.stability ?? 0), 0);
    const totalDifficulty = studied.reduce((sum, c) => sum + (c.difficulty ?? 0), 0);
    const totalLapses = cards.reduce((sum, c) => sum + (c.lapses ?? 0), 0);

    return {
      stability: Number((totalStability / studied.length).toFixed(1)),
      difficulty: Number((totalDifficulty / studied.length).toFixed(1)),
      totalLapses,
    };
  }, [cards]);

  return (
    <div className="space-y-8 animate-in fade-in duration-300">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 pb-6 border-b border-neutral-200 dark:border-neutral-800/80">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-neutral-900 dark:text-white flex items-center gap-3">
            <span>{t('stats_page.title', 'Panel de Estadísticas FSRS')}</span>
            <span className="text-xs px-2.5 py-1 rounded-full bg-emerald-500/10 border border-emerald-500/30 text-emerald-600 dark:text-emerald-400 font-mono font-medium">
              {t('stats_page.live_data', 'Datos en Vivo')}
            </span>
          </h1>
          <p className="text-sm text-neutral-500 dark:text-neutral-400 mt-1">
            {t('stats_page.subtitle', 'Análisis de retención de memoria, volumen de estudio y estados cognitivos del algoritmo FSRS.')}
          </p>
        </div>

        <button
          onClick={fetchData}
          disabled={isLoading}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800 hover:border-neutral-300 dark:hover:border-neutral-700 text-neutral-700 dark:text-neutral-300 hover:text-neutral-900 dark:hover:text-white text-xs font-medium transition active:scale-95 shrink-0 shadow-sm cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 text-indigo-500 dark:text-indigo-400 ${isLoading ? 'animate-spin' : ''}`} />
          <span>{t('stats_page.sync_data', 'Sincronizar Datos')}</span>
        </button>
      </div>

      {error && (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-rose-600 dark:text-rose-400 text-xs flex items-center justify-between">
          <span>{error}</span>
          <button onClick={fetchData} className="underline hover:text-rose-700 dark:hover:text-rose-300 font-medium ml-2">
            {t('common.retry', 'Reintentar')}
          </button>
        </div>
      )}

      {/* KPI Cards: 3 Métricas Clave (Responsivo: 1 columna en móvil, 3 en tablet/PC) */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Recuadro 1: Tarjetas Consolidadas (Estado Maduras / A Revisar) */}
        <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800/80 shadow-sm backdrop-blur-sm relative overflow-hidden group hover:border-emerald-500/40 transition-all duration-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
              {t('stats_page.consolidated_cards', 'Tarjetas Consolidadas')}
            </span>
            <div className="w-8 h-8 rounded-lg bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30 flex items-center justify-center group-hover:scale-110 transition-transform">
              <ShieldCheck className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-neutral-900 dark:text-white">
              {stateCounts.reviewCards}
            </span>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {t('stats_page.mature_review', 'maduras (A Revisar)')}
            </span>
          </div>
          <div className="mt-2 text-xs flex items-center justify-between font-medium">
            <span className="text-emerald-600 dark:text-emerald-400">
              {t('stats_page.syllabus_share', '{pct}% de tu temario').replace(
                '{pct}',
                String(totalCards > 0 ? Math.round((stateCounts.reviewCards / totalCards) * 100) : 0)
              )}
            </span>
            <span className="text-neutral-500 dark:text-neutral-400 font-mono text-[11px]">
              FSRS State 2
            </span>
          </div>
          {/* Progress bar */}
          <div className="mt-2.5 h-1.5 w-full bg-neutral-100 dark:bg-neutral-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-emerald-500 to-teal-400 rounded-full transition-all duration-500"
              style={{
                width: `${totalCards > 0 ? Math.round((stateCounts.reviewCards / totalCards) * 100) : 0}%`,
              }}
            />
          </div>
        </div>

        {/* Recuadro 2: Racha Activa (Días consecutivos y racha máxima) */}
        <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800/80 shadow-sm backdrop-blur-sm relative overflow-hidden group hover:border-amber-500/40 transition-all duration-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider flex items-center gap-1.5">
              <span>{t('stats_page.active_streak', '🔥 Racha Activa')}</span>
            </span>
            <div className="w-8 h-8 rounded-lg bg-amber-500/15 text-amber-600 dark:text-amber-400 border border-amber-500/30 flex items-center justify-center group-hover:scale-110 transition-transform">
              <Flame className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-neutral-900 dark:text-white">
              {streak.current}
            </span>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {streak.current === 1
                ? t('stats_page.day_consecutive', 'día consecutivo')
                : t('stats_page.days_consecutive', 'días consecutivos')}
            </span>
          </div>
          <div className="mt-2 text-xs flex items-center justify-between font-medium">
            <span className={streak.studiedToday ? 'text-amber-600 dark:text-amber-400' : 'text-neutral-500 dark:text-neutral-400'}>
              {streak.studiedToday
                ? t('stats_page.streak_active_today', '🔥 Racha activa hoy')
                : t('stats_page.streak_pending_today', '⏳ Repasa hoy para sumar')}
            </span>
            <span className="text-neutral-600 dark:text-neutral-400 font-mono text-[11px] bg-neutral-100 dark:bg-neutral-800/80 px-2 py-0.5 rounded-md">
              {t('stats_page.max_streak', 'Racha máx:')}{' '}
              <strong className="text-amber-600 dark:text-amber-400">{streak.max}d</strong>
            </span>
          </div>
          {/* Indicador Cronológico de Racha (Últimos 7 días) */}
          <div className="mt-3 pt-2 border-t border-neutral-100 dark:border-neutral-800/60 flex items-center justify-between gap-1.5">
            {last7DaysData.days.map((day) => {
              const reviewsWord = day.count === 1
                ? (isEn ? 'review' : 'repaso')
                : (isEn ? 'reviews' : 'repasos');
              const todayWord = isEn ? ' · Today' : ' · Hoy';
              const tooltip = `${day.label} (${day.dateStr}): ${day.count} ${reviewsWord}${day.isToday ? todayWord : ''}`;
              return (
                <div
                  key={day.dateStr}
                  title={tooltip}
                  className="flex-1 flex flex-col items-center gap-1 cursor-default group/day"
                >
                  <span
                    className={`text-[9px] font-bold uppercase transition-colors ${
                      day.isToday
                        ? 'text-amber-500 font-extrabold'
                        : day.hasStudied
                        ? 'text-neutral-700 dark:text-neutral-300'
                        : 'text-neutral-400 dark:text-neutral-600'
                    }`}
                  >
                    {day.initial}
                  </span>
                  <div
                    className={`h-1.5 w-full rounded-full transition-all duration-300 ${
                      day.hasStudied
                        ? 'bg-amber-500 shadow-sm shadow-amber-500/50'
                        : 'bg-neutral-200 dark:bg-neutral-800'
                    } ${
                      day.isToday
                        ? 'ring-2 ring-amber-400/50 ring-offset-1 dark:ring-offset-neutral-900'
                        : ''
                    }`}
                  />
                </div>
              );
            })}
          </div>
        </div>

        {/* Recuadro 3: Tasa de Aciertos (Good/Easy vs Again/Hard) */}
        <div className="p-5 rounded-2xl bg-white dark:bg-neutral-900/50 border border-neutral-200 dark:border-neutral-800/80 shadow-sm backdrop-blur-sm relative overflow-hidden group hover:border-indigo-500/40 transition-all duration-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-neutral-500 dark:text-neutral-400 uppercase tracking-wider">
              {t('stats_page.accuracy_rate', 'Tasa de Aciertos')}
            </span>
            <div className="w-8 h-8 rounded-lg bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 border border-indigo-500/30 flex items-center justify-center group-hover:scale-110 transition-transform">
              <CheckCircle2 className="w-4 h-4" />
            </div>
          </div>
          <div className="mt-3 flex items-baseline gap-2">
            <span className="text-3xl font-extrabold text-neutral-900 dark:text-white">
              {accuracyStats.accuracyRate}%
            </span>
            <span className="text-xs text-neutral-500 dark:text-neutral-400">
              {accuracyStats.hasData
                ? t('stats_page.correct_answers', 'respuestas acertadas')
                : t('stats_page.no_reviews', 'sin repasos')}
            </span>
          </div>
          <div className="mt-2 text-xs flex items-center justify-between font-medium">
            <span className="text-indigo-600 dark:text-indigo-400">
              {t('stats_page.good_easy_count', '{count} aciertos (Good/Easy)').replace(
                '{count}',
                String(accuracyStats.goodOrEasyCount)
              )}
            </span>
            <span className="text-neutral-500 dark:text-neutral-400 font-mono text-[11px]">
              {t('stats_page.again_hard_count', '{count} fallos (Again/Hard)').replace(
                '{count}',
                String(accuracyStats.againOrHardCount)
              )}
            </span>
          </div>
          {/* Progress bar */}
          <div className="mt-2.5 h-1.5 w-full bg-neutral-100 dark:bg-neutral-800 rounded-full overflow-hidden">
            <div
              className="h-full bg-gradient-to-r from-indigo-500 via-violet-500 to-emerald-400 rounded-full transition-all duration-500"
              style={{
                width: `${accuracyStats.accuracyRate}%`,
              }}
            />
          </div>
        </div>
      </div>

      {/* Desglose del Estado FSRS de las Tarjetas (Nuevas, En Aprendizaje, A Revisar) */}
      <div className="p-6 rounded-2xl bg-white dark:bg-neutral-900/60 border border-neutral-200 dark:border-neutral-800 shadow-sm space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-lg font-bold text-neutral-900 dark:text-white tracking-tight flex items-center gap-2">
              <span>{t('stats_page.fsrs_breakdown_title', 'Desglose del Estado FSRS')}</span>
              <span className="text-xs px-2 py-0.5 rounded-full bg-neutral-100 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-300 font-mono font-normal">
                {t('stats_page.cards_in_decks', '{total} tarjetas en {count} {decks}')
                  .replace('{total}', String(totalCards))
                  .replace('{count}', String(decks.length))
                  .replace(
                    '{decks}',
                    decks.length === 1
                      ? t('stats_page.deck_singular', 'mazo')
                      : t('stats_page.deck_plural', 'mazos')
                  )}
              </span>
            </h2>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              {t('stats_page.fsrs_breakdown_desc', 'Distribución de tus flashcards según su fase en el ciclo de repetición espaciada FSRS.')}
            </p>
          </div>

          <div className="flex items-center gap-4 text-xs font-medium">
            <span className="flex items-center gap-1.5 text-blue-600 dark:text-blue-400">
              <span className="w-2.5 h-2.5 rounded-full bg-blue-500" />
              {t('stats_page.state_new', 'Nuevas')} ({stateCounts.newCards})
            </span>
            <span className="flex items-center gap-1.5 text-amber-600 dark:text-amber-400">
              <span className="w-2.5 h-2.5 rounded-full bg-amber-500" />
              {t('stats_page.state_learning', 'En Aprendizaje')} ({stateCounts.learningCards})
            </span>
            <span className="flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500" />
              {t('stats_page.state_review', 'A Revisar / Maduras')} ({stateCounts.reviewCards})
            </span>
          </div>
        </div>

        {/* Stacked Distribution Bar */}
        <div className="h-4 w-full bg-neutral-100 dark:bg-neutral-800 rounded-xl overflow-hidden flex shadow-inner">
          {totalCards > 0 ? (
            <>
              <div
                title={`${t('stats_page.state_new', 'Nuevas')}: ${stateCounts.newCards} (${Math.round((stateCounts.newCards / totalCards) * 100)}%)`}
                className="bg-blue-500 h-full transition-all duration-500 hover:opacity-90"
                style={{ width: `${(stateCounts.newCards / totalCards) * 100}%` }}
              />
              <div
                title={`${t('stats_page.state_learning', 'En Aprendizaje')}: ${stateCounts.learningCards} (${Math.round((stateCounts.learningCards / totalCards) * 100)}%)`}
                className="bg-amber-500 h-full transition-all duration-500 hover:opacity-90"
                style={{ width: `${(stateCounts.learningCards / totalCards) * 100}%` }}
              />
              <div
                title={`${t('stats_page.state_review', 'A Revisar / Maduras')}: ${stateCounts.reviewCards} (${Math.round((stateCounts.reviewCards / totalCards) * 100)}%)`}
                className="bg-emerald-500 h-full transition-all duration-500 hover:opacity-90"
                style={{ width: `${(stateCounts.reviewCards / totalCards) * 100}%` }}
              />
            </>
          ) : (
            <div className="w-full h-full bg-neutral-100 dark:bg-neutral-800 text-neutral-400 dark:text-neutral-500 text-[10px] flex items-center justify-center font-mono">
              {t('stats_page.no_cards_registered', 'Sin tarjetas registradas')}
            </div>
          )}
        </div>

        {/* Three FSRS Cards Grid */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          {/* 1. Nuevas */}
          <div className="p-4 rounded-xl bg-blue-500/5 border border-blue-500/20 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-blue-600 dark:text-blue-400 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-blue-500" />
                {t('stats_page.state_new', 'Nuevas')} (State 0)
              </span>
              <span className="text-xs font-mono font-bold text-neutral-900 dark:text-white">
                {totalCards > 0 ? Math.round((stateCounts.newCards / totalCards) * 100) : 0}%
              </span>
            </div>
            <p className="text-2xl font-black text-neutral-900 dark:text-white">{stateCounts.newCards}</p>
            <p className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-relaxed">
              {t('stats_page.new_cards_desc', 'Tarjetas pendientes de su primera sesión de estudio. FSRS aún no ha calculado estabilidad ni dificultad personalizada.')}
            </p>
          </div>

          {/* 2. En Aprendizaje */}
          <div className="p-4 rounded-xl bg-amber-500/5 border border-amber-500/20 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-amber-500" />
                {t('stats_page.state_learning', 'En Aprendizaje')} (State 1/3)
              </span>
              <span className="text-xs font-mono font-bold text-neutral-900 dark:text-white">
                {totalCards > 0 ? Math.round((stateCounts.learningCards / totalCards) * 100) : 0}%
              </span>
            </div>
            <p className="text-2xl font-black text-neutral-900 dark:text-white">{stateCounts.learningCards}</p>
            <p className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-relaxed">
              {t('stats_page.learning_cards_desc', 'En proceso de fijación a corto plazo o recuperación tras un fallo ("Again"). Repasos en intervalos breves.')}
            </p>
          </div>

          {/* 3. A Revisar / Maduras */}
          <div className="p-4 rounded-xl bg-emerald-500/5 border border-emerald-500/20 space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-emerald-500" />
                {t('stats_page.state_review', 'A Revisar')} (State 2)
              </span>
              <span className="text-xs font-mono font-bold text-neutral-900 dark:text-white">
                {totalCards > 0 ? Math.round((stateCounts.reviewCards / totalCards) * 100) : 0}%
              </span>
            </div>
            <p className="text-2xl font-black text-neutral-900 dark:text-white">{stateCounts.reviewCards}</p>
            <p className="text-[11px] text-neutral-600 dark:text-neutral-400 leading-relaxed">
              {t('stats_page.review_cards_desc', 'Consolidadas en memoria a largo plazo. Programadas en intervalos expansivos optimizados según su estabilidad.')}
            </p>
          </div>
        </div>
      </div>

      {/* Row: Distribución de Calificaciones & Actividad de Repasos */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        {/* Distribución de Calificaciones (FSRS Ratings 1..4) */}
        <div className="lg:col-span-6 p-6 rounded-2xl bg-white dark:bg-neutral-900/60 border border-neutral-200 dark:border-neutral-800 shadow-sm space-y-5">
          <div>
            <h3 className="text-base font-bold text-neutral-900 dark:text-white tracking-tight">
              {t('stats_page.rating_distribution_title', 'Distribución de Calificaciones FSRS')}
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              {t('stats_page.rating_distribution_desc', 'Respuestas otorgadas en el botón de calificación durante tus sesiones de estudio.')}
            </p>
          </div>

          <div className="space-y-3.5">
            {/* Again */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-rose-600 dark:text-rose-400 flex items-center gap-1.5">
                  <span>{t('stats_page.rating_again', '1. Again (Fallo / Olvido)')}</span>
                </span>
                <span className="font-mono text-neutral-600 dark:text-neutral-300">
                  {ratingDistribution.again.count} ({ratingDistribution.again.pct}%)
                </span>
              </div>
              <div className="h-2 w-full bg-neutral-100 dark:bg-neutral-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-rose-500 rounded-full transition-all duration-500"
                  style={{ width: `${ratingDistribution.again.pct}%` }}
                />
              </div>
            </div>

            {/* Hard */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-amber-600 dark:text-amber-400 flex items-center gap-1.5">
                  <span>{t('stats_page.rating_hard', '2. Hard (Difícil)')}</span>
                </span>
                <span className="font-mono text-neutral-600 dark:text-neutral-300">
                  {ratingDistribution.hard.count} ({ratingDistribution.hard.pct}%)
                </span>
              </div>
              <div className="h-2 w-full bg-neutral-100 dark:bg-neutral-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-amber-500 rounded-full transition-all duration-500"
                  style={{ width: `${ratingDistribution.hard.pct}%` }}
                />
              </div>
            </div>

            {/* Good */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-indigo-600 dark:text-indigo-400 flex items-center gap-1.5">
                  <span>{t('stats_page.rating_good', '3. Good (Bueno / Correcto)')}</span>
                </span>
                <span className="font-mono text-neutral-600 dark:text-neutral-300">
                  {ratingDistribution.good.count} ({ratingDistribution.good.pct}%)
                </span>
              </div>
              <div className="h-2 w-full bg-neutral-100 dark:bg-neutral-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-indigo-500 rounded-full transition-all duration-500"
                  style={{ width: `${ratingDistribution.good.pct}%` }}
                />
              </div>
            </div>

            {/* Easy */}
            <div className="space-y-1">
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5">
                  <span>{t('stats_page.rating_easy', '4. Easy (Fácil)')}</span>
                </span>
                <span className="font-mono text-neutral-600 dark:text-neutral-300">
                  {ratingDistribution.easy.count} ({ratingDistribution.easy.pct}%)
                </span>
              </div>
              <div className="h-2 w-full bg-neutral-100 dark:bg-neutral-800 rounded-full overflow-hidden">
                <div
                  className="h-full bg-emerald-500 rounded-full transition-all duration-500"
                  style={{ width: `${ratingDistribution.easy.pct}%` }}
                />
              </div>
            </div>
          </div>
        </div>

        {/* Actividad de Repasos de los Últimos 7 Días */}
        <div className="lg:col-span-6 p-6 rounded-2xl bg-white dark:bg-neutral-900/60 border border-neutral-200 dark:border-neutral-800 shadow-sm space-y-5">
          <div>
            <h3 className="text-base font-bold text-neutral-900 dark:text-white tracking-tight">
              {t('stats_page.weekly_activity_title', 'Actividad Semanal de Repaso')}
            </h3>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 mt-0.5">
              {t('stats_page.weekly_activity_desc', 'Volumen de tarjetas repasadas durante los últimos 7 días.')}
            </p>
          </div>

          <div className="h-44 flex items-end justify-between gap-3 pt-4 px-2">
            {last7DaysData.days.map((day) => {
              const heightPct = Math.max(8, Math.round((day.count / last7DaysData.maxCount) * 100));
              const isToday = day.isToday;

              return (
                <div key={day.dateStr} className="flex-1 flex flex-col items-center gap-2 h-full justify-end group">
                  <span className="text-[10px] font-mono text-neutral-500 dark:text-neutral-400 group-hover:text-neutral-900 dark:group-hover:text-white transition">
                    {day.count}
                  </span>
                  <div className="w-full max-w-[2.25rem] bg-neutral-100 dark:bg-neutral-800/80 rounded-lg overflow-hidden flex items-end h-28">
                    <div
                      className={`w-full rounded-t-lg transition-all duration-500 ${
                        isToday
                          ? 'bg-gradient-to-t from-indigo-600 to-violet-500 shadow-lg shadow-indigo-600/30'
                          : day.count > 0
                          ? 'bg-neutral-400 dark:bg-neutral-600 group-hover:bg-indigo-500'
                          : 'bg-neutral-200 dark:bg-neutral-800'
                      }`}
                      style={{ height: `${heightPct}%` }}
                    />
                  </div>
                  <span className={`text-[11px] font-medium ${isToday ? 'text-indigo-600 dark:text-indigo-400 font-bold' : 'text-neutral-500 dark:text-neutral-400'}`}>
                    {day.label}
                  </span>
                </div>
              );
            })}
          </div>

          <div className="pt-2 border-t border-neutral-200 dark:border-neutral-800/60 flex items-center justify-between text-xs text-neutral-500 dark:text-neutral-400">
            <span>{t('stats_page.streak_consistency', 'Racha activa y constancia')}</span>
            <span className="font-mono text-indigo-600 dark:text-indigo-400">
              {reviews.length > 0
                ? t('stats_page.reviews_recorded', '{count} repasos registrados').replace('{count}', String(reviews.length))
                : t('stats_page.no_activity_yet', 'Sin actividad aún')}
            </span>
          </div>
        </div>
      </div>

      {/* Tarjetas Informativas FSRS: Estabilidad y Dificultad */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
        <div className="p-4 rounded-2xl bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 shadow-sm space-y-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            {t('stats_page.avg_stability_title', 'Estabilidad Media FSRS')}
          </span>
          <p className="text-2xl font-black text-neutral-900 dark:text-white">
            {averageMetrics.stability}{' '}
            <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
              {t('stats_page.days_unit', 'días')}
            </span>
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-500">
            {t('stats_page.avg_stability_desc', 'Tiempo estimado en que una tarjeta mantiene al menos el 90% de probabilidad de recuerdo.')}
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 shadow-sm space-y-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            {t('stats_page.avg_difficulty_title', 'Dificultad Media FSRS')}
          </span>
          <p className="text-2xl font-black text-neutral-900 dark:text-white">
            {averageMetrics.difficulty}{' '}
            <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400">/ 10</span>
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-500">
            {t('stats_page.avg_difficulty_desc', 'Complejidad intrínseca calculada dinámicamente según tus calificaciones individuales.')}
          </p>
        </div>

        <div className="p-4 rounded-2xl bg-white dark:bg-neutral-900/40 border border-neutral-200 dark:border-neutral-800 shadow-sm space-y-1">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
            {t('stats_page.total_lapses_title', 'Lapsos Totales (Olvidos)')}
          </span>
          <p className="text-2xl font-black text-neutral-900 dark:text-white">
            {averageMetrics.totalLapses}{' '}
            <span className="text-xs font-normal text-neutral-500 dark:text-neutral-400">
              {t('stats_page.times_unit', 'veces')}
            </span>
          </p>
          <p className="text-[11px] text-neutral-500 dark:text-neutral-500">
            {t('stats_page.total_lapses_desc', 'Frecuencia con que tarjetas consolidadas fueron olvidadas y reprogramadas con FSRS.')}
          </p>
        </div>
      </div>
    </div>
  );
}
