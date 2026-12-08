import {
  fsrs,
  generatorParameters,
  createEmptyCard,
  Rating,
  State,
  default_w,
  type Card,
  type Grade,
  type RecordLogItem,
  type FSRSParameters,
} from 'ts-fsrs';
import type { Database } from '@/types/database';

/**
 * Calificaciones estándar de FSRS:
 * 1 = Again (Repetir / Fallo)
 * 2 = Hard (Difícil)
 * 3 = Good (Bueno / Correcto)
 * 4 = Easy (Fácil)
 */
export type FSRSRating = 1 | 2 | 3 | 4;

/**
 * Estructura de entrada con los datos FSRS actuales de la tarjeta.
 * Compatible con la fila de Supabase o cualquier objeto con campos FSRS.
 */
export interface FSRSCardInput {
  due?: string | Date;
  stability?: number;
  difficulty?: number;
  state?: number; // 0: New, 1: Learning, 2: Review, 3: Relearning
  reps?: number;
  lapses?: number;
  last_review?: string | Date | null;
}

/**
 * Objeto limpio y fuertemente tipado para guardar directamente en la tabla 'cards' de Supabase.
 */
export type FSRSUpdatedCard = Pick<
  Database['public']['Tables']['cards']['Update'],
  'due' | 'stability' | 'difficulty' | 'state' | 'reps' | 'lapses' | 'last_review'
> & {
  due: string;
  stability: number;
  difficulty: number;
  state: number;
  reps: number;
  lapses: number;
  last_review: string;
};

/**
 * Registro de revisión listo para insertar en la tabla 'reviews' de Supabase.
 */
export interface FSRSReviewLog {
  rating: number;
  state: number;
  stability: number;
  difficulty: number;
  due: string;
  reviewed_at: string;
}

// Instancia global con configuración predeterminada de FSRS y curva de espaciado optimizada
export const initialFSRSWeights: number[] = [...default_w];
initialFSRSWeights[1] = 1.0; // Difícil: base monotónica de 1 día tras paso inicial
initialFSRSWeights[2] = 2.3; // Correcto: al menos 2 días de estabilidad inicial en tarjetas nuevas
initialFSRSWeights[3] = 4.5; // Fácil: 4 a 5 días de estabilidad inicial

export const defaultFSRSParams = generatorParameters({
  enable_fuzz: true,
  learning_steps: ['10m'], // Fallo: 10 minutos
  relearning_steps: ['10m'],
  w: initialFSRSWeights,
});
export const f = fsrs(defaultFSRSParams);

/**
 * Normaliza request_retention a un rango saludable [0.70, 0.97].
 * Si un perfil tiene > 0.97 (ej. 0.99) o < 0.70, lo restablece a 0.90 para evitar
 * que la función exponencial de ts-fsrs comprima todos los intervalos a 1 día.
 */
export function sanitizeRequestRetention(retention?: number): number {
  if (typeof retention !== 'number' || Number.isNaN(retention) || retention > 0.97 || retention < 0.70) {
    return 0.90;
  }
  return retention;
}

/**
 * Calcula la fecha de vencimiento para un intervalo en días naturales anclada a las 04:00 AM hora local,
 * garantizando además un mínimo de (addDays * 24 - 6) horas reales (mínimo 18h para 1 día).
 * Esto evita que estudiar por la noche (ej. 22:30) con un intervalo de 1 día haga que la tarjeta
 * reaparezca a la mañana siguiente tras solo 9-10 horas de descanso.
 */
export function getScheduledDayAnchor(now: Date, addDays: number): Date {
  const safeDays = Math.max(1, Math.round(addDays));
  const anchor = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() + safeDays,
    4,
    0,
    0,
    0
  );
  const minElapsedMs = (safeDays * 24 - 6) * 60 * 60 * 1000;
  if (anchor.getTime() - now.getTime() < minElapsedMs) {
    return new Date(now.getTime() + safeDays * 24 * 60 * 60 * 1000);
  }
  return anchor;
}

/**
 * Obtiene una instancia configurada de FSRS aplicando saneamiento sobre request_retention.
 */
export function getFSRSInstance(customParams?: Partial<FSRSParameters>) {
  if (!customParams) return f;
  const sanitizedRetention = sanitizeRequestRetention(customParams.request_retention);
  return fsrs(
    generatorParameters({
      ...defaultFSRSParams,
      ...customParams,
      request_retention: sanitizedRetention,
    })
  );
}

/**
 * Formatea un vencimiento ISO en una etiqueta corta coherente para los botones de repaso:
 * - Pasos intradía: `< 1m`, `10m`, `3h`.
 * - Vencimientos programados en días naturales (por ejemplo anclados a las 04:00 AM de mañana,
 *   aunque falten 19h): `1d`, `2d`, `1mo`, `1y`.
 */
export function formatReviewInterval(dueIso: string, now: Date = new Date()): string {
  const dueDate = new Date(dueIso);
  const dueTime = dueDate.getTime();
  if (Number.isNaN(dueTime)) return '1d';

  const diffMs = dueTime - now.getTime();
  if (diffMs <= 0) return '< 1m';

  const diffMinutes = Math.round(diffMs / (1000 * 60));
  if (diffMinutes < 1) return '< 1m';
  if (diffMinutes < 60) return `${diffMinutes}m`;

  const diffHours = Math.round(diffMs / (1000 * 60 * 60));
  const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const dueDayStart = new Date(
    dueDate.getFullYear(),
    dueDate.getMonth(),
    dueDate.getDate()
  ).getTime();
  const calendarDays = Math.round((dueDayStart - todayStart) / (1000 * 60 * 60 * 24));

  if (calendarDays >= 1 && diffHours >= 12) {
    if (calendarDays < 30) return `${calendarDays}d`;
    const diffMonths = Math.round(calendarDays / 30);
    if (diffMonths < 12) return `${diffMonths}mo`;
    return `${Math.round(calendarDays / 365)}y`;
  }

  if (diffHours < 24) return `${diffHours}h`;
  const diffDays = Math.round(diffMs / (1000 * 60 * 60 * 24));
  if (diffDays < 30) return `${diffDays}d`;
  const diffMonths = Math.round(diffDays / 30);
  if (diffMonths < 12) return `${diffMonths}mo`;
  return `${Math.round(diffDays / 365)}y`;
}

/**
 * Devuelve el final del día natural en hora local (23:59:59.999) para la fecha dada.
 */
export function getEndOfLocalDay(now: Date = new Date()): Date {
  return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
}

/**
 * Determina de forma canónica si una tarjeta es elegible para estudiarse hoy:
 * - Nueva (state === 0 && reps === 0): siempre true.
 * - Aprendizaje / Reaprendizaje intradía (state === 1 || state === 3): compara contra el instante actual (due <= now)
 *   para respetar los pasos cortos de 10m y 3h.
 * - Repaso en días (state === 2 o reps > 0): compara contra el final del día natural local de hoy (23:59:59.999),
 *   de modo que toda tarjeta de repaso que vence hoy esté disponible desde primera hora de la mañana.
 */
export function isCardDueForStudy(card: FSRSCardInput, now: Date = new Date()): boolean {
  const state = card.state ?? 0;
  const reps = card.reps ?? 0;

  if (state === State.New && reps === 0) {
    return true;
  }

  if (!card.due) {
    return true;
  }

  const dueTime = (card.due instanceof Date ? card.due : new Date(card.due)).getTime();
  if (Number.isNaN(dueTime)) {
    return true;
  }

  if (state === State.Learning || state === State.Relearning) {
    return dueTime <= now.getTime();
  }

  // Si ya alcanzó la hora exacta de vencimiento, es elegible inmediatamente
  if (dueTime <= now.getTime()) {
    return true;
  }

  // Para tarjetas de repaso en días que vencen más tarde en el día de hoy (hasta las 23:59:59.999),
  // permitir adelantar su disponibilidad a primera hora de la mañana SIEMPRE QUE hayan transcurrido
  // al menos 18 horas reales desde su último repaso (evitando que una tarjeta estudiada anoche a las 22:30
  // con intervalo de 1 día reaparezca hoy a las 08:30 tras solo 10 horas).
  const endOfTodayTime = getEndOfLocalDay(now).getTime();
  if (dueTime <= endOfTodayTime) {
    if (card.last_review) {
      const lastReviewTime = (
        card.last_review instanceof Date ? card.last_review : new Date(card.last_review)
      ).getTime();
      if (!Number.isNaN(lastReviewTime)) {
        const MIN_OVERNIGHT_REST_MS = 18 * 60 * 60 * 1000;
        return now.getTime() - lastReviewTime >= MIN_OVERNIGHT_REST_MS;
      }
    }
    return true;
  }

  return false;
}

/**
 * Devuelve true únicamente si la tarjeta NO es nueva (tiene historial o state !== 0)
 * y está vencida para repasar hoy según isCardDueForStudy.
 */
export function isReviewCardDueToday(card: FSRSCardInput, now: Date = new Date()): boolean {
  const state = card.state ?? 0;
  const reps = card.reps ?? 0;
  const isNew = state === State.New && reps === 0;
  if (isNew) return false;
  return isCardDueForStudy(card, now);
}

/**
 * Ordena dos tarjetas de repaso vencidas dando prioridad a las del ciclo actual
 * (estudiadas ayer/hoy o con vencimiento entre ayer y hoy) antes que al remanente antiguo,
 * y dentro de cada grupo por fecha de vencimiento ascendente.
 */
export function compareDueReviewsFreshFirst(
  a: FSRSCardInput,
  b: FSRSCardInput,
  now: Date = new Date()
): number {
  const yesterdayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
    0,
    0,
    0,
    0
  ).getTime();

  const aDue = a.due ? new Date(a.due).getTime() : 0;
  const bDue = b.due ? new Date(b.due).getTime() : 0;
  const aLast = a.last_review ? new Date(a.last_review).getTime() : 0;
  const bLast = b.last_review ? new Date(b.last_review).getTime() : 0;

  const aIsFresh = aLast >= yesterdayStart || aDue >= yesterdayStart;
  const bIsFresh = bLast >= yesterdayStart || bDue >= yesterdayStart;

  if (aIsFresh !== bIsFresh) {
    return aIsFresh ? -1 : 1;
  }

  return aDue - bDue;
}

/**
 * Barajado Fisher-Yates sin mutar el array original.
 */
export function shuffleQueueItems<T>(items: T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

/**
 * Ordena las tarjetas de repaso vencidas con equilibrio:
 * 1) Máxima prioridad a tarjetas en aprendizaje/reaprendizaje inmediato (state 1 o 3, pasos cortos 10m/3h).
 * 2) Para repasos consolidados (state 2), alterna 1:1 los recientes (ayer/hoy, ligeramente barajados)
 *    con los vencidos más antiguos para evitar que un mismo grupo reciente monopolice siempre el inicio.
 */
export function orderDueReviewCardsBalanced<T extends FSRSCardInput>(
  dueReviewCards: T[],
  now: Date = new Date()
): T[] {
  if (!dueReviewCards || dueReviewCards.length <= 1) return [...(dueReviewCards || [])];

  const yesterdayStart = new Date(
    now.getFullYear(),
    now.getMonth(),
    now.getDate() - 1,
    0,
    0,
    0,
    0
  ).getTime();

  const shortTermLearning: T[] = [];
  const recentMature: T[] = [];
  const olderMature: T[] = [];

  for (const card of dueReviewCards) {
    const state = card.state ?? 0;
    if (state === State.Learning || state === State.Relearning) {
      shortTermLearning.push(card);
      continue;
    }

    const dueTime = card.due ? new Date(card.due).getTime() : 0;
    const lastTime = card.last_review ? new Date(card.last_review).getTime() : 0;
    const isFresh = lastTime >= yesterdayStart || dueTime >= yesterdayStart;

    if (isFresh) {
      recentMature.push(card);
    } else {
      olderMature.push(card);
    }
  }

  shortTermLearning.sort((a, b) => {
    const aDue = a.due ? new Date(a.due).getTime() : 0;
    const bDue = b.due ? new Date(b.due).getTime() : 0;
    return aDue - bDue;
  });

  const mixedRecent = shuffleQueueItems(recentMature);
  const mixedOlder = shuffleQueueItems(olderMature);
  const balancedMature = mixReviewsAndNewCards(mixedRecent, mixedOlder, 1);

  return [...shortTermLearning, ...balancedMature];
}

/**
 * Repasos por cada tarjeta nueva: siempre 1 (una de repaso, una nueva), haya los repasos que haya.
 */
// Decisión de producto (8/12/2026): siempre 1:1, también con muchos repasos acumulados,
// para que el usuario siga viendo tarjetas nuevas en cada sesión.
// eslint-disable-next-line @typescript-eslint/no-unused-vars
export function getBalancedReviewsPerNew(dueReviewsCount: number): number {
  return 1;
}

/**
 * Intercala tarjetas de Repaso vencidas y tarjetas Nuevas siguiendo una proporción equilibrada
 * (1:1 por defecto o 2:1 cuando hay acumulado alto de repasos).
 * Cuando una de las dos listas se agota, añade el resto de la otra lista.
 */
export function mixReviewsAndNewCards<T>(
  dueReviewCards: T[],
  newCards: T[],
  reviewsPerNew: number = 1
): T[] {
  if (dueReviewCards.length === 0) return [...newCards];
  if (newCards.length === 0) return [...dueReviewCards];

  const mixed: T[] = [];
  const ratio = Math.max(1, reviewsPerNew);
  let rIdx = 0;
  let nIdx = 0;

  while (rIdx < dueReviewCards.length || nIdx < newCards.length) {
    for (let i = 0; i < ratio && rIdx < dueReviewCards.length; i++) {
      mixed.push(dueReviewCards[rIdx++]);
    }
    if (nIdx < newCards.length) {
      mixed.push(newCards[nIdx++]);
    }
  }

  return mixed;
}

/**
 * Filtra las tarjetas elegibles hoy, mantiene prioridad a pasos cortos de aprendizaje/reaprendizaje,
 * evita el monopolio de un mismo grupo de repasos recientes, da variedad a las tarjetas nuevas
 * y construye una cola equilibrada 1:1 (una de repaso por cada nueva).
 */
export function sortStudyQueuePrioritizingReviews<
  T extends FSRSCardInput & { created_at?: string }
>(cards: T[], now: Date = new Date()): T[] {
  if (!cards || cards.length === 0) return [];

  const eligible = cards.filter((c) => isCardDueForStudy(c, now));
  const dueReviewCards: T[] = [];
  const newCards: T[] = [];

  for (const card of eligible) {
    const isNew = (card.state === 0 || card.state === undefined) && (card.reps ?? 0) === 0;
    if (isNew) {
      newCards.push(card);
    } else {
      dueReviewCards.push(card);
    }
  }

  const orderedDueReviews = orderDueReviewCardsBalanced(dueReviewCards, now);
  const variedNewCards = shuffleQueueItems(newCards);
  const reviewsPerNew = getBalancedReviewsPerNew(orderedDueReviews.length);

  return mixReviewsAndNewCards(orderedDueReviews, variedNewCards, reviewsPerNew);
}

/**
 * Normaliza los intervalos de transición en estados de corto plazo (New / Learning / Relearning)
 * para evitar el bucle de 15m en 'Hard' y garantizar que la tarjeta progrese hacia intervalos en días.
 */
function applyShortTermGraduationSafeguards(
  fsrsCard: Card,
  result: RecordLogItem,
  rating: FSRSRating,
  now: Date,
  customParams?: Partial<FSRSParameters>
): void {
  const isNewCard = fsrsCard.state === State.New || fsrsCard.reps === 0;
  const isShortTermState =
    fsrsCard.state === State.Learning || fsrsCard.state === State.Relearning;
  const userMaxInterval =
    customParams?.maximum_interval && customParams.maximum_interval > 0
      ? customParams.maximum_interval
      : 365;

  if (rating === 2) {
    if (isNewCard) {
      // Tarjeta nueva en 'Difícil': primer repaso a las 3 horas
      const due3h = new Date(now.getTime() + 3 * 60 * 60 * 1000);
      result.card.due = due3h;
      result.log.due = due3h;
      return;
    } else if (isShortTermState) {
      // Tarjeta en Learning (1) o Relearning (3) calificada como 'Difícil':
      // graduación segura a 1 día para romper el bucle de 15 minutos de ts-fsrs
      const targetHardDays = Math.min(userMaxInterval, 1);
      const due1d = getScheduledDayAnchor(now, targetHardDays);
      result.card.due = due1d;
      result.card.state = State.Review;
      result.card.scheduled_days = targetHardDays;
      result.card.stability = Math.min(userMaxInterval, Math.max(result.card.stability, 1.0));
      result.log.due = due1d;
      result.log.state = State.Review;
      result.log.scheduled_days = targetHardDays;
      result.log.stability = result.card.stability;
      return;
    }
  } else if (rating === 3) {
    if (isNewCard) {
      // Tarjeta nueva calificada como 'Good (3)': garantizar mínimo 2 días
      const minDays = Math.min(userMaxInterval, 2);
      const minStability = Math.min(userMaxInterval, 2.3);
      if (result.card.stability < minStability) {
        result.card.stability = minStability;
        result.log.stability = minStability;
      }
      const targetNewGoodDays = Math.min(
        userMaxInterval,
        Math.max(result.card.scheduled_days || minDays, minDays)
      );
      const safeDue = getScheduledDayAnchor(now, targetNewGoodDays);
      result.card.due = safeDue;
      result.card.state = State.Review;
      result.card.scheduled_days = targetNewGoodDays;
      result.log.due = safeDue;
      result.log.state = State.Review;
      result.log.scheduled_days = targetNewGoodDays;
      return;
    } else if (isShortTermState) {
      // Salida gradual desde Learning o Relearning con 'Good':
      // - Learning (primera sesión tras fallo): 2 días
      // - Relearning (recuperación tras olvido de tarjeta previa): 1 a 2 días, evitando saltos bruscos
      const isRelearning = fsrsCard.state === State.Relearning;
      const minGoodStability = Math.min(userMaxInterval, isRelearning ? 1.5 : 2.0);
      if (result.card.stability < minGoodStability) {
        result.card.stability = minGoodStability;
        result.log.stability = minGoodStability;
      }
      const rawDays = Math.round(result.card.scheduled_days || (isRelearning ? 1 : 2));
      const targetGoodDays = Math.min(
        userMaxInterval,
        isRelearning ? Math.max(1, Math.min(2, rawDays)) : Math.max(2, rawDays)
      );
      const safeDue = getScheduledDayAnchor(now, targetGoodDays);
      result.card.due = safeDue;
      result.card.state = State.Review;
      result.card.scheduled_days = targetGoodDays;
      result.card.stability = Math.min(userMaxInterval, Math.max(result.card.stability, targetGoodDays));
      result.log.due = safeDue;
      result.log.state = State.Review;
      result.log.scheduled_days = targetGoodDays;
      result.log.stability = result.card.stability;
      return;
    }
  } else if (rating === 4 && (isNewCard || isShortTermState)) {
    // Tarjeta nueva o en aprendizaje calificada como 'Easy (4)':
    // en Relearning limita la salida inicial a 3-4 días para mantener una recuperación gradual
    const isRelearning = fsrsCard.state === State.Relearning;
    const minEasyDays = Math.min(userMaxInterval, isRelearning ? 3 : 4);
    const minEasyStability = Math.min(userMaxInterval, isRelearning ? 3.0 : 4.5);
    if (result.card.stability < minEasyStability) {
      result.card.stability = minEasyStability;
      result.log.stability = minEasyStability;
    }
    const rawDays = Math.round(result.card.scheduled_days || minEasyDays);
    const targetEasyDays = Math.min(
      userMaxInterval,
      isRelearning ? Math.max(3, Math.min(4, rawDays)) : Math.max(4, rawDays)
    );
    const safeDue = getScheduledDayAnchor(now, targetEasyDays);
    result.card.due = safeDue;
    result.card.state = State.Review;
    result.card.scheduled_days = targetEasyDays;
    result.card.stability = Math.min(userMaxInterval, Math.max(result.card.stability, targetEasyDays));
    result.log.due = safeDue;
    result.log.state = State.Review;
    result.log.scheduled_days = targetEasyDays;
    result.log.stability = result.card.stability;
    return;
  }

  // Progresión monotónica saludable para State.Review (rating 2, 3 o 4):
  // - Impide que 'Difícil (2)' reduzca la estabilidad/intervalo por debajo de lo que la tarjeta ya había consolidado.
  // - Limita el escalado cuando la estabilidad actual es baja (tras un lapso o intervalo corto manual).
  // - Respeta el 'maximum_interval' configurado por el usuario en /settings (por defecto 365 días).
  if (result.card.state === State.Review && rating >= 2) {
    const nextReps = Math.max(1, result.card.reps || 1);
    const prevStability = fsrsCard.state === State.Review ? Math.max(0, Math.round(fsrsCard.stability || 0)) : 0;
    const stabilityBasedTier =
      prevStability <= 2
        ? 2
        : prevStability <= 5
        ? 3
        : prevStability < 10
        ? 4
        : 5;
    const effectiveTier =
      prevStability > 0 ? Math.min(nextReps, stabilityBasedTier) : nextReps;

    let minAllowedDays = 1;
    let maxAllowedDays = userMaxInterval;

    if (effectiveTier <= 1) {
      // 1.ª vez graduada: Hard = 1d, Good = 2d, Easy = 4d
      if (rating === 2) {
        minAllowedDays = 1;
        maxAllowedDays = 1;
      } else if (rating === 3) {
        minAllowedDays = 2;
        maxAllowedDays = 2;
      } else if (rating === 4) {
        minAllowedDays = 4;
        maxAllowedDays = 4;
      }
    } else if (effectiveTier === 2) {
      if (rating === 2) {
        minAllowedDays = 2;
        maxAllowedDays = Math.max(3, prevStability + 1);
      } else if (rating === 3) {
        minAllowedDays = 3;
        maxAllowedDays = Math.max(5, prevStability + 3);
      } else if (rating === 4) {
        minAllowedDays = 5;
        maxAllowedDays = Math.max(8, prevStability + 5);
      }
    } else if (effectiveTier === 3) {
      if (rating === 2) {
        minAllowedDays = 3;
        maxAllowedDays = Math.max(6, Math.round(prevStability * 1.3));
      } else if (rating === 3) {
        minAllowedDays = 6;
        maxAllowedDays = Math.max(12, Math.round(prevStability * 2.2));
      } else if (rating === 4) {
        minAllowedDays = 9;
        maxAllowedDays = Math.max(18, Math.round(prevStability * 3.0));
      }
    } else if (effectiveTier === 4) {
      if (rating === 2) {
        minAllowedDays = 5;
        maxAllowedDays = Math.max(10, Math.round(prevStability * 1.35));
      } else if (rating === 3) {
        minAllowedDays = 10;
        maxAllowedDays = Math.max(22, Math.round(prevStability * 2.3));
      } else if (rating === 4) {
        minAllowedDays = 15;
        maxAllowedDays = Math.max(35, Math.round(prevStability * 3.2));
      }
    } else {
      // 5.ª vez o más (nextReps >= 5): progresa libremente según FSRS hasta el maximum_interval del usuario
      if (rating === 2) {
        minAllowedDays = Math.max(5, prevStability + 1);
      } else if (rating === 3) {
        minAllowedDays = Math.max(12, prevStability + 2);
      } else {
        minAllowedDays = Math.max(16, prevStability + 4);
      }
      maxAllowedDays = userMaxInterval;
    }

    // Garantía de no-regresión: si la tarjeta ya estaba en Review con estabilidad previa,
    // acertarla (rating 2, 3 o 4) nunca debe reducir sus días por debajo de prevStability + incremento mínimo
    if (prevStability > 0) {
      const minNonRegressive =
        rating === 2
          ? Math.max(prevStability, Math.round(prevStability * 1.15))
          : rating === 3
          ? Math.max(prevStability + 1, Math.round(prevStability * 1.6))
          : Math.max(prevStability + 3, Math.round(prevStability * 2.2));
      minAllowedDays = Math.max(minAllowedDays, minNonRegressive);
      maxAllowedDays = Math.max(maxAllowedDays, minAllowedDays);
    }

    // Aplicar tope absoluto configurado por el usuario en /settings
    maxAllowedDays = Math.min(maxAllowedDays, userMaxInterval);
    minAllowedDays = Math.min(minAllowedDays, maxAllowedDays);

    const MS_PER_DAY = 24 * 60 * 60 * 1000;
    const rawDiffDays = Math.round((result.card.due.getTime() - now.getTime()) / MS_PER_DAY);
    const currentDays = Math.max(result.card.scheduled_days || 0, rawDiffDays);
    const targetDays = Math.min(maxAllowedDays, Math.max(minAllowedDays, currentDays));

    const adjustedDue = getScheduledDayAnchor(now, targetDays);
    const clampedStability = Math.min(
      maxAllowedDays,
      Math.max(minAllowedDays, result.card.stability || targetDays)
    );

    result.card.scheduled_days = targetDays;
    result.card.stability = clampedStability;
    result.card.due = adjustedDue;
    result.log.scheduled_days = targetDays;
    result.log.stability = clampedStability;
    result.log.due = adjustedDue;
  }
}

/**
 * Convierte los campos de Supabase o entrada genérica a la estructura Card de ts-fsrs.
 */
export function toFSRSCard(input?: FSRSCardInput, referenceNow: Date = new Date()): Card {
  if (!input) {
    return createEmptyCard(referenceNow);
  }

  const now = referenceNow;
  const due = input.due ? (input.due instanceof Date ? input.due : new Date(input.due)) : now;
  const last_review = input.last_review
    ? input.last_review instanceof Date
      ? input.last_review
      : new Date(input.last_review)
    : undefined;

  const rawState = typeof input.state === 'number' ? input.state : State.New;
  const rawStability = Number(input.stability) || 0;
  const rawDifficulty = Number(input.difficulty) || 0;
  const stability = rawState === State.New ? 0 : rawStability > 0 ? rawStability : 0;
  const difficulty = stability > 0 ? rawDifficulty : 0;
  const state = stability === 0 && rawState !== State.New ? State.New : rawState;

  let elapsed_days = 0;
  if (last_review && stability > 0) {
    const diffMs = Math.max(0, now.getTime() - last_review.getTime());
    const rawElapsed = Math.floor(diffMs / (1000 * 60 * 60 * 24));
    // Limitar el elapsed_days efectivo para evitar que el overdue bonus exponencial de ts-fsrs
    // dispare la estabilidad cuando una tarjeta lleva semanas acumulada sin repasarse
    const maxEffectiveElapsed = Math.max(2, Math.ceil(stability * 2));
    elapsed_days = Math.min(rawElapsed, maxEffectiveElapsed);
  }

  return {
    due,
    stability,
    difficulty,
    elapsed_days,
    scheduled_days: Math.max(0, Math.round(stability)),
    reps: Number(input.reps) || 0,
    lapses: Number(input.lapses) || 0,
    state,
    last_review,
    learning_steps: 0,
  };
}

/**
 * Función principal del algoritmo FSRS:
 * Recibe los datos actuales de una tarjeta y una calificación del 1 al 4 (1=Again, 2=Hard, 3=Good, 4=Easy).
 * Calcula y devuelve el nuevo 'state', 'stability', 'difficulty', 'reps', 'lapses' y 'due',
 * soportando tarjetas nuevas (New), en aprendizaje (Learning), en repaso (Review) y en reaprendizaje (Relearning).
 *
 * @param card Datos actuales de la tarjeta en Supabase
 * @param rating Calificación del 1 al 4 (1=Again, 2=Hard, 3=Good, 4=Easy)
 * @param reviewDate Fecha opcional del repaso (por defecto ahora)
 * @param customParams Parámetros FSRS personalizados opcionales
 * @returns Objeto limpio y tipado para guardar directamente en Supabase
 */
export function scheduleReview(
  card: FSRSCardInput,
  rating: FSRSRating,
  reviewDate: Date | string = new Date(),
  customParams?: Partial<FSRSParameters>
): FSRSUpdatedCard {
  if (rating < 1 || rating > 4) {
    throw new Error(
      `Calificación inválida (${rating}). Debe ser un número del 1 al 4 (1=Again, 2=Hard, 3=Good, 4=Easy).`
    );
  }

  const engine = getFSRSInstance(customParams);
  const now = reviewDate instanceof Date ? reviewDate : new Date(reviewDate);
  const fsrsCard = toFSRSCard(card, now);

  const result = engine.next(fsrsCard, now, rating as Grade);

  applyShortTermGraduationSafeguards(fsrsCard, result, rating, now, customParams);

  return {
    due: result.card.due.toISOString(),
    stability: Number(result.card.stability.toFixed(4)),
    difficulty: Number(result.card.difficulty.toFixed(4)),
    state: result.card.state,
    reps: result.card.reps,
    lapses: result.card.lapses,
    last_review: now.toISOString(),
  };
}

/**
 * Ejecuta el cálculo FSRS y devuelve tanto la tarjeta actualizada como el log para la tabla 'reviews'.
 */
export function scheduleReviewWithLog(
  card: FSRSCardInput,
  rating: FSRSRating,
  reviewDate: Date | string = new Date(),
  customParams?: Partial<FSRSParameters>
): { card: FSRSUpdatedCard; review: FSRSReviewLog } {
  if (rating < 1 || rating > 4) {
    throw new Error(
      `Calificación inválida (${rating}). Debe ser un número del 1 al 4 (1=Again, 2=Hard, 3=Good, 4=Easy).`
    );
  }

  const engine = getFSRSInstance(customParams);
  const now = reviewDate instanceof Date ? reviewDate : new Date(reviewDate);
  const fsrsCard = toFSRSCard(card, now);

  const result = engine.next(fsrsCard, now, rating as Grade);

  applyShortTermGraduationSafeguards(fsrsCard, result, rating, now, customParams);

  const updatedCard: FSRSUpdatedCard = {
    due: result.card.due.toISOString(),
    stability: Number(result.card.stability.toFixed(4)),
    difficulty: Number(result.card.difficulty.toFixed(4)),
    state: result.card.state,
    reps: result.card.reps,
    lapses: result.card.lapses,
    last_review: now.toISOString(),
  };

  const reviewLog: FSRSReviewLog = {
    rating,
    state: result.log.state,
    stability: Number(result.log.stability.toFixed(4)),
    difficulty: Number(result.log.difficulty.toFixed(4)),
    due: result.log.due.toISOString(),
    reviewed_at: now.toISOString(),
  };

  return { card: updatedCard, review: reviewLog };
}

/**
 * Programa manualmente una tarjeta para que vuelva a aparecer exactamente en `customDays` días (1 a 36500).
 * Actualiza de forma coherente `due`, `stability` (= customDays), `state` (State.Review) y `reps` (+1),
 * devolviendo tanto el objeto para actualizar `cards` como el registro para `reviews`.
 */
export function scheduleCustomDaysReviewWithLog(
  card: FSRSCardInput,
  customDays: number,
  reviewDate: Date | string = new Date()
): { card: FSRSUpdatedCard; review: FSRSReviewLog; days: number } {
  const now = reviewDate instanceof Date ? reviewDate : new Date(reviewDate);
  const safeDays = Math.max(1, Math.min(36500, Math.round(customDays || 1)));
  const fsrsCard = toFSRSCard(card, now);

  const nextDue = getScheduledDayAnchor(now, safeDays);
  const nextStability = Number(safeDays.toFixed(4));
  const nextDifficulty = Number(
    (fsrsCard.difficulty > 0 ? fsrsCard.difficulty : 5.0).toFixed(4)
  );
  const nextReps = (Number(card.reps) || 0) + 1;
  const nextLapses = Number(card.lapses) || 0;
  const syntheticRating: FSRSRating = safeDays <= 1 ? 2 : safeDays >= 7 ? 4 : 3;

  const updatedCard: FSRSUpdatedCard = {
    due: nextDue.toISOString(),
    stability: nextStability,
    difficulty: nextDifficulty,
    state: State.Review,
    reps: nextReps,
    lapses: nextLapses,
    last_review: now.toISOString(),
  };

  const reviewLog: FSRSReviewLog = {
    rating: syntheticRating,
    state: State.Review,
    stability: nextStability,
    difficulty: nextDifficulty,
    due: nextDue.toISOString(),
    reviewed_at: now.toISOString(),
  };

  return { card: updatedCard, review: reviewLog, days: safeDays };
}

/**
 * Previsualiza las 4 calificaciones posibles para una tarjeta (Again, Hard, Good, Easy).
 * Ideal para renderizar el intervalo o fecha próxima en los botones de repaso de la interfaz.
 */
export function previewNextIntervals(
  card: FSRSCardInput,
  reviewDate: Date | string = new Date(),
  customParams?: Partial<FSRSParameters>
): Record<FSRSRating, FSRSUpdatedCard> {
  return {
    1: scheduleReview(card, 1, reviewDate, customParams),
    2: scheduleReview(card, 2, reviewDate, customParams),
    3: scheduleReview(card, 3, reviewDate, customParams),
    4: scheduleReview(card, 4, reviewDate, customParams),
  };
}

/**
 * Devuelve los valores FSRS iniciales para insertar una tarjeta nueva en Supabase.
 */
export function createInitialCardValues(now: Date = new Date()): FSRSUpdatedCard {
  return {
    due: now.toISOString(),
    stability: 0,
    difficulty: 0,
    state: State.New,
    reps: 0,
    lapses: 0,
    last_review: now.toISOString(),
  };
}

// Re-exportar tipos y utilidades clave de ts-fsrs
export { Rating, State, createEmptyCard };
export type { Card, Grade, RecordLogItem };
