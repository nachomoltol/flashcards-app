'use client';

import React from 'react';
import { parseMultipleChoice, parseBackContent } from '@/components/cards/FormattedCardView';
import { stripOptionPrefix, sanitizeCardFrontText } from '@/lib/cardUtils';
import { useLanguageStore } from '@/stores';
import type { CardFormat } from '@/types/database';
import { parseDocenteTag } from '@/lib/docenteTag';

export interface PrintCardItem {
  id?: string;
  front: string;
  back: string;
  cardFormat?: CardFormat | string;
  card_format?: CardFormat | string;
  card_type?: string;
  notes?: string | null;
  note_image_url?: string | null;
}

export interface PrintExamSheetProps {
  deckTitle?: string;
  deckDescription?: string | null;
  cards: PrintCardItem[];
  pedagogicalMode?: 'academic' | 'didactic' | string;
  isDocenteMode?: boolean;
  forceVisible?: boolean;
}

/**
 * Sanitiza textos de solución eliminando secuencias corruptas de asteriscos y comillas.
 */
function sanitizeSolutionText(text: string): string {
  if (!text) return '';
  return text
    .replace(/\*{1,3}/g, '')
    .replace(/^"+|"+$/g, '')
    .trim();
}

/**
 * Limpia el texto de justificación eliminando prefijos redundantes ("Explicación:", "Justificación:")
 * y frases mecánicas de inicio para un diseño fluido y profesional.
 */
function sanitizeExplanationText(raw: string): string {
  if (!raw) return '';
  let text = raw
    .replace(/VEREDICTO_EXACTO\s*[:=]\s*[^\r\n]+/gi, '')
    .replace(/^\s*(?:explicaci[oó]n|justificaci[oó]n|fundamento|raz[oó]n)\s*:\s*/i, '')
    .replace(/^\s*(?:seg[uú]n\s+(?:el\s+cuadro|la\s+tabla|el\s+gr[aá]fico|la\s+figura)\s+[^,.:]+[,.:]\s*)/i, '')
    .replace(/^\s*(?:el\s+texto\s+establece\s+expl[ií]citamente\s+que\s+)/i, '')
    .replace(/^\s*la\s+pregunta\s+de\s+repaso(?:\s+n[uú]mero)?\s+\d+\s+(?:identifica|vincula|senala|indica|establece|describe|explica)\s+(?:que\s+)?/i, '')
    .replace(/\*{3,}/g, '')
    .trim();

  // Asegura que comience siempre en mayúscula
  text = text.replace(/^([a-záéíóúñ])/i, (m) => m.toUpperCase());
  return text;
}

/**
 * Expresión regular ampliada de casillas Unicode (☐, ☑, ☒, □, ◻, ◼, ▢, ⬜, ▫, ▯)
 */
const UNICODE_CHECKBOX_CHARS_REGEX = /[\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF]+/g;
const UNICODE_CHECKBOX_GAP_REGEX =
  /_*[\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF]+_*|\[\s*[\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF]+\s*\]/g;
const CLOZE_FORMAT_TAG_REGEX =
  /^\[\s*(?:cloze|huecos?|true[_\s/-]?false|verdadero\s*(?:o|\/)\s*falso|v\/f|multiple[_\s/-]?choice|test|basic|desarrollo)\s*\]$/i;

/**
 * Reemplaza los marcadores cloze {{c1::palabra}}, [...] y huecos vacíos por un elemento HTML indivisible
 * que jamás se parte al final de línea ni cuela caracteres residuales.
 */
function renderClozeStudentContent(text: string): React.ReactNode {
  if (!text) return '';
  // Limpiar numeración de lista inicial que duplique el índice de la pregunta (ej. "1. ")
  let cleanText = text.replace(/^\s*\d+[\.\)\-]\s+/, '').trim();

  // Pre-normalización universal de huecos defectuosos a marcador canónico [...]
  // 1. Corchetes abiertos con guiones bajos sin cerrar ([______ seguidos de espacio, signo de puntuación o fin de línea)
  cleanText = cleanText.replace(/\[\s*_{2,}(?!\s*\])/g, '[...]');
  // 2. Guiones bajos sueltos de cierre (_{2,}\s*\d*\s*\])
  cleanText = cleanText.replace(/(?<!\[)\s*_{2,}\s*\d*\s*\]/g, '[...]');
  // 3. Secuencias de corchetes con guiones/puntos/casillas o 3 o más guiones bajos sueltos (____)
  cleanText = cleanText.replace(
    /\[\s*[_.\-\u2026\s\d\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF]*\]|_{3,}/g,
    '[...]'
  );
  // 4. Si ya existe un hueco [...] o {{c1::...}}, eliminar casillas Unicode adyacentes o sueltas;
  //    si la casilla Unicode era el único marcador de hueco en la frase, convertirla a [...]
  if (/(\{\{c\d+::.*?\}\}|\[\.\.\.\])/.test(cleanText)) {
    cleanText = cleanText
      .replace(/_*[\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF]+_*/g, '')
      .replace(UNICODE_CHECKBOX_CHARS_REGEX, '');
  } else {
    cleanText = cleanText
      .replace(UNICODE_CHECKBOX_GAP_REGEX, '[...]')
      .replace(UNICODE_CHECKBOX_CHARS_REGEX, '');
  }
  // 5. Fallback para tarjetas Cloze donde la IA escribió [término oculto] en vez de [...]:
  //    si tras normalizar no hay [...] ni {{c1::...}}, tratar [palabra o frase] como hueco
  if (!/(\{\{c\d+::.*?\}\}|\[\.\.\.\])/.test(cleanText)) {
    cleanText = cleanText.replace(/\[[^\]\r\n]{1,80}\]/g, (match) => {
      if (CLOZE_FORMAT_TAG_REGEX.test(match.trim())) {
        return '';
      }
      return '[...]';
    });
  }
  // 6. Limpiar huecos o corchetes huérfanos duplicados adyacentes como [...]\s*\[\s*\] o [...]\s*[...]
  cleanText = cleanText
    .replace(/\[\.\.\.\]\s*\[\s*\]/g, '[...]')
    .replace(/\[\.\.\.\](?:\s*\[\.\.\.\])+/g, '[...]')
    .replace(/\s{2,}/g, ' ')
    .trim();

  // Tamaño adaptable del hueco: compacto (10 guiones) si hay 2 o más huecos; estándar (16 guiones) si es 1
  const gapMatches = cleanText.match(/(\{\{c\d+::.*?\}\}|\[\.\.\.\])/g);
  const gapCount = gapMatches ? gapMatches.length : 0;
  const gapText = gapCount >= 2 ? '[__________]' : '[________________]';

  const splitRegex = /(\{\{c\d+::.*?\}\}|\[\.\.\.\])/g;
  const matchRegex = /^(\{\{c\d+::.*?\}\}|\[\.\.\.\])$/;
  const parts = cleanText.split(splitRegex);

  return parts.map((part, i) => {
    if (matchRegex.test(part)) {
      return (
        <span
          key={`cloze-gap-${i}`}
          className="inline-block whitespace-nowrap font-mono font-bold text-neutral-800 px-1 mx-1"
          style={{ whiteSpace: 'nowrap', display: 'inline-block' }}
        >
          {gapText}
        </span>
      );
    }
    return part;
  });
}

/**
 * Extrae las palabras ocultas y reconstruye el texto resaltando la solución para el docente.
 */
/**
 * Cuando la IA escribe en el reverso la frase completa ("... hidrógeno y oxígeno. Explicación"),
 * saca solo la palabra del hueco comparando con el anverso, y deja aparte la explicación extra.
 * Así el solucionario no repite la frase dos veces.
 */
function extractClozeAnswerFromBack(
  frontWithGap: string,
  back: string
): { answer: string; extra: string } | null {
  if (!frontWithGap || !back) return null;
  const gapIndex = frontWithGap.indexOf('[...]');
  if (gapIndex < 0 || frontWithGap.indexOf('[...]', gapIndex + 5) >= 0) return null;
  const norm = (x: string) => x.replace(/\s+/g, ' ').trim();
  const pre = norm(frontWithGap.slice(0, gapIndex));
  const post = norm(frontWithGap.slice(gapIndex + 5)).replace(/^[.,;:]+/, '').replace(/[.,;:]+$/, '').trim();
  const b = norm(back);
  if (!b.toLowerCase().startsWith(pre.toLowerCase())) return null;
  const rest = b.slice(pre.length).trim();
  let answer = '';
  let after = '';
  if (post) {
    const idx = rest.toLowerCase().indexOf(post.toLowerCase());
    if (idx <= 0) return null;
    answer = rest.slice(0, idx).trim();
    after = rest.slice(idx + post.length);
  } else {
    const m = rest.match(/^(.+?)[.!?](\s|$)/);
    answer = (m ? m[1] : rest).trim();
    after = m ? rest.slice(m[0].length) : '';
  }
  answer = answer.replace(/[.,;:]+$/, '').trim();
  if (!answer || answer.split(' ').length > 8) return null;
  const extra = after.replace(/^[\s.,;:]+/, '').trim();
  return { answer, extra };
}

function formatClozeForTeacher(text: string): { highlighted: string; hiddenWords: string[] } {
  if (!text) return { highlighted: '', hiddenWords: [] };
  const hiddenWords: string[] = [];
  let highlighted = text.replace(/\{\{c\d+::(.*?)\}\}/g, (_, word) => {
    hiddenWords.push(word);
    return `[${word}]`;
  });
  highlighted = highlighted
    .replace(/\[\s*_{2,}(?!\s*\])/g, '[...]')
    .replace(/(?<!\[)\s*_{2,}\s*\d*\s*\]/g, '[...]')
    .replace(/\[\s*[_.\-\u2026\s\d\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF]*\]|_{3,}/g, '[...]');

  if (/(\{\{c\d+::.*?\}\}|\[\.\.\.\])/.test(highlighted)) {
    highlighted = highlighted
      .replace(/_*[\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF]+_*/g, '')
      .replace(UNICODE_CHECKBOX_CHARS_REGEX, '');
  } else {
    highlighted = highlighted
      .replace(UNICODE_CHECKBOX_GAP_REGEX, '[...]')
      .replace(UNICODE_CHECKBOX_CHARS_REGEX, '');
  }

  // Si no había {{c1::...}} ni [...], extraer posibles términos entre corchetes [palabra]
  if (hiddenWords.length === 0 && !/\[\.\.\.\]/.test(highlighted)) {
    const bracketMatches = highlighted.match(/\[([^\]\r\n]{1,80})\]/g);
    if (bracketMatches) {
      for (const m of bracketMatches) {
        if (!CLOZE_FORMAT_TAG_REGEX.test(m.trim())) {
          const inner = m.slice(1, -1).trim();
          if (inner) hiddenWords.push(inner);
        }
      }
    }
  }

  highlighted = highlighted
    .replace(/\[\.\.\.\]\s*\[\s*\]/g, '[...]')
    .replace(/\[\s*\]/g, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return { highlighted, hiddenWords };
}

/**
 * Resuelve la solución canónica para preguntas tipo test conciliando
 * las opciones reales del anverso con el texto del reverso.
 * Previene discrepancias de letras y recortes de caracteres en tarjetas históricas.
 */
function resolveMultipleChoiceSolution(
  front: string,
  back: string
): { letter: string; text: string; explanation: string } {
  const parsedFront = parseMultipleChoice(front);
  const parsedBack = parseBackContent(back, 'multiple_choice');

  // Limpiar explanation eliminando etiquetas internas de veredicto
  const cleanExplanation = (parsedBack.explanation || '')
    .replace(/VEREDICTO_EXACTO\s*[:=]\s*[^\r\n]+/gi, '')
    .trim();

  // 1. Aislar estrictamente la primera línea del veredicto descartando cualquier bloque explicativo
  const rawVerdictLine = (parsedBack.verdict || back || '')
    .split(/(?:\r?\n+|Explicación:|Justificación:|Fundamento:|Razón:)/i)[0]
    .replace(/VEREDICTO_EXACTO\s*[:=]\s*[^\r\n]+/gi, '')
    .trim();

  // 2. Extraer letra si existe viñeta formal (ej: 'a)', 'b.', '(c)')
  const letterMatch = rawVerdictLine.match(/^\s*(?:\*\*)?\(?([a-dA-D])\s*[\)\.\-\]\:]/i);
  const detectedLetter = letterMatch ? letterMatch[1].toLowerCase() : null;

  // INVERSIÓN DE JERARQUÍA (BLINDAJE DETERMINISTA):
  // Si existe una letra formal detectada en el reverso, resolver DIRECTAMENTE la opción del examen
  if (detectedLetter) {
    const letterOpt = parsedFront.options.find(
      (o) => o.key.toLowerCase() === detectedLetter
    );
    if (letterOpt) {
      return {
        letter: letterOpt.key.toLowerCase(),
        text: letterOpt.text,
        explanation: cleanExplanation,
      };
    }
  }

  // 3. Si no hay letra formal, buscar por veredicto explícito o texto aislado de la opción
  const explicitMatch = back.match(
    /(?:VEREDICTO_EXACTO|VEREDICTO|RESPUESTA_CANONICA|RESPUESTA_CANÓNICA|RESPUESTA_CORRECTA)\s*[:=]\s*([^\r\n]+)/i
  );
  const candidateText = (
    explicitMatch
      ? explicitMatch[1]
      : rawVerdictLine.replace(/^\s*(?:\*\*)?\(?[a-dA-D]\s*[\)\.\-\]\:]\s*/i, '')
  ).trim();

  const cleanAns = candidateText
    .toLowerCase()
    .replace(/^[.,;:¿?¡!]+|[.,;:¿?¡!]+$/g, '')
    .trim();

  // Buscar coincidencia rigurosa en parsedFront.options (ELIMINADO: cleanAns.includes(cleanOpt))
  const matchedOpt = parsedFront.options.find((opt) => {
    if (!cleanAns) return false;
    const cleanOpt = opt.text
      .toLowerCase()
      .replace(/^[.,;:¿?¡!]+|[.,;:¿?¡!]+$/g, '')
      .trim();
    if (!cleanOpt) return false;

    // 1. Coincidencia exacta
    if (cleanOpt === cleanAns) return true;

    // 2. Contención unidireccional: la opción completa del examen contiene el veredicto aislado
    if (cleanAns.length >= 3 && cleanOpt.includes(cleanAns)) return true;

    // 3. Prefijo común idéntico
    if (cleanOpt.length >= 4 && cleanAns.length >= 4) {
      if (cleanOpt.startsWith(cleanAns) || cleanAns.startsWith(cleanOpt)) return true;
    }

    return false;
  });

  if (matchedOpt) {
    return {
      letter: matchedOpt.key.toLowerCase(),
      text: matchedOpt.text,
      explanation: cleanExplanation,
    };
  }

  return {
    letter: detectedLetter || (parsedFront.options[0]?.key.toLowerCase() ?? 'a'),
    text: candidateText || rawVerdictLine,
    explanation: cleanExplanation,
  };
}

const AUDIENCE_LABELS: Record<string, { es: string; en: string }> = {
  '9-11_years': { es: '9 a 11 años', en: 'Ages 9-11' },
  '12-14_years': { es: '12 a 14 años', en: 'Ages 12-14' },
  '15-17_years': { es: '15 a 17 años', en: 'Ages 15-17' },
  university_plus: { es: 'Universidad / +18', en: 'University / 18+' },
};

const DOCENTE_FORMAT_LABELS: Record<string, { es: string; en: string }> = {
  mixed_test: { es: 'Test variado', en: 'Mixed test' },
  multiple_choice: { es: 'Tipo test', en: 'Multiple choice' },
  true_false: { es: 'Verdadero o falso', en: 'True or false' },
  cloze: { es: 'Completar huecos', en: 'Fill in the blanks' },
  basic: { es: 'Pregunta corta', en: 'Short answer' },
  open_cases: { es: 'Casos con rúbrica', en: 'Cases with rubric' },
};

function resolvePrintFormat(card: PrintCardItem): string {
  const cleanFront = sanitizeCardFrontText(card.front);
  const hasFourMcOptions = parseMultipleChoice(cleanFront).options.length >= 4;
  const isClozePattern = /(\{\{c\d+::.*?\}\}|\[\s*(?:\.{2,}|\u2026+|_{2,}|\d+)?\s*\]|_{3,})/.test(card.front || '');
  let fmt = String(card.cardFormat || card.card_format || (card.card_type === 'cloze' ? 'cloze' : 'basic'));
  if ((fmt === 'cloze' || card.card_type === 'cloze' || isClozePattern) && !hasFourMcOptions) fmt = 'cloze';
  return fmt;
}

/** Instrucciones del examen según los tipos de pregunta que contiene. */
function buildDocenteInstructions(cards: PrintCardItem[], isEn: boolean): string {
  const formats = new Set(cards.map(resolvePrintFormat));
  const parts: string[] = [isEn ? 'Instructions: Read each question carefully.' : 'Instrucciones: Lea atentamente cada enunciado.'];
  if (formats.has('multiple_choice')) parts.push(isEn ? 'In multiple-choice questions, mark the correct option with an X (only one is correct).' : 'En las preguntas de test, marque con una X la opción correcta (solo hay una).');
  if (formats.has('true_false')) parts.push(isEn ? 'Write T (true) or F (false) next to each statement.' : 'Escriba V (verdadero) o F (falso) junto a cada afirmación.');
  if (formats.has('cloze')) parts.push(isEn ? 'Fill in each blank with the missing word or figure.' : 'Complete cada hueco con la palabra o la cifra que falta.');
  if (formats.has('basic')) parts.push(isEn ? 'Answer the open questions in the space provided.' : 'Responda las preguntas abiertas en el espacio asignado.');
  return parts.join(' ');
}

export function PrintExamSheet({
  deckTitle = 'Cuaderno de Repaso',
  deckDescription,
  cards,
  pedagogicalMode,
  isDocenteMode,
  forceVisible = false,
}: PrintExamSheetProps) {
  const { language, t } = useLanguageStore();
  const isEn = language === 'en';

  // Detección estricta: Modo Docente vs Modo Estudio
  const isDocente =
    isDocenteMode !== undefined
      ? Boolean(isDocenteMode)
      : pedagogicalMode !== undefined
      ? pedagogicalMode === 'didactic'
      : Boolean(
          deckDescription?.toLowerCase().includes('docente') ||
          deckDescription?.toLowerCase().includes('didactic') ||
          deckTitle?.toLowerCase().includes('modo docente')
        );

  if (!cards || cards.length === 0) {
    return null;
  }

  const docenteTag = parseDocenteTag(deckDescription);
  const visibleDescription = docenteTag.cleanDescription;
  const audienceLabel = docenteTag.audience ? AUDIENCE_LABELS[docenteTag.audience]?.[isEn ? 'en' : 'es'] : undefined;
  const formatLabel = docenteTag.format ? DOCENTE_FORMAT_LABELS[docenteTag.format]?.[isEn ? 'en' : 'es'] : undefined;

  return (
    <div
      className={`print-exam-root w-full bg-white text-black font-sans leading-tight pt-1 ${
        forceVisible ? 'block' : 'hidden print:block'
      }`}
    >
      {/* =========================================================================
          SECCIÓN 1: CUESTIONARIO / HOJA DE ESTUDIO
          Diseño continuo, sin respuestas ni pistas, con cortes limpios de página.
         ========================================================================= */}
      <section className="print-student-section space-y-3">
        {/* Cabecera Formal: Bifurcada según Modo Docente vs Modo Estudio */}
        <header className="border-b-2 border-black pb-2.5 space-y-2 mb-3">
          <div className="flex items-start justify-between gap-4">
            <div>
              <h1 className="text-lg font-black uppercase tracking-tight leading-tight">
                {isDocente
                  ? deckTitle
                  : (isEn ? 'STUDY & SELF-ASSESSMENT WORKBOOK' : 'CUADERNO DE REPASO Y AUTOEVALUACIÓN')}
              </h1>
              <p className="text-[9.5pt] text-neutral-800 font-semibold mt-0.5 leading-snug">
                {isDocente ? visibleDescription : deckTitle}
                {!isDocente && visibleDescription && (
                  <span className="font-normal italic text-neutral-600"> • {visibleDescription}</span>
                )}
              </p>
              {isDocente && (formatLabel || audienceLabel) && (
                <p className="text-[9pt] text-neutral-700 mt-0.5">
                  {[isEn ? 'Exam' : 'Examen', formatLabel, audienceLabel].filter(Boolean).join(' · ')}
                </p>
              )}
            </div>
            <div className="text-right shrink-0 space-y-1">
              <span className="block border border-black px-2 py-0.5 text-[9pt] font-mono font-bold uppercase">
                {cards.length} {isEn ? 'QUESTIONS' : 'PREGUNTAS'}
              </span>
              {isDocente && (
                <span className="block text-[8.5pt] font-semibold">
                  {isEn
                    ? `1 point each · Total: ${cards.length} points`
                    : `1 punto cada una · Total: ${cards.length} puntos`}
                </span>
              )}
            </div>
          </div>

          {/* Fila de Metadatos del Alumno (ÚNICAMENTE EN MODO DOCENTE) */}
          {isDocente && (
            <div className="grid grid-cols-12 gap-2 text-[9.5pt] pt-1">
              <div className="col-span-6 border-b border-black pb-0.5">
                <span className="font-bold">{t('deck_detail.print_student_label', isEn ? 'Student:' : 'Alumno/a:')} </span>
              </div>
              <div className="col-span-3 border-b border-black pb-0.5">
                <span className="font-bold">{t('deck_detail.print_date_label', isEn ? 'Date:' : 'Fecha:')} </span>
              </div>
              <div className="col-span-3 border-b border-black pb-0.5">
                <span className="font-bold">{t('deck_detail.print_score_label', isEn ? 'Score:' : 'Nota / Calificación:')} </span>
              </div>
            </div>
          )}

          {/* Instrucciones al usuario: bifurcadas */}
          <p className="text-[8.5pt] text-neutral-600 italic leading-snug pt-0.5">
            {isDocente
              ? buildDocenteInstructions(cards, isEn)
              : (isEn
                  ? 'Instructions: Read each question carefully to test your conceptual understanding. Check the reasoned solutions at the end of the document.'
                  : 'Instrucciones: Lea cada cuestión y compruebe su nivel de asimilación conceptual. Consulte las soluciones razonadas al final del documento.')}
          </p>
        </header>

        {/* Lista Continua de Preguntas */}
        <div className="space-y-3 pt-1">
          {cards.map((card, index) => {
            const cleanFront = sanitizeCardFrontText(card.front);
            const hasFourMcOptions = parseMultipleChoice(cleanFront).options.length >= 4;
            const isClozePattern =
              /(\{\{c\d+::.*?\}\}|\[\s*(?:\.{2,}|\u2026+|_{2,}|\d+|[\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF])?\s*\]|_{3,})/.test(
                card.front || ''
              );
            let fmt = (
              card.cardFormat ||
              card.card_format ||
              (card.card_type === 'cloze' ? 'cloze' : 'basic')
            ) as CardFormat;

            if ((fmt === 'cloze' || card.card_type === 'cloze' || isClozePattern) && !hasFourMcOptions) {
              fmt = 'cloze';
            }

            return (
              <article
                key={card.id || `print-q-${index}`}
                className="print-question-item break-inside-avoid text-[10pt] leading-snug py-1.5"
                style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}
              >
                {/* 1. Opción Múltiple (Test) */}
                {fmt === 'multiple_choice' && (() => {
                  const parsed = parseMultipleChoice(cleanFront);
                  const isShortOptions =
                    parsed.options.length > 0 &&
                    parsed.options.every((opt) => opt.text.length <= 48);

                  return (
                    <div className="space-y-1">
                      <div className="flex items-start gap-1.5">
                        <span className="font-bold shrink-0">{index + 1}.</span>
                        <p className="font-medium text-black">
                          {sanitizeCardFrontText(parsed.question) || cleanFront}
                        </p>
                      </div>

                      {parsed.options.length > 0 ? (
                        <div
                          className={`pl-5 pt-0.5 ${
                            isShortOptions
                              ? 'grid grid-cols-2 gap-x-4 gap-y-1'
                              : 'space-y-1'
                          }`}
                        >
                          {parsed.options.map((opt, optIndex) => (
                            <div
                              key={`print-opt-${card.id || index}-${opt.key || ''}-${optIndex}`}
                              className="flex items-start gap-1.5 text-[9.5pt]"
                            >
                              <span className="inline-block w-3.5 h-3.5 border border-black rounded-[2px] shrink-0 mt-0.5" />
                              <span className="leading-tight">
                                <strong className="font-bold uppercase">
                                  {opt.key})
                                </strong>{' '}
                                {stripOptionPrefix(opt.text)}
                              </span>
                            </div>
                          ))}
                        </div>
                      ) : (
                        <div className="pl-5 pt-1 text-[9pt] italic text-neutral-500">
                          {/* Fallback si el texto no separó opciones */}
                          {cleanFront}
                        </div>
                      )}
                    </div>
                  );
                })()}

                {/* 2. Verdadero o Falso */}
                {fmt === 'true_false' && (
                  <div className="space-y-1">
                    <div className="flex items-start gap-1.5">
                      <span className="font-bold shrink-0">{index + 1}.</span>
                      <p className="font-medium text-black">{cleanFront}</p>
                    </div>
                    <div className="flex items-center gap-6 pl-5 pt-0.5 text-[9.5pt]">
                      <span className="flex items-center gap-1.5">
                        <span className="inline-block w-3.5 h-3.5 border border-black rounded-[2px]" />
                        <span className="font-semibold">
                          {isEn ? 'True' : 'Verdadero'}
                        </span>
                      </span>
                      <span className="flex items-center gap-1.5">
                        <span className="inline-block w-3.5 h-3.5 border border-black rounded-[2px]" />
                        <span className="font-semibold">
                          {isEn ? 'False' : 'Falso'}
                        </span>
                      </span>
                    </div>
                  </div>
                )}

                {/* 3. Huecos (Cloze) */}
                {fmt === 'cloze' && (
                  <div className="space-y-1">
                    <div className="flex items-start gap-1.5">
                      <span className="font-bold shrink-0">{index + 1}.</span>
                      <div className="font-medium text-black leading-relaxed">
                        {renderClozeStudentContent(cleanFront)}
                      </div>
                    </div>
                  </div>
                )}

                {/* 4. Pregunta Corta / Casos de Desarrollo */}
                {fmt === 'basic' && (
                  <div className="space-y-1">
                    <div className="flex items-start gap-1.5">
                      <span className="font-bold shrink-0">{index + 1}.</span>
                      <p className="font-medium text-black">{cleanFront}</p>
                    </div>
                    {/* Líneas pautadas compactas para responder */}
                    <div className="pl-5 pt-1 space-y-2">
                      <div className="border-b border-neutral-400 h-3 w-full" />
                      <div className="border-b border-neutral-400 h-3 w-full" />
                    </div>
                  </div>
                )}
              </article>
            );
          })}
        </div>
      </section>

      {/* =========================================================================
          SECCIÓN 2: HOJA DE RESPUESTAS DEL DOCENTE (SOLUCIONARIO OFICIAL)
          Fuerza un salto de página estricto (page-break-before: always).
          Muestra respuestas correctas, justificaciones argumentadas y rúbricas.
         ========================================================================= */}
      <section
        className="print-teacher-section break-before-page pt-4 space-y-3"
        style={{ breakBefore: 'page', pageBreakBefore: 'always' }}
      >
        {/* Cabecera del Solucionario: Modo Docente vs Modo Estudio */}
        <header className="border-b-2 border-black pb-2 space-y-1">
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-base font-black uppercase tracking-tight">
              {isDocente
                ? t(
                    'deck_detail.print_answer_key_title',
                    isEn
                      ? 'Answer Key & Grading Criteria'
                      : 'Hoja de Respuestas y Criterios de Corrección'
                  )
                : (isEn ? 'ANSWER KEYS & SELF-ASSESSMENT' : 'CLAVES DE RESPUESTA Y AUTOEVALUACIÓN')}
            </h2>
            <span className={`${isDocente ? 'bg-black text-white' : 'bg-neutral-800 text-white'} px-2 py-0.5 text-[8pt] font-mono font-bold uppercase tracking-wider shrink-0`}>
              {isDocente
                ? t(
                    'deck_detail.print_answer_key_sub',
                    isEn
                      ? 'Official Solution Sheet • Teacher Use Only'
                      : 'Solucionario Oficial • Uso Exclusivo del Docente'
                  )
                : (isEn ? 'STUDY SOLUTION SHEET' : 'SOLUCIONARIO DE REPASO')}
            </span>
          </div>
          <div className="flex items-center justify-between text-[9pt] text-neutral-700">
            <span>
              {isDocente ? 'Materia / Examen:' : 'Mazo / Temario:'}{' '}
              <strong className="text-black">
                {[deckTitle, isDocente ? visibleDescription : '', isDocente ? audienceLabel : ''].filter(Boolean).join(' · ')}
              </strong>
            </span>
            <span>
              Total: <strong>{cards.length} {isEn ? 'questions' : 'preguntas'}</strong>
            </span>
          </div>
        </header>

        {/* Lista Continua de Soluciones (Optimizada para espacio) */}
        <div className="space-y-2 pt-1">
          {cards.map((card, index) => {
            const cleanFrontForSol = sanitizeCardFrontText(card.front);
            const hasFourMcOptionsSol = parseMultipleChoice(cleanFrontForSol).options.length >= 4;
            const isClozePatternSol =
              /(\{\{c\d+::.*?\}\}|\[\s*(?:\.{2,}|\u2026+|_{2,}|\d+|[\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF])?\s*\]|_{3,})/.test(
                card.front || ''
              );
            let fmt = (
              card.cardFormat ||
              card.card_format ||
              (card.card_type === 'cloze' ? 'cloze' : 'basic')
            ) as CardFormat;

            if ((fmt === 'cloze' || card.card_type === 'cloze' || isClozePatternSol) && !hasFourMcOptionsSol) {
              fmt = 'cloze';
            }

            const formatLabel =
              fmt === 'multiple_choice'
                ? 'Test'
                : fmt === 'true_false'
                ? 'V/F'
                : fmt === 'cloze'
                ? 'Cloze'
                : 'Desarrollo';

            const parsedBack = parseBackContent(card.back, fmt);
            const clozeTeacher = fmt === 'cloze' ? formatClozeForTeacher(card.front) : null;
            const clozeFromBack =
              clozeTeacher && clozeTeacher.hiddenWords.length === 0
                ? extractClozeAnswerFromBack(clozeTeacher.highlighted, String(card.back || ''))
                : null;
            const mcResolution =
              fmt === 'multiple_choice' ? resolveMultipleChoiceSolution(card.front, card.back) : null;

            return (
              <article
                key={`print-sol-${card.id || index}`}
                className="print-solution-item break-inside-avoid text-[9.5pt] border-b border-neutral-200 py-2.5"
                style={{ breakInside: 'avoid', pageBreakInside: 'avoid' }}
              >
                <div className="flex items-start gap-2.5">
                  <div className="flex items-center gap-1.5 shrink-0 pt-0.5">
                    <span className="font-bold text-black text-[10.5pt]">
                      {index + 1}.
                    </span>
                    {formatLabel && formatLabel.toLowerCase() !== "test" && (
                      <span className="text-[7.5pt] font-mono font-medium text-neutral-500 shrink-0">
                        [{formatLabel}]
                      </span>
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    {/* Veredicto / Solución Principal Destacada con Píldora Visual */}
                    {fmt === 'cloze' ? (
                      <div>
                        <span className="bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md px-2.5 py-1 font-semibold text-sm inline-block">
                          <span className="text-emerald-700 font-bold mr-1">
                            {t('deck_detail.print_solution_label', isEn ? 'Solution:' : 'Solución:')}
                          </span>
                          {sanitizeSolutionText(
                            clozeTeacher?.hiddenWords.length
                              ? clozeTeacher.hiddenWords.join(', ')
                              : clozeFromBack
                              ? clozeFromBack.answer
                              : parsedBack.verdict || card.back
                          )}
                        </span>
                        {clozeTeacher?.highlighted && (
                          <p className="text-[8.5pt] text-neutral-600 mt-1 italic leading-snug">
                            &ldquo;
                            {clozeFromBack
                              ? clozeTeacher.highlighted.replace('[...]', `[${clozeFromBack.answer}]`)
                              : clozeTeacher.highlighted}
                            &rdquo;
                            {clozeFromBack?.extra ? ` ${clozeFromBack.extra}` : ''}
                          </p>
                        )}
                      </div>
                    ) : fmt === 'multiple_choice' && mcResolution ? (
                      <div>
                        <span className="bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md px-2.5 py-1 font-semibold text-sm inline-block">
                          <strong className="font-bold uppercase mr-1">
                            {mcResolution.letter.toUpperCase()})
                          </strong>{' '}
                          {stripOptionPrefix(sanitizeSolutionText(mcResolution.text))}
                        </span>
                      </div>
                    ) : (
                      <div>
                        <span className="bg-emerald-50 text-emerald-800 border border-emerald-200 rounded-md px-2.5 py-1 font-semibold text-sm inline-block">
                          <span className="text-emerald-700 font-bold mr-1">
                            {t('deck_detail.print_solution_label', isEn ? 'Solution:' : 'Solución:')}
                          </span>
                          {sanitizeSolutionText(parsedBack.verdict || card.back)}
                        </span>
                      </div>
                    )}

                    {/* Bloque de Justificación / Criterios de Evaluación con Espaciado Nítido */}
                    {(mcResolution ? mcResolution.explanation : parsedBack.explanation) && (
                      <div className="mt-2 text-[8.5pt] text-neutral-700 leading-relaxed bg-neutral-50 rounded-md p-2 border-l-2 border-emerald-400">
                        <p>
                          <strong className="text-black font-semibold mr-1">
                            {isDocente
                              ? t(
                                  'deck_detail.print_justification_label',
                                  isEn
                                    ? 'Justification / Evaluation Criteria:'
                                    : 'Justificación / Criterios de Evaluación:'
                                )
                              : (isEn
                                  ? 'Reasoned Explanation:'
                                  : 'Justificación Razonada:')}
                          </strong>
                          {sanitizeExplanationText(mcResolution ? mcResolution.explanation : parsedBack.explanation)}
                        </p>
                      </div>
                    )}

                    {/* Notas adicionales del docente */}
                    {card.notes && (
                      <p className="text-[8pt] text-neutral-500 italic mt-1.5">
                        Nota: {card.notes}
                      </p>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>
    </div>
  );
}

