/**
 * Helper puro para barajar de forma determinista y segura las opciones de preguntas
 * tipo test (multiple_choice / x4) únicamente en la capa de presentación.
 *
 * Garantías:
 * - Nunca modifica los textos guardados en Supabase ni las hojas de impresión/compartido.
 * - Usa una semilla estable (sesión + tarjeta + turno/examen) para que el orden no salte
 *   al re-renderizar ni al girar la tarjeta, pero sí cambie en nuevas sesiones o reintentos.
 * - Conserva el mapeo displayKey <-> originalKey para evaluar siempre contra la opción original.
 * - Omite el barajado si detecta referencias posicionales ("todas las anteriores", "a y b", etc.).
 */

export interface MultipleChoiceOptionInput {
  key: string;
  text: string;
}

export interface DisplayMultipleChoiceOption {
  displayKey: string;
  originalKey: string;
  text: string;
}

export interface MultipleChoiceDisplayView {
  question: string;
  displayOptions: DisplayMultipleChoiceOption[];
  correctOriginalKey: string | null;
  correctDisplayKey: string | null;
  displayBack: string;
  formattedFront: string;
  wasShuffled: boolean;
}

const DISPLAY_KEYS = ['a', 'b', 'c', 'd'] as const;

function normalizeForMatch(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Detecta si alguna opción contiene referencias posicionales o cruzadas a letras
 * que perderían sentido si se cambia el orden visual de las alternativas.
 */
export function hasPositionalOptionReference(options: MultipleChoiceOptionInput[]): boolean {
  const positionalPatterns = [
    /\btodas?\s+(?:las\s+)?anteriores\b/,
    /\bninguna\s+(?:de\s+las\s+)?anteriores\b/,
    /\blas\s+(?:dos|tres)\s+anteriores\b/,
    /\bambas\s+(?:son\s+)?correctas?\b/,
    /\bambas\s+opciones\b/,
    /\btodas\s+son\s+correctas\b/,
    /\bninguna\s+es\s+correcta\b/,
    /\ball\s+of\s+the\s+above\b/,
    /\bnone\s+of\s+the\s+above\b/,
    /\bboth\s+(?:of\s+the\s+above|are\s+correct)\b/,
    /\b(?:opciones?\s+|respuestas?\s+|options?\s+)?[a-d]\s*(?:y|e|and|&|,)\s*[a-d]\b/,
  ];

  return options.some((opt) => {
    const normalized = normalizeForMatch(opt.text || '');
    if (!normalized) return false;
    return positionalPatterns.some((pattern) => pattern.test(normalized));
  });
}

function hashSeedFNV1a(seed: string): number {
  let hash = 2166136261;
  for (let i = 0; i < seed.length; i++) {
    hash ^= seed.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function createMulberry32(seedInt: number): () => number {
  let a = seedInt >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function deterministicShuffle<T>(items: T[], seed: string): T[] {
  const result = [...items];
  const rand = createMulberry32(hashSeedFNV1a(seed));
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}

function extractOriginalCorrectKey(
  back: string,
  options: MultipleChoiceOptionInput[]
): string | null {
  const safeBack = (back || '').trim();
  if (!safeBack) return null;

  const letterMatch = safeBack.match(/^\s*\(?([a-dA-D])\s*[.)\]\-:]/);
  if (letterMatch) {
    return letterMatch[1].toLowerCase();
  }

  // Fallback por texto exacto al inicio del back si no llevaba letra prefijada
  const normalizedBack = normalizeForMatch(safeBack);
  for (const opt of options) {
    const normOpt = normalizeForMatch(opt.text);
    if (normOpt.length >= 3 && normalizedBack.startsWith(normOpt)) {
      return opt.key.toLowerCase();
    }
  }

  return null;
}

function remapBackLeadingLetter(
  back: string,
  originalKey: string | null,
  displayKey: string | null
): string {
  if (!back || !originalKey || !displayKey || originalKey === displayKey) {
    return back;
  }

  return back.replace(
    /^(\s*\(?)([a-dA-D])(\s*[.)\]\-:])/,
    (full, prefix: string, foundLetter: string, suffix: string) => {
      if (foundLetter.toLowerCase() !== originalKey.toLowerCase()) {
        return full;
      }
      const isUpper = foundLetter === foundLetter.toUpperCase() && foundLetter !== foundLetter.toLowerCase();
      const replacementLetter = isUpper ? displayKey.toUpperCase() : displayKey.toLowerCase();
      return `${prefix}${replacementLetter}${suffix}`;
    }
  );
}

/**
 * Construye la vista de presentación para una pregunta de opción múltiple (x4).
 * Si `shuffleSeed` está vacío o la pregunta contiene referencias posicionales,
 * mantiene intacto el orden original.
 */
export function buildMultipleChoiceDisplay(
  question: string,
  options: MultipleChoiceOptionInput[],
  back: string,
  shuffleSeed?: string | number | null
): MultipleChoiceDisplayView {
  const normalizedOptions = (options || []).map((opt) => ({
    key: (opt.key || '').toLowerCase(),
    text: opt.text || '',
  }));

  const correctOriginalKey = extractOriginalCorrectKey(back, normalizedOptions);

  const seedStr =
    shuffleSeed !== undefined && shuffleSeed !== null ? String(shuffleSeed).trim() : '';

  const canShuffle =
    seedStr.length > 0 &&
    normalizedOptions.length >= 2 &&
    normalizedOptions.length <= 4 &&
    !hasPositionalOptionReference(normalizedOptions);

  const orderedSource = canShuffle
    ? deterministicShuffle(normalizedOptions, seedStr)
    : normalizedOptions;

  const displayOptions: DisplayMultipleChoiceOption[] = orderedSource.map((opt, idx) => ({
    displayKey: canShuffle ? DISPLAY_KEYS[idx] || opt.key : opt.key,
    originalKey: opt.key,
    text: opt.text,
  }));

  const correctOption = correctOriginalKey
    ? displayOptions.find((o) => o.originalKey === correctOriginalKey)
    : undefined;
  const correctDisplayKey = correctOption ? correctOption.displayKey : correctOriginalKey;

  const displayBack = canShuffle
    ? remapBackLeadingLetter(back, correctOriginalKey, correctDisplayKey)
    : back;

  const formattedOptionsBlock = displayOptions
    .map((o) => `${o.displayKey}) ${o.text}`)
    .join('\n');
  const formattedFront = formattedOptionsBlock
    ? `${question}\n${formattedOptionsBlock}`
    : question;

  return {
    question,
    displayOptions,
    correctOriginalKey,
    correctDisplayKey,
    displayBack,
    formattedFront,
    wasShuffled: canShuffle,
  };
}
