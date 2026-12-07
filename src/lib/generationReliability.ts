/**
 * Utilidades de fiabilidad para la generación de tarjetas con Gemini.
 *
 * - Reloj de generación: evita que Vercel corte la función (error 504) entregando
 *   lo que ya se tiene con el marcapáginas en la página siguiente sin procesar.
 * - Tiempo máximo por llamada: una llamada colgada no bloquea toda la generación.
 * - Reintento acotado: como máximo 1 reintento por llamada y solo ante fallos
 *   transitorios (saturación, red, respuesta cortada o JSON roto).
 *
 * No contiene datos personales ni toca cuotas ni base de datos.
 */

/** A partir de aquí no se empieza una página/bloque nuevo si ya hay tarjetas para entregar. */
export const SOFT_TIME_BUDGET_MS = 150_000;
/** A partir de aquí no se empieza ninguna llamada nueva a la IA (deja margen hasta los 300 s de Vercel). */
export const HARD_TIME_BUDGET_MS = 225_000;
/**
 * Ninguna llamada a la IA puede seguir viva pasado este momento: deja ~35 s para
 * filtrar duplicados, registrar el uso y responder antes de los 300 s de Vercel.
 */
export const ABSOLUTE_CALL_DEADLINE_MS = 265_000;
/** Por debajo de esta ventana no merece la pena lanzar una llamada. */
export const MIN_CALL_WINDOW_MS = 15_000;

/** Tiempo máximo de una llamada de una sola página (PDF o página virtual de Word). */
export const PAGE_CALL_TIMEOUT_MS = 70_000;
/** Tiempo máximo de una llamada con varias páginas (bloques del Modo Docente). */
export const MULTI_PAGE_CALL_TIMEOUT_MS = 90_000;
/** Tiempo máximo de una llamada sin documento (tema o texto). */
export const TEXT_CALL_TIMEOUT_MS = 60_000;

/** Límite de longitud de respuesta del primer intento (el de siempre). */
export const DEFAULT_MAX_OUTPUT_TOKENS = 8192;
/** Límite del reintento cuando la respuesta llegó cortada por longitud. */
export const EXTENDED_MAX_OUTPUT_TOKENS = 16384;

export interface GenerationClock {
  startedAt: number;
  elapsedMs(): number;
  /** true si aún no se ha superado el presupuesto blando (150 s). */
  withinSoftBudget(): boolean;
  /** Milisegundos que quedan hasta el presupuesto duro. */
  remainingHardMs(): number;
  /** Milisegundos que puede durar como máximo una llamada que empiece ahora. */
  remainingCallWindowMs(): number;
}

export function createGenerationClock(now: () => number = Date.now): GenerationClock {
  const startedAt = now();
  return {
    startedAt,
    elapsedMs: () => now() - startedAt,
    withinSoftBudget: () => now() - startedAt < SOFT_TIME_BUDGET_MS,
    remainingHardMs: () => HARD_TIME_BUDGET_MS - (now() - startedAt),
    remainingCallWindowMs: () => ABSOLUTE_CALL_DEADLINE_MS - (now() - startedAt),
  };
}

/** Métricas por generación para los registros de Vercel (sin datos personales). */
export interface GenerationMetrics {
  calls: number;
  retries: number;
  timeouts: number;
  truncations: number;
  failedCalls: number;
  blocked: number;
  /** Tokens que cobra la IA (entrada y salida), sumando todas las llamadas de la generación */
  inputTokens: number;
  outputTokens: number;
}

export function createGenerationMetrics(): GenerationMetrics {
  return { calls: 0, retries: 0, timeouts: 0, truncations: 0, failedCalls: 0, blocked: 0, inputTokens: 0, outputTokens: 0 };
}

export type GeminiFailureKind = 'timeout' | 'transient' | 'truncated' | 'bad_json' | 'fatal';

export class GeminiCallError extends Error {
  kind: GeminiFailureKind;
  constructor(kind: GeminiFailureKind, message: string) {
    super(message);
    this.kind = kind;
    this.name = 'GeminiCallError';
  }
}

/**
 * Clasifica un error de la llamada a Gemini.
 * 'fatal' = no merece la pena reintentar (clave inválida, petición mal formada, contenido bloqueado).
 */
export function classifyGeminiError(err: unknown): GeminiFailureKind {
  if (err instanceof GeminiCallError) return err.kind;
  const e = err as { name?: string; status?: number; code?: number; message?: string } | undefined;
  const name = e?.name || '';
  const message = String(e?.message || err || '').toLowerCase();
  const status = typeof e?.status === 'number' ? e.status : typeof e?.code === 'number' ? e.code : undefined;

  if (name === 'AbortError' || name === 'TimeoutError' || message.includes('aborted') || message.includes('timed out') || message.includes('timeout')) {
    return 'timeout';
  }
  if (status !== undefined) {
    if (status === 429 || status === 408 || status >= 500) return 'transient';
    if (status >= 400) return 'fatal';
  }
  if (
    /\b(429|500|502|503|504)\b/.test(message) ||
    message.includes('overloaded') ||
    message.includes('unavailable') ||
    message.includes('resource_exhausted') ||
    message.includes('rate limit') ||
    message.includes('fetch failed') ||
    message.includes('econnreset') ||
    message.includes('socket') ||
    message.includes('network')
  ) {
    return 'transient';
  }
  if (err instanceof SyntaxError) return 'bad_json';
  return 'fatal';
}

export function isRetryableFailure(kind: GeminiFailureKind): boolean {
  return kind !== 'fatal';
}

/** Pausa antes del reintento: más larga si la IA está saturada. */
export function retryDelayMs(kind: GeminiFailureKind, random: () => number = Math.random): number {
  const base = kind === 'transient' ? 3000 : 1000;
  return base + Math.floor(random() * 1000);
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Ejecuta una promesa con tiempo máximo. Si vence, aborta la señal y rechaza con GeminiCallError('timeout').
 */
export async function runWithTimeout<T>(
  task: (signal: AbortSignal) => Promise<T>,
  timeoutMs: number
): Promise<T> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new GeminiCallError('timeout', `La IA no respondió en ${Math.round(timeoutMs / 1000)} s`));
    }, timeoutMs);
  });
  try {
    return await Promise.race([task(controller.signal), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
