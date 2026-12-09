'use server';

import { GoogleGenAI, MediaResolution, Type } from '@google/genai';
import {
  parseDocxIntoVirtualPages,
  type VirtualDocxPage,
} from '@/lib/docxPagination';
import { PDFDocument } from 'pdf-lib';
import { YoutubeTranscript } from 'youtube-transcript';
import { createClient } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { resolveServerAuthContext } from '@/lib/supabase/serverAuth';
import {
  randomizeMultipleChoiceCard,
  hasIdentifiableCorrectOption,
  assignBalancedCorrectPositions,
  getMultipleChoiceParts,
  replaceMultipleChoiceDistractors,
  countCorrectLetters,
  stripOptionPrefix,
  sanitizeCardFrontText,
} from '@/lib/cardUtils';
import { deduplicateCandidateCards } from '@/lib/cardDeduplication';
import { generateExhaustiveSummaryFromRawText } from '@/app/actions/generateDeckSummary';
import { GEMINI_DEFAULT_MODEL } from '@/lib/aiConfig';
import {
  createGenerationClock,
  createGenerationMetrics,
  classifyGeminiError,
  isRetryableFailure,
  retryDelayMs,
  runWithTimeout,
  sleep,
  GeminiCallError,
  DEFAULT_MAX_OUTPUT_TOKENS,
  EXTENDED_MAX_OUTPUT_TOKENS,
  MIN_CALL_WINDOW_MS,
  PAGE_CALL_TIMEOUT_MS,
  MULTI_PAGE_CALL_TIMEOUT_MS,
  TEXT_CALL_TIMEOUT_MS,
  SOFT_TIME_BUDGET_MS,
  type GenerationClock,
  type GenerationMetrics,
  type GeminiFailureKind,
} from '@/lib/generationReliability';
import { isAdminEmail, isTestDevice } from '@/lib/config/whitelist';
import {
  PRACTICAL_MODE_DIRECTIVE,
  EXHAUSTIVE_MODE_MANDATE,
  buildDidacticModeDirective,
  buildUniversalCalibrationDirective,
  buildUniversalTablesDirective,
  ZERO_MISMATCH_DIRECTIVE,
  DISTRACTOR_VEROSIMILITUDE_DIRECTIVE,
  TEXT_DENSITY_ADAPTIVE_DISTRACTOR_DIRECTIVE,
  EXCLUSION_ANALOGIES_DIRECTIVE,
  NO_EDITORIAL_REFERENCES_DIRECTIVE,
  CHAPTER_SUMMARY_PAGES_DIRECTIVE,
  MULTIPLE_CHOICE_PROCESS_DIRECTIVE,
} from '@/lib/aiDirectives';
import type {
  CardFormat,
  GeneratedCard,
  GenerateCardsResult,
  MultimodalDocumentInput,
  UrlCardInput,
  DocenteFormat,
  TargetAudience,
} from '@/types/cards';

interface FactualItem {
  id: string;
  tipo: string;
  declaracion_factual: string;
}

const factualItemSchemaProperties = {
  id: {
    type: Type.STRING,
    description: 'Identificador correlativo del hecho (ej. H1, H2, H3...).',
  },
  tipo: {
    type: Type.STRING,
    description:
      'Dimensión del hecho extraído: "1_identidad_definicion" (qué es, naturaleza o concepto), "2_funcion_mecanismo" (para qué sirve, cómo actúa, proceso), "3_origen_fuente_requisitos" (de dónde procede, cómo se obtiene/absorbe, inputs o legitimación), "4_consecuencia_falla_limite" (qué pasa si falta/sobra, patología, sanción, excepción o límite), o "5_detalle_tabla_nota" (cruce comparativo de tabla, cifra crítica o nota técnica en modo exhaustivo).',
  },
  declaracion_factual: {
    type: Type.STRING,
    description:
      'Declaración fáctica atómica, precisa e inequívoca extraída fielmente del material analizado.',
  },
};

const factualItemRequiredFields = ['id', 'tipo', 'declaracion_factual'];

const cardItemSchemaProperties = {
  generation_index: {
    type: Type.INTEGER,
    description:
      'Índice secuencial estricto obligatorio de la tarjeta (1, 2, 3... de la página procesada).',
  },
  justification: {
    type: Type.STRING,
    description:
      'Micro-explicación directa de 1-2 frases (30-50 palabras máx.) ANTES de marcar la opción correcta: 1) fundamento causal o, en preguntas directas/definiciones/escalas, matiz práctico o criterio de aplicación sin parafrasear la respuesta; 2) contraste breve descartando el distractor más cercano. Concluye obligatoriamente con "VEREDICTO_EXACTO: [texto exacto de la opción ganadora]".',
  },
  question: {
    type: Type.STRING,
    description:
      'Enunciado limpio y directo de la pregunta sin letras ni opciones.',
  },
  options: {
    type: Type.ARRAY,
    description:
      'Array con exactamente 4 opciones de respuesta distintas para multiple_choice: [opción 0, opción 1, opción 2, opción 3]. Omitir o dejar vacío en basic, cloze o true_false.',
    items: {
      type: Type.STRING,
    },
  },
  correct_option_index: {
    type: Type.INTEGER,
    description:
      'Índice numérico de 0 a 3 de la opción verdadera en el array options (0 para la primera, 1 para la segunda, 2 para la tercera, 3 para la cuarta). Exclusivo de multiple_choice.',
  },
  front: {
    type: Type.STRING,
    description:
      'Anverso de la tarjeta según el formato solicitado (pregunta directa para basic, texto con [...] para cloze, afirmación categórica para true_false, o pregunta con opciones a-d para multiple_choice).',
  },
  back: {
    type: Type.STRING,
    description:
      'En multiple_choice: únicamente "[letra]) [texto exacto de la opción ganadora]" (la explicación se toma automáticamente de justification para evitar duplicación). En basic, cloze y true_false: respuesta exacta seguida de una explicación breve del fundamento causal sin repetir literalmente la pregunta.',
  },
  cardFormat: {
    type: Type.STRING,
    description: 'Formato de la tarjeta: "multiple_choice", "basic", "cloze" o "true_false"',
  },
  relevance_tier: {
    type: Type.STRING,
    description:
      'Nivel de valor examinable de esta tarjeta: "A_core" (evalúa una de las 4 dimensiones troncales: definición/identidad, mecanismo/función, origen/fuente/requisito, o consecuencia/patología/límite), "B_exam_detail" (evalúa un dato cuantitativo fino, matiz diferencial, excepción o extremo de tabla), o "C_trivial_filler" (pregunta de relleno irrelevante, obvia, sacada de un pie de foto decorativo, introducción anecdótica o repetida solo para intentar alcanzar el cupo en una página con poco texto).',
  },
};

const cardItemRequiredFields = [
  'generation_index',
  'front',
  'back',
  'cardFormat',
  'options',
  'correct_option_index',
];

/**
 * Esquema unificado de extracción de conocimiento con Inventario Factual previo.
 * Fuerza a Gemini a desglosar primero todos los hechos atómicos del texto antes de generar las tarjetas.
 */
const unifiedExtractionSchema = {
  type: Type.OBJECT,
  description:
    'Objeto de extracción universal de conocimiento con inventario factual previo y tarjetas de estudio',
  properties: {
    inventario_factual: {
      type: Type.ARRAY,
      description:
        'Mapeo obligatorio previo de TODOS los conceptos y hechos evaluables de la página analizada. Para cada entidad o tema de la página, debes rastrear e inventariar activamente sus 4 dimensiones presentes en el texto (1_identidad_definicion, 2_funcion_mecanismo, 3_origen_fuente_requisitos, 4_consecuencia_falla_limite) más los detalles de tablas/notas si aplica. Cada ítem de este inventario DEBE transformarse obligatoriamente en una tarjeta dentro de "cards".',
      items: {
        type: Type.OBJECT,
        properties: factualItemSchemaProperties,
        required: factualItemRequiredFields,
      },
    },
    core_exhausted: {
      type: Type.BOOLEAN,
      description:
        'true si el material o página está casi vacío o se han extraído absolutamente todos sus conceptos relevantes; false si aún contiene información adicional por evaluar.',
    },
    page_classification: {
      type: Type.STRING,
      description:
        'Clasificación estructural de la página actual: "standard_content" (páginas con desarrollo teórico normal Y TAMBIÉN páginas que contengan Tablas Conceptuales, Sintéticas o Comparativas de estudio que relacionen categorías, tipos, agentes o elementos con sus orígenes, funciones, mecanismos, normativas o efectos, las cuales deben desglosarse íntegramente al 100%), "catalog_table_only" (reservado EXCLUSIVAMENTE para páginas compuestas casi en su totalidad por un directorio o listado masivo de consulta de decenas de ejemplos o baremos numéricos repetitivos sin desarrollo conceptual), o "review_or_case_exercises" (páginas finales de capítulo con cuestionarios de Repaso, Autoevaluación o Ejercicios para el alumno).',
    },
    cards: {
      type: Type.ARRAY,
      description:
        'Array dinámico con tarjetas de estudio de alta precisión según el formato solicitado, donde cada tarjeta evalúa directa y rigurosamente los hechos catalogados en el inventario_factual.',
      items: {
        type: Type.OBJECT,
        properties: cardItemSchemaProperties,
        required: cardItemRequiredFields,
      },
    },
  },
  required: ['inventario_factual', 'cards'],
};

// Aliases unificados para garantizar compatibilidad retroactiva total
const flashcardSchema = unifiedExtractionSchema;
const singlePageExtractionSchema = unifiedExtractionSchema;
const tieredExhaustiveExtractionSchema = unifiedExtractionSchema;

void flashcardSchema;
void singlePageExtractionSchema;
void tieredExhaustiveExtractionSchema;

/**
 * REGLA INQUEBRANTABLE DE RELEVANCIA COGNITIVA:
 * Erradica preguntas sobre artefactos de maquetación, notas al pie editoriales, símbolos tipográficos,
 * índices/glosarios marginales, datos biográficos ficticios o permisos editoriales.
 */
const EDITORIAL_ARTIFACTS_DIRECTIVE = `REGLA UNIVERSAL DE EXCLUSIÓN DE METADATOS Y ESTRUCTURA EDITORIAL:
- Queda estrictamente PROHIBIDO formular preguntas sobre cajas de 'Términos Clave', vocabularios al margen, índices o glosarios que sirvan de resumen o listado en el documento. La evaluación debe versar sobre la explicación teórica, la evidencia, las relaciones o los datos descritos en el cuerpo del texto, NUNCA sobre la presencia o ausencia de palabras en un recuadro accesorio.
- Queda estrictamente PROHIBIDO formular preguntas sobre datos anecdóticos de personajes ficticios en viñetas o ejemplos narrativos (ej. nombres de personajes en supuestos pedagógicos, datos biográficos intrascendentes) o notas de créditos editoriales (ej. 'reimpreso con permiso de...'). Concéntrate en los principios, la disciplina, la técnica, la regla y el fundamento sustancial.
- Tienes TERMINANTEMENTE PROHIBIDO formular preguntas sobre la maquetación o estructura editorial del documento (por ejemplo: 'según el símbolo †', 'qué indica el asterisco', 'qué significan los números entre paréntesis en la tabla', 'en qué columna se encuentra X', 'según la nota al pie').
- Si un gráfico, tabla o nota al margen contiene datos sustanciales, formula la pregunta DIRECTAMENTE sobre el concepto o hecho real evaluable, NUNCA sobre el número de cuadro, símbolo o disposición editorial en la página.
- Pregunta SIEMPRE por el conocimiento sustancial y factual, jamás por cómo fue maquetado o diagramado en la página.

${EXCLUSION_ANALOGIES_DIRECTIVE}

${NO_EDITORIAL_REFERENCES_DIRECTIVE}`;

/**
 * Regla de formato obligatoria inyectada dinámicamente en el System Prompt y Reglas Globales.
 */
function getFormatRule(format: CardFormat = 'multiple_choice'): string {
  switch (format) {
    case 'multiple_choice':
      return 'FORMATO OBLIGATORIO: Múltiple opción con exactamente 4 alternativas equilibradas en array "options" (0 a 3, prohibido "todas/ninguna de las anteriores") y "correct_option_index" (0 a 3). Cada tarjeta DEBE incluir "justification" previa con una micro-explicación breve (porqué causal sin parafrasear + contraste con el distractor principal) cerrada con "VEREDICTO_EXACTO: [texto]", "question", "options", "correct_option_index" y en "back" únicamente "[letra]) [texto de la opción correcta]".';
    case 'true_false':
      return `FORMATO OBLIGATORIO: Afirmación categórica. 
- El campo 'front' DEBE contener la afirmación.
- El campo 'back' DEBE contener dos partes obligatorias: 1) La palabra 'Verdadero' o 'Falso' en negrita al inicio. 2) Una línea en blanco seguida de: 'Explicación: [Fundamento científico/técnico que justifica inequívocamente la veracidad o falsedad de la afirmación basándose en el documento]'. NUNCA devuelvas solo 'Verdadero' o 'Falso'.
- Entre el 40 % y el 50 % de las afirmaciones del lote deben ser falsas. Una afirmación falsa se construye cambiando un dato de una verdadera (cifra, causa o término), nunca negándola con "no" ni con palabras absolutas como pista. Redacta con tus propias palabras: no copies frases literales del texto. En la explicación de una falsa indica cuál es la versión correcta.
- REGLA CRÍTICA: El array 'options' DEBE SER OMITIDO o estar VACÍO ([]). BAJO NINGÚN CONCEPTO generes opciones A, B, C, D.`;
    case 'cloze':
      return 'FORMATO OBLIGATORIO: Texto con una palabra clave o concepto fundamental oculto (ej. usando corchetes [...] o el estándar que utilice el frontend). Asegura que el reverso proporcione el fundamento conceptual completo y contextualizado del dato consultado, sin respuestas monosilábicas. PROHIBIDO terminantemente generar 4 opciones de respuesta o formato de test múltiple. REGLA CRÍTICA: El array \'options\' DEBE SER OMITIDO o estar VACÍO ([]). El hueco debe tener una única respuesta posible según el texto (si hay sinónimos, reformula la frase para que solo encaje un término). Oculta el concepto clave, no palabras que se deducen por la gramática. En el formato cloze normal usa un solo hueco por frase. Mezcla términos, cifras y relaciones causa-efecto; al menos un 20 % de los huecos deben ser cifras, rangos o relaciones causa-efecto cuando el texto los contenga. Cada frase debe entenderse sola.';
    case 'basic':
    default:
      return 'FORMATO OBLIGATORIO: Pregunta directa en el anverso. Asegura que el reverso proporcione el fundamento conceptual completo y contextualizado del dato consultado, sin respuestas monosilábicas. PROHIBIDO terminantemente generar 4 opciones de respuesta o formato de test múltiple. REGLA CRÍTICA: El array \'options\' DEBE SER OMITIDO o estar VACÍO ([]).';
  }
}

/**
 * Devuelve las instrucciones del prompt según el formato de tarjeta solicitado.
 */
function getFormatInstructions(format: CardFormat = 'multiple_choice'): string {
  switch (format) {
    case 'multiple_choice':
      return `FORMATO INNEGOCIABLE: multiple_choice (Opción Múltiple / Test Determinista con Chain of Thought):
Cada tarjeta tipo test DEBE seguir rigurosamente este flujo cognitivo de 4 pasos obligatorios:

1º "justification": Redacta PRIMERO una micro-explicación directa y concisa (1-2 frases, 30-50 palabras máximo, sin tono conversacional ni preguntas al alumno) basada en el documento:
   - Frase 1 (Porqué causal o matiz práctico): Explica el mecanismo, regla o motivo por el que la respuesta es correcta SIN repetir ni parafrasear ampliadamente la opción ganadora. Si la pregunta es directa, de definición o sobre un ítem/dato de tabla o escala, aporta su contexto de aplicación, criterio interpretativo o matiz diferencial en vez de repetir lo obvio.
   - Frase 2 (Contraste breve): Aclara en una línea por qué se descarta el distractor más cercano o qué error frecuente evitar (ej. "A diferencia de X, que...").
   - Última línea obligatoria:
     VEREDICTO_EXACTO: [texto exacto de la opción ganadora]
2º "question": Escribe el enunciado limpio y directo de la pregunta de examen, sin incluir opciones ni letras a, b, c, d.
3º "options": Proporciona un array con exactamente 4 alternativas [opción 0, opción 1, opción 2, opción 3] con redacción ortográfica y gramatical impecable (verbos bien conjugados sin infinitivos fuera de lugar, puntuación cuidada y dígitos exactos sin confundir 'O' con '0'). Deben mantener equilibrio razonable de longitud, estructura gramatical paralela y nivel de detalle, originándose de las 4 fuentes taxonómicas permitidas (mecanismos cruzados afines, umbrales cuantitativos limítrofes, afirmaciones verídicas no pertinentes o inversión causa-efecto/falsos amigos). Queda terminantemente PROHIBIDO incluir opciones absurdas o fórmulas meta-referenciales dependientes del orden ("Todas las anteriores", "Ninguna de las anteriores", "A y B son ciertas").
4º "correct_option_index": Asigna el número entero estricto (0, 1, 2 o 3) correspondiente a la opción verdadera justificada en "options".

ESTRUCTURA DE COMPATIBILIDAD EN "front" Y "back":
- "front": Coloca el enunciado limpio de la pregunta seguido de un salto de línea doble y las 4 opciones formateadas con:
  a) [Texto opción 0]
  b) [Texto opción 1]
  c) [Texto opción 2]
  d) [Texto opción 3]
- "back": Para optimizar tokens de salida, coloca únicamente la letra y texto exacto de la opción ganadora (el backend anexará automáticamente la explicación desde "justification"):
  [letra]) [Texto opción ganadora]
- "cardFormat": "multiple_choice"
- ${EDITORIAL_ARTIFACTS_DIRECTIVE}

${MULTIPLE_CHOICE_PROCESS_DIRECTIVE}`;

    case 'cloze':
      return `FORMATO OBLIGATORIO: cloze (Texto para rellenar / Cloze):
PROHIBIDO terminantemente generar opciones múltiples (a, b, c, d).
- "front": Un texto explicativo riguroso con una palabra o frase clave oculta usando obligatoriamente la notación [...] (ejemplo: "El proceso mediante el cual las plantas convierten la luz solar en energía química se denomina [...]").
- "back": El texto completo donde la palabra o frase clave revelada esté claramente resaltada con doble asterisco (ejemplo: "El proceso mediante el cual las plantas convierten la luz solar en energía química se denomina **fotosíntesis**"). Asegura que el reverso proporcione el fundamento conceptual completo y contextualizado del dato consultado, sin respuestas monosilábicas.
- El hueco debe tener una única respuesta posible según el texto (si hay sinónimos, reformula la frase para que solo encaje un término). Oculta el concepto clave, no palabras que se deducen por la gramática. En el formato cloze normal usa un solo hueco por frase. Mezcla términos, cifras y relaciones causa-efecto; al menos un 20 % de los huecos deben ser cifras, rangos o relaciones causa-efecto cuando el texto los contenga. Cada frase debe entenderse sola.
- "cardFormat": "cloze"
- REGLA CRÍTICA: El array 'options' DEBE SER OMITIDO o estar VACÍO ([]).`;

    case 'true_false':
      return `FORMATO OBLIGATORIO: true_false (Verdadero o Falso):
PROHIBIDO terminantemente generar 4 opciones múltiples (a, b, c, d).
- "front": Una afirmación técnica o conceptual rotunda (que puede ser verdadera o falsa según el temario).
- "back": El campo 'back' DEBE contener dos partes obligatorias:
1) La palabra 'Verdadero' o 'Falso' en negrita al inicio (ej: '**Verdadero**' o '**Falso**').
2) Una línea en blanco seguida de: 'Explicación: [Fundamento científico/técnico que justifica inequívocamente la veracidad o falsedad de la afirmación basándose en el documento]'. NUNCA devuelvas solo 'Verdadero' o 'Falso'.
- Entre el 40 % y el 50 % de las afirmaciones del lote deben ser falsas. Una afirmación falsa se construye cambiando un dato de una verdadera (cifra, causa o término), nunca negándola con "no" ni con palabras absolutas como pista. Redacta con tus propias palabras: no copies frases literales del texto. En la explicación de una falsa indica cuál es la versión correcta.
- "cardFormat": "true_false"
- REGLA CRÍTICA: El array 'options' DEBE SER OMITIDO o estar VACÍO ([]). BAJO NINGÚN CONCEPTO generes opciones A, B, C, D.`;

    case 'basic':
    default:
      return `FORMATO OBLIGATORIO: basic (Pregunta y Respuesta Directa):
PROHIBIDO terminantemente generar opciones múltiples (a, b, c, d).
- "front": Pregunta directa, específica y rigurosa para evaluar el concepto.
- "back": Respuesta rigurosa y directa seguida obligatoriamente de una explicación que proporcione el fundamento conceptual completo y contextualizado del dato consultado, sin respuestas monosilábicas.
- "cardFormat": "basic"
- REGLA CRÍTICA: El array 'options' DEBE SER OMITIDO o estar VACÍO ([]).`;
  }
}

/**
 * RIGOR MATEMÁTICO EN ADVERTENCIAS (core_exhausted):
 * Solo se dispara cuando la lista Troncal se vacía matemáticamente.
 */
const RIGOR_WARNING_DIRECTIVE = `RIGOR MATEMÁTICO EN LA PROPIEDAD "core_exhausted":
- core_exhausted DEBE ser TRUE ÚNICAMENTE cuando la LISTA TRONCAL se haya vaciado matemáticamente (el 100% de los conceptos nucleares del texto fuente ya han sido extraídos en tarjetas existentes o en este lote). Esto indica la transición obligatoria a la fase minuciosa o el agotamiento del contenido nuclear.
- core_exhausted DEBE ser FALSE si todavía queda en el texto fuente al menos UN concepto o definición troncal sin evaluar.
- BAJO NINGÚN CONCEPTO marques core_exhausted: true basándote en la cantidad total de tarjetas de forma arbitraria; debe responder exclusivamente al vaciado real de la materia troncal del material proporcionado.`;


/**
 * Recordatorio corto del formato docente que se añade al final de cada petición por bloques.
 * En el examen de 20 casos solo los primeros bloques traían rúbrica: el recordatorio va en cada lote.
 */
function docenteFormatReminder(
  docenteFormat: DocenteFormat = 'mixed_test',
  targetAudience: TargetAudience = 'auto'
): string {
  return (
    docenteFormatOnlyReminder(docenteFormat) +
    docenteAudienceReminder(targetAudience) +
    DOCENTE_TABLE_NOTES_REMINDER +
    DOCENTE_COVERAGE_REMINDER
  );
}

const DOCENTE_COVERAGE_REMINDER =
  ' REPARTO: usa los títulos y apartados de este bloque como lista de temas y pon al menos una pregunta en cada apartado con contenido evaluable antes de poner una segunda en cualquiera. Si hay más apartados que preguntas pedidas, cada pregunta va a un apartado distinto y eliges los más importantes. Un apartado largo no merece más preguntas por ser largo. Nunca dos preguntas sobre el mismo concepto.';

/**
 * Lista de lo ya preguntado en los bloques anteriores del mismo examen, para que cada bloque
 * elija temas nuevos en vez de repetir uno que ocupa varias páginas (vale para cualquier documento).
 */
function docenteAlreadyAskedNote(cards: GeneratedCard[]): string {
  if (!cards || cards.length === 0) return '';
  const list = cards
    .slice(-40)
    .map((c, i) => {
      const t = (c.question || c.front || '').replace(/\s+/g, ' ').trim();
      return `${i + 1}) ${t.length > 110 ? `${t.slice(0, 110)}…` : t}`;
    })
    .join(' ');
  return ` PREGUNTAS YA HECHAS EN PARTES ANTERIORES DE ESTE EXAMEN (no vuelvas a preguntar esos conceptos ni sus temas; dedica este bloque a los apartados que aún no tienen pregunta): ${list}`;
}

/** Modos de estudio (teórico y práctico): un concepto, una tarjeta. Vale para cualquier materia. */
// Modo normal (teórico/práctico): qué cuenta como materia que no puede quedar sin preguntar, además del texto corrido.
const NORMAL_MODE_FULL_MATERIAL =
  ' CUENTA COMO MATERIA QUE HAY QUE PREGUNTAR (además del texto corrido): los glosarios y definiciones al margen o en recuadros laterales; las tablas o cuadros conceptuales (tipos, funciones, fuentes, causas, síntomas, deficiencias, comparaciones), fila a fila, porque cada fila es un dato de examen; y los esquemas o dibujos rotulados que enseñan algo que el texto no dice (por ejemplo, qué se absorbe en cada tramo de un órgano), con una tarjeta por dato. Si un mismo dato aparece en el texto y en la tabla, pregúntalo una sola vez. Quedan solo para el Modo Exhaustivo las tablas de consulta con muchas cifras (listados de cantidades por alimento o producto, baremos) y los pies de foto meramente descriptivos.';

const STUDY_ONE_CONCEPT_ONCE =
  ' UN CONCEPTO, UNA TARJETA: no hagas dos tarjetas cuya respuesta sea el mismo concepto o dato (aunque cambies el caso o la redacción), ni repitas conceptos de la lista de ya evaluados. Las opciones incorrectas deben ser conceptos vecinos y creíbles de la misma materia, nunca opciones de otra disciplina o absurdas.';

const DOCENTE_TABLE_NOTES_REMINDER =
  ' No preguntes por notas al pie, aclaraciones de cómo se ha hecho una tabla, categorías de una tabla ni datos de formato (por ejemplo, qué incluye una columna o en qué rango se agrupa una categoría): pregunta por el contenido que un alumno debe saber.';

/** Recordatorio de lenguaje según la edad (9-14 años: sin tecnicismos, también en las soluciones). */
function docenteAudienceReminder(targetAudience: TargetAudience): string {
  if (targetAudience === '9-11_years' || targetAudience === '12-14_years') {
    const edad = targetAudience === '9-11_years' ? '9 a 11' : '12 a 14';
    return ` QUÉ PREGUNTAR A ${edad} AÑOS: si el texto es de nivel más alto, elige hechos concretos, ejemplos, etapas y situaciones de la vida diaria; deja fuera teorías, modelos, autores y nombres técnicos de escuelas o clasificaciones. No pidas cifras de tablas, porcentajes, rangos ni cantidades exactas para memorizar: si un dato numérico es importante, pregúntalo como idea (por ejemplo, «más que», «la mayor parte», «poco»). LENGUAJE PARA ${edad} AÑOS EN ENUNCIADOS, OPCIONES Y SOLUCIONES: si el texto fuente es de un nivel más alto que esa edad, adáptalo. Antes de emitir cada tarjeta, relee enunciado, opciones y solución y sustituye cada palabra técnica que un alumno de ${edad} años no conozca por una explicación sencilla (por ejemplo: «evaporación» → «cuando el agua se convierte en vapor por el calor»; «absolutismo» → «cuando el rey tenía todo el poder»). No pongas la palabra técnica entre paréntesis detrás de la explicación. Si un concepto no se puede explicar a esa edad sin tecnicismos, no lo preguntes y elige otro.${targetAudience === '9-11_years' ? ` RESPUESTAS A ${edad} AÑOS: lo que el alumno tiene que escribir o elegir (la palabra del hueco, la respuesta corta o la opción correcta) debe ser una palabra corriente que un alumno de esa edad usa o entiende (por ejemplo «boca», «energía», «leche», «la mitad», «el rey»), nunca un nombre técnico, científico o en latín, aunque el texto lo use. Si el dato importante es un nombre técnico, pregunta por lo que hace o para qué sirve, con palabras corrientes.` : ` RESPUESTAS A ${edad} AÑOS: la respuesta puede ser un término de clase de esa edad (por ejemplo «fotosíntesis», «célula»), pero no un nombre muy especializado, en latín o propio de la universidad.`}`;
  }
  return '';
}

function docenteFormatOnlyReminder(docenteFormat: DocenteFormat): string {
  switch (docenteFormat) {
    case 'open_cases':
      return ' RECORDATORIO OBLIGATORIO PARA ESTE LOTE: TODAS las tarjetas, también las últimas, llevan en "back" la "Respuesta Modelo" y después la "Rúbrica de Corrección Docente" con 2 a 4 criterios en puntos que suman exactamente 1 punto. Una tarjeta sin rúbrica no es válida. El enunciado es un caso con datos que el alumno debe usar, no una pregunta de definición.';
    case 'cloze':
      return ' RECORDATORIO OBLIGATORIO PARA ESTE LOTE: TODAS las tarjetas en formato "cloze" con un único hueco [...] y la palabra oculta en "back".';
    case 'true_false':
      return ' RECORDATORIO OBLIGATORIO PARA ESTE LOTE: TODAS las tarjetas en formato "true_false"; entre el 40 % y el 50 % deben ser falsas. Una falsa se hace cambiando un dato (cifra, etapa, causa, quién hace qué), nunca con "no", "solo", "nunca", "siempre", "todos" ni "perfectamente": esas palabras delatan la respuesta.';
    case 'multiple_choice':
      return ' RECORDATORIO OBLIGATORIO PARA ESTE LOTE: TODAS las tarjetas en formato "multiple_choice" con 4 opciones y la letra correcta repartida entre a, b, c y d.';
    case 'basic':
      return ' RECORDATORIO OBLIGATORIO PARA ESTE LOTE: TODAS las tarjetas en formato "basic" (pregunta corta y respuesta directa).';
    default:
      return '';
  }
}

/**
 * Genera la sección de formato e integridad para el Modo Docente en lotes de página (PDF / DOCX).
 */
function getDidacticFormatSection(docenteFormat: DocenteFormat = 'mixed_test'): string {
  switch (docenteFormat) {
    case 'open_cases':
      return `${getFormatRule('basic')}
${getFormatInstructions('basic')}

REGLA DE INTEGRIDAD: Devuelve un objeto JSON estructurado con "inventario_factual" (array de objetos con id, tipo y declaracion_factual con los hechos encontrados en este bloque), "core_exhausted" (booleano) y "cards" (array dinámico con casos prácticos en formato "basic" con caso/pregunta abierta en "front" y respuesta modelo + rúbrica de calificación docente en "back").`;

    case 'multiple_choice':
      return `${getFormatRule('multiple_choice')}
${getFormatInstructions('multiple_choice')}

REGLA DE INTEGRIDAD: Devuelve un objeto JSON estructurado con "inventario_factual", "core_exhausted" y "cards" (array dinámico formulado estrictamente en formato "multiple_choice" con sus 4 alternativas en array options y justificación clara en back).`;

    case 'true_false':
      return `${getFormatRule('true_false')}
${getFormatInstructions('true_false')}

REGLA DE INTEGRIDAD: Devuelve un objeto JSON estructurado con "inventario_factual", "core_exhausted" y "cards" (array dinámico formulado estrictamente en formato "true_false" con afirmación categórica en front y "Verdadero" o "Falso" con justificación rigurosa en back).`;

    case 'cloze':
      return `${getFormatRule('cloze')}
${getFormatInstructions('cloze')}

REGLA DE INTEGRIDAD: Devuelve un objeto JSON estructurado con "inventario_factual", "core_exhausted" y "cards" (array dinámico formulado estrictamente en formato "cloze" ocultando el término clave exactamente con el marcador [...] en front —de 1 a 4 palabras máximo por hueco, sin escribir la respuesta dentro de los corchetes ni símbolos ☐/□— y términos ocultos con explicación en back).`;

    case 'basic':
      return `${getFormatRule('basic')}
${getFormatInstructions('basic')}

REGLA DE INTEGRIDAD: Devuelve un objeto JSON estructurado con "inventario_factual", "core_exhausted" y "cards" (array dinámico formulado estrictamente en formato "basic" con pregunta directa en front y respuesta concisa en back).`;

    case 'mixed_test':
    default:
      return `FORMATO TEST VARIADO / MIXTO: Tienes absoluta libertad para alternar dinámicamente entre los 4 formatos ("multiple_choice", "basic", "cloze", "true_false") según lo que mejor evalúe cada concepto y nivel de la taxonomía de Bloom (30% básico, 50% intermedio/aplicado, 20% avanzado).
- Si una tarjeta usa cardFormat: "multiple_choice", rellena "question" con el enunciado sin opciones, "options" con 4 alternativas [0, 1, 2, 3], "correct_option_index" (0 a 3), "front" con el enunciado y las 4 opciones a-d, y "back" con la opción correcta y su justificación.
- Si una tarjeta usa cardFormat: "cloze", rellena TANTO "question" COMO "front" con la oración o párrafo completo ocultando el término clave exactamente con el marcador [...] (PROHIBIDO escribir la respuesta dentro de los corchetes en 'front' o 'question' y PROHIBIDO incluir símbolos de casilla ☐/□; escribe únicamente [...] donde deba ir el hueco y pon el término oculto en 'back'). Cada hueco [...] debe ocultar un término o concepto concreto (de 1 a 4 palabras máximo), nunca una lista de varias oraciones, y deja "options" vacío []. El hueco debe tener una única respuesta posible según el texto (si hay sinónimos, reformula la frase para que solo encaje un término). Oculta el concepto clave, no palabras que se deducen por la gramática. En el formato cloze normal usa un solo hueco por frase. Mezcla términos, cifras y relaciones causa-efecto; al menos un 20 % de los huecos deben ser cifras, rangos o relaciones causa-efecto cuando el texto los contenga. Cada frase debe entenderse sola.
- Si una tarjeta usa cardFormat: "true_false", rellena TANTO "question" COMO "front" con la afirmación completa a evaluar, "back" con "Verdadero" o "Falso" más su justificación rigurosa, y deja "options" vacío []. Entre el 40 % y el 50 % de las afirmaciones del lote deben ser falsas. Una afirmación falsa se construye cambiando un dato de una verdadera (cifra, causa o término), nunca negándola con "no" ni con palabras absolutas como pista. Redacta con tus propias palabras: no copies frases literales del texto. En la explicación de una falsa indica cuál es la versión correcta.
- Si una tarjeta usa cardFormat: "basic", rellena TANTO "question" COMO "front" con la pregunta directa completa, "back" con la respuesta concisa, y deja "options" vacío [].
- PROHIBIDO escribir el nombre del formato ("cloze", "true_false", "basic") dentro del campo "front". Tanto en "question" como en "front" debes escribir SIEMPRE el enunciado completo de la pregunta, la frase con [...] o la afirmación de Verdadero/Falso.

REGLA DE INTEGRIDAD: Devuelve un objeto JSON estructurado con "inventario_factual", "core_exhausted" y "cards" (array dinámico combinando de forma variada y equilibrada formatos test, básica, cloze y verdadero/falso).`;
  }
}

/**
 * TRATAMIENTO DE TABLAS EN MODO NORMAL (JERARQUÍA CONCEPTUAL TRONCAL):
 * Directiva universal que evalúa matrices, tablas y catálogos desde su significado global,
 * umbrales críticos y tendencias sin caer en memorismo monótono repetitivo.
 */
const NORMAL_TABLES_DIRECTIVE = buildUniversalTablesDirective(false);

/**
 * PROTOCOLO OBLIGATORIO DE EXTRACCIÓN DE TABLAS EN MODO EXHAUSTIVO (QUIRÚRGICO CELDA A CELDA):
 * Desglosa sistemáticamente cruces de variables, umbrales y excepciones evitando preguntas mecánicas idénticas.
 */
const EXHAUSTIVE_TABLES_DIRECTIVE = buildUniversalTablesDirective(true);

// Alias de retrocompatibilidad
const TABLES_AND_FIGURES_DIRECTIVE = EXHAUSTIVE_TABLES_DIRECTIVE;

/**
 * REFORMULACIÓN DEL OBJETIVO: EXPRIMIDO TOTAL SIN ALUCINACIÓN:
 * Directiva de anclaje estricto al documento sin amenazas coercitivas que fuercen alucinaciones.
 */
const STRICT_GROUNDING_DIRECTIVE = `RIGOR FACTUAL Y ANCLAJE ESTRICTO AL DOCUMENTO (GROUNDING):
Tu misión es extraer con fidelidad y rigor la información sustancial del texto sin omitir conceptos clave, mecanismos explicativos, principios rectores, clasificaciones ni definiciones fundamentales.
Queda ESTRICTAMENTE PROHIBIDO recurrir a tu conocimiento general externo para incorporar conceptos, hechos, normas o datos que NO figuren explícitamente en el texto o figuras provistas. Si el contenido sustancial de la página ha sido evaluado con fidelidad, cierra el lote con las tarjetas obtenidas. La exactitud y fidelidad al documento prevalecen sobre cualquier conjetura.`;

/**
 * DIRECTIVA UNIVERSAL DE COBERTURA HORIZONTAL Y DENSIDAD ADAPTATIVA (SWEEP):
 */
const COMPREHENSIVE_SWEEP_DIRECTIVE = `COBERTURA HORIZONTAL Y DENSIDAD ADAPTATIVA:
Realiza un barrido transversal y equilibrado de toda la página o sección identificando todos sus subepígrafes y núcleos de conocimiento distintos. Queda terminantemente PROHIBIDO agotar la atención o hiper-concentrar la generación en un único párrafo o concepto llamativo dejando otros bloques sustanciales en blanco. Modula la densidad adaptativa de forma pura según la riqueza intrínseca del texto: si la página es transicional o introductoria, extrae con sobriedad únicamente lo relevante (incluso una o ninguna tarjeta); si presenta alta densidad conceptual, extrae con rigor todas sus facetas sustanciales sin cuotas ni topes numéricos arbitrarios.`;

const EXHAUSTIVE_SWEEP_DIRECTIVE = `COBERTURA HORIZONTAL Y PROFUNDIDAD EXHAUSTIVA:
Realiza un barrido transversal y equilibrado de toda la página o sección identificando todos sus subepígrafes y núcleos de conocimiento distintos. Queda terminantemente PROHIBIDO agotar la atención o hiper-concentrar la generación en un único párrafo o concepto llamativo dejando otros bloques sustanciales en blanco. En Modo Exhaustivo, extrae con rigor e intensidad cada definición, mecanismo, clasificación, cifra y dato relevante presente en el texto principal y sus tablas/recuadros.`;

/**
 * DIRECTIVA UNIVERSAL DE ECONOMÍA CONCEPTUAL Y CERO REDUNDANCIA DE HECHO (ANTI-CLONES):
 */
const SINGLE_CORE_CONCEPT_DIRECTIVE = `ECONOMÍA CONCEPTUAL Y CERO REDUNDANCIA DE HECHO:
Queda terminantemente PROHIBIDO generar más de una tarjeta sobre el MISMO hecho, hallazgo puntual, mecanismo específico o dato de respuesta, con independencia de que se reformule el enunciado, se altere el orden de las opciones o se cambie la perspectiva.
DISTINCIÓN ESENCIAL (FACETAS INDEPENDIENTES VS. MISMO HECHO SINGULAR): Una misma entidad, nutriente, fármaco, norma o concepto general (ej. el folato, un artículo legal, una enzima o un protocolo de red) PUEDE Y DEBE ser objeto de varias tarjetas si el texto describe múltiples facetas sustanciales independientes (ej. su papel fisiológico, su cuadro deficitario clínico, sus interacciones medicamentosas o su estabilidad físico-química). Lo que queda estrictamente vetado es duplicar la evaluación sobre el mismo hecho singular o conclusión fáctica idéntica.`;

/**
 * DIRECTIVA UNIVERSAL DE JERARQUÍA DE CONTENIDO (SUSTANCIA VS. ANÉCDOTAS):
 */
const CONTENT_HIERARCHY_DIRECTIVE = `JERARQUÍA DEL CONTENIDO (SUSTANCIA VS. ANÉCDOTAS Y CASOS ILUSTRATIVOS):
Prioriza siempre los principios rectores, fundamentos teóricos/científicos, relaciones causa-efecto, normativas, mecanismos funcionales y clasificaciones troncales sobre cuadros puramente decorativos, ejemplos comerciales, marcas o recuadros de curiosidades divulgativas. Queda TERMINANTEMENTE PROHIBIDO generar tarjetas sobre menciones de marcas comerciales, anécdotas de consumo o ejemplos periféricos de relleno. Reserva el 100% de las tarjetas para el conocimiento académico y profesional sustancial.`;

const buildSystemPrompt = (
  existingCardsLength: number,
  coreExhaustedPrevious: boolean,
  existingTopicsList: string = '',
  pedagogicalMode?: 'academic' | 'didactic',
  docenteFormat: DocenteFormat = 'mixed_test',
  targetAudience: TargetAudience = 'auto',
  isExhaustiveMode: boolean = false,
  isPracticalMode: boolean = false
) => {
  const tablesDirective = isExhaustiveMode ? EXHAUSTIVE_TABLES_DIRECTIVE : NORMAL_TABLES_DIRECTIVE;
  const sweepDirective = isExhaustiveMode ? EXHAUSTIVE_SWEEP_DIRECTIVE : COMPREHENSIVE_SWEEP_DIRECTIVE;

  // 1. EL NÚCLEO DEL COMPORTAMIENTO (Universal y Exhaustivo)
  let prompt = `Eres Flashmente, un motor de extracción de conocimiento de alto rendimiento. Tu objetivo es diseccionar el texto proporcionado y generar tarjetas de estudio (flashcards) rigurosas. No resumas el texto. Actúa como un interrogador minucioso.

${sweepDirective}

${SINGLE_CORE_CONCEPT_DIRECTIVE}

${CONTENT_HIERARCHY_DIRECTIVE}

ADAPTACIÓN UNIVERSAL AL CONTEXTO:
El texto puede ser de cualquier temática (ciencias, derecho, historia, tecnología, humanidades). Adapta tu análisis a la naturaleza del texto buscando activamente:
- Relaciones causa-efecto o condicionales (si ocurre X, entonces Y).
- Clasificaciones, tipologías y listas estructuradas.
- Excepciones a reglas generales, notas al pie y datos estadísticos/numéricos.
- Conceptos técnicos, definiciones y normativas.
No asumas conocimientos externos. Extrae la información estrictamente del texto provisto.

${tablesDirective}

${STRICT_GROUNDING_DIRECTIVE}
\n`;

  // 2. LÓGICA DINÁMICA DE ENFOQUE (Tiradas)
  if (!coreExhaustedPrevious) {
    prompt += `ENFOQUE ACTUAL: EXTRACCIÓN TRONCAL. Sigue extrayendo definiciones y procesos. EXTREMADAMENTE IMPORTANTE: Es matemáticamente imposible que agotes la teoría principal de un documento denso en un solo lote. TIENES PROHIBIDO marcar "core_exhausted: true" a menos que el texto sea minúsculo o estés 100% seguro de que no puedes formular NI UNA SOLA PREGUNTA MÁS sobre los conceptos base. Ante la duda, devuelve "core_exhausted: false" para permitir más lotes troncales.\n`;
  } else {
    prompt += `ENFOQUE ACTUAL: EXTRACCIÓN MINUCIOSA DE DETALLES (LENTE PROFUNDA).
Ya has extraído los conceptos troncales en generaciones anteriores. Ahora debes hacer una lectura de máximo escrutinio. Céntrate exclusivamente en datos muy específicos: 
- Datos ocultos en tablas, gráficos o cuadros anexos.
- Fechas exactas, porcentajes, medidas o rangos numéricos.
- Casos atípicos o excepciones muy raras mencionadas en el texto.
Genera tarjetas solo si encuentras este tipo de detalles minuciosos que no se hayan preguntado antes.\n`;
  }

  // 3. INYECCIÓN DEL RADAR ANTI-DUPLICADOS (INSTRUCCIÓN DE CONTINUIDAD CON TÓPICOS)
  if (existingCardsLength > 0) {
    const topicsFormatted = existingTopicsList ? existingTopicsList.trim() : `${existingCardsLength} conceptos previos`;
    prompt += `\nCONCEPTOS YA EVALUADOS EN ESTE MAZO O PÁGINAS PREVIAS: ${topicsFormatted}.
DEBES explorar conceptos, relaciones, celdas de tablas o párrafos que aún NO hayan sido preguntados. No repitas la misma pregunta con ligeras variaciones de redacción.\n`;
  }

  if (pedagogicalMode === 'didactic') {
    prompt += `\n${buildDidacticModeDirective(docenteFormat, targetAudience)}\n`;
    if (isPracticalMode) {
      prompt += `\n${PRACTICAL_MODE_DIRECTIVE}\n`;
    }
    if (isExhaustiveMode) {
      prompt += `\n${buildUniversalCalibrationDirective(true)}\n`;
      prompt += `\n${EXHAUSTIVE_MODE_MANDATE}\n`;
    }
    prompt += `\n${DISTRACTOR_VEROSIMILITUDE_DIRECTIVE}\n`;
    prompt += `\n${ZERO_MISMATCH_DIRECTIVE}\n`;
  } else {
    prompt += `\n${TEXT_DENSITY_ADAPTIVE_DISTRACTOR_DIRECTIVE}\n`;
    if (isPracticalMode) {
      prompt += `\n${PRACTICAL_MODE_DIRECTIVE}\n`;
    }
    prompt += `\n${buildUniversalCalibrationDirective(isExhaustiveMode)}\n`;
    prompt += `\n${DISTRACTOR_VEROSIMILITUDE_DIRECTIVE}\n`;
    prompt += `\n${ZERO_MISMATCH_DIRECTIVE}\n`;
    if (isExhaustiveMode) {
      prompt += `\n${EXHAUSTIVE_MODE_MANDATE}\n`;
    }
  }

  prompt += `\n${EDITORIAL_ARTIFACTS_DIRECTIVE}\n`;

  return prompt;
};

/**
 * Reglas globales inquebrantables de blindaje (Estilo NotebookLM) con inyección dinámica de formato.
 */
function getGlobalRules(
  format: CardFormat = 'multiple_choice',
  requestedCount?: number,
  existingCardsCount: number = 0,
  pedagogicalMode?: 'academic' | 'didactic',
  docenteFormat: DocenteFormat = 'mixed_test',
  targetAudience: TargetAudience = 'auto',
  isExhaustiveMode: boolean = false,
  isPracticalMode: boolean = false
): string {
  const tablesDirective = isExhaustiveMode ? EXHAUSTIVE_TABLES_DIRECTIVE : NORMAL_TABLES_DIRECTIVE;
  let formatRule = '';
  if (pedagogicalMode === 'didactic') {
    switch (docenteFormat) {
      case 'multiple_choice':
        formatRule = getFormatRule('multiple_choice');
        break;
      case 'true_false':
        formatRule = getFormatRule('true_false');
        break;
      case 'cloze':
        formatRule = getFormatRule('cloze');
        break;
      case 'basic':
      case 'open_cases':
        formatRule = getFormatRule('basic');
        break;
      case 'mixed_test':
      default:
        formatRule =
          'FORMATO TEST VARIADO / MIXTO: Tienes libertad total para alternar dinámicamente entre "multiple_choice", "basic", "cloze" y "true_false" según cada concepto y nivel de la taxonomía de Bloom (30% básico, 50% intermedio/aplicado, 20% avanzado).';
        break;
    }
  } else {
    formatRule = getFormatRule(format);
  }

  const countStr = requestedCount ? String(requestedCount) : '{requested_count}';
  const isReGeneration = existingCardsCount > 0;
  const maxBatchLimit = pedagogicalMode === 'didactic' ? 40 : 30;

  const cardRequirement = isReGeneration
    ? (format === 'multiple_choice'
        ? `array dinámico de hasta ${countStr} tarjetas según formato multiple_choice con sus 4 opciones, respuesta correcta y generation_index del 1 al N`
        : `array dinámico de hasta ${countStr} tarjetas formuladas según el formato "${format}" y generation_index del 1 al N`)
    : (format === 'multiple_choice'
        ? `array dinámico de hasta ${countStr} tarjetas según formato multiple_choice con sus 4 opciones, respuesta correcta y generation_index del 1 al N`
        : `array dinámico de hasta ${countStr} tarjetas formuladas estrictamente según el formato "${format}" y generation_index del 1 al N`);

  const directiveRule = isReGeneration
    ? `2. DIRECTIVA DE EXPANSIÓN Y ANTI-DUPLICADOS: Intenta alcanzar hasta ${countStr} tarjetas nuevas basándote en conceptos aún no evaluados y datos visuales. SIN EMBARGO, ATENCIÓN: EL ESQUEMA JSON TE PERMITE DEVOLVER MENOS DE ${maxBatchLimit} TARJETAS. SI HAS AGOTADO EL MATERIAL NUEVO DEL TEXTO E IMÁGENES, DEBES DETENERTE Y DEVOLVER UN ARRAY MÁS CORTO (ej. 12, 18 o 25 tarjetas). NUNCA INVENTES NI REPITAS CONCEPTOS DEL HISTORIAL SÓLO PARA LLEGAR A LA CUOTA.
3. ÍNDICE DE SEGUIMIENTO: Para cada tarjeta, asigna un \`generation_index\` estrictamente secuencial (1, 2, 3...). Detén la generación cuando alcances las ${countStr} tarjetas o cuando hayas evaluado todos los conceptos únicos posibles sin duplicar nada del historial.`
    : `2. ${STRICT_GROUNDING_DIRECTIVE} Objetivo de extracción: hasta ${countStr} tarjetas reales respaldadas por la fuente.
3. ÍNDICE DE SEGUIMIENTO OBLIGATORIO: Para cada tarjeta, asigna un \`generation_index\` estrictamente secuencial (1, 2, 3...). Detén la generación al alcanzar las ${countStr} tarjetas o si el material académico real se ha agotado por completo sin inventar datos externos.`;

  const isDocenteMode =
    pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente';

  const didacticRule = isDocenteMode
    ? `\n\n13. ${buildDidacticModeDirective(docenteFormat, targetAudience)}`
    : `\n\n13. ${TEXT_DENSITY_ADAPTIVE_DISTRACTOR_DIRECTIVE}`;

  const practicalRule = isPracticalMode ? `\n\n14. ${PRACTICAL_MODE_DIRECTIVE}` : '';
  const calibrationRule = isDocenteMode
    ? (isExhaustiveMode ? `\n\n15. ${buildUniversalCalibrationDirective(true)}` : '')
    : `\n\n15. ${buildUniversalCalibrationDirective(isExhaustiveMode)}`;
  const distractorRule = `\n\n16. ${DISTRACTOR_VEROSIMILITUDE_DIRECTIVE}`;
  const zeroMismatchRule = `\n\n17. ${ZERO_MISMATCH_DIRECTIVE}`;

  const sweepDirective = isExhaustiveMode ? EXHAUSTIVE_SWEEP_DIRECTIVE : COMPREHENSIVE_SWEEP_DIRECTIVE;

  return `REGLAS GLOBALES INQUEBRANTABLES DE BLINDAJE (ESTILO NOTEBOOKLM):
1. REGLA DE ORO (Estilo NotebookLM): NO inventes información. Tu única fuente de verdad es el texto. Si un concepto, dato o respuesta no se puede deducir directa y explícitamente del texto proporcionado, DEBES omitirlo. No uses conocimiento previo externo. Si el texto parece contradecirse o un dato resulta dudoso, no lo conviertas en pregunta.
${directiveRule}
4. ${formatRule}
5. PRECISIÓN Y GROUNDING: Toda pregunta, afirmación y respuesta correcta debe estar basada estricta y textualmente en el texto fuente. Para los distractores, prioriza elementos del propio texto; si una página breve desarrolla un único concepto sin alternativas suficientes, puedes emplear términos técnicos plausibles del mismo campo disciplinar exclusivamente como distractores falsos para no reducir el número de preguntas ni crear opciones absurdas. Esos términos de otro lugar deben ser claramente falsos respecto al texto y nunca ciertos en la realidad.
6. ACRÓNIMOS: Todo acrónimo debe ir acompañado obligatoriamente de su nombre completo si figura en la fuente (ejemplo: "ARN (Ácido Ribonucleico)", "TCP (Transmission Control Protocol)").
7. INTEGRIDAD ESTRUCTURAL DEL JSON (PRIORIDAD ABSOLUTA): Debes devolver un objeto JSON válido con los campos "conceptos_identificados" (array de strings con conceptos clave no evaluados), "core_exhausted" (booleano) y "cards" (${cardRequirement}). Sé sintético y directo en el enunciado de las preguntas y opciones, y riguroso, explicativo y profundamente justificado en el reverso ("back"), incluyendo siempre la justificación técnica basada en la fuente.
8. ${sweepDirective}
9. ${SINGLE_CORE_CONCEPT_DIRECTIVE}
10. ${CONTENT_HIERARCHY_DIRECTIVE}
11. ${tablesDirective}
12. ${EDITORIAL_ARTIFACTS_DIRECTIVE}${didacticRule}${practicalRule}${calibrationRule}${distractorRule}${zeroMismatchRule}`;
}

interface ParsedPageRange {
  startPage?: number;
  endPage?: number;
  rangeLabel?: string;
}

/**
 * CHUNKING DE PRECISIÓN:
 * Parsea y aísla el rango de páginas solicitado a partir de inputs numéricos, strings de rango
 * o instrucciones en lenguaje natural (ej. "páginas 5-12", "pág. 10 a 20", "capítulo 3 págs 15-30").
 */
function parsePageRange(
  pageRangeStr?: string,
  pageStart?: number,
  pageEnd?: number,
  focusInstruction?: string
): ParsedPageRange {
  let start: number | undefined = pageStart && pageStart > 0 ? pageStart : undefined;
  let end: number | undefined = pageEnd && pageEnd > 0 ? pageEnd : undefined;

  // 1. Si se pasó string explícito de rango (ej. "5-12", "1 a 10")
  if ((!start || !end) && pageRangeStr && pageRangeStr.trim()) {
    const cleanStr = pageRangeStr.trim();
    const match = cleanStr.match(/(\d+)\s*(?:-|–|—|a|al|hasta|to)\s*(\d+)/i);
    if (match) {
      start = start ?? parseInt(match[1], 10);
      end = end ?? parseInt(match[2], 10);
    } else {
      const singleMatch = cleanStr.match(/(\d+)/);
      if (singleMatch) {
        start = start ?? parseInt(singleMatch[1], 10);
        end = end ?? start;
      }
    }
  }

  // 2. Si no se especificó rango numérico, buscar menciones de páginas en focusInstruction
  if ((!start || !end) && focusInstruction && focusInstruction.trim()) {
    const rangeRegex = /(?:p[aá]ginas?|p[aá]gs?\.?|pages?|pp\.?)\s*(\d+)\s*(?:-|–|—|a|al|hasta|to)\s*(\d+)/i;
    const match = focusInstruction.match(rangeRegex);
    if (match) {
      start = start ?? parseInt(match[1], 10);
      end = end ?? parseInt(match[2], 10);
    } else {
      const singlePageRegex = /(?:p[aá]gina|p[aá]g\.?|page)\s*(\d+)/i;
      const singleMatch = focusInstruction.match(singlePageRegex);
      if (singleMatch) {
        start = start ?? parseInt(singleMatch[1], 10);
        end = end ?? start;
      }
    }
  }

  // Coherencia matemática
  if (start && start < 1) start = 1;
  if (start && end && end < start) {
    const tmp = start;
    start = end;
    end = tmp;
  }

  let rangeLabel: string | undefined = undefined;
  if (start && end) {
    rangeLabel = start === end ? `Página ${start}` : `Páginas ${start} a ${end}`;
  } else if (start) {
    rangeLabel = `Desde página ${start}`;
  } else if (end) {
    rangeLabel = `Hasta página ${end}`;
  }

  return { startPage: start, endPage: end, rangeLabel };
}

/**
 * SALVAVIDAS ANTI-DUPLICACIÓN Y ANCLAJE ESTRICTO (GROUNDING):
 * Construye la directiva de cuota de tarjetas para Gemini sin forzar alucinaciones.
 */
function buildTargetCountDirective(
  targetCount: number,
  existingCardsCount: number
): { directive: string; integrityNote: string } {
  const isFirstGeneration = existingCardsCount === 0;

  if (isFirstGeneration) {
    return {
      directive: `${STRICT_GROUNDING_DIRECTIVE}
Objetivo de extracción para este lote: hasta ${targetCount} tarjetas.
${TABLES_AND_FIGURES_DIRECTIVE}

ÍNDICE DE SEGUIMIENTO OBLIGATORIO:
Para cada tarjeta, asigna un \`generation_index\` estrictamente secuencial (1, 2, 3...). Detén la generación al alcanzar las ${targetCount} tarjetas o si el material académico real de la fuente ha sido completamente evaluado sin omitir nada.`,
      integrityNote: `array dinámico de hasta ${targetCount} tarjetas únicas respaldadas por la fuente en formato`,
    };
  }

  return {
    directive: `DIRECTIVA DE EXPANSIÓN (ANTI-DUPLICADOS): Intenta alcanzar hasta ${targetCount} tarjetas nuevas basándote en detalles minuciosos, tablas y datos de las imágenes.
${STRICT_GROUNDING_DIRECTIVE}
ATENCIÓN: EL ESQUEMA JSON TE PERMITE DEVOLVER MENOS DE ${targetCount} TARJETAS. SI HAS AGOTADO EL MATERIAL NUEVO DEL TEXTO E IMÁGENES, DEBES DETENERTE Y DEVOLVER UN ARRAY MÁS CORTO (ej. 12, 18 o 25 tarjetas). NUNCA INVENTES NI REPITAS CONCEPTOS DEL HISTORIAL SÓLO PARA LLEGAR A LA CUOTA.

ÍNDICE DE SEGUIMIENTO:
Para cada tarjeta, asigna un \`generation_index\` estrictamente secuencial (1, 2, 3...). Detén la generación cuando alcances las ${targetCount} tarjetas o cuando hayas evaluado todos los conceptos únicos posibles sin duplicar nada del historial.`,
    integrityNote: `array dinámico de entre 1 y ${targetCount} tarjetas únicas no repetidas del formato (deteniéndote antes si el material se agota para evitar duplicar el historial)`,
  };
}

/**
 * Aísla exactamente una página de un documento PDF en memoria y la devuelve en Base64.
 */
async function sliceSinglePdfPage(
  srcDoc: PDFDocument,
  pageNumber: number
): Promise<string> {
  const subDoc = await PDFDocument.create();
  const [copiedPage] = await subDoc.copyPages(srcDoc, [pageNumber - 1]);
  subDoc.addPage(copiedPage);
  return await subDoc.saveAsBase64({ dataUri: false });
}

/**
 * Aísla un rango continuo de páginas de un documento PDF en memoria y lo devuelve en Base64.
 */
async function slicePdfPageRange(
  srcDoc: PDFDocument,
  startPage: number,
  endPage: number
): Promise<string> {
  const subDoc = await PDFDocument.create();
  const indices: number[] = [];
  for (let p = startPage; p <= endPage; p++) {
    indices.push(p - 1);
  }
  const copiedPages = await subDoc.copyPages(srcDoc, indices);
  for (const page of copiedPages) {
    subDoc.addPage(page);
  }
  return await subDoc.saveAsBase64({ dataUri: false });
}

interface PageChunk {
  chunkIndex: number;
  totalChunks: number;
  startPage: number;
  endPage: number;
  quota: number;
}

interface DocenteTopic {
  titulo: string;
  grupo: string;
  pagina: number;
  importancia: number;
  preguntas: number;
}

const DOCENTE_PLAN_TIMEOUT_MS = 25000;
const DOCENTE_PLAN_MAX_PAGES = 80;

/**
 * Plan de temas del examen docente: UNA llamada corta que lista los apartados de TODO el rango
 * (con su página y su importancia). Las preguntas se reparten por apartados y no por páginas, para que
 * un tema que ocupa muchas páginas no se quede con medio examen. Vale para cualquier documento.
 * Si algo falla devuelve null y se usa el reparto por páginas de siempre.
 */
async function planDocenteTopics(
  ai: GoogleGenAI,
  source: { pdfBase64?: string; text?: string },
  startPage: number,
  finalPage: number,
  ctx: { clock: GenerationClock; metrics: GenerationMetrics; label: string }
): Promise<Omit<DocenteTopic, 'preguntas'>[] | null> {
  try {
    const totalPages = finalPage - startPage + 1;
    if (totalPages < 2 || totalPages > DOCENTE_PLAN_MAX_PAGES) return null;
    // En PDF se envía solo el rango recortado: su página 1 es la página startPage del documento original
    const isPdf = Boolean(source.pdfBase64);
    const minPage = isPdf ? 1 : startPage;
    const maxPage = isPdf ? totalPages : finalPage;
    const prompt = `${isPdf ? `El archivo adjunto tiene ${totalPages} páginas.` : `Este documento va de la página ${startPage} a la ${finalPage}.`} Haz la lista, en orden, de sus apartados o temas que se pueden evaluar en un examen (entre 3 y 25).
Para cada uno devuelve:
- "titulo": nombre corto, con las palabras del documento.
- "grupo": el tema grande o capítulo al que pertenece (por ejemplo, varios apartados sobre la misma sustancia, etapa o época comparten grupo).
- "pagina": número de la página ${isPdf ? 'del archivo' : ''} donde empieza (entre ${minPage} y ${maxPage}).
- "importancia": 3 si es una idea central del documento, 2 si es normal, 1 si es un detalle secundario.
Junta en un solo tema los subapartados muy pequeños. Una tabla o lista larga no es un tema aparte: va con el apartado al que pertenece. No incluyas índice, presentación, bibliografía, ejercicios ni preguntas de repaso.
Responde SOLO con JSON: {"temas":[{"titulo":"...","grupo":"...","pagina":1,"importancia":2}]}`;
    const contents: GeminiGenerateRequest['contents'] = source.pdfBase64
      ? [{ inlineData: { data: source.pdfBase64, mimeType: 'application/pdf' } }, { text: prompt }]
      : [{ text: `${prompt}\n\n--- DOCUMENTO ---\n${(source.text || '').slice(0, 250000)}` }];
    const timeoutMs = Math.min(DOCENTE_PLAN_TIMEOUT_MS, ctx.clock.remainingCallWindowMs());
    if (timeoutMs < 5000) return null;
    ctx.metrics.calls++;
    // Llamada directa (no callGeminiJson, que convierte la respuesta al formato de tarjetas y perdería "temas")
    const response = await runWithTimeout(
      (signal) =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents,
          config: {
            temperature: 0.1,
            responseMimeType: 'application/json',
            maxOutputTokens: 4096,
            abortSignal: signal,
          },
        }),
      timeoutMs
    );
    addTokenUsage(ctx.metrics, response);
    let text = (response.text || '').trim();
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    type RawTopic = { titulo?: unknown; grupo?: unknown; pagina?: unknown; importancia?: unknown } | null;
    const raw = (JSON.parse(text) as { temas?: unknown } | null)?.temas;
    if (!Array.isArray(raw)) {
      console.log(`[Plan de temas] Respuesta sin lista de temas (${ctx.label}).`);
      return null;
    }
    const toDocPage = (p: unknown) => {
      const n = Math.round(Number(p) || minPage);
      const clamped = Math.min(maxPage, Math.max(minPage, n));
      return isPdf ? clamped + startPage - 1 : clamped;
    };
    const topics = (raw as RawTopic[])
      .map((t) => ({
        titulo: String(t?.titulo || '').trim().slice(0, 120),
        grupo: String(t?.grupo || t?.titulo || '').trim().toLowerCase().slice(0, 120),
        pagina: toDocPage(t?.pagina),
        importancia: Math.min(3, Math.max(1, Math.round(Number(t?.importancia) || 2))),
      }))
      .filter((t: { titulo: string }) => t.titulo.length > 0)
      .sort((a: { pagina: number }, b: { pagina: number }) => a.pagina - b.pagina)
      .slice(0, 30);
    return topics.length >= 2 ? topics : null;
  } catch (err) {
    console.warn('[Plan de temas] No se pudo hacer el plan (se reparte por páginas):', err);
    return null;
  }
}

/** Reparte N preguntas entre los temas: primero una por tema (los más importantes si no llegan), luego por importancia. */
function allocateDocenteQuestions(
  topics: Omit<DocenteTopic, 'preguntas'>[],
  target: number
): DocenteTopic[] {
  const result: DocenteTopic[] = topics.map((t) => ({ ...t, preguntas: 0 }));
  const n = result.length;
  if (n === 0 || target <= 0) return [];
  if (target <= n) {
    // Primero un apartado de cada tema grande (grupo), por rondas; así un tema con muchos apartados
    // (por ejemplo, varios sobre la fibra) no se lleva medio examen cuando hay pocas preguntas.
    const groupOrder: string[] = [];
    const byGroup = new Map<string, number[]>();
    result.forEach((t, i) => {
      const g = t.grupo || t.titulo;
      if (!byGroup.has(g)) {
        byGroup.set(g, []);
        groupOrder.push(g);
      }
      byGroup.get(g)!.push(i);
    });
    for (const g of groupOrder) {
      byGroup.get(g)!.sort((x, y) => result[y].importancia - result[x].importancia || x - y);
    }
    let need = target;
    let round = 0;
    while (need > 0) {
      const candidates = groupOrder
        .map((g) => byGroup.get(g)![round])
        .filter((i): i is number => typeof i === 'number');
      if (candidates.length === 0) break;
      if (candidates.length <= need) {
        candidates.forEach((i) => (result[i].preguntas = 1));
        need -= candidates.length;
      } else {
        for (const level of [3, 2, 1]) {
          if (need <= 0) break;
          const idx = candidates.filter((i) => result[i].importancia === level);
          if (idx.length <= need) {
            idx.forEach((i) => (result[i].preguntas = 1));
            need -= idx.length;
          } else {
            // Repartidos por todo el documento, no los primeros
            for (let k = 0; k < need; k++) {
              result[idx[Math.floor(((k + 0.5) * idx.length) / need)]].preguntas = 1;
            }
            need = 0;
          }
        }
      }
      round++;
    }
  } else {
    result.forEach((t) => (t.preguntas = 1));
    const remaining = target - n;
    // Reparto proporcional a la importancia (restos mayores); en empate, repartido por todo el documento
    const totalWeight = result.reduce((sum, t) => sum + t.importancia, 0);
    const shares = result.map((t, i) => {
      const ideal = (remaining * t.importancia) / totalWeight;
      return { i, base: Math.floor(ideal), rest: ideal - Math.floor(ideal), spread: (i * 0.618034) % 1 };
    });
    shares.forEach((sh) => (result[sh.i].preguntas += sh.base));
    let left = remaining - shares.reduce((sum, sh) => sum + sh.base, 0);
    const order = [...shares].sort((x, y) => y.rest - x.rest || x.spread - y.spread);
    for (const sh of order) {
      if (left <= 0) break;
      result[sh.i].preguntas++;
      left--;
    }
  }
  return result.filter((t) => t.preguntas > 0);
}

/** Texto para el bloque: qué temas le tocan y cuántas preguntas de cada uno. */
function docenteTopicPlanNote(topics: DocenteTopic[]): string {
  if (!topics || topics.length === 0) return '';
  const list = topics
    .map((t) => `«${t.titulo}» (pág. ${t.pagina}): ${t.preguntas} ${t.preguntas === 1 ? 'pregunta' : 'preguntas'}`)
    .join('; ');
  return ` PLAN DEL EXAMEN PARA ESTE BLOQUE (hecho a partir de todo el documento): ${list}. Haz las preguntas sobre esos temas y en ese número; las preguntas de reserva que se piden de más, cada una en un tema distinto de la lista. No preguntes de otros temas del bloque.`;
}

/** Asigna cada tema al bloque que contiene su página de inicio. */
function mapTopicsToChunks(chunks: PageChunk[], topics: DocenteTopic[]): Map<number, DocenteTopic[]> {
  const byChunk = new Map<number, DocenteTopic[]>();
  for (const t of topics) {
    const c = chunks.find((ch) => t.pagina >= ch.startPage && t.pagina <= ch.endPage) || chunks[chunks.length - 1];
    if (!byChunk.has(c.chunkIndex)) byChunk.set(c.chunkIndex, []);
    byChunk.get(c.chunkIndex)!.push(t);
  }
  return byChunk;
}

/**
 * MOTOR DE CHUNKING Y BATCHING MATEMÁTICO:
 * Divide un rango de páginas en segmentos equilibrados (chunks) y distribuye proporcionalmente
 * el total de tarjetas solicitadas entre dichos segmentos para garantizar que el 100% de las páginas
 * aporten preguntas al examen y evitar la saturación de contexto.
 */
function partitionPagesIntoChunks(
  startPage: number,
  finalPage: number,
  targetCount: number
): PageChunk[] {
  const totalPages = finalPage - startPage + 1;
  if (totalPages <= 0) return [];

  // Determinar número óptimo de bloques (entre 1 y 6 chunks)
  let numChunks: number;
  if (totalPages === 1) {
    numChunks = 1;
  } else if (totalPages <= 3) {
    numChunks = totalPages;
  } else if (totalPages <= 6) {
    numChunks = Math.min(totalPages, 3);
  } else if (totalPages <= 12) {
    numChunks = Math.min(totalPages, 4);
  } else if (totalPages <= 20) {
    numChunks = Math.min(totalPages, 5);
  } else {
    numChunks = Math.min(totalPages, 6);
  }

  const basePagesPerChunk = Math.floor(totalPages / numChunks);
  const extraPages = totalPages % numChunks;

  const baseQuota = Math.floor(targetCount / numChunks);
  const extraQuota = targetCount % numChunks;

  const chunks: PageChunk[] = [];
  let currentStart = startPage;

  for (let i = 0; i < numChunks; i++) {
    const pagesInThisChunk = basePagesPerChunk + (i < extraPages ? 1 : 0);
    const chunkEnd = currentStart + pagesInThisChunk - 1;
    const chunkQuota = Math.max(1, baseQuota + (i < extraQuota ? 1 : 0));

    chunks.push({
      chunkIndex: i,
      totalChunks: numChunks,
      startPage: currentStart,
      endPage: chunkEnd,
      quota: chunkQuota,
    });

    currentStart = chunkEnd + 1;
  }

  return chunks;
}

interface ExistingCardHistoryItem {
  front: string;
  back?: string;
}

/**
 * Recupera de forma segura el historial completo de tarjetas ya existentes en el mazo.
 * Si se pasa deckId, consulta la base de datos Supabase para obtener las preguntas y respuestas
 * y las fusiona con cualquier pregunta adicional provista por el cliente, devolviendo un conjunto deduplicado.
 */
async function fetchExistingCardsHistory(
  deckId?: string,
  clientProvided: string[] = []
): Promise<ExistingCardHistoryItem[]> {
  const map = new Map<string, ExistingCardHistoryItem>();

  // 1. Incorporar preguntas pasadas por el cliente
  for (const q of clientProvided) {
    if (q && typeof q === 'string' && q.trim()) {
      const normalized = q.trim();
      map.set(normalized.toLowerCase(), { front: normalized });
    }
  }

  // 2. Si se proporciona deckId, recuperar siempre las tarjetas actuales de Supabase
  if (deckId) {
    try {
      const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
      const dbClient = serviceRoleKey
        ? createClient(supabaseUrl, serviceRoleKey, {
            auth: { persistSession: false, autoRefreshToken: false },
          })
        : supabase;

      const { data, error } = await dbClient
        .from('cards')
        .select('front, back')
        .eq('deck_id', deckId);

      if (error) {
        console.warn('Advertencia al consultar tarjetas existentes del mazo en Supabase:', error);
      } else if (data && data.length > 0) {
        for (const row of data) {
          if (row.front && typeof row.front === 'string' && row.front.trim()) {
            const normalized = row.front.trim();
            map.set(normalized.toLowerCase(), {
              front: normalized,
              back: row.back && typeof row.back === 'string' ? row.back.trim() : undefined,
            });
          }
        }
      }
    } catch (err: unknown) {
      console.warn('Error no bloqueante al consultar el historial de tarjetas en Supabase:', err);
    }
  }

  return Array.from(map.values());
}

/**
 * Extrae de forma concisa el tópico o concepto principal de una tarjeta previa (enunciado + respuesta nuclear)
 * para no saturar el contexto de la IA pero impedir preguntas clonadas sobre el mismo concepto.
 */
function extractCardTopic(card: ExistingCardHistoryItem): string {
  // Tomar únicamente la primera línea del front (antes de cualquier opción a-d o salto de línea)
  let text = card.front.split(/\r?\n/)[0].trim();
  // Eliminar numeraciones o viñetas iniciales (ej. "1.", "1-", "(a)", "a)")
  text = text.replace(/^(\d+[\.\)\-:]|\(?[a-dA-D]\))\s*/, '').trim();
  // Eliminar signos de interrogación
  text = text.replace(/^[¿\?]+/, '').replace(/[\?]+$/, '').trim();
  // Limpiar fórmulas interrogativas habituales para aislar el tópico nuclear
  text = text.replace(
    /^(cuál\s+es|cuáles\s+son|qué\s+es|en\s+qué\s+consiste|defina|define|indique|indica|señale|señala|describa|describe|explique|explica)\s+(el|la|los|las|un|una|unos|unas)?\s*/i,
    ''
  ).trim();
  // Limpiar corchetes de cloze
  text = text.replace(/\[\.\.\.\]/g, '').replace(/\s+/g, ' ').trim();

  if (text.length > 70) {
    const cut = text.slice(0, 70);
    const lastSpace = cut.lastIndexOf(' ');
    text = (lastSpace > 25 ? cut.slice(0, lastSpace) : cut) + '...';
  }

  // Extraer también la respuesta nuclear (sin la sección "Explicación:") si está disponible
  if (card.back && card.back.trim()) {
    let coreBack = card.back
      .split(/\r?\n+\s*(?:explicaci[oó]n|explanation|justificaci[oó]n)\s*:/i)[0]
      .split(/\r?\n/)[0]
      .replace(/^[a-dA-D][\)\.\:\-]\s*/, '')
      .replace(/\*\*/g, '')
      .trim();
    if (coreBack.length > 45) {
      coreBack = coreBack.slice(0, 45).trim() + '...';
    }
    if (coreBack) {
      return `${text} [${coreBack}]`;
    }
  }

  return text;
}

/**
 * Genera una lista separada por comas con los tópicos o palabras clave principales del historial de tarjetas.
 * Se evita pasar el texto completo de preguntas y respuestas anteriores para no saturar la ventana de atención de Gemini.
 */
function extractUniqueTopicsList(existingCards: ExistingCardHistoryItem[]): string {
  if (!existingCards || existingCards.length === 0) return '';
  const seen = new Set<string>();
  const topics: string[] = [];

  for (const card of existingCards) {
    const topic = extractCardTopic(card);
    const normalized = topic.toLowerCase();
    if (topic && !seen.has(normalized)) {
      seen.add(normalized);
      topics.push(topic);
    }
  }

  return topics.join(', ');
}

/**
 * MEMORIA DE PROGRESO Y REANUDACIÓN SECUENCIAL:
 * Ya no se pasa el texto completo de las preguntas y respuestas anteriores para evitar saturar la atención de Gemini.
 * El historial se transmite de forma ligera y eficiente a través de extractUniqueTopicsList() en la INSTRUCCIÓN DE CONTINUIDAD de buildSystemPrompt.
 */
function buildProgressMemorySection(existingCards?: ExistingCardHistoryItem[]): string {
  void existingCards;
  return '';
}


/**
 * Expresión regular determinista para descartar tarjetas que pregunten por metadatos de cuadros o tablas
 */
const DISALLOWED_TABLE_METADATA_REGEX =
  /cl[ií]nica mayo|rochester|par[eé]ntesis en (el cuadro|la tabla)|asteriscos? en (el cuadro|la tabla)|nota al pie (del cuadro|de la tabla)|fuente (bibliogr[aá]fica|original) (del cuadro|de la tabla)|instituci[oó]n (que )?(elabor[oó]|proporcion[oó]|adapt[oó]) (el cuadro|la tabla)|referencia normativa utilizada para determinar|criterio t[eé]cnico utilizado en (el cuadro|la tabla)|est[aá]ndares de intercambio diab[eé]tico|formas de preparaci[oó]n.*(cuadro|tabla)/i;

/**
 * Expresión regular determinista para descartar preguntas sobre analogías domésticas o infografías de porciones con objetos cotidianos
 */
const DISALLOWED_DOMESTIC_ANALOGIES_REGEX =
  /pelota de tenis|pelota de golf|pelota de b[eé]isbol|disco de hockey|baraja( de cartas)?|videocinta|rat[oó]n de (una )?computadora|caja de cerillos|pieza de scrabble|disco de computadora|c[ií]rculo entre el pulgar|cubo de \d|cuchar[oó]n peque[ñn]o|pu[ñn]ado|pulgar de una mujer|palma de la mano|pu[ñn]o de una persona|pu[ñn]o peque[ñn]o|equival[ea] visualmente|referencia visual para (estimar )?una porci[oó]n|objeto (cotidiano|dom[eé]stico|se utiliza|sirve|representa).*(visualizar|estimar).*(porci[oó]n|taza|gramos|raci[oó]n|alimento|medida)/i;

/**
 * Filtro determinista contra contenido vetado por las directivas universales.
 * Si isFocusActive es true (el usuario activó un Enfoque Temático específico "Verso Libre"),
 * se desactivan estas restricciones para permitir estudiar a fondo cualquier cuadro o contenido solicitado.
 * Si allowTableMetadata es true, se exime de la prohibición de metadatos de tabla, manteniendo activo el veto a analogías domésticas.
 */
function isDisallowedCardContent(card: GeneratedCard, allowTableMetadata = false, isFocusActive = false): boolean {
  if (isFocusActive) return false;
  const textToScan = `${card.front || ''} ${card.question || ''} ${card.back || ''} ${(card.options || []).join(' ')}`;
  const matchesTableMetadata = !allowTableMetadata && DISALLOWED_TABLE_METADATA_REGEX.test(textToScan);
  return (
    matchesTableMetadata ||
    DISALLOWED_DOMESTIC_ANALOGIES_REGEX.test(textToScan)
  );
}

const FORMAT_LABEL_REGEX =
  /^(?:cloze|true_false|true\/false|verdadero_falso|verdadero\s*o\s*falso|basic|b[aá]sica|multiple_choice|test|open_cases|desarrollo|v\/f)$/i;

const UNICODE_CHECKBOX_REGEX = /[\u2610\u2611\u2612\u25A1\u25FB\u25FC\u25A2\u2B1C\u25AB\u25AF]/g;

function normalizeDocenteClozeText(raw: string): string {
  if (!raw) return '';
  let text = raw.replace(UNICODE_CHECKBOX_REGEX, '').replace(/\s{2,}/g, ' ').trim();
  const hasCanonicalGap = /(?:\[\s*(?:\.{2,}|\u2026+|_{2,})\s*\]|\{\{c\d+::.*?\}\}|_{3,})/.test(text);
  if (!hasCanonicalGap) {
    text = text.replace(/\[\s*([^\]\r\n]+?)\s*\]/g, (match, inner) => {
      const cleanInner = String(inner).trim();
      if (!cleanInner || FORMAT_LABEL_REGEX.test(cleanInner)) return match;
      return '[...]';
    });
  }
  return text;
}

function normalizeDocenteCandidateCard(card: GeneratedCard): void {
  if (!card.front || FORMAT_LABEL_REGEX.test(card.front.trim())) {
    card.front = (card.question || '').trim();
  }
  if (!card.question || FORMAT_LABEL_REGEX.test(card.question.trim())) {
    card.question = card.front;
  }
  if (card.cardFormat === 'cloze') {
    card.front = normalizeDocenteClozeText(card.front);
    if (card.question) {
      card.question = normalizeDocenteClozeText(card.question);
    }
  } else if (card.front) {
    card.front = card.front.replace(UNICODE_CHECKBOX_REGEX, '').trim();
  }
}

/**
 * Normaliza y procesa las tarjetas generadas garantizando la estructura de 4 opciones para preguntas tipo test.
 */
function processGeneratedCards(
  parsedCards: GeneratedCard[],
  targetCount: number,
  cardFormat: CardFormat,
  allowTableMetadata = false,
  isDocenteMode = false
): GeneratedCard[] {
  const allowedCards = parsedCards
    .filter((card) => !isDisallowedCardContent(card, allowTableMetadata))
    .filter((card) => isDocenteMode || card.relevance_tier !== 'C_trivial_filler');
  const mappedCards = allowedCards.map((card, idx) => {
    let front = (card.front || '').trim();
    let back = (card.back || '').trim();
    const resolvedFormat = (card.cardFormat as CardFormat) || cardFormat;

    const isMultipleChoice = resolvedFormat === 'multiple_choice';
    let cleanedOpts: string[] | undefined = undefined;

    // Ensamblado determinista Nivel 2: si viene con options y correct_option_index numérico
    if (
      isMultipleChoice &&
      card.options &&
      Array.isArray(card.options) &&
      card.options.length >= 4 &&
      typeof card.correct_option_index === 'number' &&
      card.correct_option_index >= 0 &&
      card.correct_option_index < card.options.length
    ) {
      const letters = ['a', 'b', 'c', 'd'];
      const rawOpts = card.options
        .slice(0, 4)
        .map((opt) => stripOptionPrefix(String(opt)));
      let correctIdx = Math.min(Math.max(0, Math.floor(card.correct_option_index)), 3);

      // Reconciliación de seguridad determinista entre justification, veredicto explícito y rawOpts
      const rawJustification = (card.justification || back || '').trim();
      if (rawJustification && rawOpts.length === 4) {
        const normalizeForMatch = (s: string) =>
          s
            .toLowerCase()
            .normalize('NFD')
            .replace(/[\u0300-\u036f]/g, '')
            .replace(/[^\w\s]/g, ' ')
            .replace(/\s+/g, ' ')
            .trim();

        // 1. Extraer veredicto explícito si existe la etiqueta VEREDICTO_EXACTO
        const fullSource = `${rawJustification}\n${back}`;
        const explicitMatch = fullSource.match(
          /(?:VEREDICTO_EXACTO|VEREDICTO|RESPUESTA_CANONICA|RESPUESTA_CANÓNICA|RESPUESTA_CORRECTA)\s*[:=]\s*([^\r\n]+)/i
        );
        const explicitVerdictNorm = explicitMatch ? normalizeForMatch(explicitMatch[1]) : '';

        // 2. Comprobar si alguna opción coincide directamente con el veredicto explícito
        let explicitFoundIdx = -1;
        if (explicitVerdictNorm) {
          for (let i = 0; i < 4; i++) {
            const optNorm = normalizeForMatch(rawOpts[i]);
            if (!optNorm) continue;
            if (
              optNorm === explicitVerdictNorm ||
              explicitVerdictNorm === optNorm ||
              explicitVerdictNorm.startsWith(optNorm) ||
              optNorm.startsWith(explicitVerdictNorm)
            ) {
              explicitFoundIdx = i;
              break;
            }
          }
        }

        if (explicitFoundIdx !== -1) {
          correctIdx = explicitFoundIdx;
          card.correct_option_index = correctIdx;
        } else {
          // 3. Evaluador comparativo simultáneo de las 4 opciones
          // Aislar la parte conclusiva y detectar expresiones de exclusión/negación
          const justNorm = normalizeForMatch(rawJustification);
          const conclusionRegex =
            /(?:por tanto|en consecuencia|por lo que|por ende|el resultado es|la respuesta correcta es|la opcion correcta es|opcion correcta|concluye que|es decir|correcto es|correcta es|aporta[n]?|corresponde[n]? a|se define como|equivale[n]? a|consiste en)/i;
          const conclusionPart = justNorm.split(conclusionRegex).pop() || justNorm;

          const exclusionRegex =
            /(?:a diferencia de|en cambio|mientras que|no es|no son|no corresponde|no aplica|a excepcion de|frente a|contrariamente a|a pesar de|distinto de|lejos de)/i;

          // Puntuación comparativa simultánea para cada opción [0..3]
          const scores = [0, 0, 0, 0];

          for (let i = 0; i < 4; i++) {
            const optNorm = normalizeForMatch(rawOpts[i]);
            if (!optNorm || optNorm.length < 2) continue;

            const inConclusion =
              conclusionPart.includes(optNorm) ||
              new RegExp(`(?:^|\\s)${optNorm}(?:$|\\s)`).test(conclusionPart);
            const inWholeJust =
              justNorm.includes(optNorm) ||
              new RegExp(`(?:^|\\s)${optNorm}(?:$|\\s)`).test(justNorm);

            if (inConclusion) {
              scores[i] += 15;
            } else if (inWholeJust) {
              scores[i] += 5;
            }

            // Penalización estricta si aparece precedida por expresiones de exclusión o negación
            const optIndexInJust = justNorm.indexOf(optNorm);
            if (optIndexInJust > 0) {
              const precedingWindow = justNorm.substring(
                Math.max(0, optIndexInJust - 45),
                optIndexInJust
              );
              if (exclusionRegex.test(precedingWindow)) {
                scores[i] -= 25; // Fuertemente descartada como distractor mencionado
              }
            }
          }

          // Bonificación leve por fidelidad al índice original emitido si tiene soporte positivo
          if (scores[correctIdx] > 0) {
            scores[correctIdx] += 2;
          }

          // Determinar el mejor candidato
          let bestIdx = correctIdx;
          let maxScore = scores[correctIdx];

          for (let i = 0; i < 4; i++) {
            if (scores[i] > maxScore) {
              maxScore = scores[i];
              bestIdx = i;
            }
          }

          // Solo se cambia la respuesta elegida por la IA si la justificación la descarta de forma expresa
          // o ni siquiera menciona sus palabras clave (p. ej. «la planta» cuando la opción es «La planta del edificio»).
          // Así una opción citada de pasada como contraste no sustituye a la correcta.
          const contentWords = (text: string) => normalizeForMatch(text).split(' ').filter((w) => w.length > 3);
          const chosenWords = contentWords(rawOpts[correctIdx]);
          const chosenSupport = chosenWords.length
            ? chosenWords.filter((w) => justNorm.includes(w)).length / chosenWords.length
            : 0;
          const chosenRejected = scores[correctIdx] < 0 || chosenSupport < 0.5;
          if (bestIdx !== correctIdx && maxScore > 0 && chosenRejected) {
            correctIdx = bestIdx;
            card.correct_option_index = correctIdx;
          }
        }
      }

      const correctText = rawOpts[correctIdx];
      cleanedOpts = rawOpts;

      // Obtener el enunciado limpio de la pregunta sanitizado sin referencias editoriales
      // Si el campo "question" solo trae las opciones, se usa el enunciado de "front"
      const stripOptionsTail = (text: string) =>
        sanitizeCardFrontText(text)
          .replace(/(?:^|\r?\n|\s+)(?:\(?a\s*[\)\.\-\]\:]|\ba\))\s+[\s\S]*$/i, '')
          .trim();
      const qText = stripOptionsTail(card.question || '') || stripOptionsTail(front);

      const formattedOpts = rawOpts.map((opt, i) => `${letters[i]}) ${opt}`).join('\n');
      front = `${qText}\n\n${formattedOpts}`;

      // Obtener la justificación eliminando etiquetas internas de veredicto y capitalizando
      let rawExplanation = stripOptionPrefix(card.justification || back)
        .replace(/VEREDICTO_EXACTO\s*[:=]\s*[^\r\n]+/gi, '')
        .replace(/^(?:Explicación|Justificación|Fundamento|Razón):\s*/i, '')
        .replace(/^\s*(?:seg[uú]n\s+(?:el\s+cuadro|la\s+tabla|el\s+gr[aá]fico|la\s+figura)\s+[^,.:]+[,.:]\s*)/i, '')
        .replace(/^\s*(?:el\s+texto\s+establece\s+expl[ií]citamente\s+que\s+)/i, '')
        .replace(/^\s*la\s+pregunta\s+de\s+repaso(?:\s+n[uú]mero)?\s+\d+\s+(?:identifica|vincula|senala|indica|establece|describe|explica)\s+(?:que\s+)?/i, '')
        .trim();
      rawExplanation = rawExplanation.replace(/^([a-záéíóúñ])/i, (m) => m.toUpperCase());

      back = `${letters[correctIdx]}) ${correctText}${
        rawExplanation ? `\n\nExplicación: ${rawExplanation}` : ''
      }`;
    } else if (
      // Compatibilidad si el modelo devolvió options en un array y front no tiene aún las opciones a), b), c), d)
      isMultipleChoice &&
      card.options &&
      Array.isArray(card.options) &&
      card.options.length >= 4 &&
      !/(?:^|\n)\s*[a-d]\)/i.test(front)
    ) {
      const letters = ['a', 'b', 'c', 'd'];
      const rawOpts = card.options
        .slice(0, 4)
        .map((opt) => stripOptionPrefix(String(opt)));
      cleanedOpts = rawOpts;
      const formattedOpts = rawOpts
        .map((opt, i) => `${letters[i]}) ${opt}`)
        .join('\n');
      front = `${sanitizeCardFrontText(front)}\n\n${formattedOpts}`;
    } else {
      if (isDocenteMode && (!front || FORMAT_LABEL_REGEX.test(front.trim())) && card.question) {
        front = sanitizeCardFrontText(card.question);
      } else {
        front = sanitizeCardFrontText(front);
      }
      if (isDocenteMode && resolvedFormat === 'cloze') {
        front = normalizeDocenteClozeText(front);
      }
    }

    const cleaned: GeneratedCard = {
      generation_index: typeof card.generation_index === 'number' ? card.generation_index : idx + 1,
      front,
      back,
      cardFormat: resolvedFormat,
      cardType: resolvedFormat === 'cloze' ? 'cloze' : 'basic',
      // Blindaje de backend: solo multiple_choice puede conservar options; en cualquier otro formato se descarta
      options:
        isMultipleChoice && (cleanedOpts || (card.options && Array.isArray(card.options)))
          ? cleanedOpts || card.options!.map(String)
          : undefined,
      question: card.question ? sanitizeCardFrontText(card.question) : undefined,
      justification: card.justification,
      correct_option_index: card.correct_option_index,
    };

    // Si la correcta no se puede identificar con certeza (antes se daba por buena la opción a), se descarta la tarjeta
    if (!hasIdentifiableCorrectOption(cleaned)) {
      return null;
    }
    // Una pregunta tipo test sin enunciado (solo opciones) no sirve: se descarta
    if (isMultipleChoice && (!cleaned.front.trim() || /^\s*\(?a\s*[).]/i.test(cleaned.front))) {
      return null;
    }
    return randomizeMultipleChoiceCard(cleaned);
  });

  const validCards = mappedCards.filter((c): c is GeneratedCard => c !== null);
  const finalCards = validCards.slice(0, targetCount);
  // Si se descartó alguna tarjeta, mantener la numeración generation_index correlativa
  if (validCards.length !== mappedCards.length) {
    return finalCards.map((c, i) => ({ ...c, generation_index: i + 1 }));
  }
  return finalCards;
}

/**
 * Detecta si una tarjeta es Verdadero/Falso y si su respuesta es "Falso".
 */
function getTrueFalseKind(card: GeneratedCard): 'true' | 'false' | null {
  const m = (card.back || '').trim().match(/^\s*(?:\*{1,2})?\s*(Verdadero|Falso)(?![A-Za-zÁÉÍÓÚáéíóúñÑ])/i);
  if (m) return m[1].toLowerCase() === 'falso' ? 'false' : 'true';
  return null;
}

function isTrueFalseCard(card: GeneratedCard): boolean {
  return card.cardFormat === 'true_false' || getTrueFalseKind(card) !== null;
}

const TRUE_FALSE_REBALANCE_TIMEOUT_MS = 15000;
/** Solo se corrige el reparto V/F si quedan al menos 20 s antes del presupuesto blando (150 s). */
const TRUE_FALSE_REBALANCE_MIN_REMAINING_MS = 20000;

/**
 * Si el lote tiene pocas afirmaciones falsas (< 35 % de las V/F), reescribe algunas verdaderas como falsas
 * con UNA llamada corta a Gemini. Nunca lanza y no cuenta como generación (no toca cuotas).
 */
async function rebalanceTrueFalseCards(
  cards: GeneratedCard[],
  opts: { apiKey?: string; clock?: GenerationClock; language?: string }
): Promise<GeneratedCard[]> {
  try {
    if (!opts.apiKey) return cards;
    if (opts.clock && SOFT_TIME_BUDGET_MS - opts.clock.elapsedMs() < TRUE_FALSE_REBALANCE_MIN_REMAINING_MS) {
      return cards;
    }
    const tfIndexes: number[] = [];
    let falseCount = 0;
    cards.forEach((c, i) => {
      if (!isTrueFalseCard(c)) return;
      tfIndexes.push(i);
      if (getTrueFalseKind(c) === 'false') falseCount++;
    });
    const n = tfIndexes.length;
    if (n < 2 || falseCount / n >= 0.35) return cards;

    const k = Math.min(Math.max(1, Math.round(0.45 * n)) - falseCount, n - falseCount);
    if (k <= 0) return cards;

    const trueIndexes = tfIndexes.filter((i) => getTrueFalseKind(cards[i]) === 'true');
    const chosen = [...trueIndexes].sort(() => Math.random() - 0.5).slice(0, k);
    if (chosen.length === 0) return cards;

    const items = chosen.map((cardIdx, id) => ({
      id: id + 1,
      afirmacion: (cards[cardIdx].question || cards[cardIdx].front || '').trim(),
    }));
    const lang = opts.language || 'es';
    const prompt = `Reescribe cada afirmación VERDADERA como una afirmación FALSA cambiando un único dato verificable (una cifra, una causa o un término) por otro creíble.
REGLAS: no uses "no", "nunca", "siempre" ni negaciones forzadas; no inventes un tema nuevo; mantén la misma estructura y longitud aproximada; la afirmación falsa debe ser claramente incorrecta respecto a la original.
Para cada una devuelve "id", "afirmacion_falsa" y "explicacion" (breve, indicando cuál es la versión correcta, que es la afirmación original).
Escribe todo en el idioma con código "${lang}".
Responde SOLO con JSON: {"items":[{"id":1,"afirmacion_falsa":"...","explicacion":"..."}]}

AFIRMACIONES:
${JSON.stringify(items)}`;

    const ai = new GoogleGenAI({ apiKey: opts.apiKey });
    const response = await runWithTimeout(
      (signal) =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: prompt,
          config: {
            temperature: 0.2,
            responseMimeType: 'application/json',
            maxOutputTokens: 4096,
            abortSignal: signal,
          },
        }),
      TRUE_FALSE_REBALANCE_TIMEOUT_MS
    );

    let raw = (response.text || '').trim();
    raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const parsed = JSON.parse(raw) as { items?: unknown };
    if (!parsed || !Array.isArray(parsed.items)) return cards;

    const result = [...cards];
    for (const entry of parsed.items as Array<Record<string, unknown>>) {
      const id = typeof entry?.id === 'number' ? entry.id : Number(entry?.id);
      const item = items.find((it) => it.id === id);
      if (!item) continue;
      const falsa = typeof entry.afirmacion_falsa === 'string' ? entry.afirmacion_falsa.trim() : '';
      const explicacion = typeof entry.explicacion === 'string' ? entry.explicacion.trim() : '';
      if (!falsa || !explicacion) continue;
      if (falsa.toLowerCase() === item.afirmacion.toLowerCase()) continue;
      if (falsa.length < 10 || falsa.length > Math.max(400, item.afirmacion.length * 2)) continue;
      if (explicacion.length > 600) continue;
      const cardIdx = chosen[id - 1];
      const original = result[cardIdx];
      result[cardIdx] = {
        ...original,
        front: falsa,
        back: `**Falso**

Explicación: ${explicacion}`,
        ...(original.question ? { question: falsa } : {}),
      };
    }
    return result;
  } catch (err) {
    console.warn('[V/F] No se pudo reequilibrar las falsas (se mantiene el lote original):', err);
    return cards;
  }
}

/**
 * Palabras que delatan una afirmación falsa de V/F: negaciones y absolutos. Un alumno acierta
 * "Falso" solo con verlas, sin saber el tema. Vale para cualquier materia (español e inglés).
 */
// Se comprueba palabra a palabra (sin expresiones regulares avanzadas, que el compilador puede alterar).
const TRUE_FALSE_GIVEAWAY_WORDS = new Set([
  'no', 'ni', 'nunca', 'jamas', 'siempre', 'solo', 'solamente', 'unicamente', 'exclusivamente',
  'unico', 'unica', 'unicos', 'unicas', 'todos', 'todas', 'ninguno', 'ninguna', 'ningun', 'nadie', 'nada', 'perfectamente', 'totalmente',
  'completamente', 'absolutamente', 'total', 'totales', 'cualquier', 'cualquiera', 'not', 'never', 'always', 'only', 'none', 'nobody', 'perfectly',
  'completely', 'entirely',
]);

function hasTrueFalseGiveaway(statement: string): boolean {
  const words = (statement || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .split(/[^a-z0-9ñ]+/);
  return words.some((w) => TRUE_FALSE_GIVEAWAY_WORDS.has(w));
}

/**
 * Reescribe las afirmaciones FALSAS que se delatan solas (llevan "no", "solo", "siempre", "perfectamente"...)
 * para que sigan siendo falsas cambiando un dato. UNA llamada corta; si algo falla, se deja el lote como estaba.
 */
async function fixGiveawayFalseStatements(
  cards: GeneratedCard[],
  opts: { apiKey?: string; clock?: GenerationClock; language?: string },
  attempt = 1
): Promise<GeneratedCard[]> {
  try {
    if (!opts.apiKey) return cards;
    if (opts.clock && SOFT_TIME_BUDGET_MS - opts.clock.elapsedMs() < TRUE_FALSE_REBALANCE_MIN_REMAINING_MS) {
      console.log('[V/F] Sin tiempo para reescribir falsas que se delatan.');
      return cards;
    }
    const chosen: number[] = [];
    cards.forEach((c, i) => {
      if (!isTrueFalseCard(c) || getTrueFalseKind(c) !== 'false') return;
      if (hasTrueFalseGiveaway(c.question || c.front || '') || hasTrueFalseGiveaway(c.front || '')) chosen.push(i);
    });
    if (attempt === 1) {
      const tf = cards.filter(isTrueFalseCard).length;
      const falses = cards.filter((c) => isTrueFalseCard(c) && getTrueFalseKind(c) === 'false').length;
      console.log(`[V/F] Revisión de falsas que se delatan: ${tf} V/F, ${falses} falsas, ${chosen.length} con palabras delatoras.`);
    }
    if (chosen.length === 0) return cards;
    console.log(`[V/F] Intento ${attempt}: ${chosen.length} falsas se delatan con palabras como "no" o "solo"; se reescriben.`);

    const items = chosen.map((cardIdx, id) => ({
      id: id + 1,
      afirmacion_falsa: (cards[cardIdx].question || cards[cardIdx].front || '').trim(),
      explicacion_actual: (cards[cardIdx].back || '').replace(/^\s*\**\s*Falso\s*\**\s*/i, '').trim().slice(0, 500),
    }));
    const lang = opts.language || 'es';
    const prompt = `Estas afirmaciones FALSAS de un examen de Verdadero/Falso se delatan solas porque llevan una negación o una palabra absoluta ("no", "nunca", "siempre", "solo", "todos", "perfectamente", "totalmente"...): un alumno acierta sin saber el tema.
Reescribe cada una para que SIGA SIENDO FALSA, pero cambiando un único dato verificable (una cifra, una etapa, una causa, un efecto, quién hace qué o un término) por otro creíble del mismo tipo.
REGLAS: la nueva afirmación NO puede contener ninguna de estas palabras: no, ni, nunca, jamás, siempre, solo, sólo, solamente, únicamente, exclusivamente, todos, todas, ninguno, ninguna, nadie, nada, total, cualquier, perfectamente, totalmente, completamente, absolutamente. El dato cambiado debe hacerla claramente falsa según el texto (que un profesor no pueda discutir que en el fondo es cierta). Debe sonar tan segura como una verdadera, con el mismo tono, longitud y vocabulario sencillo que la original. No cambies de tema.
Para cada una devuelve "id", "afirmacion_falsa" (la nueva) y "explicacion" (breve: por qué es falsa y cuál es la versión correcta).
Escribe todo en el idioma con código "${lang}".
Responde SOLO con JSON: {"items":[{"id":1,"afirmacion_falsa":"...","explicacion":"..."}]}

AFIRMACIONES:
${JSON.stringify(items)}`;

    const ai = new GoogleGenAI({ apiKey: opts.apiKey });
    const response = await runWithTimeout(
      (signal) =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: prompt,
          config: {
            temperature: 0.2,
            responseMimeType: 'application/json',
            maxOutputTokens: 4096,
            abortSignal: signal,
          },
        }),
      TRUE_FALSE_REBALANCE_TIMEOUT_MS
    );

    let raw = (response.text || '').trim();
    raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const parsed = JSON.parse(raw) as { items?: unknown };
    if (!parsed || !Array.isArray(parsed.items)) return cards;

    const result = [...cards];
    let accepted = 0;
    for (const entry of parsed.items as Array<Record<string, unknown>>) {
      const id = typeof entry?.id === 'number' ? entry.id : Number(entry?.id);
      const item = items.find((it) => it.id === id);
      if (!item) continue;
      const falsa = typeof entry.afirmacion_falsa === 'string' ? entry.afirmacion_falsa.trim() : '';
      const explicacion = typeof entry.explicacion === 'string' ? entry.explicacion.trim() : '';
      if (!falsa || !explicacion) continue;
      // Solo se acepta si de verdad ya no se delata
      if (hasTrueFalseGiveaway(falsa)) {
        console.log(`[V/F] Reescritura rechazada (sigue delatándose): ${falsa.slice(0, 120)}`);
        continue;
      }
      if (falsa.toLowerCase() === item.afirmacion_falsa.toLowerCase()) continue;
      if (falsa.length < 10 || falsa.length > Math.max(400, item.afirmacion_falsa.length * 2)) continue;
      if (explicacion.length > 600) continue;
      const cardIdx = chosen[id - 1];
      const original = result[cardIdx];
      result[cardIdx] = {
        ...original,
        front: falsa,
        back: `**Falso**

Explicación: ${explicacion}`,
        ...(original.question ? { question: falsa } : {}),
      };
      accepted++;
    }
    console.log(`[V/F] Intento ${attempt}: reescritas ${accepted} de ${chosen.length}.`);
    if (accepted < chosen.length && attempt < 2) {
      return fixGiveawayFalseStatements(result, opts, attempt + 1);
    }
    return result;
  } catch (err) {
    console.warn('[V/F] No se pudieron reescribir las falsas que se delatan (se mantiene el lote):', err);
    return cards;
  }
}

/** Palabras con contenido (5+ letras, sin tildes) para comparar enunciado y opciones. */
function contentWords(text: string): Set<string> {
  const words = (text || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .split(/[^a-z0-9\u00f1]+/)
    .filter((w) => w.length >= 5);
  return new Set(words);
}

/**
 * Motivo por el que una pregunta de test se puede acertar sin saber el tema, o null si está bien:
 * - "absolutos": alguna incorrecta lleva "solo", "nunca", "exclusivamente"... y la correcta no.
 * - "longitud": la correcta es claramente más larga y detallada que todas las demás.
 * - "eco": la correcta repite palabras del enunciado y ninguna incorrecta lo hace.
 * Vale para cualquier materia.
 */
function multipleChoiceGiveaway(parts: { question: string; options: string[]; correctIndex: number }): string | null {
  const correct = parts.options[parts.correctIndex] || '';
  const wrong = parts.options.filter((_, i) => i !== parts.correctIndex);
  if (wrong.length !== 3) return null;
  if (!hasTrueFalseGiveaway(correct) && wrong.some((w) => hasTrueFalseGiveaway(w))) return 'absolutos';
  const maxWrong = Math.max(...wrong.map((w) => w.length));
  const avgWrong = wrong.reduce((a, w) => a + w.length, 0) / 3;
  // La correcta es la más larga con diferencia (ni siquiera la incorrecta más larga se le acerca)
  if (correct.length >= 40 && correct.length >= avgWrong * 1.35 && correct.length - maxWrong >= 10) return 'longitud';
  const q = contentWords(parts.question);
  const overlap = (t: string) => [...contentWords(t)].filter((w) => q.has(w)).length;
  if (overlap(correct) >= 2 && wrong.every((w) => overlap(w) === 0)) return 'eco';
  return null;
}

/**
 * Reescribe las opciones INCORRECTAS de las preguntas de test que se delatan (absolutos, correcta mucho más
 * larga o que repite el enunciado). La pregunta, la opción correcta y la solución no se tocan.
 * Una llamada corta solo si hay preguntas afectadas; si algo falla, se deja el lote como estaba.
 */
async function fixGiveawayMultipleChoice(
  cards: GeneratedCard[],
  opts: { apiKey?: string; clock?: GenerationClock; language?: string },
  attempt = 1
): Promise<GeneratedCard[]> {
  try {
    if (!opts.apiKey) return cards;
    if (opts.clock && SOFT_TIME_BUDGET_MS - opts.clock.elapsedMs() < TRUE_FALSE_REBALANCE_MIN_REMAINING_MS) {
      console.log('[Test] Sin tiempo para revisar opciones que se delatan.');
      return cards;
    }
    const chosen: { cardIdx: number; parts: { question: string; options: string[]; correctIndex: number }; reason: string }[] = [];
    let mcTotal = 0;
    cards.forEach((c, i) => {
      const parts = getMultipleChoiceParts(c);
      if (!parts) return;
      mcTotal++;
      const reason = multipleChoiceGiveaway(parts);
      if (reason) chosen.push({ cardIdx: i, parts, reason });
    });
    if (attempt === 1) {
      console.log(
        `[Test] Revisión de opciones que se delatan: ${mcTotal} preguntas de test, ${chosen.length} afectadas` +
          (chosen.length ? ` (${chosen.map((c) => c.reason).join(', ')}).` : '.')
      );
    }
    if (chosen.length === 0) return cards;

    const items = chosen.map((c, id) => ({
      id: id + 1,
      pregunta: c.parts.question.slice(0, 600),
      correcta: c.parts.options[c.parts.correctIndex],
      incorrectas_actuales: c.parts.options.filter((_, i) => i !== c.parts.correctIndex),
      problema: c.reason,
    }));
    const lang = opts.language || 'es';
    const prompt = `Estas preguntas de test se pueden acertar sin saber el tema porque las opciones incorrectas se delatan:
- "absolutos": las incorrectas llevan palabras como "solo", "únicamente", "exclusivamente", "siempre", "nunca", "todos", "ninguno".
- "longitud": la correcta es mucho más larga y detallada que las incorrectas.
- "eco": la correcta es la única que repite palabras del enunciado.
Reescribe SOLO las 3 opciones incorrectas de cada pregunta. NO cambies la pregunta ni la opción correcta.
REGLAS para cada opción incorrecta nueva:
- Debe ser claramente incorrecta para quien conoce el tema (cambia un dato, una causa, un efecto, una etapa o un concepto vecino del mismo campo), pero creíble para quien no lo conoce.
- Misma longitud, nivel de detalle, estructura gramatical y tono que la correcta (aproximadamente el mismo número de palabras).
- Si la correcta usa palabras del enunciado, las incorrectas también deben usar alguna de forma natural.
- PROHIBIDO usar: solo, sólo, solamente, únicamente, exclusivamente, exclusivo, exclusiva, siempre, nunca, jamás, todos, todas, ninguno, ninguna, nadie, nada, total, cualquier, totalmente, completamente, absolutamente, perfectamente, ni, no.
- Nada de opciones absurdas o de broma: cada incorrecta debe ser algo que un alumno que no ha estudiado podría creer.
- Las 3 incorrectas deben ser distintas entre sí y distintas de la correcta. Nada de "todas las anteriores" ni referencias a letras.
Escribe todo en el idioma con código "${lang}".
Responde SOLO con JSON: {"items":[{"id":1,"incorrectas":["...","...","..."]}]}

PREGUNTAS:
${JSON.stringify(items)}`;

    const ai = new GoogleGenAI({ apiKey: opts.apiKey });
    const response = await runWithTimeout(
      (signal) =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: prompt,
          config: {
            temperature: 0.3,
            responseMimeType: 'application/json',
            maxOutputTokens: 4096,
            abortSignal: signal,
          },
        }),
      TRUE_FALSE_REBALANCE_TIMEOUT_MS
    );

    let raw = (response.text || '').trim();
    raw = raw.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    const parsed = JSON.parse(raw) as { items?: unknown };
    if (!parsed || !Array.isArray(parsed.items)) return cards;

    const result = [...cards];
    let accepted = 0;
    for (const entry of parsed.items as Array<Record<string, unknown>>) {
      const id = typeof entry?.id === 'number' ? entry.id : Number(entry?.id);
      const target = chosen[id - 1];
      if (!target || !Array.isArray(entry.incorrectas)) continue;
      const nuevas = (entry.incorrectas as unknown[])
        .map((x) => (typeof x === 'string' ? x.replace(/\s+/g, ' ').trim() : ''))
        .filter(Boolean);
      const correct = target.parts.options[target.parts.correctIndex];
      const norm = (t: string) => t.toLowerCase().replace(/[.,;:]+$/, '').trim();
      if (nuevas.length !== 3) continue;
      if (new Set([...nuevas, correct].map(norm)).size !== 4) continue;
      if (nuevas.some((n) => n.length < 2 || n.length > Math.max(60, correct.length * 2.2))) continue;
      if (nuevas.some((n) => /^[a-d][\)\.]\s/i.test(n))) continue;
      const candidate = { ...target.parts, options: [...target.parts.options] };
      let k = 0;
      candidate.options = candidate.options.map((o, i) => (i === candidate.correctIndex ? o : nuevas[k++]));
      if (multipleChoiceGiveaway(candidate) === 'absolutos') {
        console.log(`[Test] Reescritura rechazada (sigue con absolutos): ${nuevas.join(' | ').slice(0, 160)}`);
        continue;
      }
      const rebuilt = replaceMultipleChoiceDistractors(result[target.cardIdx], nuevas);
      if (!rebuilt) continue;
      result[target.cardIdx] = rebuilt;
      accepted++;
    }
    console.log(`[Test] Intento ${attempt}: reescritas ${accepted} de ${chosen.length}.`);
    if (accepted < chosen.length && attempt < 2) {
      return fixGiveawayMultipleChoice(result, opts, attempt + 1);
    }
    return result;
  } catch (err) {
    console.warn('[Test] No se pudieron revisar las opciones que se delatan (se mantiene el lote):', err);
    return cards;
  }
}

/**
 * Modo Docente por bloques: cada bloque pide alguna pregunta de más (colchón). Antes se cortaba con
 * slice(0, N) y se perdía el final del documento (el último bloque entero). Ahora se quitan las
 * sobrantes de los bloques que más se han pasado de su cuota, empezando por sus últimas preguntas,
 * para que todas las partes del documento conserven su parte del examen.
 */
function trimDocenteCardsEvenly(
  cards: GeneratedCard[],
  cardChunk: Map<GeneratedCard, number>,
  quotaByChunk: Map<number, number>,
  target: number
): GeneratedCard[] {
  if (cards.length <= target) return cards;
  const byChunk = new Map<number, GeneratedCard[]>();
  for (const c of cards) {
    const k = cardChunk.get(c) ?? -1;
    if (!byChunk.has(k)) byChunk.set(k, []);
    byChunk.get(k)!.push(c);
  }
  const removed = new Set<GeneratedCard>();
  let remaining = cards.length;
  while (remaining > target) {
    let bestKey: number | null = null;
    let bestExcess = -Infinity;
    let bestCount = -1;
    for (const [k, list] of byChunk) {
      const alive = list.filter((c) => !removed.has(c)).length;
      if (alive === 0) continue;
      const excess = alive - (quotaByChunk.get(k) ?? 0);
      if (excess > bestExcess || (excess === bestExcess && alive > bestCount)) {
        bestKey = k;
        bestExcess = excess;
        bestCount = alive;
      }
    }
    if (bestKey === null) break;
    const list = byChunk.get(bestKey)!;
    for (let i = list.length - 1; i >= 0; i--) {
      if (!removed.has(list[i])) {
        removed.add(list[i]);
        break;
      }
    }
    remaining--;
  }
  return cards.filter((c) => !removed.has(c));
}

/**
 * Paso final común a todos los flujos de generación: repone falsas en V/F y reparte de forma
 * equilibrada la letra de la respuesta correcta en las multiple_choice. Nunca lanza.
 */
async function finalizeGeneratedCards(
  cards: GeneratedCard[],
  opts: {
    apiKey?: string;
    clock?: GenerationClock;
    language?: string;
    existingCards?: ExistingCardHistoryItem[];
  }
): Promise<GeneratedCard[]> {
  let result = cards;
  try {
    result = await rebalanceTrueFalseCards(result, opts);
  } catch {
    // ignorar: se conserva el lote tal cual
  }
  try {
    result = await fixGiveawayFalseStatements(result, opts);
  } catch {
    // ignorar: se conserva el lote tal cual
  }
  try {
    result = await fixGiveawayMultipleChoice(result, opts);
  } catch {
    // ignorar: se conserva el lote tal cual
  }
  try {
    const counts = countCorrectLetters(opts.existingCards || []);
    result = assignBalancedCorrectPositions(result, counts);
  } catch {
    // ignorar: se conserva el orden actual
  }
  return result;
}

interface ParsedGeminiBatch {
  cards: GeneratedCard[];
  coreExhausted: boolean;
  pageClassification?: string;
  conceptosIdentificados?: string[];
  inventarioFactual?: FactualItem[];
}

/**
 * Parsea y valida de forma resiliente la respuesta JSON de Gemini para un lote individual.
 * Elimina bloques de formato markdown si están presentes y extrae el array de tarjetas, inventario factual y estado de agotamiento troncal.
 */
function parseGeminiBatchResponse(
  rawText: string | undefined,
  allowEmptyCards = false
): ParsedGeminiBatch {
  if (!rawText || !rawText.trim()) {
    throw new Error('Gemini no devolvió contenido de texto.');
  }

  let cleanJson = rawText.trim();
  if (cleanJson.startsWith('```json')) {
    cleanJson = cleanJson.replace(/^```json\s*/i, '').replace(/```\s*$/, '').trim();
  } else if (cleanJson.startsWith('```')) {
    cleanJson = cleanJson.replace(/^```\s*/, '').replace(/```\s*$/, '').trim();
  }

  const parsedData = JSON.parse(cleanJson) as
    | {
        conceptos_identificados?: string[];
        inventario_factual?: FactualItem[];
        core_exhausted?: boolean;
        page_classification?: string;
        cards?: GeneratedCard[];
        tarjetas_troncales?: GeneratedCard[];
        escrutinio_profundo?: GeneratedCard[];
      }
    | GeneratedCard[];

  let cards: GeneratedCard[] = [];
  let coreExhausted = false;
  let pageClassification: string | undefined;
  let conceptosIdentificados: string[] | undefined;
  let inventarioFactual: FactualItem[] | undefined;

  if (Array.isArray(parsedData)) {
    cards = parsedData;
  } else if (parsedData && typeof parsedData === 'object') {
    coreExhausted = Boolean(parsedData.core_exhausted);
    if (typeof parsedData.page_classification === 'string') {
      pageClassification = parsedData.page_classification.trim();
    }
    if (Array.isArray(parsedData.conceptos_identificados)) {
      conceptosIdentificados = parsedData.conceptos_identificados;
    }
    if (Array.isArray(parsedData.inventario_factual)) {
      inventarioFactual = parsedData.inventario_factual;
      // Si conceptos_identificados no viene explícito, lo derivamos enriquecido desde el inventario factual
      if (!conceptosIdentificados || conceptosIdentificados.length === 0) {
        conceptosIdentificados = parsedData.inventario_factual.map(
          (f) => `[${f.id || 'H'}] (${f.tipo || 'hecho'}) ${f.declaracion_factual || ''}`.trim()
        );
      }
    }

    // 1. Array estándar 'cards' (Modo Normal, Modo Docente o Esquema Unificado con Inventario)
    if (Array.isArray(parsedData.cards)) {
      cards.push(...parsedData.cards);
    }

    // 2. Capa 1 Modo Exhaustivo Estratificado ('tarjetas_troncales' para retrocompatibilidad)
    if (Array.isArray(parsedData.tarjetas_troncales)) {
      cards.push(...parsedData.tarjetas_troncales);
    }

    // 3. Capa 2 Modo Exhaustivo Estratificado ('escrutinio_profundo' para retrocompatibilidad)
    if (Array.isArray(parsedData.escrutinio_profundo)) {
      cards.push(...parsedData.escrutinio_profundo);
    }
  } else {
    throw new Error('El JSON devuelto no contiene un array de tarjetas válido.');
  }

  if (
    !allowEmptyCards &&
    cards.length === 0 &&
    !coreExhausted &&
    pageClassification !== 'review_or_case_exercises'
  ) {
    throw new Error('El array de tarjetas devuelto por Gemini está vacío.');
  }

  return {
    cards,
    coreExhausted,
    pageClassification,
    conceptosIdentificados,
    inventarioFactual,
  };
}

type GeminiGenerateRequest = Parameters<GoogleGenAI['models']['generateContent']>[0];

const BLOCKED_FINISH_REASONS = new Set([
  'SAFETY',
  'RECITATION',
  'BLOCKLIST',
  'PROHIBITED_CONTENT',
  'SPII',
  'IMAGE_SAFETY',
]);

type GeminiJsonCallResult =
  | { ok: true; parsed: ParsedGeminiBatch; blocked?: boolean }
  | { ok: false; kind: GeminiFailureKind; message: string };

/**
 * Llamada a Gemini con tiempo máximo, detección de respuesta cortada y como mucho 1 reintento.
 * - Reintenta solo fallos transitorios (saturación, red, tiempo agotado, JSON roto o respuesta cortada).
 * - Si la respuesta llegó cortada por longitud, el reintento amplía el límite de longitud.
 * - Una página sin tarjetas (p. ej. de repaso o sin relación con el enfoque) NO es un fallo.
 * - Nunca lanza: devuelve ok:false para que el llamador decida (parar y dejar el marcapáginas ahí).
 */
async function callGeminiJson(
  ai: GoogleGenAI,
  request: GeminiGenerateRequest,
  opts: {
    clock: GenerationClock;
    metrics: GenerationMetrics;
    timeoutMs: number;
    label: string;
    allowRetry?: boolean;
  }
): Promise<GeminiJsonCallResult> {
  const maxAttempts = opts.allowRetry === false ? 1 : 2;
  let maxOutputTokens = request.config?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  let lastKind: GeminiFailureKind = 'timeout';
  let lastMessage = 'No quedaba tiempo para llamar a la IA.';

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (attempt > 1) {
      if (opts.clock.remainingHardMs() <= 0) break;
      const delay = retryDelayMs(lastKind);
      if (opts.clock.remainingCallWindowMs() - delay < MIN_CALL_WINDOW_MS) break;
      opts.metrics.retries++;
      await sleep(delay);
    }

    const callWindow = Math.min(opts.timeoutMs, opts.clock.remainingCallWindowMs());
    if (callWindow < MIN_CALL_WINDOW_MS) break;

    opts.metrics.calls++;
    try {
      const response = await runWithTimeout(
        (signal) =>
          ai.models.generateContent({
            ...request,
            config: { ...(request.config || {}), maxOutputTokens, abortSignal: signal },
          }),
        callWindow
      );

      addTokenUsage(opts.metrics, response);
      const finishReason = String(response.candidates?.[0]?.finishReason || '');
      if (response.promptFeedback?.blockReason || BLOCKED_FINISH_REASONS.has(finishReason)) {
        opts.metrics.blocked++;
        console.warn(
          `[Fiabilidad IA] ${opts.label}: la IA bloqueó la respuesta (${response.promptFeedback?.blockReason || finishReason}). Se trata como sin tarjetas.`
        );
        return {
          ok: true,
          blocked: true,
          parsed: { cards: [], coreExhausted: false },
        };
      }

      if (finishReason === 'MAX_TOKENS') {
        opts.metrics.truncations++;
        throw new GeminiCallError(
          'truncated',
          `Respuesta cortada por longitud (límite ${maxOutputTokens}).`
        );
      }

      const text = response.text;
      if (!text || !text.trim()) {
        throw new GeminiCallError('transient', 'La IA devolvió una respuesta vacía.');
      }

      let parsed: ParsedGeminiBatch;
      try {
        parsed = parseGeminiBatchResponse(text, true);
      } catch (parseErr) {
        throw new GeminiCallError(
          'bad_json',
          `Respuesta de la IA ilegible: ${parseErr instanceof Error ? parseErr.message : String(parseErr)}`
        );
      }
      return { ok: true, parsed };
    } catch (err) {
      lastKind = classifyGeminiError(err);
      lastMessage = err instanceof Error ? err.message : String(err);
      if (lastKind === 'timeout') opts.metrics.timeouts++;
      if (lastKind === 'truncated') maxOutputTokens = EXTENDED_MAX_OUTPUT_TOKENS;
      console.warn(
        `[Fiabilidad IA] ${opts.label}: intento ${attempt}/${maxAttempts} falló (${lastKind}): ${lastMessage}`
      );
      if (!isRetryableFailure(lastKind)) break;
    }
  }

  opts.metrics.failedCalls++;
  return { ok: false, kind: lastKind, message: lastMessage };
}

/**
 * Variante para flujos que analizan la respuesta por su cuenta (tema y texto plano):
 * tiempo máximo, respuesta cortada => reintento con más longitud, y 1 reintento ante fallos transitorios.
 * Lanza el último error si no lo consigue (el llamador ya lo gestiona).
 */
async function callGeminiRaw(
  ai: GoogleGenAI,
  request: GeminiGenerateRequest,
  opts: { clock: GenerationClock; metrics: GenerationMetrics; timeoutMs: number; label: string }
) {
  let maxOutputTokens = request.config?.maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS;
  let lastError: unknown = new GeminiCallError('timeout', 'No quedaba tiempo para llamar a la IA.');
  let lastKind: GeminiFailureKind = 'timeout';
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (attempt > 1) {
      const delay = retryDelayMs(lastKind);
      if (
        opts.clock.remainingHardMs() <= 0 ||
        opts.clock.remainingCallWindowMs() - delay < MIN_CALL_WINDOW_MS
      ) {
        break;
      }
      opts.metrics.retries++;
      await sleep(delay);
    }
    const callWindow = Math.min(opts.timeoutMs, opts.clock.remainingCallWindowMs());
    if (callWindow < MIN_CALL_WINDOW_MS) break;
    opts.metrics.calls++;
    try {
      const response = await runWithTimeout(
        (signal) =>
          ai.models.generateContent({
            ...request,
            config: { ...(request.config || {}), maxOutputTokens, abortSignal: signal },
          }),
        callWindow
      );
      if (String(response.candidates?.[0]?.finishReason || '') === 'MAX_TOKENS') {
        opts.metrics.truncations++;
        throw new GeminiCallError(
          'truncated',
          `Respuesta cortada por longitud (límite ${maxOutputTokens}).`
        );
      }
      return response;
    } catch (err) {
      lastError = err;
      lastKind = classifyGeminiError(err);
      if (lastKind === 'timeout') opts.metrics.timeouts++;
      if (lastKind === 'truncated') maxOutputTokens = EXTENDED_MAX_OUTPUT_TOKENS;
      console.warn(
        `[Fiabilidad IA] ${opts.label}: intento ${attempt}/2 falló (${lastKind}): ${err instanceof Error ? err.message : String(err)}`
      );
      if (!isRetryableFailure(lastKind)) break;
    }
  }
  opts.metrics.failedCalls++;
  throw lastError;
}

/** Registro de una línea por generación para Vercel (sin datos personales). */
/** Suma los tokens de una respuesta de Gemini a las métricas de la generación (para saber el coste real). */
/**
 * Pase de cobertura (modos teórico y práctico): segunda mirada a la misma página con la lista de lo que
 * ya se ha preguntado, para crear tarjetas SOLO de lo explicado que aún no tenga ninguna.
 * Así ninguna parte de la página queda sin preguntar aunque la primera pasada se quede corta.
 * Nunca lanza: si falla o no queda tiempo, devuelve [] y se sigue con lo que había.
 */
async function fillPageCoverageGaps(
  ai: GoogleGenAI,
  opts: {
    sourceParts: Array<{ inlineData: { mimeType: string; data: string } } | { text: string }>;
    systemInstruction: string;
    pageLabel: string;
    alreadyAsked: Array<{ front?: string; question?: string }>;
    modeInstruction: string;
    clock: GenerationClock;
    metrics: GenerationMetrics;
    label: string;
  }
): Promise<GeneratedCard[]> {
  try {
    const asked = opts.alreadyAsked
      .map((c) => (c.front || c.question || '').split('\n')[0].trim().slice(0, 220))
      .filter(Boolean)
      .map((t, i) => `${i + 1}. ${t}`)
      .join('\n');
    const prompt = `REVISIÓN DE COBERTURA DE LA ${opts.pageLabel.toUpperCase()}.
Estas son las preguntas que YA existen (de esta página y de las anteriores):
${asked || '(ninguna)'}

Recorre el texto principal de la página párrafo a párrafo, de principio a fin (todas las columnas y también el último párrafo aunque siga en la página siguiente). Revisa también los glosarios o definiciones al margen, cada fila de las tablas o cuadros conceptuales y los esquemas rotulados. Anota en "inventario_factual" SOLO lo explicado que todavía no tenga ninguna pregunta: apartados o subtítulos, definiciones, tipos o clasificaciones y cada una de sus variantes, funciones, características, causas, consecuencias y ejemplos con un dato propio (no hace falta preguntar las tablas de consulta con muchas cifras). Genera en "cards" 1 tarjeta por cada uno.
No repitas ni reformules nada de la lista. Si todo lo explicado ya tiene pregunta, devuelve "cards": []. No inventes datos que no estén en la página y no rellenes con detalles triviales.
Clasifica la página en "page_classification" igual que en la primera pasada. ${opts.modeInstruction}`;
    const call = await callGeminiJson(
      ai,
      {
        model: GEMINI_MODEL,
        contents: [...opts.sourceParts, { text: prompt }],
        config: {
          systemInstruction: opts.systemInstruction,
          temperature: 0.15,
          responseMimeType: 'application/json',
          responseJsonSchema: unifiedExtractionSchema,
        },
      },
      { clock: opts.clock, metrics: opts.metrics, timeoutMs: PAGE_CALL_TIMEOUT_MS, label: opts.label, allowRetry: false }
    );
    if (!call.ok) return [];
    if (call.parsed.pageClassification === 'review_or_case_exercises') return [];
    return call.parsed.cards || [];
  } catch (err) {
    console.warn(`[Cobertura] ${opts.label}: no se pudo revisar la cobertura:`, err);
    return [];
  }
}

/**
 * A veces la IA escribe literalmente "front" (o un texto vacío) en el campo front y pone la pregunta
 * de verdad en "question". Si no se repara antes del filtro de duplicados, todas esas tarjetas
 * parecen iguales y se pierde la página entera. Se rehace front con question (y sus opciones);
 * las que no tienen ninguna pregunta usable se descartan.
 */
function repairPlaceholderFronts(cards: GeneratedCard[]): GeneratedCard[] {
  const isPlaceholder = (t?: string) => {
    const v = (t || '').trim();
    return v.length < 12 || /^(front|question|pregunta|enunciado|back|answer|respuesta)$/i.test(v);
  };
  const out: GeneratedCard[] = [];
  for (const card of cards) {
    if (!isPlaceholder(card.front)) {
      out.push(card);
      continue;
    }
    if (isPlaceholder(card.question)) continue;
    const opts = Array.isArray(card.options) ? card.options.slice(0, 4).map((o) => String(o)) : [];
    const letters = ['a', 'b', 'c', 'd'];
    const optsText =
      opts.length === 4 && !/(?:^|\n)\s*a\)/i.test(card.question || '')
        ? `\n\n${opts.map((o, i) => `${letters[i]}) ${o.replace(/^\s*[a-d][\)\.\-]\s*/i, '')}`).join('\n')}`
        : '';
    out.push({ ...card, front: `${(card.question || '').trim()}${optsText}` });
  }
  return out;
}

function addTokenUsage(
  metrics: GenerationMetrics,
  response: { usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } }
): void {
  const u = response?.usageMetadata;
  if (!u) return;
  metrics.inputTokens += u.promptTokenCount || 0;
  metrics.outputTokens += (u.candidatesTokenCount || 0) + (u.thoughtsTokenCount || 0);
}

function logGenerationMetrics(entry: Record<string, unknown>): void {
  try {
    console.log(`[GEN_METRICS] ${JSON.stringify(entry)}`);
  } catch {
    // Nunca debe romper la generación
  }
}

function buildStopErrorMessage(reason: 'time_budget' | 'page_failed', page: number): string {
  if (reason === 'time_budget') {
    return `El documento está tardando más de lo normal y no ha dado tiempo a sacar tarjetas. No se ha gastado ninguna generación. Pulsa "Generar" de nuevo para seguir desde la pág. ${page}.`;
  }
  return `La IA no ha podido leer la pág. ${page} (puede estar saturada en este momento). No se ha gastado ninguna generación. Espera un momento y vuelve a intentarlo desde la pág. ${page}.`;
}

function buildPartialDeliveryMessage(
  reason: 'time_budget' | 'page_failed',
  delivered: number,
  nextPage?: number
): string {
  const resume = typeof nextPage === 'number' ? ` La siguiente tanda seguirá desde la pág. ${nextPage}, sin saltarse nada.` : '';
  if (reason === 'time_budget') {
    return `Te entregamos ${delivered} tarjetas para no hacerte esperar más: el documento es denso.${resume}`;
  }
  return `Te entregamos ${delivered} tarjetas: la IA no pudo leer la página siguiente en este momento.${resume}`;
}

/**
 * Modelo global de Google Gemini unificado para rentabilidad y generaciones ilimitadas sostenibles.
 */
const GEMINI_MODEL = GEMINI_DEFAULT_MODEL;

/**
 * Configuración estricta de Gemini generada dinámicamente según el formato de tarjeta:
 * - temperature: 0.25 en Modo Exhaustivo (para exploración sutil de detalles) y 0.15 en Modo Normal.
 * - responseMimeType: 'application/json' y responseJsonSchema para forzar la estructura de salida.
 * - systemInstruction: System Prompt adaptado dinámicamente con buildSystemPrompt basándose en coreExhaustedPrevious e historial sintetizado en tópicos.
 */
function getGeminiConfig(
  format: CardFormat = 'multiple_choice',
  requestedCount?: number,
  existingCardsCount: number = 0,
  coreExhaustedPrevious: boolean = false,
  existingTopicsList: string = '',
  isExhaustiveMode: boolean = false,
  pedagogicalMode?: 'academic' | 'didactic',
  docenteFormat: DocenteFormat = 'mixed_test',
  targetAudience: TargetAudience = 'auto',
  isPracticalMode: boolean = false
) {
  void format;
  void requestedCount;
  return {
    systemInstruction: buildSystemPrompt(
      existingCardsCount,
      coreExhaustedPrevious,
      existingTopicsList,
      pedagogicalMode,
      docenteFormat,
      targetAudience,
      isExhaustiveMode,
      isPracticalMode
    ),
    temperature: isExhaustiveMode ? 0.25 : 0.15,
    responseMimeType: 'application/json',
    responseJsonSchema: flashcardSchema,
    maxOutputTokens: 8192,
  };
}


/**
 * Inyecta la directiva estricta de idioma según las especificaciones de la Fase 25:
 * "GENERA ABSOLUTAMENTE TODO EL CONTENIDO (preguntas, respuestas, opciones y explicaciones) EXCLUSIVAMENTE EN IDIOMA [Idioma del Usuario], ignorando el idioma original de la fuente."
 */
function buildLanguageDirective(lang?: string): string {
  const normalized = (lang || 'es').toLowerCase();
  const targetLanguage = normalized.startsWith('en') ? 'Inglés (English)' : 'Español';
  return `\n\n🚨 DIRECTIVA OBLIGATORIA DE IDIOMA (PRIORIDAD ABSOLUTA):
GENERA ABSOLUTAMENTE TODO EL CONTENIDO (preguntas, respuestas, opciones y explicaciones) EXCLUSIVAMENTE EN IDIOMA ${targetLanguage}, ignorando el idioma original de la fuente.`;
}

/**
 * Resuelve el ID de usuario para control de cuotas SOLO a partir de una identidad verificada:
 * 1. Token JWT (accessToken) validado contra Supabase (apps nativas / WebView).
 * 2. Sesión por cookies en el servidor.
 * Nunca se fía de un userId enviado por el cliente ni del propietario del mazo:
 * si se envía un userId que no coincide con el verificado, se ignora.
 */
async function resolveUserId(
  _deckId?: string,
  explicitUserId?: string,
  accessToken?: string
): Promise<string | null> {
  const auth = await resolveServerAuthContext(accessToken);
  if (!auth.userId) {
    return null;
  }
  if (explicitUserId && explicitUserId.trim() && explicitUserId.trim() !== auth.userId) {
    console.warn('[generateCards] userId enviado no coincide con la identidad verificada; se ignora.');
  }
  return auth.userId;
}

interface ApiLimitCheck {
  allowed: boolean;
  tier: 'free' | 'pro' | 'vip' | 'admin';
  currentCount: number;
  bonusCredits?: number;
  welcomeGenerations?: number;
  phase?: 'welcome' | 'ads' | 'pro' | 'admin';
  userId: string;
  deviceId?: string;
  isAdmin?: boolean;
}

/**
 * Valida la cuota de generación del usuario en api_limits antes de llamar a Gemini según el modelo Freemium (20 Free / 100 PRO)
 * y el escudo físico por dispositivo en device_limits:
 * 0. Administradores (UNLIMITED_ADMIN_EMAILS): Barra libre total sin consumo ni límites.
 * 1. TIER 'pro' o 'vip': Límite de 100 mensuales. Ignora device_limits.
 * 2. TIER 'free':
 *    - Valida límite por dispositivo (máx 20/mes entre cuentas Free en el mismo hardware).
 *    - Si el dispositivo ya consumió 5 generaciones de bienvenida, no concede bienvenida gratuita a cuentas nuevas.
 *    - Valida cuenta (máx 20/mes: 5 bienvenida en el primer mes + hasta 15 con anuncios; en meses siguientes hasta 20 con anuncios).
 */
async function enforceApiLimit(
  userId: string,
  deviceId?: string
): Promise<
  | { check: ApiLimitCheck }
  | { error: 'LIMIT_REACHED' | 'AD_REQUIRED' | 'AUTH_REQUIRED' | 'DEVICE_LIMIT_REACHED'; message?: string }
> {
  try {
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const dbClient = serviceRoleKey
      ? createClient(supabaseUrl, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : supabase;

    let userEmail: string | undefined;
    try {
      const { data: profile } = await dbClient
        .from('profiles')
        .select('email')
        .eq('id', userId)
        .maybeSingle();
      if (profile?.email) {
        userEmail = profile.email;
      }
    } catch {
      // Silencioso
    }

    const isUserAdmin = isAdminEmail(userEmail);
    const isDeviceTest = isTestDevice(deviceId);

    // Consultar y validar cuota atómicamente mediante RPC SECURITY DEFINER con soporte de device_limits
    const { data: rpcData, error: rpcError } = await dbClient.rpc('check_api_limit', {
      p_user_id: userId,
      p_device_id: deviceId || null,
      p_is_admin_email: isUserAdmin,
      p_is_test_device: isDeviceTest,
    });

    if (!rpcError && rpcData) {
      const res = rpcData as {
        allowed?: boolean;
        tier?: 'free' | 'pro' | 'vip' | 'admin';
        count?: number;
        bonus_credits?: number;
        welcome_generations?: number;
        phase?: 'welcome' | 'ads' | 'pro' | 'admin';
        error?: 'LIMIT_REACHED' | 'AD_REQUIRED' | 'AUTH_REQUIRED' | 'DEVICE_LIMIT_REACHED';
        message?: string;
        is_admin?: boolean;
      };

      if (res.allowed === false) {
        if (res.error === 'DEVICE_LIMIT_REACHED') {
          return {
            error: 'DEVICE_LIMIT_REACHED',
            message:
              'Has alcanzado el límite mensual gratuito (20 generaciones). Tu cuota se renovará automáticamente el próximo mes.',
          };
        }
        if (res.error === 'AD_REQUIRED') {
          return { error: 'AD_REQUIRED' };
        }
        if (res.error === 'AUTH_REQUIRED') {
          return { error: 'AUTH_REQUIRED' };
        }
        return { error: 'LIMIT_REACHED', message: res.message };
      }

      return {
        check: {
          allowed: true,
          tier: res.tier || 'free',
          currentCount: typeof res.count === 'number' ? res.count : 0,
          bonusCredits: typeof res.bonus_credits === 'number' ? res.bonus_credits : 0,
          welcomeGenerations: typeof res.welcome_generations === 'number' ? res.welcome_generations : 0,
          phase: res.phase,
          userId,
          deviceId,
          isAdmin: res.is_admin,
        },
      };
    }

    if (rpcError) {
      console.error('Error al invocar check_api_limit RPC en Supabase:', rpcError);
    }

    // Fallback a select directo solo si falla el RPC
    const { data: directData } = await supabase
      .from('api_limits')
      .select('*')
      .eq('user_id', userId)
      .maybeSingle();

    if (directData) {
      const tier = (directData.tier as 'free' | 'pro' | 'vip') || 'free';
      const generationsCount =
        typeof directData.generations_count === 'number' ? directData.generations_count : 0;
      const bonusCredits =
        typeof directData.bonus_credits === 'number' ? directData.bonus_credits : 0;
      const welcomeGenerations =
        typeof directData.welcome_generations === 'number' ? directData.welcome_generations : 0;
      const lastDate = directData.last_generation_date
        ? String(directData.last_generation_date).slice(0, 10)
        : null;

      const currentMonth = new Date().toISOString().slice(0, 7); // YYYY-MM
      const lastMonth = lastDate ? lastDate.slice(0, 7) : null;
      const isSameMonth = lastMonth === currentMonth;
      let count = isSameMonth ? generationsCount : 0;

      // Reseteo mensual perezoso (Lazy Reset) persistente en base de datos si se detecta cambio de mes
      if (!isSameMonth && lastDate) {
        count = 0;
        const todayStr = new Date().toISOString().slice(0, 10);
        try {
          await supabase
            .from('api_limits')
            .update({
              generations_count: 0,
              last_generation_date: todayStr,
              updated_at: new Date().toISOString(),
            })
            .eq('user_id', userId);
        } catch (resetErr) {
          console.warn('Advertencia no bloqueante al persistir lazy reset en fallback de cuota:', resetErr);
        }
      }

      // 1. TIER 'pro' o 'vip': límite 100 mensuales
      if (tier === 'pro' || tier === 'vip') {
        if (count >= 100) {
          return { error: 'LIMIT_REACHED' };
        }
        return {
          check: {
            allowed: true,
            tier,
            currentCount: count,
            bonusCredits,
            welcomeGenerations,
            userId,
          },
        };
      }

      // 2. TIER 'free': tope mensual total de 20 generaciones
      if (count >= 20) {
        return { error: 'LIMIT_REACHED' };
      }

      // Fase Bienvenida: Si welcome_generations < 5 -> permite directamente
      if (welcomeGenerations < 5) {
        return {
          check: {
            allowed: true,
            tier: 'free',
            phase: 'welcome',
            currentCount: count,
            bonusCredits,
            welcomeGenerations,
            userId,
          },
        };
      }

      // Fase Ads (welcome_generations >= 5): requiere crédito bonificado hasta el tope mensual de 20
      if (bonusCredits <= 0) {
        return { error: 'AD_REQUIRED' };
      }

      // Si bonus_credits > 0, permite la generación
      return {
        check: {
          allowed: true,
          tier: 'free',
          phase: 'ads',
          currentCount: count,
          bonusCredits,
          welcomeGenerations,
          userId,
        },
      };
    }

    // Si no se encuentra registro en api_limits y falló el RPC, bloquear por seguridad
    return { error: 'LIMIT_REACHED' };
  } catch (err) {
    console.error('Error crítico al validar api_limits en Supabase:', err);
    return { error: 'LIMIT_REACHED' };
  }
}

/**
 * Incrementa el uso en api_limits tras completarse la generación con la IA mediante RPC atómico:
 * - TIER 'pro'/'vip': suma 1 a generations_count (hasta 100).
 * - TIER 'free' Fase Bienvenida (< 5): suma 1 a welcome_generations y suma 1 a generations_count.
 * - TIER 'free' Fase Ads (>= 5): resta 1 a bonus_credits y suma 1 a generations_count (tope mensual 20).
 */
async function recordApiUsage(userId: string, deviceId?: string) {
  try {
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
    const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL || 'https://placeholder.supabase.co';
    const dbClient = serviceRoleKey
      ? createClient(supabaseUrl, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : supabase;

    let userEmail: string | undefined;
    try {
      const { data: profile } = await dbClient
        .from('profiles')
        .select('email')
        .eq('id', userId)
        .maybeSingle();
      if (profile?.email) {
        userEmail = profile.email;
      }
    } catch {
      // Silencioso
    }

    const isUserAdmin = isAdminEmail(userEmail);
    const isDeviceTest = isTestDevice(deviceId);

    const { error: rpcErr } = await dbClient.rpc('increment_api_generation', {
      p_user_id: userId,
      p_device_id: deviceId || null,
      p_is_admin_email: isUserAdmin,
      p_is_test_device: isDeviceTest,
    });

    if (rpcErr) {
      console.error('Advertencia al invocar increment_api_generation RPC:', rpcErr);
      const todayStr = new Date().toISOString().slice(0, 10);
      const { data: rec } = await dbClient
        .from('api_limits')
        .select('*')
        .eq('user_id', userId)
        .maybeSingle();

      if (rec) {
        const welcome = typeof rec.welcome_generations === 'number' ? rec.welcome_generations : 0;
        const currentCount = typeof rec.generations_count === 'number' ? rec.generations_count : 0;
        const bonus = typeof rec.bonus_credits === 'number' ? rec.bonus_credits : 0;
        const tier = (rec.tier as 'free' | 'pro' | 'vip') || 'free';

        if (tier === 'pro' || tier === 'vip') {
          await dbClient.from('api_limits').update({
            generations_count: currentCount + 1,
            last_generation_date: todayStr,
            updated_at: new Date().toISOString(),
          }).eq('user_id', userId);
        } else if (welcome < 5) {
          // Fase Bienvenida: suma 1 a welcome_generations y suma 1 a generations_count del mes
          await dbClient.from('api_limits').update({
            welcome_generations: welcome + 1,
            generations_count: currentCount + 1,
            last_generation_date: todayStr,
            updated_at: new Date().toISOString(),
          }).eq('user_id', userId);
        } else {
          // Fase Ads: resta 1 a bonus_credits y suma 1 a generations_count
          await dbClient.from('api_limits').update({
            bonus_credits: Math.max(0, bonus - 1),
            generations_count: currentCount + 1,
            last_generation_date: todayStr,
            updated_at: new Date().toISOString(),
          }).eq('user_id', userId);
        }
      } else {
        await dbClient.from('api_limits').upsert({
          user_id: userId,
          welcome_generations: 1,
          generations_count: 1,
          last_generation_date: todayStr,
          tier: 'free',
          bonus_credits: 0,
          updated_at: new Date().toISOString(),
        });
      }
    }
  } catch (err) {
    console.warn('Advertencia no bloqueante al actualizar api_limits:', err);
  }
}

/**
 * Server Action que genera tarjetas a partir de un tema de texto usando Gemini 3.1 Flash-Lite.
 */
export async function generateCardsAction(
  topic: string,
  cardFormat: CardFormat = 'multiple_choice',
  cardCount: number = 10,
  deckId?: string,
  existingQuestions?: string[],
  userId?: string,
  language: string = 'es',
  coreExhaustedPrevious: boolean = false,
  pedagogicalMode: 'academic' | 'didactic' = 'academic',
  docenteFormat: DocenteFormat = 'mixed_test',
  targetAudience: TargetAudience = 'auto',
  isPracticalMode: boolean = false,
  deviceId?: string,
  accessToken?: string
): Promise<GenerateCardsResult> {
  const clock = createGenerationClock();
  const metrics = createGenerationMetrics();
  const cleanTopic = topic.trim();
  if (!cleanTopic) {
    return { success: false, error: 'Por favor introduce un tema para generar tarjetas.' };
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY;
  if (!apiKey) {
    return {
      success: false,
      error:
        'Clave GEMINI_API_KEY no configurada. Por favor define GEMINI_API_KEY en tu archivo .env.local para usar la generación automática.',
    };
  }

  // 0. Protección estricta de Cuotas API / Bypass VIP (sin bypass si no hay usuario resoluble)
  const resolvedUserId = await resolveUserId(deckId, userId, accessToken);
  if (!resolvedUserId) {
    console.warn('No se pudo resolver user_id para control de cuota. Sesión requerida.');
    return { success: false, error: 'AUTH_REQUIRED' };
  }

  const checkResult = await enforceApiLimit(resolvedUserId, deviceId);
  if ('error' in checkResult) {
    return {
      success: false,
      error: checkResult.error,
      message: 'message' in checkResult ? checkResult.message : undefined,
    };
  }
  const apiCheck = checkResult.check;

  // Límite seguro: hasta 40 tarjetas en Modo Didáctico y 30 en Modo Estudio
  const maxAllowed =
    pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente'
      ? 40
      : 30;
  const targetCount = Math.max(1, Math.min(maxAllowed, cardCount || 10));

  try {
    // 1. Consultar historial de tarjetas existentes en este mazo para la Memoria de Progreso
    const existingCards = await fetchExistingCardsHistory(deckId, existingQuestions);
    const existingTopicsList = extractUniqueTopicsList(existingCards);
    const progressMemoryPrompt = buildProgressMemorySection(existingCards);
    const languageDirective = buildLanguageDirective(language);
    const ai = new GoogleGenAI({ apiKey });

    let candidateCards: GeneratedCard[] = [];
    let coreExhausted = false;

    if (targetCount >= 20) {
      // =========================================================================
      // CONCURRENT BATCHING (Peticiones Paralelas para Lotes Grandes)
      // =========================================================================
      const totalRequestedCards = targetCount;
      const batch1Target = Math.ceil(totalRequestedCards / 2);
      const batch2Target = totalRequestedCards - batch1Target;

      const { directive: dir1, integrityNote: note1 } = buildTargetCountDirective(
        batch1Target,
        existingCards.length
      );
      const { directive: dir2, integrityNote: note2 } = buildTargetCountDirective(
        batch2Target,
        existingCards.length
      );

      const prompt1 = `Eres un pedagogo experto en ciencias cognitivas y diseño de flashcards para el algoritmo de repetición espaciada FSRS.
${dir1}

ENFOQUE DE PARTICIÓN CONCURRENTE (LOTE 1/2): Concéntrate en las DEFINICIONES, FUNDAMENTOS TEÓRICOS, ESTRUCTURAS, PRINCIPIOS Y MECANISMOS DE FUNCIONAMIENTO sobre el tema: "${cleanTopic}".

${RIGOR_WARNING_DIRECTIVE}

${getGlobalRules(cardFormat, batch1Target, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, false, isPracticalMode)}

${getFormatInstructions(cardFormat)}

${progressMemoryPrompt ? `${progressMemoryPrompt}\n\n` : ''}REGLA CRÍTICA DE INTEGRIDAD:
La integridad estructural del JSON es prioridad absoluta y DEBES devolver un objeto con "inventario_factual" (array de objetos con id, tipo y declaracion_factual como mapa previo), "core_exhausted" (booleano) y "cards" (${note1} "${cardFormat}", numeradas estrictamente con generation_index del 1 al N).

${languageDirective}`;

      const prompt2 = `Eres un pedagogo experto en ciencias cognitivas y diseño de flashcards para el algoritmo de repetición espaciada FSRS.
${dir2}

ENFOQUE DE PARTICIÓN CONCURRENTE (LOTE 2/2): Concéntrate en las CLASIFICACIONES, APLICACIONES PRÁCTICAS, COMPARACIONES, LÍMITES, EXCEPCIONES Y CASOS ESPECIALES sobre el tema: "${cleanTopic}".

${RIGOR_WARNING_DIRECTIVE}

${getGlobalRules(cardFormat, batch2Target, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, false, isPracticalMode)}

${getFormatInstructions(cardFormat)}

${progressMemoryPrompt ? `${progressMemoryPrompt}\n\n` : ''}REGLA CRÍTICA DE INTEGRIDAD:
La integridad estructural del JSON es prioridad absoluta y DEBES devolver un objeto con "inventario_factual" (array de objetos con id, tipo y declaracion_factual como mapa previo), "core_exhausted" (booleano) y "cards" (${note2} "${cardFormat}", numeradas estrictamente con generation_index del 1 al N).

${languageDirective}`;

      console.log(
        `[Concurrent Batching Tema] Invocando 2 llamadas concurrentes a Gemini Flash-Lite (${batch1Target} y ${batch2Target} tarjetas)...`
      );

      const [res1, res2] = await Promise.allSettled([
        callGeminiRaw(ai, {
          model: GEMINI_MODEL,
          contents: prompt1,
          config: getGeminiConfig(
            cardFormat,
            batch1Target,
            existingCards.length,
            coreExhaustedPrevious,
            existingTopicsList,
            false,
            pedagogicalMode,
            docenteFormat,
            targetAudience,
            isPracticalMode
          ),
        }, { clock, metrics, timeoutMs: TEXT_CALL_TIMEOUT_MS, label: 'Tema lote 1' }),
        callGeminiRaw(ai, {
          model: GEMINI_MODEL,
          contents: prompt2,
          config: getGeminiConfig(
            cardFormat,
            batch2Target,
            existingCards.length,
            coreExhaustedPrevious,
            existingTopicsList,
            false,
            pedagogicalMode,
            docenteFormat,
            targetAudience,
            isPracticalMode
          ),
        }, { clock, metrics, timeoutMs: TEXT_CALL_TIMEOUT_MS, label: 'Tema lote 2' }),
      ]);

      let b1Exhausted = false;
      let b2Exhausted = false;
      let atLeastOneSuccess = false;

      if (res1.status === 'fulfilled' && res1.value.text) {
        try {
          const parsed1 = parseGeminiBatchResponse(res1.value.text);
          candidateCards.push(...parsed1.cards);
          b1Exhausted = parsed1.coreExhausted;
          atLeastOneSuccess = true;
          console.log(`[Concurrent Batching Tema] Lote 1 OK: ${parsed1.cards.length} tarjetas.`);
        } catch (e1) {
          console.warn('[Concurrent Batching Tema] Error parseando Lote 1:', e1);
        }
      } else if (res1.status === 'rejected') {
        console.warn('[Concurrent Batching Tema] Lote 1 falló:', res1.reason);
      }

      if (res2.status === 'fulfilled' && res2.value.text) {
        try {
          const parsed2 = parseGeminiBatchResponse(res2.value.text);
          candidateCards.push(...parsed2.cards);
          b2Exhausted = parsed2.coreExhausted;
          atLeastOneSuccess = true;
          console.log(`[Concurrent Batching Tema] Lote 2 OK: ${parsed2.cards.length} tarjetas.`);
        } catch (e2) {
          console.warn('[Concurrent Batching Tema] Error parseando Lote 2:', e2);
        }
      } else if (res2.status === 'rejected') {
        console.warn('[Concurrent Batching Tema] Lote 2 falló:', res2.reason);
      }

      if (!atLeastOneSuccess || candidateCards.length === 0) {
        const suggestedCount = targetCount >= 20 ? 10 : 5;
        const formatSuffix = cardFormat === 'multiple_choice' ? ' tipo test' : '';
        return {
          success: false,
          error:
            res1.status === 'rejected' && res2.status === 'rejected'
              ? 'La IA está saturada en este momento y no ha respondido. No se ha gastado ninguna generación. Vuelve a intentarlo en unos segundos.'
              : `El tema es demasiado denso para ${targetCount} tarjetas${formatSuffix}. Por favor, intenta generar ${suggestedCount}.`,
        };
      }

      coreExhausted = b1Exhausted && b2Exhausted;
    } else {
      // Lote individual para targetCount < 20 (ej. 5, 10, 15)
      const requestCount = targetCount;
      const { directive: targetCountDirective, integrityNote } = buildTargetCountDirective(
        requestCount,
        existingCards.length
      );

      const prompt = `Eres un pedagogo experto en ciencias cognitivas y diseño de flashcards para el algoritmo de repetición espaciada FSRS.
${targetCountDirective}

Cubre los conceptos clave sobre el tema: "${cleanTopic}".

${RIGOR_WARNING_DIRECTIVE}

${getGlobalRules(cardFormat, requestCount, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, false, isPracticalMode)}

${getFormatInstructions(cardFormat)}

${progressMemoryPrompt ? `${progressMemoryPrompt}\n\n` : ''}REGLA CRÍTICA DE INTEGRIDAD:
La integridad estructural del JSON es prioridad absoluta y DEBES devolver un objeto con "inventario_factual" (array de objetos con id, tipo y declaracion_factual como mapa de extracción), "core_exhausted" (booleano) y "cards" (${integrityNote} "${cardFormat}", numeradas estrictamente con generation_index del 1 al N). Para asegurar que las tarjetas quepan dentro del límite sin truncarse, formula preguntas, textos, opciones (si aplica) y respuestas directas y concisas.

${languageDirective}`;

      const response = await callGeminiRaw(ai, {
        model: GEMINI_MODEL,
        contents: prompt,
        config: getGeminiConfig(
          cardFormat,
          requestCount,
          existingCards.length,
          coreExhaustedPrevious,
          existingTopicsList,
          false,
          pedagogicalMode,
          docenteFormat,
          targetAudience,
          isPracticalMode
        ),
      }, { clock, metrics, timeoutMs: TEXT_CALL_TIMEOUT_MS, label: 'Tema' });

      try {
        const parsed = parseGeminiBatchResponse(response.text);
        candidateCards = parsed.cards;
        coreExhausted = parsed.coreExhausted;
      } catch (err: unknown) {
        console.warn('Fallo al parsear JSON de Gemini en generateCardsAction:', err);
        const suggestedCount = targetCount >= 20 ? 10 : 5;
        const formatSuffix = cardFormat === 'multiple_choice' ? ' tipo test' : '';
        return {
          success: false,
          error: `El tema es demasiado denso para ${targetCount} tarjetas${formatSuffix}. Por favor, intenta generar ${suggestedCount}.`,
        };
      }
    }

    const isDocenteMode =
      pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente';

    if (isDocenteMode && candidateCards.length > 0) {
      for (const card of candidateCards) {
        if (!card.front || FORMAT_LABEL_REGEX.test(card.front.trim())) {
          card.front = (card.question || '').trim();
        }
        if (!card.question || FORMAT_LABEL_REGEX.test(card.question.trim())) {
          card.question = card.front;
        }
        normalizeDocenteCandidateCard(card);
      }
    }

    // =========================================================================
    // BARRERA DETERMINISTA SEMÁNTICA Y LÉXICA (Gatekeeper Anti-Duplicados)
    // =========================================================================
    const { uniqueCards, duplicateCount } = await deduplicateCandidateCards({
      candidateCards: candidateCards,
      existingCards,
      apiKey,
      similarityThreshold: 0.88,
      targetCount,
    });

    if (duplicateCount > 0) {
      console.log(
        `[Tema] 🛡️ Barrera Determinista activada: Se eliminaron ${duplicateCount} tarjetas duplicadas de la tirada.`
      );
    }

    const processedCards = await finalizeGeneratedCards(
      processGeneratedCards(
        uniqueCards,
        targetCount,
        cardFormat,
        isDocenteMode,
        isDocenteMode
      ),
      { apiKey, clock, language, existingCards }
    );

    // Si tras purgar duplicados no se alcanzó la cuota solicitada, la materia troncal está agotándose
    if (processedCards.length < targetCount) {
      coreExhausted = true;
    }

    const temaMetrics = {
      source: 'tema',
      docente: isDocenteMode,
      exhaustive: false,
      format: cardFormat,
      requested: targetCount,
      candidates: candidateCards.length,
      duplicatesRemoved: duplicateCount,
      existingInDeck: existingCards.length,
      elapsedMs: clock.elapsedMs(),
      ...metrics,
    };

    // Nunca se cobra una generación que no entrega tarjetas
    if (processedCards.length === 0) {
      logGenerationMetrics({ ...temaMetrics, delivered: 0, stopReason: 'no_cards' });
      return {
        success: false,
        core_exhausted: true,
        error:
          'Todas las tarjetas nuevas ya estaban en el mazo. Prueba con un tema más concreto. No se ha gastado ninguna generación.',
      };
    }

    logGenerationMetrics({ ...temaMetrics, delivered: processedCards.length, stopReason: 'completed' });

    // Registrar uso en api_limits tras generación exitosa (nunca se regalan créditos)
    if (apiCheck) {
      await recordApiUsage(apiCheck.userId, apiCheck.deviceId);
    }

    // Procesar y garantizar 4 opciones con aleatorización Fisher-Yates
    return {
      success: true,
      core_exhausted: coreExhausted,
      cards: processedCards,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error desconocido al conectar con Gemini';
    console.error('Error in generateCardsAction:', err);
    return {
      success: false,
      error: `No se pudieron generar las tarjetas (la IA no respondió bien). No se ha gastado ninguna generación. Detalle: ${message}`,
    };
  }
}

/**
 * Saneamiento de Ruta (Path Parsing):
 * Extrae exclusivamente el path relativo del archivo dentro del bucket de Supabase Storage.
 * Si recibe una URL completa (con 'http' o dominio de Supabase), o prefijos de API/bucket,
 * los corta devolviendo únicamente la ruta interna limpia (ej. '123/file.pdf').
 * También detecta y extrae el nombre del bucket si viene incluido en la URL o ruta.
 */
function sanitizeStoragePath(
  rawPath: string,
  defaultBucket: string = 'user-documents'
): { cleanPath: string; bucket: string } {
  if (!rawPath || typeof rawPath !== 'string') {
    return { cleanPath: '', bucket: defaultBucket };
  }

  let path = rawPath.trim();

  // 1. Quitar query parameters y fragmentos (# y ?)
  path = path.split('?')[0].split('#')[0];

  // 2. Si contiene protocolo http:// o https://, extraer el pathname
  if (/^https?:\/\//i.test(path)) {
    try {
      const url = new URL(path);
      path = url.pathname;
    } catch {
      path = path.replace(/^https?:\/\/[^\/]+/i, '');
    }
  }

  let bucket = defaultBucket;

  // 3. Detectar rutas estándar de Supabase Storage:
  // ej. /storage/v1/object/public/mis-documentos/123/file.pdf -> bucket: mis-documentos, path: 123/file.pdf
  // ej. /storage/v1/object/sign/user-documents/123/file.pdf -> bucket: user-documents, path: 123/file.pdf
  // ej. /storage/v1/object/authenticated/user-documents/123/file.pdf -> bucket: user-documents, path: 123/file.pdf
  // ej. /storage/v1/object/user-documents/123/file.pdf -> bucket: user-documents, path: 123/file.pdf
  // ej. /storage/v1/render/image/public/user-documents/123/file.pdf -> bucket: user-documents, path: 123/file.pdf
  const supabaseStorageRegex =
    /(?:^|\/)storage\/v1\/(?:object|render\/image)\/(?:public\/|sign\/|authenticated\/)?([^\/]+)\/(.+)$/i;
  const match = path.match(supabaseStorageRegex);

  if (match) {
    bucket = match[1] || defaultBucket;
    path = match[2];
  } else {
    // Si no contiene el prefijo de API pero incluye diagonales al inicio
    path = path.replace(/^\/+/, '');

    // Si comienza con el nombre del bucket por defecto
    if (path.startsWith(`${defaultBucket}/`)) {
      path = path.slice(defaultBucket.length + 1);
    } else {
      const commonBuckets = ['user-documents', 'mis-documentos', 'documents', 'files'];
      for (const b of commonBuckets) {
        if (path.startsWith(`${b}/`)) {
          bucket = b;
          path = path.slice(b.length + 1);
          break;
        }
      }
    }
  }

  // 4. Limpiar diagonales residuales al inicio y final
  path = path.replace(/^\/+/, '').replace(/\/+$/, '');

  // 5. Decodificar posibles caracteres de URL (%20, etc.)
  try {
    path = decodeURIComponent(path);
  } catch {
    // Conservar la ruta saneada si la decodificación falla
  }

  return { cleanPath: path, bucket };
}

/**
 * Server Action Multimodal:
 * Recibe un archivo alojado en Supabase Storage (PDF, MP4, MP3 o TXT),
 * lo descarga y lo envía a Gemini 3.8 Flash como inlineData para extraer y
 * estructurar los conceptos clave en un conjunto de flashcards según el formato y cantidad elegidos.
 */
export async function generateCardsFromDocumentAction(
  input: MultimodalDocumentInput
): Promise<GenerateCardsResult> {
  // Reloj y métricas de fiabilidad (se cuentan desde que llega la petición)
  const clock = createGenerationClock();
  const metrics = createGenerationMetrics();
  const {
    deckId,
    storagePath,
    signedUrl,
    mimeType,
    fileName,
    customPrompt,
    focusInstruction: rawFocus,
    cardFormat = 'multiple_choice',
    cardCount = 10,
    existingQuestions,
    language = 'es',
    coreExhaustedPrevious = false,
    isExhaustiveMode = false,
    isPracticalMode = false,
    pedagogicalMode = 'academic',
    docenteFormat = 'mixed_test',
    targetAudience = 'auto',
  } = input;

  if (!storagePath && !signedUrl) {
    return { success: false, error: 'Ruta de archivo de Supabase Storage no proporcionada.' };
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY;
  if (!apiKey) {
    return {
      success: false,
      error:
        'Clave GEMINI_API_KEY no configurada. Por favor define GEMINI_API_KEY en tu archivo .env.local para usar la generación multimodal.',
    };
  }

  // 0. Protección estricta de Cuotas API / Bypass VIP (sin bypass si no hay usuario resoluble)
  const resolvedUserId = await resolveUserId(input.deckId, input.userId, input.accessToken);
  if (!resolvedUserId) {
    console.warn('No se pudo resolver user_id para control de cuota en documento. Sesión requerida.');
    return { success: false, error: 'AUTH_REQUIRED' };
  }

  const checkResult = await enforceApiLimit(resolvedUserId, input.deviceId);
  if ('error' in checkResult) {
    return {
      success: false,
      error: checkResult.error,
      message: 'message' in checkResult ? checkResult.message : undefined,
    };
  }
  const apiCheck = checkResult.check;

  // Límite seguro: hasta 40 tarjetas en Modo Didáctico y 30 en Modo Estudio
  const maxAllowed =
    pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente'
      ? 40
      : 30;
  const targetCount = Math.max(1, Math.min(maxAllowed, cardCount || 10));

  try {
    let fileArrayBuffer: ArrayBuffer;

    // 1. Bypass de Autenticación (Service Role Key):
    // Para tareas de servidor de larga duración como la extracción de páginas, se instancia
    // un cliente de administrador usando process.env.SUPABASE_SERVICE_ROLE_KEY.
    // Esto garantiza que la descarga jamás arroje un error de permisos o caducidad de sesión.
    const supabaseUrl =
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      'https://placeholder.supabase.co';
    const serviceRoleKey =
      process.env.SUPABASE_SERVICE_ROLE_KEY ||
      process.env.SUPABASE_SERVICE_KEY;

    if (!serviceRoleKey) {
      console.warn(
        '[generateCardsFromDocumentAction] Advertencia: SUPABASE_SERVICE_ROLE_KEY no está configurada. Usando cliente por defecto (riesgo de caducidad de sesión en tareas largas).'
      );
    }

    const storageAdminClient = serviceRoleKey
      ? createClient(supabaseUrl, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : supabase;

    // Saneamiento de Ruta (Path Parsing): Antes de llamar a download(), extraer exclusivamente
    // el path relativo limpio del archivo. Si la variable contiene 'http' o la URL de Supabase,
    // se corta (ej. https://.../storage/v1/object/public/mis-documentos/123/file.pdf -> 123/file.pdf).
    const rawTarget = storagePath || signedUrl || '';
    const { cleanPath: initialCleanPath, bucket: targetBucket } = sanitizeStoragePath(rawTarget, 'user-documents');
    let cleanPath = initialCleanPath;

    if (cleanPath) {
      // Blindaje de la ruta antes de la descarga:
      // Remueve query strings, barras iniciales redundantes y decodifica caracteres URI
      cleanPath = cleanPath.split('?')[0].replace(/^\/+/, '');
      try {
        cleanPath = decodeURIComponent(cleanPath);
      } catch {
        // Preserva cleanPath si ocurre un error en la decodificación
      }

      console.log('[generateCardsFromDocumentAction] Descargando desde bucket:', targetBucket, 'path:', cleanPath);
      const { data, error } = await storageAdminClient.storage
        .from(targetBucket)
        .download(cleanPath);

      if (error || !data) {
        console.warn(
          `[generateCardsFromDocumentAction] Falló descarga nativa de cleanPath (${cleanPath}) en bucket '${targetBucket}':`,
          error?.message
        );
        if (signedUrl) {
          console.log(`[generateCardsFromDocumentAction] Fallback a signedUrl...`);
          const response = await fetch(signedUrl);
          if (!response.ok) {
            throw new Error(
              `Error HTTP al descargar de Supabase Storage: ${response.statusText} (${response.status})`
            );
          }
          fileArrayBuffer = await response.arrayBuffer();
        } else {
          throw error || new Error(`No se pudo descargar el archivo desde el bucket '${targetBucket}' (${cleanPath}).`);
        }
      } else {
        // data es un Blob descargado nativamente de Supabase Storage
        fileArrayBuffer = await data.arrayBuffer();
      }
    } else if (signedUrl) {
      const response = await fetch(signedUrl);
      if (!response.ok) {
        throw new Error(
          `Error HTTP al descargar de Supabase Storage: ${response.statusText} (${response.status})`
        );
      }
      fileArrayBuffer = await response.arrayBuffer();
    } else {
      throw new Error('Ruta de archivo de Supabase Storage no proporcionada o no válida tras el saneamiento.');
    }

    // 2. Normalizar tipo MIME soportado
    let normalizedMime = mimeType;
    if (fileName) {
      const ext = fileName.split('.').pop()?.toLowerCase();
      if (ext === 'pdf') normalizedMime = 'application/pdf';
      else if (ext === 'docx') normalizedMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
      else if (ext === 'doc') normalizedMime = 'application/msword';
      else if (ext === 'mp3') normalizedMime = 'audio/mpeg';
      else if (ext === 'wav') normalizedMime = 'audio/wav';
      else if (ext === 'm4a') normalizedMime = 'audio/mp4';
      else if (ext === 'ogg') normalizedMime = 'audio/ogg';
      else if (ext === 'mp4') normalizedMime = 'video/mp4';
      else if (ext === 'mov') normalizedMime = 'video/quicktime';
      else if (ext === 'webm') normalizedMime = 'video/webm';
      else if (ext === 'txt') normalizedMime = 'text/plain';
    }

    // Gatekeeper PRO: Validación estricta de suscripción para archivos de Audio y Vídeo
    const isAudioOrVideo =
      normalizedMime?.startsWith('audio/') ||
      normalizedMime?.startsWith('video/') ||
      normalizedMime === 'audio/mpeg' ||
      normalizedMime === 'audio/wav' ||
      Boolean(fileName && /\.(mp3|wav|ogg|m4a|aac|flac|mp4|mov|webm)$/i.test(fileName));

    if (isAudioOrVideo && apiCheck.tier !== 'pro' && apiCheck.tier !== 'vip' && apiCheck.tier !== 'admin') {
      return {
        success: false,
        error:
          'El procesamiento de archivos de Audio y Vídeo es exclusivo para miembros PRO. Por favor actualiza tu suscripción en Flashmente PRO para desbloquear esta funcionalidad.',
      };
    }

    // Identificar si es un documento de Word (.docx o .doc)
    const isWordDocument =
      normalizedMime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
      normalizedMime === 'application/msword' ||
      Boolean(fileName && /\.(docx|doc)$/i.test(fileName));

    let wordPages: VirtualDocxPage[] = [];
    let extractedWordText = '';
    if (isWordDocument) {
      try {
        const fileBuffer = Buffer.from(fileArrayBuffer);
        wordPages = await parseDocxIntoVirtualPages(fileBuffer);
        extractedWordText = wordPages.map((p) => p.text).join('\n\n');
      } catch (docxErr) {
        console.warn('Advertencia al parsear documento Word con imágenes:', docxErr);
      }

      if (!wordPages || wordPages.length === 0) {
        return {
          success: false,
          error: `No se pudo extraer texto legible del documento de Word "${fileName || 'documento'}". Asegúrate de que contenga texto y no esté protegido por contraseña.`,
        };
      }

      // Pre-generación en paralelo no bloqueante del Resumen Completo para documentos Word
      if (extractedWordText && extractedWordText.trim().length > 50 && deckId && resolvedUserId) {
        void generateExhaustiveSummaryFromRawText(
          deckId,
          resolvedUserId,
          extractedWordText,
          language === 'en' ? 'en' : 'es'
        ).catch((guideErr) => {
          console.warn('[generateCardsFromDocumentAction] Advertencia en pre-generación de guía Word:', guideErr);
        });
      }
    }

    // Identificar si es un documento de texto plano
    if ((normalizedMime === 'text/plain' || (fileName && /\.txt$/i.test(fileName))) && deckId && resolvedUserId) {
      try {
        const txtContent = Buffer.from(fileArrayBuffer).toString('utf-8');
        if (txtContent && txtContent.trim().length > 50) {
          void generateExhaustiveSummaryFromRawText(
            deckId,
            resolvedUserId,
            txtContent,
            language === 'en' ? 'en' : 'es'
          ).catch((guideErr) => {
            console.warn('[generateCardsFromDocumentAction] Advertencia en pre-generación de guía TXT:', guideErr);
          });
        }
      } catch (txtParseErr) {
        console.warn('[generateCardsFromDocumentAction] No se pudo leer buffer como texto plano:', txtParseErr);
      }
    }

    // Identificar si es un documento PDF
    const isPdfDocument =
      normalizedMime === 'application/pdf' ||
      Boolean(fileName && /\.pdf$/i.test(fileName));

    // 3. Procesar instrucción de enfoque y aislar rango de páginas para PDFs (Aislamiento Multimodal con pdf-lib)
    const focusInstruction = (rawFocus || customPrompt || '').trim();
    const parsedRange = parsePageRange(
      input.pageRange,
      input.pageStart,
      input.pageEnd,
      focusInstruction
    );

    // FASE 1: MOTOR DE EXTRACCIÓN SECUENCIAL PÁGINA POR PÁGINA (BUCLE ACUMULADOR)
    const fileBuffer = isPdfDocument ? Buffer.from(fileArrayBuffer) : null;
    const ai = new GoogleGenAI({ apiKey });

    if (isPdfDocument && fileBuffer) {
      const srcDoc = await PDFDocument.load(fileBuffer, { ignoreEncryption: true });
      const totalPages = srcDoc.getPageCount();

      if (totalPages === 0) {
        throw new Error('El PDF no contiene páginas válidas.');
      }

      // 1. Determinar página de inicio (cursorPage) y límite final (finalPage)
      const startPage = Math.max(
        1,
        Math.min(
          input.cursorPage ?? input.pageStart ?? parsedRange.startPage ?? 1,
          totalPages
        )
      );

      const finalPage = Math.min(
        input.pageEnd ?? parsedRange.endPage ?? totalPages,
        totalPages
      );

      if (startPage > finalPage) {
        return {
          success: false,
          error: `La página de inicio (${startPage}) supera la página final delimitada (${finalPage}).`,
        };
      }

      // 2. Historial de tarjetas existentes en este mazo para el Gatekeeper y Memoria de Página
      const existingCards = await fetchExistingCardsHistory(deckId, existingQuestions);

      const isFocusActive = Boolean(focusInstruction && focusInstruction.trim().length > 0);
      const isTableFocus = isFocusActive && /\b(tabla|cuadro|\d)\b/i.test(focusInstruction);

      // 3. Directiva de Extracción: 'Modo Exhaustivo Forzado' vs 'Libertad Universal Estándar'
      // Si Enfoque Temático está activo, se desconectan las directivas restrictivas de tablas
      const tablesDirective = isFocusActive ? '' : (isExhaustiveMode ? EXHAUSTIVE_TABLES_DIRECTIVE : NORMAL_TABLES_DIRECTIVE);

      const singleCoreConceptDirective = isExhaustiveMode
        ? `### REGLA DE COBERTURA MULTIDIMENSIONAL SIN CLONES (MODO EXHAUSTIVO):
En Modo Exhaustivo está expresamente PERMITIDO Y EXIGIDO formular tarjetas independientes para evaluar las distintas dimensiones o facetas de una misma entidad, concepto o proceso sustancial (por ejemplo: 1 tarjeta para su definición/sinónimo técnico, 1 para su origen/fuentes/requisitos, 1 para su función/mecanismo basal y 1 para su patología/consecuencia/límite).
Lo que queda TERMINANTEMENTE PROHIBIDO es generar clones redundantes que pregunten exactamente el mismo dato fáctico con la misma respuesta nuclear reformulada.`
        : SINGLE_CORE_CONCEPT_DIRECTIVE;

      const sweepDirective = isExhaustiveMode ? EXHAUSTIVE_SWEEP_DIRECTIVE : COMPREHENSIVE_SWEEP_DIRECTIVE;

      const universalDirective = isExhaustiveMode
        ? `DIRECTIVA BASE UNIVERSAL DE EXTRACCIÓN TRONCAL RIGUROSA:
Tu objetivo es diseccionar la página actual y extraer con rigor e intensidad TODOS sus conceptos clave, principios rectores, mecanismos de causa-efecto, definiciones sustanciales y clasificaciones vertebrales, con total independencia de la temática o disciplina del documento.
- Extrae con rigor e intensidad cada concepto sustancial, mecanismo, definición, dato cuantitativo y clasificación del texto principal y sus tablas complementarias.
- Queda ESTRICTAMENTE PROHIBIDO inventar información o formular preguntas triviales de relleno. Si la página contiene poco contenido evaluable (ej. una portada, un índice o imágenes decorativas), devuelve únicamente las preguntas válidas respaldadas por el texto, o un array vacío []. Sé implacable donde haya conocimiento sustancial, y sobrio donde no lo haya.

${sweepDirective}

${singleCoreConceptDirective}

${CONTENT_HIERARCHY_DIRECTIVE}
${tablesDirective ? `\n${tablesDirective}\n` : ''}
${STRICT_GROUNDING_DIRECTIVE}

${EDITORIAL_ARTIFACTS_DIRECTIVE}`
        : `DIRECTIVA BASE UNIVERSAL DE EXTRACCIÓN TRONCAL RIGUROSA:
Tu objetivo es diseccionar la página actual y extraer con rigor e intensidad TODOS sus conceptos clave, principios rectores, mecanismos de causa-efecto, definiciones sustanciales y clasificaciones vertebrales, con total independencia de la temática o disciplina del documento.
- Modula la densidad adaptativa de forma pura según la riqueza intrínseca del texto, sin forzar cuotas ni topes numéricos arbitrarios.
- Queda ESTRICTAMENTE PROHIBIDO inventar información o formular preguntas triviales de relleno. Si la página contiene poco contenido evaluable (ej. una portada, un índice o imágenes decorativas), devuelve únicamente las preguntas válidas respaldadas por el texto, o un array vacío []. Sé implacable donde haya conocimiento sustancial, y sobrio donde no lo haya.

${COMPREHENSIVE_SWEEP_DIRECTIVE}

${singleCoreConceptDirective}

${CONTENT_HIERARCHY_DIRECTIVE}
${tablesDirective ? `\n${tablesDirective}\n` : ''}
${STRICT_GROUNDING_DIRECTIVE}

${EDITORIAL_ARTIFACTS_DIRECTIVE}`;

      const exhaustiveDirective = isExhaustiveMode
        ? `\n\n${EXHAUSTIVE_MODE_MANDATE}\n\n`
        : '';

      const isDocenteMode = pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente';

      console.log('[DEBUG GENERATION]', {
        pedagogicalMode,
        isDocenteMode,
        isExhaustiveMode,
        startPage,
        finalPage,
        targetCount,
      });

      let singlePageSystemPrompt = '';

      if (isFocusActive) {
        singlePageSystemPrompt += `🚨 MODO ENFOQUE TEMÁTICO - VERSO LIBRE:
El usuario ha solicitado centrarse específicamente en: "${focusInstruction}".
Tu ÚNICA prioridad es exprimir al máximo todo lo relacionado con este tema en la página actual.
Ignora cualquier restricción general sobre tablas o resúmenes de capítulo si guardan relación con este tema.
Genera de 15 a 25 preguntas si la página contiene datos sustanciales sobre este tema.
PAUTA UNIVERSAL CUANDO EL FOCO SEA UNA TABLA O CUADRO:
Prioriza preguntas sobre:
1) Comparaciones de variación según condición o estado.
2) Extremos superiores e inferiores de cada categoría.
3) Criterios generales y notas al pie.
4) Elementos representativos de cada columna.\n\n`;
      }

      if (isDocenteMode) {
        singlePageSystemPrompt += `${buildDidacticModeDirective(docenteFormat, targetAudience)}\n\n`;
        if (isPracticalMode) {
          singlePageSystemPrompt += `${PRACTICAL_MODE_DIRECTIVE}\n\n`;
        }
        singlePageSystemPrompt += `${universalDirective}\n\n`;
        if (isExhaustiveMode) {
          singlePageSystemPrompt += `${buildUniversalCalibrationDirective(true)}\n\n`;
        }
        singlePageSystemPrompt += `${EXCLUSION_ANALOGIES_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${NO_EDITORIAL_REFERENCES_DIRECTIVE}\n\n`;
        if (isExhaustiveMode) {
          singlePageSystemPrompt += `${exhaustiveDirective}\n\n`;
        }
        singlePageSystemPrompt += `${DISTRACTOR_VEROSIMILITUDE_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${ZERO_MISMATCH_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${getDidacticFormatSection(docenteFormat)}\n`;
        singlePageSystemPrompt += `\nRECORDATORIO MODO DOCENTE / DIDÁCTICO: Realiza un barrido homogéneo por todo el texto, transformando el contenido en ejercicios y problemas prácticos de examen para alumnos, omitiendo metadatos de aula (ejercicios, bloques, unidades) y omitiendo preguntas sobre transcripciones fonéticas.`;
      } else {
        singlePageSystemPrompt += `${TEXT_DENSITY_ADAPTIVE_DISTRACTOR_DIRECTIVE}\n\n`;
        if (isPracticalMode) {
          singlePageSystemPrompt += `${PRACTICAL_MODE_DIRECTIVE}\n\n`;
        }
        singlePageSystemPrompt += `${buildUniversalCalibrationDirective(isExhaustiveMode)}\n\n`;
        singlePageSystemPrompt += `${DISTRACTOR_VEROSIMILITUDE_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${ZERO_MISMATCH_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${EXCLUSION_ANALOGIES_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${NO_EDITORIAL_REFERENCES_DIRECTIVE}\n\n`;
        if (!isFocusActive) {
          singlePageSystemPrompt += `${CHAPTER_SUMMARY_PAGES_DIRECTIVE}\n\n`;
        }
        // universalDirective es la base obligatoria de calidad, rigor y sin artefactos
        singlePageSystemPrompt += `${universalDirective}\n\n`;
        if (isPracticalMode) {
          singlePageSystemPrompt += `🎯 DIRECTIVA DE BARRIDO PRÁCTICO Y SITUACIONAL:
Transforma el 100% de los hechos del inventario_factual (1 hecho clave = 1 mini-caso aplicado) sin omitir definiciones base, planteando situaciones reales breves de toma de decisiones o aplicación donde dicho concepto, mecanismo u origen sea indispensable para resolver el caso.\n\n`;
        }
        singlePageSystemPrompt += `${getFormatRule(cardFormat)}`;
        singlePageSystemPrompt += `\n${getFormatInstructions(cardFormat)}`;
        singlePageSystemPrompt += `\n\nREGLA DE INTEGRIDAD ESTRUCTURAL CON INVENTARIO FACTUAL:
Devuelve un objeto JSON estructurado con:
- "inventario_factual": array obligatorio de objetos [{ "id": "H1", "tipo": "1_identidad_definicion"|"2_funcion_mecanismo"|"3_origen_fuente_requisitos"|"4_consecuencia_falla_limite"|"5_detalle_tabla_nota", "declaracion_factual": "..." }] con el desglose exhaustivo de TODOS los hechos atómicos, definiciones y relaciones de la página antes de generar las tarjetas.
- "core_exhausted": booleano que indica si la página ha sido vaciada conceptualmente.
- "cards": array dinámico con las tarjetas de estudio generadas evaluando directa y rigurosamente los hechos del inventario_factual (numeradas estrictamente con generation_index del 1 al N, formuladas según el formato "${cardFormat}").`;
      }

      singlePageSystemPrompt += buildLanguageDirective(language);

      let tarjetasAcumuladas: GeneratedCard[] = [];
      const docenteCardChunk = new Map<GeneratedCard, number>();
      const docenteQuotaByChunk = new Map<number, number>();
      const accumulatedHistory: ExistingCardHistoryItem[] = [...existingCards];
      let lastProcessedPage = startPage;
      // Fiabilidad: motivo de parada anticipada y página desde la que hay que seguir (nunca se salta una página)
      let stopReason: 'time_budget' | 'page_failed' | undefined;
      let resumeFromPage: number | undefined;
      let pageFailure: { page: number; kind: GeminiFailureKind } | undefined;
      let docenteIncomplete = false;

      if (isDocenteMode) {
        // 4A. MOTOR DE CHUNKING Y BATCHING MATEMÁTICO (EXCLUSIVO MODO DOCENTE / EVALUACIÓN BLOOM):
        // Divide el rango de páginas en bloques proporcionales y asigna una cuota matemática a cada bloque
        // para evitar la "Saturación de Contexto" y garantizar que el 100% de las páginas aporten al examen.
        const chunks = partitionPagesIntoChunks(startPage, finalPage, targetCount);
        let deficitCarryOver = 0;
        lastProcessedPage = finalPage;

        console.log(
          `[Motor Chunking PDF - Modo Docente] Dividiendo rango págs ${startPage}-${finalPage} en ${chunks.length} bloques. Meta total: ${targetCount} tarjetas.`
        );

        // Plan de temas de todo el rango (reparto por apartados, no por páginas)
        let docentePlanByChunk: Map<number, DocenteTopic[]> | null = null;
        {
          const planTopics = await planDocenteTopics(ai, { pdfBase64: await slicePdfPageRange(srcDoc, startPage, finalPage) }, startPage, finalPage, {
            clock,
            metrics,
            label: 'PDF docente plan de temas',
          });
          if (planTopics) {
            const allocated = allocateDocenteQuestions(planTopics, targetCount);
            docentePlanByChunk = mapTopicsToChunks(chunks, allocated);
            console.log(
              `[Plan de temas] ${planTopics.length} temas; reparto: ${allocated.map((t) => `${t.titulo} (p${t.pagina}) x${t.preguntas}`).join(' | ')}`
            );
          } else {
            console.log('[Plan de temas] Sin plan: se reparte por páginas.');
          }
        }

        for (const chunk of chunks) {
          if (clock.remainingHardMs() <= 0) {
            docenteIncomplete = true;
            console.log(
              `[Fiabilidad] Reloj (Modo Docente): sin tiempo para el bloque ${chunk.chunkIndex + 1}/${chunk.totalChunks} a los ${Math.round(clock.elapsedMs() / 1000)} s.`
            );
            break;
          }
          lastProcessedPage = chunk.endPage;
          const chunkPlanTopics = docentePlanByChunk ? docentePlanByChunk.get(chunk.chunkIndex) || [] : null;
          const chunkBaseQuota = chunkPlanTopics
            ? chunkPlanTopics.reduce((sum, t) => sum + t.preguntas, 0)
            : chunk.quota;
          if (chunkPlanTopics && chunkBaseQuota + deficitCarryOver <= 0) {
            console.log(`[Plan de temas] Bloque ${chunk.chunkIndex + 1}: sin temas asignados, se salta.`);
            continue;
          }
          const currentChunkQuota = Math.max(1, chunkBaseQuota + deficitCarryOver);
          const requestChunkQuota = currentChunkQuota + 2;
          docenteQuotaByChunk.set(chunk.chunkIndex, currentChunkQuota);
          deficitCarryOver = 0;

          console.log(
            `[Motor Chunking PDF - Modo Docente] Procesando Bloque ${chunk.chunkIndex + 1}/${chunk.totalChunks} (Págs ${chunk.startPage} a ${chunk.endPage}). Cuota asignada: ${currentChunkQuota} tarjetas (solicitando ${requestChunkQuota} con colchón).`
          );

          // Cortar el rango de páginas del bloque
          const chunkBase64 =
            chunk.startPage === chunk.endPage
              ? await sliceSinglePdfPage(srcDoc, chunk.startPage)
              : await slicePdfPageRange(srcDoc, chunk.startPage, chunk.endPage);

          // Extraer lista de tópicos ya cubiertos
          const coveredTopics = extractUniqueTopicsList(accumulatedHistory);
          const historyDirective = coveredTopics
            ? `\n\nCONCEPTOS YA EVALUADOS EN ESTE MAZO O BLOQUES PREVIOS: ${coveredTopics}.
DEBES explorar conceptos, relaciones, celdas de tablas o párrafos de este bloque que aún NO hayan sido preguntados. No repitas la misma pregunta con ligeras variaciones de redacción.`
            : '';

          const exhaustiveDocenteFocus = isExhaustiveMode
            ? `\n- PROFUNDIDAD EXHAUSTIVA DOCENTE: Dentro de la cuota asignada de ${requestChunkQuota} preguntas, prioriza formular preguntas que evalúen excepciones a reglas generales, contrastes conceptuales sutiles y cruces relacionales de tablas o matrices según EXHAUSTIVE_TABLES_DIRECTIVE a lo largo de todas las páginas del bloque (${chunk.startPage} a ${chunk.endPage}).`
            : '';

          const chunkQuotaMandate = `\n\n🚨 DIRECTIVA DE CUOTA MATEMÁTICA DEL BLOQUE (EXACTAMENTE ${requestChunkQuota} PREGUNTAS):
- Tu objetivo OBLIGATORIO para este bloque (páginas ${chunk.startPage} a ${chunk.endPage}) es generar exactamente ${requestChunkQuota} preguntas.
- Realiza un barrido homogéneo cubriendo todas las páginas de este bloque (${chunk.startPage} a ${chunk.endPage}) para que este segmento aporte equitativamente al examen global sin saturar el inicio del documento.${exhaustiveDocenteFocus}`;

          const currentChunkSystemPrompt = `${singlePageSystemPrompt}${historyDirective}${chunkQuotaMandate}`;

          const pageLabel =
            chunk.startPage === chunk.endPage
              ? `Página ${chunk.startPage}`
              : `Páginas ${chunk.startPage} a ${chunk.endPage}`;

          const chunkUserPrompt = isExhaustiveMode
            ? `Analiza el bloque (${pageLabel}) del documento aplicando la DIRECTIVA DE COBERTURA Y CALIDAD (cuota asignada: exactamente ${requestChunkQuota} tarjetas). Desglosa en "inventario_factual" los hechos del bloque y genera las preguntas en "cards". Aplica la DIRECTIVA DE MODO DOCENTE / DIDÁCTICO para crear ejercicios prácticos de evaluación sin metadatos de aula. Evalúa excepciones, contrastes conceptuales y análisis relacional de tablas según EXHAUSTIVE_TABLES_DIRECTIVE a lo largo del bloque. Formato: "${docenteFormat}".${docenteFormatReminder(docenteFormat, targetAudience)}${docenteAlreadyAskedNote(tarjetasAcumuladas)}${docenteTopicPlanNote(chunkPlanTopics || [])}`
            : `Analiza el bloque (${pageLabel}) del documento adjunto desglosando en "inventario_factual" y extrayendo exactamente ${requestChunkQuota} preguntas en "cards" con formato de evaluación docente "${docenteFormat}". Aplica el Modo Docente / Didáctico: preguntas prácticas de examen sin metadatos de aula. Asegúrate de cubrir equilibradamente el contenido de todas las páginas del bloque.${docenteFormatReminder(docenteFormat, targetAudience)}${docenteAlreadyAskedNote(tarjetasAcumuladas)}${docenteTopicPlanNote(chunkPlanTopics || [])}`;

          let chunkCandidateCards: GeneratedCard[] = [];

          try {
            const chunkCall = await callGeminiJson(
              ai,
              {
                model: GEMINI_MODEL,
                contents: [
                  {
                    inlineData: {
                      data: chunkBase64,
                      mimeType: 'application/pdf',
                    },
                  },
                  {
                    text: chunkUserPrompt,
                  },
                ],
                config: {
                  systemInstruction: currentChunkSystemPrompt,
                  temperature: isExhaustiveMode ? 0.1 : 0.15,
                  responseMimeType: 'application/json',
                  responseJsonSchema: unifiedExtractionSchema,
                },
              },
              {
                clock,
                metrics,
                timeoutMs: MULTI_PAGE_CALL_TIMEOUT_MS,
                label: `PDF docente bloque ${chunk.chunkIndex + 1}`,
              }
            );

            if (chunkCall.ok) {
              try {
                const parsed = chunkCall.parsed;
                chunkCandidateCards = parsed.cards || [];
                console.log(
                  `[Motor Chunking PDF - Modo Docente] Bloque ${chunk.chunkIndex + 1}: Gemini devolvió ${chunkCandidateCards.length} tarjetas brutas.`
                );
              } catch (parseErr) {
                console.warn(
                  `[Motor Chunking PDF - Modo Docente] Bloque ${chunk.chunkIndex + 1}: Error parseando respuesta de Gemini:`,
                  parseErr
                );
              }
            }
          } catch (geminiErr) {
            console.warn(
              `[Motor Chunking PDF - Modo Docente] Error en llamada a Gemini para Bloque ${chunk.chunkIndex + 1}:`,
              geminiErr
            );
          }

          if (chunkCandidateCards.length > 0) {
            for (const card of chunkCandidateCards) {
              if (!card.front || FORMAT_LABEL_REGEX.test(card.front.trim())) {
                card.front = (card.question || '').trim();
              }
              if (!card.question || FORMAT_LABEL_REGEX.test(card.question.trim())) {
                card.question = card.front;
              }
              normalizeDocenteCandidateCard(card);
            }
            chunkCandidateCards = chunkCandidateCards.filter(
              (card) =>
                !isDisallowedCardContent(card, true) &&
                Boolean(card.front && card.front.trim() && !FORMAT_LABEL_REGEX.test(card.front.trim()))
            );
          }

          // Acumulación y Deduplicación rápida del bloque (con gatekeeper vectorial)
          if (chunkCandidateCards.length > 0) {
            const { uniqueCards, duplicateCount } = await deduplicateCandidateCards({
              candidateCards: chunkCandidateCards,
              existingCards: accumulatedHistory,
              apiKey,
              similarityThreshold: isExhaustiveMode ? 0.94 : 0.88,
              isExhaustiveMode,
            });

            if (duplicateCount > 0) {
              console.log(
                `[Motor Chunking PDF - Modo Docente] Bloque ${chunk.chunkIndex + 1}: Se filtraron ${duplicateCount} duplicados.`
              );
            }

            if (uniqueCards.length > 0) {
              tarjetasAcumuladas.push(...uniqueCards);
              for (const uc of uniqueCards) docenteCardChunk.set(uc, chunk.chunkIndex);
              for (const uc of uniqueCards) {
                accumulatedHistory.push({ front: uc.front, back: uc.back });
              }
              console.log(
                `[Motor Chunking PDF - Modo Docente] Bloque ${chunk.chunkIndex + 1}: Acumuladas ${uniqueCards.length} tarjetas. Total: ${tarjetasAcumuladas.length}/${targetCount}.`
              );
            }

            if (uniqueCards.length < currentChunkQuota) {
              deficitCarryOver = currentChunkQuota - uniqueCards.length;
            }
          } else {
            deficitCarryOver = currentChunkQuota;
          }
        }

        // Pase de rescate (Top-Up) de 1 iteración si tras todos los bloques aún faltan preguntas para alcanzar targetCount
        // El Modo Docente no usa marcapáginas: si faltó tiempo se avisa en el mensaje final.
        lastProcessedPage = finalPage;

        if (tarjetasAcumuladas.length < targetCount && clock.remainingHardMs() <= 0) {
          docenteIncomplete = true;
        } else if (tarjetasAcumuladas.length < targetCount) {
          const missing = targetCount - tarjetasAcumuladas.length + 2;
          console.log(
            `[Motor Chunking PDF - Modo Docente] Pase Top-Up activado: faltan ${targetCount - tarjetasAcumuladas.length} tarjetas (solicitando ${missing} adicionales sobre págs ${startPage}-${finalPage}).`
          );

          try {
            const rescueBase64 =
              startPage === finalPage
                ? await sliceSinglePdfPage(srcDoc, startPage)
                : await slicePdfPageRange(srcDoc, startPage, finalPage);
            const coveredTopics = extractUniqueTopicsList(accumulatedHistory);
            const rescueHistoryDirective = coveredTopics
              ? `\n\nPREGUNTAS Y CONCEPTOS YA INCLUIDOS EN EL EXAMEN (NO REPETIR): ${coveredTopics}.\nDEBES extraer exactamente ${missing} preguntas NUEVAS sobre otros hechos, detalles, relaciones o casos prácticos del documento que aún no hayan sido evaluados.`
              : '';
            const rescueQuotaMandate = `\n\n🚨 DIRECTIVA DE RESCATE DE CUOTA DOCENTE (EXACTAMENTE ${missing} PREGUNTAS NUEVAS):
- Tu objetivo OBLIGATORIO es generar exactamente ${missing} preguntas adicionales válidas para completar la cuota cerrada del examen docente (${targetCount} preguntas).`;

            const rescueUserPrompt = `Analiza el rango completo (Páginas ${startPage} a ${finalPage}) del documento adjunto y genera exactamente ${missing} preguntas adicionales en "cards" con formato de evaluación docente "${docenteFormat}" que no repitan las preguntas ya formuladas. Aplica el Modo Docente / Didáctico sin metadatos de aula.${docenteFormatReminder(docenteFormat, targetAudience)}`;

            const rescueCall = await callGeminiJson(
              ai,
              {
                model: GEMINI_MODEL,
                contents: [
                  {
                    inlineData: {
                      data: rescueBase64,
                      mimeType: 'application/pdf',
                    },
                  },
                  {
                    text: rescueUserPrompt,
                  },
                ],
                config: {
                  systemInstruction: `${singlePageSystemPrompt}${rescueHistoryDirective}${rescueQuotaMandate}`,
                  temperature: 0.2,
                  responseMimeType: 'application/json',
                  responseJsonSchema: unifiedExtractionSchema,
                },
              },
              {
                clock,
                metrics,
                timeoutMs: MULTI_PAGE_CALL_TIMEOUT_MS,
                label: 'PDF docente repesca',
                allowRetry: false,
              }
            );

            if (rescueCall.ok) {
              const parsedRescue = rescueCall.parsed;
              let rescueCandidates = parsedRescue.cards || [];
              for (const card of rescueCandidates) {
                if (!card.front || FORMAT_LABEL_REGEX.test(card.front.trim())) {
                  card.front = (card.question || '').trim();
                }
                if (!card.question || FORMAT_LABEL_REGEX.test(card.question.trim())) {
                  card.question = card.front;
                }
                normalizeDocenteCandidateCard(card);
              }
              rescueCandidates = rescueCandidates.filter(
                (card) =>
                  !isDisallowedCardContent(card, true) &&
                  Boolean(card.front && card.front.trim() && !FORMAT_LABEL_REGEX.test(card.front.trim()))
              );

              if (rescueCandidates.length > 0) {
                const { uniqueCards: rescueUnique } = await deduplicateCandidateCards({
                  candidateCards: rescueCandidates,
                  existingCards: accumulatedHistory,
                  apiKey,
                  similarityThreshold: isExhaustiveMode ? 0.94 : 0.88,
                  isExhaustiveMode,
                });
                if (rescueUnique.length > 0) {
                  tarjetasAcumuladas.push(...rescueUnique);
                  for (const uc of rescueUnique) {
                    accumulatedHistory.push({ front: uc.front, back: uc.back });
                  }
                  console.log(
                    `[Motor Chunking PDF - Modo Docente] Pase Top-Up sumó ${rescueUnique.length} tarjetas. Total final: ${tarjetasAcumuladas.length}/${targetCount}.`
                  );
                }
              }
            }
          } catch (rescueErr) {
            console.warn('[Motor Chunking PDF - Modo Docente] Advertencia en pase Top-Up:', rescueErr);
          }
        }

        tarjetasAcumuladas = trimDocenteCardsEvenly(
          tarjetasAcumuladas,
          docenteCardChunk,
          docenteQuotaByChunk,
          targetCount
        );
      } else {
        // 4B. MOTOR ORIGINAL MODO ESTUDIO (RECUPERADO DE COMMIT 57e614e):
        // Bucle Secuencial Página a Página con Marcapáginas y Modo Minucioso/Exhaustivo.
        // while (tarjetasAcumuladas.length < targetCount && currentPage <= finalPage)
        let currentPage = startPage;
        lastProcessedPage = currentPage;

        console.log(
          `[Bucle Acumulador Backend - Modo Estudio] Iniciando: Desde pág. ${startPage} hasta pág. ${finalPage}. Meta: ${targetCount} tarjetas.`
        );

        while (tarjetasAcumuladas.length < targetCount && currentPage <= finalPage) {
          // Reloj: si ya hay tarjetas y se pasó el presupuesto blando, o se agotó el duro,
          // se entrega lo que hay y el marcapáginas apunta a esta página (no procesada).
          if (
            (tarjetasAcumuladas.length > 0 && !clock.withinSoftBudget()) ||
            clock.remainingHardMs() <= 0
          ) {
            stopReason = 'time_budget';
            resumeFromPage = currentPage;
            console.log(
              `[Fiabilidad] Reloj: parada a los ${Math.round(clock.elapsedMs() / 1000)} s antes de la pág. ${currentPage} con ${tarjetasAcumuladas.length} tarjetas.`
            );
            break;
          }
          lastProcessedPage = currentPage;
          const remainingToTarget = targetCount - tarjetasAcumuladas.length;

          console.log(
            `[Bucle Acumulador Backend - Modo Estudio] Procesando Página ${currentPage} de ${finalPage}... (Acumuladas: ${tarjetasAcumuladas.length}/${targetCount}, Restan: ${remainingToTarget})`
          );

          // Cortar EXACTAMENTE 1 PÁGINA
          const singlePageBase64 = await sliceSinglePdfPage(srcDoc, currentPage);

          // Extraer lista de tópicos ya cubiertos: en Modo Exhaustivo usamos ventana deslizante (últimas 18 tarjetas)
          // para evitar que un historial gigante inhiba a Gemini en páginas intermedias/finales del documento.
          // La deduplicación global completa sigue garantizada determinísticamente por deduplicateCandidateCards().
          const promptHistorySource = isExhaustiveMode
            ? accumulatedHistory.slice(-18)
            : accumulatedHistory;
          const coveredTopics = extractUniqueTopicsList(promptHistorySource);
          const historyDirective = coveredTopics
            ? isExhaustiveMode
              ? `\n\nÚLTIMOS CONCEPTOS RECIÉN EVALUADOS (VENTANA DE CONTEXTO): ${coveredTopics}.
NOTA CRÍTICA MODO EXHAUSTIVO (PROHIBIDO FRENAR LA EXTRACCIÓN): Esta lista solo evita repetir exactamente el mismo dato literal recién preguntado. NO reduzcas el ritmo ni el volumen de extracción en páginas intermedias o finales: exprime al 100% cada nuevo dato, mecanismo, cifra, clasificación, excepción o fila de tabla de esta página (meta 20-25 tarjetas si la página es densa).`
              : `\n\nCONCEPTOS YA EVALUADOS EN ESTE MAZO O PÁGINAS PREVIAS: ${coveredTopics}.
DEBES explorar conceptos, relaciones, celdas de tablas o párrafos de esta página que aún NO hayan sido preguntados. No repitas la misma pregunta con ligeras variaciones de redacción.`
            : '';

          const exhaustiveQuotaMandate = isExhaustiveMode
            ? `\n\n🎯 ENFOQUE EXHAUSTIVO (PRIORIDAD ABSOLUTA AL TEXTO + SUPLEMENTO DE TABLAS Y PIES DE IMAGEN):
- Analiza la página y desglosa en "inventario_factual" absolutamente todas sus definiciones, clasificaciones vertebrales, mecanismos causa-efecto, cifras, porcentajes, cálculos, sinónimos técnicos y datos relevantes de tablas y pies de imagen.
- META DE EXTRACCIÓN EN PÁGINAS DE CONTENIDO ('standard_content'): Tu objetivo es extraer entre 22 y 25 tarjetas sustanciales: vacía primero al 100% todo el TEXTO PRINCIPAL párrafo por párrafo (sin omitir nada de lo que incluye el modo estándar más todos los detalles finos del texto) y, SUMADO A ELLO, sácale punta con sentido práctico y de estudio a todas las tablas/cuadros y pies de imagen o recuadros relevantes de la página. Si la página tiene muy poco contenido real, detente al agotar los hechos legítimos o marca el resto como relevance_tier: 'C_trivial_filler'.
- Genera en "cards" tarjetas de alta precisión evaluando todos los hechos catalogados y respetando las exclusiones de páginas de ejercicios/repaso.`
            : `\n\n🎯 COBERTURA COMPLETA DE LA PÁGINA (MODO NORMAL):
- Recorre el texto principal párrafo a párrafo, de principio a fin (todas las columnas, y también el último párrafo aunque continúe en la página siguiente), y desglosa en "inventario_factual" TODO lo que se explica: cada apartado o subtítulo, cada definición, cada tipo o clasificación con sus variantes, cada función, causa, consecuencia o característica, y cada ejemplo que aporte un dato propio.
- META DE EXTRACCIÓN EN PÁGINAS DE CONTENIDO ('standard_content'): 1 tarjeta por cada elemento del inventario. No hay un número fijo: una página densa puede dar 15 o más tarjetas y una con poco texto solo 3 o 4. No te detengas en un número redondo: el estudiante debe tener la tranquilidad de que nada de lo explicado en la página queda sin preguntar. ${NORMAL_MODE_FULL_MATERIAL} Si la página tiene poco texto real, no rellenes: marca lo trivial como relevance_tier: 'C_trivial_filler'.
- Antes de responder, comprueba que cada párrafo y cada subtítulo del texto principal tiene al menos una tarjeta; si falta alguno, añádela.`;

          const currentPageSystemPrompt = `${singlePageSystemPrompt}${historyDirective}${exhaustiveQuotaMandate}`;

          const practicalInstruction = isPracticalMode
            ? `ENFOQUE OBLIGATORIO: MODO PRÁCTICO Y SITUACIONAL (PROBLEM-BASED LEARNING).
Transforma cada concepto o hecho identificado en "inventario_factual" en un supuesto aplicado: el caso debe dar pistas concretas (lo que se observa, se mide, se elige o sucede) y la pregunta debe obligar a USAR el concepto para identificar, decidir, predecir o explicar algo. PROHIBIDO el caso decorativo: si quitas el personaje y la pregunta sigue siendo «¿qué es / qué define X?», no es práctica; reformúlala (por ejemplo, describe las características de algo y pregunta qué es, o plantea una situación y pregunta qué ocurrirá o qué conviene hacer). No nombres en la pregunta el artículo, apartado, epígrafe o término que contiene la respuesta (eso la convierte en una pregunta de memoria con adorno): el caso debe describir la situación y el alumno debe reconocer qué norma o concepto se aplica y qué consecuencia tiene. La respuesta correcta no debe copiar la definición del libro. Usa contextos propios de la materia del documento. La pregunta debe entenderse sola: no hables de «este movimiento», «este concepto» o «este elemento» si el caso no lo nombra ni lo describe. La respuesta correcta debe encajar exactamente con los datos del caso, sin opciones dobles del tipo «A o B» que contradigan lo descrito. No omitas conceptos sustanciales del inventario.${STUDY_ONE_CONCEPT_ONCE}`
            : `Extrae todos los conceptos clave, datos precisos, normativas o hechos únicos posibles basándote en el inventario_factual.${STUDY_ONE_CONCEPT_ONCE}`;

          const pageClassificationInstruction = isExhaustiveMode
            ? `\nClasifica obligatoriamente la página en "page_classification":
- "standard_content": página con contenido teórico, explicaciones, conceptos, fórmulas, texto continuo estándar O tablas conceptuales/comparativas (clasificaciones, patologías, mecanismos, enzimas, diferencias clave). En estas páginas se extrae con la densidad completa indicada.
- "catalog_table_only": la página contiene de forma casi exclusiva una tabla de catálogo masivo, directorio o baremo numérico de consulta de decenas de elementos sin prosa explicativa (una tabla conceptual de tipos, funciones, fuentes o deficiencias NO es catálogo aunque ocupe toda la página: clasifícala como "standard_content"). En Modo Exhaustivo, no te limites a 1 o 2 tarjetas: extrae entre 6 y 12 tarjetas sustanciales con sentido práctico y de estudio (comparaciones por condición/grupo, extremos superiores e inferiores más relevantes, patrones generales y notas al pie sustanciales).
- "review_or_case_exercises": la página contiene preguntas de repaso, cuestionarios de autoevaluación, ejercicios finales de capítulo o casos de estudio de discusión del libro. Si es esta sección, devuelve un array vacío [] en "cards" para no duplicar preguntas del libro. Usa también esta clasificación, con "cards" vacío, si la página es una portada de unidad o de capítulo, un índice o un mapa de contenidos que solo enumera títulos de apartados (su contenido se pregunta en las páginas donde se explica).`
            : `\nClasifica obligatoriamente la página en "page_classification":
- "standard_content": página con contenido teórico, explicaciones, conceptos, fórmulas, texto continuo estándar O tablas conceptuales/comparativas (clasificaciones, patologías, mecanismos, enzimas, diferencias clave). En estas páginas se extrae con la densidad completa indicada.
- "catalog_table_only": la página contiene de forma casi exclusiva una tabla de catálogo masivo, directorio o baremo numérico de consulta de decenas de elementos sin prosa explicativa (una tabla conceptual de tipos, funciones, fuentes o deficiencias NO es catálogo aunque ocupe toda la página: clasifícala como "standard_content"). Si es catálogo masivo, extrae como máximo 1 o 2 tarjetas conceptuales sobre el principio organizativo general o los extremos más notables.
- "review_or_case_exercises": la página contiene preguntas de repaso, cuestionarios de autoevaluación, ejercicios finales de capítulo o casos de estudio de discusión del libro. Si es esta sección, devuelve un array vacío [] en "cards" para no duplicar preguntas del libro. Usa también esta clasificación, con "cards" vacío, si la página es una portada de unidad o de capítulo, un índice o un mapa de contenidos que solo enumera títulos de apartados (su contenido se pregunta en las páginas donde se explica).`;

          let pageUserPrompt = '';
          if (isFocusActive) {
            pageUserPrompt = `🎯 MODO ENFOQUE TEMÁTICO - VERSO LIBRE ACTIVO: El usuario ha solicitado generar tarjetas específicamente sobre: '${focusInstruction}'. Analiza la Página ${currentPage} del documento adjunto:
1) Si esta página NO contiene información relacionada con '${focusInstruction}', devuelve obligatoriamente 'inventario_factual': [] y 'cards': [].
2) ⚠️ PRECISIÓN DE OBJETIVO EN MODO ENFOQUE: Si el usuario solicita específicamente un 'Cuadro X' o 'Tabla X' (ej. 'Cuadro 4.3' o 'Tabla 4-3'), NO extraigas preguntas de una 'Figura X' o ilustración con el mismo número (ej. 'Figura 4-3') que trate de otro subtema en páginas anteriores: devuelve 'cards': [] hasta llegar a la página donde se encuentra realmente la Tabla/Cuadro solicitado.
3) Si esta página SÍ contiene información o tablas sobre '${focusInstruction}', extrae de forma profunda y exhaustiva entre 15 y 25 preguntas sustanciales exprimiendo al máximo dicho tema. Formato: '${cardFormat}'.`;
          } else if (isExhaustiveMode && !isPracticalMode) {
            pageUserPrompt = `Analiza la Página ${currentPage} del documento adjunto desglosando obligatoriamente en "inventario_factual" entre 15 y 25 hechos atómicos de forma exhaustiva y genera en "cards" 1 tarjeta de estudio independiente por cada hecho catalogado en el inventario (relación 1 a 1 estricta, prohibido agrupar varios hechos en una sola tarjeta).
PRIORIDAD #1 ABSOLUTA (TEXTO PRINCIPAL): Vacía primero cada párrafo del texto (definiciones, sinónimos o denominaciones alternativas, composiciones, partes, mecanismos, lugares de acción, cifras, porcentajes, rangos y cálculos) sin omitir nada de lo que incluye el modo estándar.
PRIORIDAD #2 (SUPLEMENTO EXHAUSTIVO EN TABLAS Y PIES DE IMAGEN): Además del texto, desglosa FILA POR FILA todas las tablas y cuadros de la página (extrayendo entre 8 y 16 tarjetas sobre tipos, orígenes/fuentes, funciones, efectos/deficiencias, extremos y comparaciones con sentido práctico y de estudio) y exprime los pies de imagen, diagramas y recuadros con información relevante de examen.
META DE EXTRACCIÓN ('standard_content'): Entre 20 y 25 tarjetas sustanciales por página. ${pageClassificationInstruction} ${practicalInstruction} Formato: "${cardFormat}".`;
          } else if (isExhaustiveMode && isPracticalMode) {
            pageUserPrompt = `Analiza la Página ${currentPage} del documento adjunto desglosando obligatoriamente en "inventario_factual" entre 15 y 25 hechos atómicos de forma exhaustiva y genera en "cards" 1 caso práctico/situacional independiente por cada hecho catalogado en el inventario (relación 1 a 1 estricta).
PRIORIDAD #1 ABSOLUTA (TEXTO PRINCIPAL): Vacía primero cada párrafo del texto transformando cada concepto, mecanismo, cifra, cálculo o regla en un mini-caso aplicado con toma de decisiones.
PRIORIDAD #2 (SUPLEMENTO EXHAUSTIVO EN TABLAS Y PIES DE IMAGEN): Además del texto, desglosa FILA POR FILA todas las tablas y cuadros de la página y exprime los pies de imagen y recuadros relevantes en forma de casos prácticos de estudio.
META DE EXTRACCIÓN ('standard_content'): Entre 20 y 25 tarjetas sustanciales por página. ${pageClassificationInstruction} ${practicalInstruction} Formato: "${cardFormat}".`;
          } else {
            pageUserPrompt = `Analiza la Página ${currentPage} del documento adjunto desglosando en "inventario_factual" todo lo que explica el texto principal, párrafo a párrafo (apartados, definiciones, tipos y clasificaciones, funciones, causas, consecuencias y ejemplos con dato propio), y genera en "cards" las tarjetas de estudio correspondientes. META DE EXTRACCIÓN EN PÁGINAS DE CONTENIDO ('standard_content'): genera 1 tarjeta por cada elemento del inventario, sin un número fijo (tantas como necesite la página para que no quede nada de lo explicado sin preguntar: cada párrafo y cada subtítulo del texto principal debe tener al menos una tarjeta), evitando duplicar hechos entre texto y tablas.${NORMAL_MODE_FULL_MATERIAL} Si la página tiene muy poco texto real, detente al agotar los hechos legítimos o márcalo como relevance_tier: 'C_trivial_filler'. ${pageClassificationInstruction} ${practicalInstruction} Formato: "${cardFormat}".`;
          }

          let pageCandidateCards: GeneratedCard[] = [];

          try {
            const pageCall = await callGeminiJson(
              ai,
              {
                model: GEMINI_MODEL,
                contents: [
                  {
                    inlineData: {
                      data: singlePageBase64,
                      mimeType: 'application/pdf',
                    },
                  },
                  {
                    text: pageUserPrompt,
                  },
                ],
                config: {
                  systemInstruction: currentPageSystemPrompt,
                  temperature: 0.15,
                  responseMimeType: 'application/json',
                  responseJsonSchema: unifiedExtractionSchema,
                },
              },
              {
                clock,
                metrics,
                timeoutMs: PAGE_CALL_TIMEOUT_MS,
                label: `PDF pág. ${currentPage}`,
              }
            );

            if (!pageCall.ok) {
              pageFailure = { page: currentPage, kind: pageCall.kind };
            } else {
              try {
                const parsed = pageCall.parsed;
                let rawCards = parsed.cards || [];

                // Criba programática instantánea de relleno por autoclasificación C_trivial_filler (omitida en Verso Libre)
                if (!isFocusActive) {
                  rawCards = rawCards.filter((card) => {
                    if (card.relevance_tier === 'C_trivial_filler') {
                      console.log(
                        `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage}: Descartada tarjeta por autoclasificación C_trivial_filler: "${card.front || card.question}"`
                      );
                      return false;
                    }
                    return true;
                  });
                }

                // Filtro determinista contra metadatos editoriales de tablas y analogías domésticas
                rawCards = rawCards.filter((card) => {
                  if (isDisallowedCardContent(card, isTableFocus, isFocusActive)) {
                    console.log(
                      `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage}: Descartada tarjeta por metadatos de tabla o analogía doméstica: "${card.front || card.question}"`
                    );
                    return false;
                  }
                  return true;
                });

                // CANDADO PROGRAMÁTICO (Code Gate) según page_classification
                if (parsed.pageClassification === 'review_or_case_exercises') {
                  console.log(
                    `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage} clasificada como "review_or_case_exercises" (acumuladas: ${tarjetasAcumuladas.length}): descartando ${rawCards.length} tarjetas por ser cuestionarios/repaso finales del libro.`
                  );
                  rawCards = [];
                } else if (parsed.pageClassification === 'catalog_table_only') {
                  if (isFocusActive || isExhaustiveMode) {
                    console.log(
                      `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage} clasificada como "catalog_table_only", pero ${isExhaustiveMode ? 'Modo Exhaustivo' : 'Enfoque Temático'} está activo: se conservan el 100% de las tarjetas (${rawCards.length}).`
                    );
                  } else {
                    const maxCatalogCards = 1;
                    if (rawCards.length > maxCatalogCards) {
                      console.log(
                        `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage} clasificada como "catalog_table_only": recortando de ${rawCards.length} a máximo ${maxCatalogCards} tarjeta(s).`
                      );
                      rawCards = rawCards.slice(0, maxCatalogCards);
                    }
                  }
                }

                pageCandidateCards = rawCards;

                console.log(
                  `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage}: Gemini devolvió ${pageCandidateCards.length} tarjetas brutas.`
                );

                // Pase de cobertura: lo explicado en la página que aún no tenga tarjeta.
                if (
                  !isFocusActive &&
                  !isExhaustiveMode &&
                  parsed.pageClassification !== 'review_or_case_exercises' &&
                  parsed.pageClassification !== 'catalog_table_only' &&
                  pageCandidateCards.length > 0 &&
                  clock.withinSoftBudget()
                ) {
                  const gapCards = (
                    await fillPageCoverageGaps(ai, {
                      sourceParts: [{ inlineData: { data: singlePageBase64, mimeType: 'application/pdf' } }],
                      systemInstruction: currentPageSystemPrompt,
                      pageLabel: `Página ${currentPage}`,
                      alreadyAsked: [...accumulatedHistory, ...pageCandidateCards],
                      modeInstruction: `${practicalInstruction} Formato: "${cardFormat}".`,
                      clock,
                      metrics,
                      label: `PDF pág. ${currentPage} cobertura`,
                    })
                  ).filter(
                    (card) =>
                      card.relevance_tier !== 'C_trivial_filler' && !isDisallowedCardContent(card, isTableFocus, isFocusActive)
                  );
                  console.log(
                    `[Cobertura] Página ${currentPage}: ${gapCards.length} tarjetas nuevas de lo que faltaba por preguntar.`
                  );
                  pageCandidateCards = [...pageCandidateCards, ...gapCards];
                }
              } catch (parseErr) {
                console.warn(
                  `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage}: Sin tarjetas válidas o poca información:`,
                  parseErr
                );
              }
            }
          } catch (geminiErr) {
            console.warn(
              `[Bucle Acumulador Backend - Modo Estudio] Error en llamada a Gemini para Página ${currentPage}:`,
              geminiErr
            );
          }

          // Acumulación y Deduplicación rápida (con gatekeeper vectorial habilitado)
          if (pageFailure) {
            // La página falló tras el reintento: no se salta. Se entrega lo que hay y se sigue desde aquí.
            stopReason = 'page_failed';
            resumeFromPage = currentPage;
            break;
          }

          pageCandidateCards = repairPlaceholderFronts(pageCandidateCards);
          if (pageCandidateCards.length > 0) {
            const { uniqueCards, duplicateCount, duplicatesRemoved } = await deduplicateCandidateCards({
              candidateCards: pageCandidateCards,
              existingCards: accumulatedHistory,
              apiKey,
              similarityThreshold: isFocusActive ? 0.94 : (isExhaustiveMode ? 0.94 : 0.88),
              isExhaustiveMode,
              isFocusActive,
            });

            if (duplicateCount > 0) {
              console.log(
                `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage}: Gatekeeper léxico filtró ${duplicateCount} duplicados.`
              );
              for (const d of duplicatesRemoved.slice(0, 15)) {
                console.log(`  · Descartada: "${d.candidateFront.split('\n')[0].slice(0, 90)}" ≈ "${d.matchedWith.split('\n')[0].slice(0, 90)}"`);
              }
            }

            if (uniqueCards.length > 0) {
              tarjetasAcumuladas.push(...uniqueCards);
              for (const uc of uniqueCards) {
                accumulatedHistory.push({ front: uc.front, back: uc.back });
              }
              console.log(
                `[Bucle Acumulador Backend - Modo Estudio] Página ${currentPage}: Se acumularon ${uniqueCards.length} tarjetas únicas. Total acumulado: ${tarjetasAcumuladas.length}/${targetCount}.`
              );
            }
          }

          // Si alcanzamos o superamos el objetivo, nos detenemos conservando íntegramente todas las tarjetas de la página actual sin truncar
          if (tarjetasAcumuladas.length >= targetCount) {
            console.log(
              `[Bucle Acumulador Backend - Modo Estudio] 🎯 Objetivo alcanzado/superado: ${tarjetasAcumuladas.length} tarjetas en Página ${currentPage}.`
            );
            break;
          }

          currentPage++;
        }
      }

      // Pase único de deduplicación semántica vectorial al finalizar el bucle (si hay historial previo en BD)
      if (!isDocenteMode && tarjetasAcumuladas.length > 0 && existingCards.length > 0) {
        const { uniqueCards: semanticallyUnique } = await deduplicateCandidateCards({
          candidateCards: tarjetasAcumuladas,
          existingCards,
          apiKey,
          similarityThreshold: isFocusActive ? 0.94 : (isExhaustiveMode ? 0.94 : 0.88),
          isExhaustiveMode,
          isFocusActive,
        });
        tarjetasAcumuladas = semanticallyUnique;
      }

      if (tarjetasAcumuladas.length === 0) {
        logGenerationMetrics({
          source: 'pdf',
          docente: isDocenteMode,
          exhaustive: isExhaustiveMode,
          format: isDocenteMode ? docenteFormat : cardFormat,
          requested: targetCount,
          delivered: 0,
          startPage,
          lastProcessedPage,
          finalPage,
          elapsedMs: clock.elapsedMs(),
          stopReason: stopReason || 'no_cards',
          ...metrics,
        });
        const hasReachedEnd = !stopReason && lastProcessedPage >= finalPage;
        if (hasReachedEnd && existingCards.length > 0) {
          return {
            success: true,
            cards: [],
            rangeCompleted: true,
            nextCursorPage: undefined,
            startCursorPage: startPage,
            message: `¡Rango completado! Se ha llegado al final de las páginas seleccionadas (pág. ${finalPage}); las últimas páginas corresponden a cuestionarios de repaso o su contenido ya está cubierto en el mazo.`,
          };
        }
        return {
          success: false,
          error: stopReason
            ? buildStopErrorMessage(stopReason, resumeFromPage ?? startPage)
            : `No se pudieron extraer tarjetas únicas del rango procesado (págs. ${startPage} a ${lastProcessedPage}). Comprueba que las páginas contengan texto con información relevante y no estén ya en el mazo.`,
          stopReason,
          nextCursorPage: resumeFromPage ?? (hasReachedEnd ? undefined : lastProcessedPage + 1),
          startCursorPage: startPage,
        };
      }

      const assembledCards = processGeneratedCards(
        tarjetasAcumuladas,
        isDocenteMode ? targetCount : tarjetasAcumuladas.length,
        cardFormat,
        isDocenteMode,
        isDocenteMode
      );
      // Modos teórico y práctico: última criba de repetidas ya con el formato definitivo
      // (pregunta y opciones montadas), donde la comparación es más fiable.
      const studyDedupedCards = isDocenteMode
        ? assembledCards
        : (
            await deduplicateCandidateCards({
              candidateCards: assembledCards,
              existingCards: [],
              isExhaustiveMode,
              isFocusActive,
            })
          ).uniqueCards;
      const processedCards = await finalizeGeneratedCards(studyDedupedCards, { apiKey, clock, language, existingCards });

      // Nunca se cobra una generación que no entrega tarjetas
      if (processedCards.length === 0) {
        logGenerationMetrics({
          source: 'pdf',
          docente: isDocenteMode,
          exhaustive: isExhaustiveMode,
          format: isDocenteMode ? docenteFormat : cardFormat,
          requested: targetCount,
          delivered: 0,
          startPage,
          lastProcessedPage,
          elapsedMs: clock.elapsedMs(),
          stopReason: stopReason || 'no_valid_cards',
          ...metrics,
        });
        return {
          success: false,
          error: stopReason
            ? buildStopErrorMessage(stopReason, resumeFromPage ?? startPage)
            : 'La IA no devolvió tarjetas válidas para este tramo. No se ha gastado ninguna generación.',
          stopReason,
          nextCursorPage: resumeFromPage ?? startPage,
          startCursorPage: startPage,
        };
      }

      // Registrar uso en api_limits (1 crédito gastado por tirada exitosa)
      if (apiCheck) {
        await recordApiUsage(apiCheck.userId, apiCheck.deviceId);
      }

      logGenerationMetrics({
        source: 'pdf',
        docente: isDocenteMode,
        exhaustive: isExhaustiveMode,
        format: isDocenteMode ? docenteFormat : cardFormat,
        requested: targetCount,
        delivered: processedCards.length,
        startPage,
        lastProcessedPage,
        finalPage,
        elapsedMs: clock.elapsedMs(),
        stopReason: stopReason || (docenteIncomplete ? 'docente_time_budget' : 'completed'),
        ...metrics,
      });

      const hasReachedEnd = !stopReason && lastProcessedPage >= finalPage;
      const isExhausted = hasReachedEnd;

      const nextCursor = resumeFromPage ?? (hasReachedEnd ? undefined : lastProcessedPage + 1);

      // Retorno del Cursor (El Marcapáginas):
      // El Server Action debe devolver al cliente la página exacta para la siguiente extracción (nextCursorPage).
      return {
        success: true,
        core_exhausted: isExhausted,
        cards: processedCards,
        nextCursorPage: nextCursor,
        startCursorPage: startPage,
        stopReason,
        message: stopReason
          ? buildPartialDeliveryMessage(stopReason, processedCards.length, nextCursor)
          : docenteIncomplete
            ? `El examen tiene ${processedCards.length} preguntas de las ${targetCount} pedidas: el documento tardó más de lo normal en procesarse. Puedes generar otro examen para completar.`
            : undefined,
      };
    }

    // FASE 1-DOCX: MOTOR DE EXTRACCIÓN SECUENCIAL PÁGINA VIRTUAL POR PÁGINA VIRTUAL PARA DOCUMENTOS WORD (.docx / .doc)
    if (isWordDocument && wordPages.length > 0) {
      const totalPages = wordPages.length;

      // 1. Determinar página de inicio (cursorPage) y límite final (finalPage)
      const startPage = Math.max(
        1,
        Math.min(
          input.cursorPage ?? input.pageStart ?? parsedRange.startPage ?? 1,
          totalPages
        )
      );

      const finalPage = Math.min(
        input.pageEnd ?? parsedRange.endPage ?? totalPages,
        totalPages
      );

      if (startPage > finalPage) {
        return {
          success: false,
          error: `La página virtual de inicio (${startPage}) supera la página final delimitada (${finalPage}).`,
        };
      }

      // 2. Historial de tarjetas existentes en este mazo para el Gatekeeper y Memoria de Página
      const existingCards = await fetchExistingCardsHistory(deckId, existingQuestions);

      const isFocusActive = Boolean(focusInstruction && focusInstruction.trim().length > 0);
      const isTableFocus = isFocusActive && /\b(tabla|cuadro|\d)\b/i.test(focusInstruction);

      // 3. Directiva de Extracción: 'Modo Exhaustivo Forzado' vs 'Libertad Universal Estándar'
      // Si Enfoque Temático está activo, se desconectan las directivas restrictivas de tablas
      const tablesDirective = isFocusActive ? '' : (isExhaustiveMode ? EXHAUSTIVE_TABLES_DIRECTIVE : NORMAL_TABLES_DIRECTIVE);

      const singleCoreConceptDirective = isExhaustiveMode
        ? `### REGLA DE COBERTURA MULTIDIMENSIONAL SIN CLONES (MODO EXHAUSTIVO):
En Modo Exhaustivo está expresamente PERMITIDO Y EXIGIDO formular tarjetas independientes para evaluar las distintas dimensiones o facetas de una misma entidad, concepto o proceso sustancial (por ejemplo: 1 tarjeta para su definición/sinónimo técnico, 1 para su origen/fuentes/requisitos, 1 para su función/mecanismo basal y 1 para su patología/consecuencia/límite).
Lo que queda TERMINANTEMENTE PROHIBIDO es generar clones redundantes que pregunten exactamente el mismo dato fáctico con la misma respuesta nuclear reformulada.`
        : SINGLE_CORE_CONCEPT_DIRECTIVE;

      const sweepDirective = isExhaustiveMode ? EXHAUSTIVE_SWEEP_DIRECTIVE : COMPREHENSIVE_SWEEP_DIRECTIVE;

      const universalDirective = isExhaustiveMode
        ? `DIRECTIVA BASE UNIVERSAL DE EXTRACCIÓN TRONCAL RIGUROSA:
Tu objetivo es diseccionar la página virtual actual y extraer con rigor e intensidad TODOS sus conceptos clave, principios rectores, mecanismos de causa-efecto, definiciones sustanciales y clasificaciones vertebrales, con total independencia de la temática o disciplina del documento.
- Extrae con rigor e intensidad cada concepto sustancial, mecanismo, definición, dato cuantitativo y clasificación del texto principal y sus tablas complementarias.
- Queda ESTRICTAMENTE PROHIBIDO inventar información o formular preguntas triviales de relleno. Si la página virtual contiene poco contenido relevante, devuelve únicamente las preguntas válidas respaldadas por el texto, o un array vacío []. Sé implacable donde haya conocimiento sustancial, y sobrio donde no lo haya.

${sweepDirective}

${singleCoreConceptDirective}

${CONTENT_HIERARCHY_DIRECTIVE}
${tablesDirective ? `\n${tablesDirective}\n` : ''}
${STRICT_GROUNDING_DIRECTIVE}

${EDITORIAL_ARTIFACTS_DIRECTIVE}`
        : `DIRECTIVA BASE UNIVERSAL DE EXTRACCIÓN TRONCAL RIGUROSA:
Tu objetivo es diseccionar la página virtual actual y extraer con rigor e intensidad TODOS sus conceptos clave, principios rectores, mecanismos de causa-efecto, definiciones sustanciales y clasificaciones vertebrales, con total independencia de la temática o disciplina del documento.
- Modula la densidad adaptativa de forma pura según la riqueza intrínseca del texto, sin forzar cuotas ni topes numéricos arbitrarios.
- Queda ESTRICTAMENTE PROHIBIDO inventar información o formular preguntas triviales de relleno. Si la página virtual contiene poco contenido relevante, devuelve únicamente las preguntas válidas respaldadas por el texto, o un array vacío []. Sé implacable donde haya conocimiento sustancial, y sobrio donde no lo haya.

${COMPREHENSIVE_SWEEP_DIRECTIVE}

${singleCoreConceptDirective}

${CONTENT_HIERARCHY_DIRECTIVE}
${tablesDirective ? `\n${tablesDirective}\n` : ''}
${STRICT_GROUNDING_DIRECTIVE}

${EDITORIAL_ARTIFACTS_DIRECTIVE}`;

      const exhaustiveDirective = isExhaustiveMode
        ? `\n\n${EXHAUSTIVE_MODE_MANDATE}\n\n`
        : '';

      const isDocenteMode = pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente';

      console.log('[DEBUG GENERATION]', {
        pedagogicalMode,
        isDocenteMode,
        isExhaustiveMode,
        startPage,
        finalPage,
        targetCount,
      });

      let singlePageSystemPrompt = '';

      if (isFocusActive) {
        singlePageSystemPrompt += `🚨 MODO ENFOQUE TEMÁTICO - VERSO LIBRE:
El usuario ha solicitado centrarse específicamente en: "${focusInstruction}".
Tu ÚNICA prioridad es exprimir al máximo todo lo relacionado con este tema en la página actual.
Ignora cualquier restricción general sobre tablas o resúmenes de capítulo si guardan relación con este tema.
Genera de 15 a 25 preguntas si la página contiene datos sustanciales sobre este tema.
PAUTA UNIVERSAL CUANDO EL FOCO SEA UNA TABLA O CUADRO:
Prioriza preguntas sobre:
1) Comparaciones de variación según condición o estado.
2) Extremos superiores e inferiores de cada categoría.
3) Criterios generales y notas al pie.
4) Elementos representativos de cada columna.\n\n`;
      }

      if (isDocenteMode) {
        singlePageSystemPrompt += `${buildDidacticModeDirective(docenteFormat, targetAudience)}\n\n`;
        if (isPracticalMode) {
          singlePageSystemPrompt += `${PRACTICAL_MODE_DIRECTIVE}\n\n`;
        }
        singlePageSystemPrompt += `${universalDirective}\n\n`;
        if (isExhaustiveMode) {
          singlePageSystemPrompt += `${buildUniversalCalibrationDirective(true)}\n\n`;
        }
        singlePageSystemPrompt += `${EXCLUSION_ANALOGIES_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${NO_EDITORIAL_REFERENCES_DIRECTIVE}\n\n`;
        if (isExhaustiveMode) {
          singlePageSystemPrompt += `${exhaustiveDirective}\n\n`;
        }
        singlePageSystemPrompt += `${DISTRACTOR_VEROSIMILITUDE_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${ZERO_MISMATCH_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${getDidacticFormatSection(docenteFormat)}\n`;
        singlePageSystemPrompt += `\nRECORDATORIO MODO DOCENTE / DIDÁCTICO: Realiza un barrido homogéneo por todo el texto, transformando el contenido en ejercicios y problemas prácticos de examen para alumnos, omitiendo metadatos de aula (ejercicios, bloques, unidades) y omitiendo preguntas sobre transcripciones fonéticas.`;
      } else {
        singlePageSystemPrompt += `${TEXT_DENSITY_ADAPTIVE_DISTRACTOR_DIRECTIVE}\n\n`;
        if (isPracticalMode) {
          singlePageSystemPrompt += `${PRACTICAL_MODE_DIRECTIVE}\n\n`;
        }
        singlePageSystemPrompt += `${buildUniversalCalibrationDirective(isExhaustiveMode)}\n\n`;
        singlePageSystemPrompt += `${DISTRACTOR_VEROSIMILITUDE_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${ZERO_MISMATCH_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${EXCLUSION_ANALOGIES_DIRECTIVE}\n\n`;
        singlePageSystemPrompt += `${NO_EDITORIAL_REFERENCES_DIRECTIVE}\n\n`;
        if (!isFocusActive) {
          singlePageSystemPrompt += `${CHAPTER_SUMMARY_PAGES_DIRECTIVE}\n\n`;
        }
        // universalDirective es la base obligatoria de calidad, rigor y sin artefactos
        singlePageSystemPrompt += `${universalDirective}\n\n`;
        if (isPracticalMode) {
          singlePageSystemPrompt += `🎯 DIRECTIVA DE BARRIDO PRÁCTICO Y SITUACIONAL:
Transforma el 100% de los hechos del inventario_factual (1 hecho clave = 1 mini-caso aplicado) sin omitir definiciones base, planteando situaciones reales breves de toma de decisiones o aplicación donde dicho concepto, mecanismo u origen sea indispensable para resolver el caso.\n\n`;
        }
        singlePageSystemPrompt += `${getFormatRule(cardFormat)}`;
        singlePageSystemPrompt += `\n${getFormatInstructions(cardFormat)}`;
        singlePageSystemPrompt += `\n\nREGLA DE INTEGRIDAD ESTRUCTURAL CON INVENTARIO FACTUAL:
Devuelve un objeto JSON estructurado con:
- "inventario_factual": array obligatorio de objetos [{ "id": "H1", "tipo": "1_identidad_definicion"|"2_funcion_mecanismo"|"3_origen_fuente_requisitos"|"4_consecuencia_falla_limite"|"5_detalle_tabla_nota", "declaracion_factual": "..." }] con el desglose exhaustivo de TODOS los hechos atómicos, definiciones y relaciones de la página virtual antes de generar las tarjetas.
- "core_exhausted": booleano que indica si la página virtual ha sido vaciada conceptualmente.
- "cards": array dinámico con las tarjetas de estudio generadas evaluando directa y rigurosamente los hechos del inventario_factual (numeradas estrictamente con generation_index del 1 al N, formuladas según el formato "${cardFormat}").`;
      }

      singlePageSystemPrompt += buildLanguageDirective(language);

      let tarjetasAcumuladas: GeneratedCard[] = [];
      const docenteCardChunk = new Map<GeneratedCard, number>();
      const docenteQuotaByChunk = new Map<number, number>();
      const accumulatedHistory: ExistingCardHistoryItem[] = [...existingCards];
      let lastProcessedPage = startPage;
      // Fiabilidad: motivo de parada anticipada y página desde la que hay que seguir (nunca se salta una página)
      let stopReason: 'time_budget' | 'page_failed' | undefined;
      let resumeFromPage: number | undefined;
      let pageFailure: { page: number; kind: GeminiFailureKind } | undefined;
      let docenteIncomplete = false;

      if (isDocenteMode) {
        // 4A. MOTOR DE CHUNKING Y BATCHING MATEMÁTICO DOCX (MODO DOCENTE):
        // Divide el rango de páginas virtuales en bloques proporcionales y asigna una cuota matemática a cada bloque
        // para evitar la "Saturación de Contexto" y garantizar que el 100% de las páginas aporten al examen.
        const chunks = partitionPagesIntoChunks(startPage, finalPage, targetCount);
        let deficitCarryOver = 0;
        lastProcessedPage = finalPage;

        console.log(
          `[Motor Chunking DOCX - Modo Docente] Dividiendo rango págs virtuales ${startPage}-${finalPage} en ${chunks.length} bloques. Meta total: ${targetCount} tarjetas.`
        );

        // Plan de temas de todo el rango (reparto por apartados, no por páginas)
        let docentePlanByChunk: Map<number, DocenteTopic[]> | null = null;
        {
          const planTopics = await planDocenteTopics(ai, { text: wordPages.slice(startPage - 1, finalPage).map((p, idx) => `=== PÁGINA VIRTUAL ${startPage + idx} ===\n${p.text}`).join('\n\n') }, startPage, finalPage, {
            clock,
            metrics,
            label: 'DOCX docente plan de temas',
          });
          if (planTopics) {
            const allocated = allocateDocenteQuestions(planTopics, targetCount);
            docentePlanByChunk = mapTopicsToChunks(chunks, allocated);
            console.log(
              `[Plan de temas] ${planTopics.length} temas; reparto: ${allocated.map((t) => `${t.titulo} (p${t.pagina}) x${t.preguntas}`).join(' | ')}`
            );
          } else {
            console.log('[Plan de temas] Sin plan: se reparte por páginas.');
          }
        }

        for (const chunk of chunks) {
          if (clock.remainingHardMs() <= 0) {
            docenteIncomplete = true;
            console.log(
              `[Fiabilidad] Reloj (Modo Docente): sin tiempo para el bloque ${chunk.chunkIndex + 1}/${chunk.totalChunks} a los ${Math.round(clock.elapsedMs() / 1000)} s.`
            );
            break;
          }
          lastProcessedPage = chunk.endPage;
          const chunkPlanTopics = docentePlanByChunk ? docentePlanByChunk.get(chunk.chunkIndex) || [] : null;
          const chunkBaseQuota = chunkPlanTopics
            ? chunkPlanTopics.reduce((sum, t) => sum + t.preguntas, 0)
            : chunk.quota;
          if (chunkPlanTopics && chunkBaseQuota + deficitCarryOver <= 0) {
            console.log(`[Plan de temas] Bloque ${chunk.chunkIndex + 1}: sin temas asignados, se salta.`);
            continue;
          }
          const currentChunkQuota = Math.max(1, chunkBaseQuota + deficitCarryOver);
          const requestChunkQuota = currentChunkQuota + 2;
          docenteQuotaByChunk.set(chunk.chunkIndex, currentChunkQuota);
          deficitCarryOver = 0;

          console.log(
            `[Motor Chunking DOCX - Modo Docente] Procesando Bloque ${chunk.chunkIndex + 1}/${chunk.totalChunks} (Págs Virtuales ${chunk.startPage} a ${chunk.endPage}). Cuota asignada: ${currentChunkQuota} tarjetas (solicitando ${requestChunkQuota} con colchón).`
          );

          const chunkVirtualPages = wordPages.slice(chunk.startPage - 1, chunk.endPage);
          const chunkText = chunkVirtualPages
            .map((p, idx) => `=== PÁGINA VIRTUAL ${chunk.startPage + idx} ===\n${p.text}`)
            .join('\n\n');
          const chunkImages = chunkVirtualPages
            .flatMap((p) => p.images || [])
            .slice(0, 4);

          // Extraer lista de tópicos ya cubiertos
          const coveredTopics = extractUniqueTopicsList(accumulatedHistory);
          const historyDirective = coveredTopics
            ? `\n\nCONCEPTOS YA EVALUADOS EN ESTE MAZO O BLOQUES PREVIOS: ${coveredTopics}.
DEBES explorar conceptos, relaciones, celdas de tablas o párrafos de este bloque que aún NO hayan sido preguntados. No repitas la misma pregunta con ligeras variaciones de redacción.`
            : '';

          const exhaustiveDocenteFocus = isExhaustiveMode
            ? `\n- PROFUNDIDAD EXHAUSTIVA DOCENTE: Dentro de la cuota asignada de ${requestChunkQuota} preguntas, prioriza formular preguntas que evalúen excepciones a reglas generales, contrastes conceptuales sutiles y cruces relacionales de tablas o matrices según EXHAUSTIVE_TABLES_DIRECTIVE a lo largo de todas las páginas virtuales del bloque (${chunk.startPage} a ${chunk.endPage}).`
            : '';

          const chunkQuotaMandate = `\n\n🚨 DIRECTIVA DE CUOTA MATEMÁTICA DEL BLOQUE (EXACTAMENTE ${requestChunkQuota} PREGUNTAS):
- Tu objetivo OBLIGATORIO para este bloque (páginas virtuales ${chunk.startPage} a ${chunk.endPage}) es generar exactamente ${requestChunkQuota} preguntas.
- Realiza un barrido homogéneo cubriendo todas las páginas de este bloque (${chunk.startPage} a ${chunk.endPage}) para que este segmento aporte equitativamente al examen global sin saturar el inicio del documento.${exhaustiveDocenteFocus}`;

          const currentChunkSystemPrompt = `${singlePageSystemPrompt}${historyDirective}${chunkQuotaMandate}`;

          const pageLabel =
            chunk.startPage === chunk.endPage
              ? `Página Virtual ${chunk.startPage}`
              : `Páginas Virtuales ${chunk.startPage} a ${chunk.endPage}`;

          const imageNotice =
            chunkImages.length > 0
              ? ` Se adjuntan ${chunkImages.length} imagen(es) o diagrama(s) de este bloque.`
              : '';

          const chunkUserPrompt = isExhaustiveMode
            ? `Analiza el bloque (${pageLabel}) del documento Word aplicando la DIRECTIVA DE COBERTURA Y CALIDAD (cuota asignada: exactamente ${requestChunkQuota} tarjetas). Desglosa en "inventario_factual" los hechos del bloque y genera las preguntas en "cards". Aplica la DIRECTIVA DE MODO DOCENTE / DIDÁCTICO para crear ejercicios prácticos de evaluación sin metadatos de aula. ${imageNotice}Evalúa excepciones, contrastes conceptuales y análisis relacional de tablas según EXHAUSTIVE_TABLES_DIRECTIVE a lo largo del bloque. Formato de evaluación: "${docenteFormat}".${docenteFormatReminder(docenteFormat, targetAudience)}${docenteAlreadyAskedNote(tarjetasAcumuladas)}${docenteTopicPlanNote(chunkPlanTopics || [])}
 
--- TEXTO DEL BLOQUE (${pageLabel}) ---
${chunkText}`
            : `Analiza el bloque (${pageLabel}) del documento Word adjunto desglosando en "inventario_factual" y extrayendo exactamente ${requestChunkQuota} preguntas en "cards" con formato de evaluación docente "${docenteFormat}". Aplica el Modo Docente / Didáctico: preguntas prácticas de examen sin metadatos de aula.${imageNotice} Asegúrate de cubrir equilibradamente el contenido de todas las páginas virtuales del bloque.${docenteFormatReminder(docenteFormat, targetAudience)}${docenteAlreadyAskedNote(tarjetasAcumuladas)}${docenteTopicPlanNote(chunkPlanTopics || [])}

--- TEXTO DEL BLOQUE (${pageLabel}) ---
${chunkText}`;

          const geminiContentParts: Array<
            | { inlineData: { mimeType: string; data: string } }
            | { text: string }
          > = [];

          for (const img of chunkImages) {
            if (img.dataBase64 && img.mimeType) {
              geminiContentParts.push({
                inlineData: {
                  mimeType: img.mimeType,
                  data: img.dataBase64,
                },
              });
            }
          }

          geminiContentParts.push({
            text: chunkUserPrompt,
          });

          let chunkCandidateCards: GeneratedCard[] = [];

          try {
            const chunkCall = await callGeminiJson(
              ai,
              {
                model: GEMINI_MODEL,
                contents: geminiContentParts,
                config: {
                  systemInstruction: currentChunkSystemPrompt,
                  temperature: isExhaustiveMode ? 0.1 : 0.15,
                  responseMimeType: 'application/json',
                  responseJsonSchema: unifiedExtractionSchema,
                },
              },
              {
                clock,
                metrics,
                timeoutMs: MULTI_PAGE_CALL_TIMEOUT_MS,
                label: `Word docente bloque ${chunk.chunkIndex + 1}`,
              }
            );

            if (chunkCall.ok) {
              try {
                const parsed = chunkCall.parsed;
                chunkCandidateCards = parsed.cards || [];
                console.log(
                  `[Motor Chunking DOCX - Modo Docente] Bloque ${chunk.chunkIndex + 1}: Gemini devolvió ${chunkCandidateCards.length} tarjetas brutas.`
                );
              } catch (parseErr) {
                console.warn(
                  `[Motor Chunking DOCX - Modo Docente] Bloque ${chunk.chunkIndex + 1}: Error parseando respuesta de Gemini:`,
                  parseErr
                );
              }
            }
          } catch (geminiErr) {
            console.warn(
              `[Motor Chunking DOCX - Modo Docente] Error en llamada a Gemini para Bloque ${chunk.chunkIndex + 1}:`,
              geminiErr
            );
          }

          if (chunkCandidateCards.length > 0) {
            for (const card of chunkCandidateCards) {
              if (!card.front || FORMAT_LABEL_REGEX.test(card.front.trim())) {
                card.front = (card.question || '').trim();
              }
              if (!card.question || FORMAT_LABEL_REGEX.test(card.question.trim())) {
                card.question = card.front;
              }
              normalizeDocenteCandidateCard(card);
            }
            chunkCandidateCards = chunkCandidateCards.filter(
              (card) =>
                !isDisallowedCardContent(card, true) &&
                Boolean(card.front && card.front.trim() && !FORMAT_LABEL_REGEX.test(card.front.trim()))
            );
          }

          // Acumulación y Deduplicación rápida del bloque (con gatekeeper vectorial)
          if (chunkCandidateCards.length > 0) {
            const { uniqueCards, duplicateCount } = await deduplicateCandidateCards({
              candidateCards: chunkCandidateCards,
              existingCards: accumulatedHistory,
              apiKey,
              similarityThreshold: isExhaustiveMode ? 0.94 : 0.88,
              isExhaustiveMode,
            });

            if (duplicateCount > 0) {
              console.log(
                `[Motor Chunking DOCX - Modo Docente] Bloque ${chunk.chunkIndex + 1}: Se filtraron ${duplicateCount} duplicados.`
              );
            }

            if (uniqueCards.length > 0) {
              tarjetasAcumuladas.push(...uniqueCards);
              for (const uc of uniqueCards) docenteCardChunk.set(uc, chunk.chunkIndex);
              for (const uc of uniqueCards) {
                accumulatedHistory.push({ front: uc.front, back: uc.back });
              }
              console.log(
                `[Motor Chunking DOCX - Modo Docente] Bloque ${chunk.chunkIndex + 1}: Acumuladas ${uniqueCards.length} tarjetas. Total: ${tarjetasAcumuladas.length}/${targetCount}.`
              );
            }

            if (uniqueCards.length < currentChunkQuota) {
              deficitCarryOver = currentChunkQuota - uniqueCards.length;
            }
          } else {
            deficitCarryOver = currentChunkQuota;
          }
        }

        // Pase de rescate (Top-Up) de 1 iteración si tras todos los bloques aún faltan preguntas para alcanzar targetCount
        // El Modo Docente no usa marcapáginas: si faltó tiempo se avisa en el mensaje final.
        lastProcessedPage = finalPage;

        if (tarjetasAcumuladas.length < targetCount && clock.remainingHardMs() <= 0) {
          docenteIncomplete = true;
        } else if (tarjetasAcumuladas.length < targetCount) {
          const missing = targetCount - tarjetasAcumuladas.length + 2;
          console.log(
            `[Motor Chunking DOCX - Modo Docente] Pase Top-Up activado: faltan ${targetCount - tarjetasAcumuladas.length} tarjetas (solicitando ${missing} adicionales sobre págs virtuales ${startPage}-${finalPage}).`
          );

          try {
            const rescueVirtualPages = wordPages.slice(startPage - 1, finalPage);
            const rescueText = rescueVirtualPages
              .map((p, idx) => `=== PÁGINA VIRTUAL ${startPage + idx} ===\n${p.text}`)
              .join('\n\n');
            const coveredTopics = extractUniqueTopicsList(accumulatedHistory);
            const rescueHistoryDirective = coveredTopics
              ? `\n\nPREGUNTAS Y CONCEPTOS YA INCLUIDOS EN EL EXAMEN (NO REPETIR): ${coveredTopics}.\nDEBES extraer exactamente ${missing} preguntas NUEVAS sobre otros hechos, detalles, relaciones o casos prácticos del documento que aún no hayan sido evaluados.`
              : '';
            const rescueQuotaMandate = `\n\n🚨 DIRECTIVA DE RESCATE DE CUOTA DOCENTE (EXACTAMENTE ${missing} PREGUNTAS NUEVAS):
- Tu objetivo OBLIGATORIO es generar exactamente ${missing} preguntas adicionales válidas para completar la cuota cerrada del examen docente (${targetCount} preguntas).`;

            const rescueUserPrompt = `Analiza el rango completo (Páginas Virtuales ${startPage} a ${finalPage}) del documento Word adjunto y genera exactamente ${missing} preguntas adicionales en "cards" con formato de evaluación docente "${docenteFormat}" que no repitan las preguntas ya formuladas. Aplica el Modo Docente / Didáctico sin metadatos de aula.${docenteFormatReminder(docenteFormat, targetAudience)}

--- TEXTO DEL DOCUMENTO (Páginas Virtuales ${startPage} a ${finalPage}) ---
${rescueText}`;

            const rescueCall = await callGeminiJson(
              ai,
              {
                model: GEMINI_MODEL,
                contents: [{ text: rescueUserPrompt }],
                config: {
                  systemInstruction: `${singlePageSystemPrompt}${rescueHistoryDirective}${rescueQuotaMandate}`,
                  temperature: 0.2,
                  responseMimeType: 'application/json',
                  responseJsonSchema: unifiedExtractionSchema,
                },
              },
              {
                clock,
                metrics,
                timeoutMs: MULTI_PAGE_CALL_TIMEOUT_MS,
                label: 'Word docente repesca',
                allowRetry: false,
              }
            );

            if (rescueCall.ok) {
              const parsedRescue = rescueCall.parsed;
              let rescueCandidates = parsedRescue.cards || [];
              for (const card of rescueCandidates) {
                if (!card.front || FORMAT_LABEL_REGEX.test(card.front.trim())) {
                  card.front = (card.question || '').trim();
                }
                if (!card.question || FORMAT_LABEL_REGEX.test(card.question.trim())) {
                  card.question = card.front;
                }
                normalizeDocenteCandidateCard(card);
              }
              rescueCandidates = rescueCandidates.filter(
                (card) =>
                  !isDisallowedCardContent(card, true) &&
                  Boolean(card.front && card.front.trim() && !FORMAT_LABEL_REGEX.test(card.front.trim()))
              );

              if (rescueCandidates.length > 0) {
                const { uniqueCards: rescueUnique } = await deduplicateCandidateCards({
                  candidateCards: rescueCandidates,
                  existingCards: accumulatedHistory,
                  apiKey,
                  similarityThreshold: isExhaustiveMode ? 0.94 : 0.88,
                  isExhaustiveMode,
                });
                if (rescueUnique.length > 0) {
                  tarjetasAcumuladas.push(...rescueUnique);
                  for (const uc of rescueUnique) {
                    accumulatedHistory.push({ front: uc.front, back: uc.back });
                  }
                  console.log(
                    `[Motor Chunking DOCX - Modo Docente] Pase Top-Up sumó ${rescueUnique.length} tarjetas. Total final: ${tarjetasAcumuladas.length}/${targetCount}.`
                  );
                }
              }
            }
          } catch (rescueErr) {
            console.warn('[Motor Chunking DOCX - Modo Docente] Advertencia en pase Top-Up:', rescueErr);
          }
        }

        tarjetasAcumuladas = trimDocenteCardsEvenly(
          tarjetasAcumuladas,
          docenteCardChunk,
          docenteQuotaByChunk,
          targetCount
        );
      } else {
        // 4B. MOTOR ORIGINAL MODO ESTUDIO DOCX (RECUPERADO DE COMMIT 57e614e):
        // Bucle Secuencial Virtual Página a Página con Marcapáginas y Modo Minucioso/Exhaustivo.
        // while (tarjetasAcumuladas.length < targetCount && currentPage <= finalPage)
        let currentPage = startPage;
        lastProcessedPage = currentPage;

        console.log(
          `[Bucle Acumulador Backend DOCX - Modo Estudio] Iniciando: Desde pág. virtual ${startPage} hasta pág. virtual ${finalPage}. Meta: ${targetCount} tarjetas.`
        );

        while (tarjetasAcumuladas.length < targetCount && currentPage <= finalPage) {
          // Reloj: si ya hay tarjetas y se pasó el presupuesto blando, o se agotó el duro,
          // se entrega lo que hay y el marcapáginas apunta a esta página (no procesada).
          if (
            (tarjetasAcumuladas.length > 0 && !clock.withinSoftBudget()) ||
            clock.remainingHardMs() <= 0
          ) {
            stopReason = 'time_budget';
            resumeFromPage = currentPage;
            console.log(
              `[Fiabilidad] Reloj: parada a los ${Math.round(clock.elapsedMs() / 1000)} s antes de la pág. ${currentPage} con ${tarjetasAcumuladas.length} tarjetas.`
            );
            break;
          }
          lastProcessedPage = currentPage;
          const remainingToTarget = targetCount - tarjetasAcumuladas.length;
          const currentVirtualPage = wordPages[currentPage - 1];
          const currentPageText = currentVirtualPage?.text || '';
          const currentPageImages = (currentVirtualPage?.images || []).slice(0, 3);

          console.log(
            `[Bucle Acumulador Backend DOCX - Modo Estudio] Procesando Página Virtual ${currentPage} de ${finalPage}... (Acumuladas: ${tarjetasAcumuladas.length}/${targetCount}, Restan: ${remainingToTarget}, Imágenes: ${currentPageImages.length})`
          );

          // Extraer lista de tópicos ya cubiertos: en Modo Exhaustivo usamos ventana deslizante (últimas 18 tarjetas)
          // para evitar que un historial gigante inhiba a Gemini en páginas intermedias/finales del documento.
          // La deduplicación global completa sigue garantizada determinísticamente por deduplicateCandidateCards().
          const promptHistorySource = isExhaustiveMode
            ? accumulatedHistory.slice(-18)
            : accumulatedHistory;
          const coveredTopics = extractUniqueTopicsList(promptHistorySource);
          const historyDirective = coveredTopics
            ? isExhaustiveMode
              ? `\n\nÚLTIMOS CONCEPTOS RECIÉN EVALUADOS (VENTANA DE CONTEXTO): ${coveredTopics}.
NOTA CRÍTICA MODO EXHAUSTIVO (PROHIBIDO FRENAR LA EXTRACCIÓN): Esta lista solo evita repetir exactamente el mismo dato literal recién preguntado. NO reduzcas el ritmo ni el volumen de extracción en páginas intermedias o finales: exprime al 100% cada nuevo dato, mecanismo, cifra, clasificación, excepción o fila de tabla de esta página (meta 20-25 tarjetas si la página es densa).`
              : `\n\nCONCEPTOS YA EVALUADOS EN ESTE MAZO O PÁGINAS PREVIAS: ${coveredTopics}.
DEBES explorar conceptos, relaciones, celdas de tablas o párrafos de esta página que aún NO hayan sido preguntados. No repitas la misma pregunta con ligeras variaciones de redacción.`
            : '';

          const exhaustiveQuotaMandate = isExhaustiveMode
            ? `\n\n🎯 ENFOQUE EXHAUSTIVO (PRIORIDAD ABSOLUTA AL TEXTO + SUPLEMENTO DE TABLAS Y PIES DE IMAGEN):
- Analiza la página y desglosa en "inventario_factual" absolutamente todas sus definiciones, clasificaciones vertebrales, mecanismos causa-efecto, cifras, porcentajes, cálculos, sinónimos técnicos y datos relevantes de tablas y pies de imagen.
- META DE EXTRACCIÓN EN PÁGINAS DE CONTENIDO ('standard_content'): Tu objetivo es extraer entre 22 y 25 tarjetas sustanciales: vacía primero al 100% todo el TEXTO PRINCIPAL párrafo por párrafo (sin omitir nada de lo que incluye el modo estándar más todos los detalles finos del texto) y, SUMADO A ELLO, sácale punta con sentido práctico y de estudio a todas las tablas/cuadros y pies de imagen o recuadros relevantes de la página. Si la página tiene muy poco contenido real, detente al agotar los hechos legítimos o marca el resto como relevance_tier: 'C_trivial_filler'.
- Genera en "cards" tarjetas de alta precisión evaluando todos los hechos catalogados y respetando las exclusiones de páginas de ejercicios/repaso.`
            : `\n\n🎯 COBERTURA COMPLETA DE LA PÁGINA (MODO NORMAL):
- Recorre el texto principal párrafo a párrafo, de principio a fin (todas las columnas, y también el último párrafo aunque continúe en la página siguiente), y desglosa en "inventario_factual" TODO lo que se explica: cada apartado o subtítulo, cada definición, cada tipo o clasificación con sus variantes, cada función, causa, consecuencia o característica, y cada ejemplo que aporte un dato propio.
- META DE EXTRACCIÓN EN PÁGINAS DE CONTENIDO ('standard_content'): 1 tarjeta por cada elemento del inventario. No hay un número fijo: una página densa puede dar 15 o más tarjetas y una con poco texto solo 3 o 4. No te detengas en un número redondo: el estudiante debe tener la tranquilidad de que nada de lo explicado en la página queda sin preguntar. ${NORMAL_MODE_FULL_MATERIAL} Si la página tiene poco texto real, no rellenes: marca lo trivial como relevance_tier: 'C_trivial_filler'.
- Antes de responder, comprueba que cada párrafo y cada subtítulo del texto principal tiene al menos una tarjeta; si falta alguno, añádela.`;

          const currentPageSystemPrompt = `${singlePageSystemPrompt}${historyDirective}${exhaustiveQuotaMandate}`;

          const imageNotice = currentPageImages.length > 0
            ? ` Se adjuntan ${currentPageImages.length} imagen(es) o diagrama(s) incrustados en esta sección del documento Word. Analízalos visualmente con precisión para extraer datos, esquemas, clasificaciones o conceptos presentes en ellos.`
            : '';

          const practicalInstructionWord = isPracticalMode
            ? `ENFOQUE OBLIGATORIO: MODO PRÁCTICO Y SITUACIONAL (PROBLEM-BASED LEARNING).
Transforma cada concepto o hecho identificado en "inventario_factual" en un supuesto aplicado: el caso debe dar pistas concretas (lo que se observa, se mide, se elige o sucede) y la pregunta debe obligar a USAR el concepto para identificar, decidir, predecir o explicar algo. PROHIBIDO el caso decorativo: si quitas el personaje y la pregunta sigue siendo «¿qué es / qué define X?», no es práctica; reformúlala (por ejemplo, describe las características de algo y pregunta qué es, o plantea una situación y pregunta qué ocurrirá o qué conviene hacer). No nombres en la pregunta el artículo, apartado, epígrafe o término que contiene la respuesta (eso la convierte en una pregunta de memoria con adorno): el caso debe describir la situación y el alumno debe reconocer qué norma o concepto se aplica y qué consecuencia tiene. La respuesta correcta no debe copiar la definición del libro. Usa contextos propios de la materia del documento. La pregunta debe entenderse sola: no hables de «este movimiento», «este concepto» o «este elemento» si el caso no lo nombra ni lo describe. La respuesta correcta debe encajar exactamente con los datos del caso, sin opciones dobles del tipo «A o B» que contradigan lo descrito. No omitas conceptos sustanciales del inventario.${STUDY_ONE_CONCEPT_ONCE}`
            : `Extrae todos los conceptos clave, datos precisos, normativas o hechos únicos posibles basándote en el inventario_factual.${STUDY_ONE_CONCEPT_ONCE}`;

          const pageClassificationInstructionWord = isExhaustiveMode
            ? `\nClasifica obligatoriamente la página en "page_classification":
- "standard_content": página con contenido teórico, explicaciones, conceptos, fórmulas, texto continuo estándar O tablas conceptuales/comparativas (clasificaciones, patologías, mecanismos, enzimas, diferencias clave). En estas páginas se extrae con la densidad completa indicada.
- "catalog_table_only": la página contiene de forma casi exclusiva una tabla de catálogo masivo, directorio o baremo numérico de consulta de decenas de elementos sin prosa explicativa (una tabla conceptual de tipos, funciones, fuentes o deficiencias NO es catálogo aunque ocupe toda la página: clasifícala como "standard_content"). En Modo Exhaustivo, no te limites a 1 o 2 tarjetas: extrae entre 6 y 12 tarjetas sustanciales con sentido práctico y de estudio (comparaciones por condición/grupo, extremos superiores e inferiores más relevantes, patrones generales y notas al pie sustanciales).
- "review_or_case_exercises": la página contiene preguntas de repaso, cuestionarios de autoevaluación, ejercicios finales de capítulo o casos de estudio de discusión del libro. Si es esta sección, devuelve un array vacío [] en "cards" para no duplicar preguntas del libro. Usa también esta clasificación, con "cards" vacío, si la página es una portada de unidad o de capítulo, un índice o un mapa de contenidos que solo enumera títulos de apartados (su contenido se pregunta en las páginas donde se explica).`
            : `\nClasifica obligatoriamente la página en "page_classification":
- "standard_content": página con contenido teórico, explicaciones, conceptos, fórmulas, texto continuo estándar O tablas conceptuales/comparativas (clasificaciones, patologías, mecanismos, enzimas, diferencias clave). En estas páginas se extrae con la densidad completa indicada.
- "catalog_table_only": la página contiene de forma casi exclusiva una tabla de catálogo masivo, directorio o baremo numérico de consulta de decenas de elementos sin prosa explicativa (una tabla conceptual de tipos, funciones, fuentes o deficiencias NO es catálogo aunque ocupe toda la página: clasifícala como "standard_content"). Si es catálogo masivo, extrae como máximo 1 o 2 tarjetas conceptuales sobre el principio organizativo general o los extremos más notables.
- "review_or_case_exercises": la página contiene preguntas de repaso, cuestionarios de autoevaluación, ejercicios finales de capítulo o casos de estudio de discusión del libro. Si es esta sección, devuelve un array vacío [] en "cards" para no duplicar preguntas del libro. Usa también esta clasificación, con "cards" vacío, si la página es una portada de unidad o de capítulo, un índice o un mapa de contenidos que solo enumera títulos de apartados (su contenido se pregunta en las páginas donde se explica).`;

          const isFocusActiveWord = Boolean(focusInstruction && focusInstruction.trim().length > 0);
          const isTableFocusWord = isFocusActiveWord && /\b(tabla|cuadro|\d)\b/i.test(focusInstruction);

          let pageUserPrompt = '';
          if (isFocusActiveWord) {
            pageUserPrompt = `🎯 MODO ENFOQUE TEMÁTICO - VERSO LIBRE ACTIVO: El usuario ha solicitado generar tarjetas específicamente sobre: '${focusInstruction}'. Analiza el contenido de la Página Virtual ${currentPage} del documento Word adjunto:
1) Si esta página NO contiene información relacionada con '${focusInstruction}', devuelve obligatoriamente 'inventario_factual': [] y 'cards': [].
2) ⚠️ PRECISIÓN DE OBJETIVO EN MODO ENFOQUE: Si el usuario solicita específicamente un 'Cuadro X' o 'Tabla X' (ej. 'Cuadro 4.3' o 'Tabla 4-3'), NO extraigas preguntas de una 'Figura X' o ilustración con el mismo número (ej. 'Figura 4-3') que trate de otro subtema en páginas anteriores: devuelve 'cards': [] hasta llegar a la página donde se encuentra realmente la Tabla/Cuadro solicitado.
3) Si esta página SÍ contiene información o tablas sobre '${focusInstruction}', extrae de forma profunda y exhaustiva entre 15 y 25 preguntas sustanciales exprimiendo al máximo dicho tema. Formato: '${cardFormat}'.

--- TEXTO DE LA PÁGINA VIRTUAL ${currentPage} (${fileName || 'documento.docx'}) ---
${currentPageText}`;
          } else if (isExhaustiveMode && !isPracticalMode) {
            pageUserPrompt = `Analiza el contenido de la Página Virtual ${currentPage} del documento Word adjunto desglosando obligatoriamente en "inventario_factual" entre 15 y 25 hechos atómicos de forma exhaustiva y genera en "cards" 1 tarjeta de estudio independiente por cada hecho catalogado en el inventario (relación 1 a 1 estricta, prohibido agrupar varios hechos en una sola tarjeta).
PRIORIDAD #1 ABSOLUTA (TEXTO PRINCIPAL): Vacía primero cada párrafo del texto (definiciones, sinónimos o denominaciones alternativas, composiciones, partes, mecanismos, lugares de acción, cifras, porcentajes, rangos y cálculos) sin omitir nada de lo que incluye el modo estándar.
PRIORIDAD #2 (SUPLEMENTO EXHAUSTIVO EN TABLAS Y PIES DE IMAGEN): Además del texto, desglosa FILA POR FILA todas las tablas y cuadros de la página (extrayendo entre 8 y 16 tarjetas sobre tipos, orígenes/fuentes, funciones, efectos/deficiencias, extremos y comparaciones con sentido práctico y de estudio) y exprime los pies de imagen, diagramas y recuadros con información relevante de examen.
META DE EXTRACCIÓN ('standard_content'): Entre 20 y 25 tarjetas sustanciales por página. ${pageClassificationInstructionWord} ${imageNotice}${practicalInstructionWord} Formato: "${cardFormat}".

--- TEXTO DE LA PÁGINA VIRTUAL ${currentPage} (${fileName || 'documento.docx'}) ---
${currentPageText}`;
          } else if (isExhaustiveMode && isPracticalMode) {
            pageUserPrompt = `Analiza el contenido de la Página Virtual ${currentPage} del documento Word adjunto desglosando obligatoriamente en "inventario_factual" entre 15 y 25 hechos atómicos de forma exhaustiva y genera en "cards" 1 caso práctico/situacional independiente por cada hecho catalogado en el inventario (relación 1 a 1 estricta).
PRIORIDAD #1 ABSOLUTA (TEXTO PRINCIPAL): Vacía primero cada párrafo del texto transformando cada concepto, mecanismo, cifra, cálculo o regla en un mini-caso aplicado con toma de decisiones.
PRIORIDAD #2 (SUPLEMENTO EXHAUSTIVO EN TABLAS Y PIES DE IMAGEN): Además del texto, desglosa FILA POR FILA todas las tablas y cuadros de la página y exprime los pies de imagen y recuadros relevantes en forma de casos prácticos de estudio.
META DE EXTRACCIÓN ('standard_content'): Entre 20 y 25 tarjetas sustanciales por página. ${pageClassificationInstructionWord} ${imageNotice}${practicalInstructionWord} Formato: "${cardFormat}".

--- TEXTO DE LA PÁGINA VIRTUAL ${currentPage} (${fileName || 'documento.docx'}) ---
${currentPageText}`;
          } else {
            pageUserPrompt = `Analiza el contenido de la Página Virtual ${currentPage} del documento Word adjunto desglosando en "inventario_factual" todo lo que explica el texto principal, párrafo a párrafo (apartados, definiciones, tipos y clasificaciones, funciones, causas, consecuencias y ejemplos con dato propio), y genera en "cards" las tarjetas de estudio correspondientes. META DE EXTRACCIÓN EN PÁGINAS DE CONTENIDO ('standard_content'): genera 1 tarjeta por cada elemento del inventario, sin un número fijo (tantas como necesite la página para que no quede nada de lo explicado sin preguntar: cada párrafo y cada subtítulo del texto principal debe tener al menos una tarjeta), evitando duplicar hechos entre texto y tablas.${NORMAL_MODE_FULL_MATERIAL} Si la página tiene muy poco texto real, detente al agotar los hechos legítimos o márcalo como relevance_tier: 'C_trivial_filler'. ${pageClassificationInstructionWord} ${imageNotice}${practicalInstructionWord} Formato: "${cardFormat}".

--- TEXTO DE LA PÁGINA VIRTUAL ${currentPage} (${fileName || 'documento.docx'}) ---
${currentPageText}`;
          }

          // Construir contenido multimodal para Gemini: imágenes + texto
          const geminiContentParts: Array<
            | { inlineData: { mimeType: string; data: string } }
            | { text: string }
          > = [];

          for (const img of currentPageImages) {
            if (img.dataBase64 && img.mimeType) {
              geminiContentParts.push({
                inlineData: {
                  mimeType: img.mimeType,
                  data: img.dataBase64,
                },
              });
            }
          }

          geminiContentParts.push({
            text: pageUserPrompt,
          });

          let pageCandidateCards: GeneratedCard[] = [];

          try {
            const pageCall = await callGeminiJson(
              ai,
              {
                model: GEMINI_MODEL,
                contents: geminiContentParts,
                config: {
                  systemInstruction: currentPageSystemPrompt,
                  temperature: 0.15,
                  responseMimeType: 'application/json',
                  responseJsonSchema: unifiedExtractionSchema,
                },
              },
              {
                clock,
                metrics,
                timeoutMs: PAGE_CALL_TIMEOUT_MS,
                label: `Word pág. virtual ${currentPage}`,
              }
            );

            if (!pageCall.ok) {
              pageFailure = { page: currentPage, kind: pageCall.kind };
            } else {
              try {
                const parsed = pageCall.parsed;
                let rawCards = parsed.cards || [];

                // Criba programática instantánea de relleno por autoclasificación C_trivial_filler (omitida en Verso Libre)
                if (!isFocusActiveWord) {
                  rawCards = rawCards.filter((card) => {
                    if (card.relevance_tier === 'C_trivial_filler') {
                      console.log(
                        `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage}: Descartada tarjeta por autoclasificación C_trivial_filler: "${card.front || card.question}"`
                      );
                      return false;
                    }
                    return true;
                  });
                }

                // Filtro determinista contra metadatos editoriales de tablas y analogías domésticas
                rawCards = rawCards.filter((card) => {
                  if (isDisallowedCardContent(card, isTableFocusWord, isFocusActiveWord)) {
                    console.log(
                      `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage}: Descartada tarjeta por metadatos de tabla o analogía doméstica: "${card.front || card.question}"`
                    );
                    return false;
                  }
                  return true;
                });

                // CANDADO PROGRAMÁTICO (Code Gate) según page_classification
                if (parsed.pageClassification === 'review_or_case_exercises') {
                  console.log(
                    `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage} clasificada como "review_or_case_exercises" (acumuladas: ${tarjetasAcumuladas.length}): descartando ${rawCards.length} tarjetas por ser cuestionarios/repaso finales del libro.`
                  );
                  rawCards = [];
                } else if (parsed.pageClassification === 'catalog_table_only') {
                  if (isFocusActiveWord || isExhaustiveMode) {
                    console.log(
                      `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage} clasificada como "catalog_table_only", pero ${isExhaustiveMode ? 'Modo Exhaustivo' : 'Enfoque Temático'} está activo: se conservan el 100% de las tarjetas (${rawCards.length}).`
                    );
                  } else {
                    const maxCatalogCards = 1;
                    if (rawCards.length > maxCatalogCards) {
                      console.log(
                        `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage} clasificada como "catalog_table_only": recortando de ${rawCards.length} a máximo ${maxCatalogCards} tarjeta(s).`
                      );
                      rawCards = rawCards.slice(0, maxCatalogCards);
                    }
                  }
                }

                pageCandidateCards = rawCards;

                console.log(
                  `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage}: Gemini devolvió ${pageCandidateCards.length} tarjetas brutas.`
                );

                // Pase de cobertura: lo explicado en la página que aún no tenga tarjeta.
                if (
                  !isFocusActiveWord &&
                  !isExhaustiveMode &&
                  parsed.pageClassification !== 'review_or_case_exercises' &&
                  parsed.pageClassification !== 'catalog_table_only' &&
                  pageCandidateCards.length > 0 &&
                  clock.withinSoftBudget()
                ) {
                  const gapCards = (
                    await fillPageCoverageGaps(ai, {
                      sourceParts: [
                        ...geminiContentParts.filter((part) => 'inlineData' in part),
                        { text: `TEXTO DE LA PÁGINA VIRTUAL ${currentPage}:
${currentPageText}` },
                      ],
                      systemInstruction: currentPageSystemPrompt,
                      pageLabel: `Página Virtual ${currentPage}`,
                      alreadyAsked: [...accumulatedHistory, ...pageCandidateCards],
                      modeInstruction: `${practicalInstructionWord} Formato: "${cardFormat}".`,
                      clock,
                      metrics,
                      label: `Word pág. virtual ${currentPage} cobertura`,
                    })
                  ).filter(
                    (card) =>
                      card.relevance_tier !== 'C_trivial_filler' &&
                      !isDisallowedCardContent(card, isTableFocusWord, isFocusActiveWord)
                  );
                  console.log(
                    `[Cobertura] Página Virtual ${currentPage}: ${gapCards.length} tarjetas nuevas de lo que faltaba por preguntar.`
                  );
                  pageCandidateCards = [...pageCandidateCards, ...gapCards];
                }
              } catch (parseErr) {
                console.warn(
                  `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage}: Sin tarjetas válidas o poca información:`,
                  parseErr
                );
              }
            }
          } catch (geminiErr) {
            console.warn(
              `[Bucle Acumulador Backend DOCX - Modo Estudio] Error en llamada a Gemini para Página Virtual ${currentPage}:`,
              geminiErr
            );
          }

          // Acumulación y Deduplicación rápida (con gatekeeper vectorial habilitado)
          if (pageFailure) {
            // La página falló tras el reintento: no se salta. Se entrega lo que hay y se sigue desde aquí.
            stopReason = 'page_failed';
            resumeFromPage = currentPage;
            break;
          }

          pageCandidateCards = repairPlaceholderFronts(pageCandidateCards);
          if (pageCandidateCards.length > 0) {
            const { uniqueCards, duplicateCount, duplicatesRemoved } = await deduplicateCandidateCards({
              candidateCards: pageCandidateCards,
              existingCards: accumulatedHistory,
              apiKey,
              similarityThreshold: isFocusActiveWord ? 0.94 : (isExhaustiveMode ? 0.94 : 0.88),
              isExhaustiveMode,
              isFocusActive: isFocusActiveWord,
            });

            if (duplicateCount > 0) {
              console.log(
                `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage}: Gatekeeper léxico filtró ${duplicateCount} duplicados.`
              );
              for (const d of duplicatesRemoved.slice(0, 15)) {
                console.log(`  · Descartada: "${d.candidateFront.split('\n')[0].slice(0, 90)}" ≈ "${d.matchedWith.split('\n')[0].slice(0, 90)}"`);
              }
            }

            if (uniqueCards.length > 0) {
              tarjetasAcumuladas.push(...uniqueCards);
              for (const uc of uniqueCards) {
                accumulatedHistory.push({ front: uc.front, back: uc.back });
              }
              console.log(
                `[Bucle Acumulador Backend DOCX - Modo Estudio] Página Virtual ${currentPage}: Se acumularon ${uniqueCards.length} tarjetas únicas. Total acumulado: ${tarjetasAcumuladas.length}/${targetCount}.`
              );
            }
          }

          // Si alcanzamos o superamos el objetivo, nos detenemos conservando íntegramente todas las tarjetas de la página actual sin truncar
          if (tarjetasAcumuladas.length >= targetCount) {
            console.log(
              `[Bucle Acumulador Backend DOCX - Modo Estudio] 🎯 Objetivo alcanzado/superado: ${tarjetasAcumuladas.length} tarjetas en Página Virtual ${currentPage}.`
            );
            break;
          }

          currentPage++;
        }
      }

      // Pase único de deduplicación semántica vectorial al finalizar el bucle (si hay historial previo en BD)
      if (!isDocenteMode && tarjetasAcumuladas.length > 0 && existingCards.length > 0) {
        const { uniqueCards: semanticallyUnique } = await deduplicateCandidateCards({
          candidateCards: tarjetasAcumuladas,
          existingCards,
          apiKey,
          similarityThreshold: isFocusActive ? 0.94 : (isExhaustiveMode ? 0.94 : 0.88),
          isExhaustiveMode,
          isFocusActive,
        });
        tarjetasAcumuladas = semanticallyUnique;
      }

      if (tarjetasAcumuladas.length === 0) {
        logGenerationMetrics({
          source: 'word',
          docente: isDocenteMode,
          exhaustive: isExhaustiveMode,
          format: isDocenteMode ? docenteFormat : cardFormat,
          requested: targetCount,
          delivered: 0,
          startPage,
          lastProcessedPage,
          finalPage,
          elapsedMs: clock.elapsedMs(),
          stopReason: stopReason || 'no_cards',
          ...metrics,
        });
        const hasReachedEnd = !stopReason && lastProcessedPage >= finalPage;
        if (hasReachedEnd && existingCards.length > 0) {
          return {
            success: true,
            cards: [],
            rangeCompleted: true,
            nextCursorPage: undefined,
            startCursorPage: startPage,
            message: `¡Rango completado! Se ha llegado al final de las páginas seleccionadas (pág. virtual ${finalPage}); las últimas páginas corresponden a cuestionarios de repaso o su contenido ya está cubierto en el mazo.`,
          };
        }
        return {
          success: false,
          error: stopReason
            ? buildStopErrorMessage(stopReason, resumeFromPage ?? startPage)
            : `No se pudieron extraer tarjetas únicas del rango procesado (págs. virtuales ${startPage} a ${lastProcessedPage}). Comprueba que las páginas contengan texto con información relevante y no estén ya en el mazo.`,
          stopReason,
          nextCursorPage: resumeFromPage ?? (hasReachedEnd ? undefined : lastProcessedPage + 1),
          startCursorPage: startPage,
        };
      }

      const assembledCards = processGeneratedCards(
        tarjetasAcumuladas,
        isDocenteMode ? targetCount : tarjetasAcumuladas.length,
        cardFormat,
        isDocenteMode,
        isDocenteMode
      );
      // Modos teórico y práctico: última criba de repetidas ya con el formato definitivo
      // (pregunta y opciones montadas), donde la comparación es más fiable.
      const studyDedupedCards = isDocenteMode
        ? assembledCards
        : (
            await deduplicateCandidateCards({
              candidateCards: assembledCards,
              existingCards: [],
              isExhaustiveMode,
              isFocusActive,
            })
          ).uniqueCards;
      const processedCards = await finalizeGeneratedCards(studyDedupedCards, { apiKey, clock, language, existingCards });

      // Nunca se cobra una generación que no entrega tarjetas
      if (processedCards.length === 0) {
        logGenerationMetrics({
          source: 'word',
          docente: isDocenteMode,
          exhaustive: isExhaustiveMode,
          format: isDocenteMode ? docenteFormat : cardFormat,
          requested: targetCount,
          delivered: 0,
          startPage,
          lastProcessedPage,
          elapsedMs: clock.elapsedMs(),
          stopReason: stopReason || 'no_valid_cards',
          ...metrics,
        });
        return {
          success: false,
          error: stopReason
            ? buildStopErrorMessage(stopReason, resumeFromPage ?? startPage)
            : 'La IA no devolvió tarjetas válidas para este tramo. No se ha gastado ninguna generación.',
          stopReason,
          nextCursorPage: resumeFromPage ?? startPage,
          startCursorPage: startPage,
        };
      }

      // Registrar uso en api_limits (1 crédito gastado por tirada exitosa)
      if (apiCheck) {
        await recordApiUsage(apiCheck.userId, apiCheck.deviceId);
      }

      logGenerationMetrics({
        source: 'word',
        docente: isDocenteMode,
        exhaustive: isExhaustiveMode,
        format: isDocenteMode ? docenteFormat : cardFormat,
        requested: targetCount,
        delivered: processedCards.length,
        startPage,
        lastProcessedPage,
        finalPage,
        elapsedMs: clock.elapsedMs(),
        stopReason: stopReason || (docenteIncomplete ? 'docente_time_budget' : 'completed'),
        ...metrics,
      });

      const hasReachedEnd = !stopReason && lastProcessedPage >= finalPage;
      const isExhausted = hasReachedEnd;

      const nextCursor = resumeFromPage ?? (hasReachedEnd ? undefined : lastProcessedPage + 1);

      return {
        success: true,
        core_exhausted: isExhausted,
        cards: processedCards,
        nextCursorPage: nextCursor,
        startCursorPage: startPage,
        stopReason,
        message: stopReason
          ? buildPartialDeliveryMessage(stopReason, processedCards.length, nextCursor)
          : docenteIncomplete
            ? `El examen tiene ${processedCards.length} preguntas de las ${targetCount} pedidas: el documento tardó más de lo normal en procesarse. Puedes generar otro examen para completar.`
            : undefined,
      };
    }

    // FASE 2: Fallback para documentos que no sean PDF ni DOCX paginado (Audio, TXT)
    // 4. Consultar historial de tarjetas existentes en este mazo para la Memoria de Progreso
    const existingCards = await fetchExistingCardsHistory(deckId, existingQuestions);
    const existingTopicsList = extractUniqueTopicsList(existingCards);
    const progressMemoryPrompt = buildProgressMemorySection(existingCards);
    const isContinuation = existingCards.length > 0;

    const focusRuleSection = focusInstruction
      ? `🚨 REGLA DE ENFOQUE CRÍTICA (PRIORIDAD ABSOLUTA):
El usuario ha indicado la siguiente instrucción de enfoque: "${focusInstruction}".
REGLA ESTRICTA: Si el usuario proporciona una instrucción de enfoque (ej. un capítulo o tema específico), DEBES ignorar el resto del documento y extraer la información EXCLUSIVAMENTE de la sección solicitada. Bajo ninguna circunstancia generes preguntas sobre partes o secciones ajenas a lo solicitado.`
      : '';

    let candidateCards: GeneratedCard[] = [];
    let coreExhausted = false;

    // Si no es documento Word (es decir, es Audio u otro archivo multimedia), subirlo a Gemini File API
    let uploadedMediaFile: { uri: string; mimeType?: string; name: string } | null = null;
    if (!isWordDocument) {
      try {
        const mediaBlob = new Blob([fileArrayBuffer], { type: normalizedMime });
        console.log(
          `[Gemini File API] Subiendo archivo multimedia a Google (${normalizedMime}, ${(fileArrayBuffer.byteLength / (1024 * 1024)).toFixed(2)} MB)...`
        );
        const fileResult = await ai.files.upload({
          file: mediaBlob,
          config: {
            mimeType: normalizedMime,
          },
        });
        if (!fileResult.uri || !fileResult.name) {
          throw new Error('Gemini File API no devolvió una URI o nombre de archivo válido.');
        }
        uploadedMediaFile = {
          uri: fileResult.uri,
          mimeType: fileResult.mimeType || normalizedMime,
          name: fileResult.name,
        };
        console.log(`[Gemini File API] Archivo subido con éxito: ${fileResult.name} (URI: ${fileResult.uri})`);
        // Los vídeos tardan unos segundos en estar listos en Google: se espera a que dejen de procesarse
        let fileState = String(fileResult.state || '');
        const waitStartedAt = Date.now();
        while (fileState === 'PROCESSING' && Date.now() - waitStartedAt < 60_000) {
          await new Promise((resolve) => setTimeout(resolve, 2000));
          const refreshed = await ai.files.get({ name: fileResult.name });
          fileState = String(refreshed.state || '');
        }
        if (fileState === 'FAILED') {
          throw new Error('Google no pudo procesar el archivo multimedia.');
        }
      } catch (uploadErr) {
        console.error('[Gemini File API] Error al subir archivo multimedia a Gemini File API:', uploadErr);
        throw new Error(
          `Error al transferir el archivo multimedia a Google Gemini File API: ${uploadErr instanceof Error ? uploadErr.message : String(uploadErr)}`
        );
      }
    }

    // AUDIO Y VÍDEO SUBIDOS: se recorren por tramos de 2 minutos, como las páginas de un PDF.
    // Se para hacia el objetivo del lote (o por tiempo) y el siguiente clic sigue donde se quedó.
    let mediaSegment: { durationSeconds: number; nextStart: number | null } | null = null;

    try {
      const clientDuration = Number(input.mediaDurationSeconds);
      const mediaDurationSeconds =
        isAudioOrVideo && uploadedMediaFile
          ? Number.isFinite(clientDuration) && clientDuration > 0 && clientDuration < 6 * 3600
            ? Math.round(clientDuration)
            : await askGeminiMediaDurationSeconds(ai, uploadedMediaFile, normalizedMime)
          : null;

      if (isAudioOrVideo && uploadedMediaFile && mediaDurationSeconds) {
        const mediaFile = uploadedMediaFile;
        const isVideoFile = Boolean(
          normalizedMime?.startsWith('video/') || (fileName && /\.(mp4|mov|webm)$/i.test(fileName))
        );
        const mediaLabel = isVideoFile ? 'vídeo' : 'audio';
        const startSec = Math.min(
          Math.max(0, Math.floor(input.mediaStartSeconds ?? 0)),
          Math.max(0, mediaDurationSeconds - 1)
        );
        const segmentClips: Array<{ start: number; end: number }> = [];
        for (let st = startSec; st < mediaDurationSeconds; st += YOUTUBE_CLIP_SECONDS) {
          segmentClips.push({ start: st, end: Math.min(mediaDurationSeconds, st + YOUTUBE_CLIP_SECONDS) });
        }

        const clipPromptBase = `Eres un pedagogo experto en diseño pedagógico y repetición espaciada (algoritmo FSRS).${fileName ? ` Archivo de referencia: "${fileName}".` : ''}

${RIGOR_WARNING_DIRECTIVE}

${focusRuleSection ? `${focusRuleSection}\n\n` : ''}${getGlobalRules(cardFormat, 8, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, false, isPracticalMode)}

${getFormatInstructions(cardFormat)}

${progressMemoryPrompt ? `${progressMemoryPrompt}\n\n` : ''}La integridad estructural del JSON es prioridad absoluta: devuelve un objeto con "conceptos_identificados", "core_exhausted" y "cards". Mantén cada pregunta y respuesta rigurosa pero concisa.

${buildLanguageDirective(language)}`;

        const segmentCards: GeneratedCard[] = [];
        let processedEnd = startSec;
        for (let w = 0; w < segmentClips.length; w += YOUTUBE_CLIP_CONCURRENCY) {
          if (segmentCards.length >= targetCount) break;
          if (clock.elapsedMs() > 110_000) {
            console.log('[Audio/Vídeo] Se para el lote por tiempo; el siguiente clic sigue donde se quedó.');
            break;
          }
          const wave = segmentClips.slice(w, w + YOUTUBE_CLIP_CONCURRENCY);
          const waveResults = await Promise.allSettled(
            wave.map(async (clip) => {
              const clipNotes = await buildMediaClipNotes(
                ai,
                mediaFile,
                normalizedMime,
                isVideoFile,
                clip,
                focusInstruction,
                language
              );
              if (!clipNotes || clipNotes.length < 80) return [] as GeneratedCard[];
              const clipResponse = await runWithTimeout(
                (signal) =>
                  ai.models.generateContent({
                    model: GEMINI_MODEL,
                    contents: [
                      {
                        text: `${clipPromptBase}

TRAMO ${formatClock(clip.start)}–${formatClock(clip.end)} DEL ${mediaLabel.toUpperCase()}: genera TODAS las tarjetas que den estos apuntes (normalmente entre 3 y 8), una por cada dato evaluable distinto, sin repetir lo que ya está en el historial. No hagas preguntas de fuera de este tramo.

APUNTES DETALLADOS DE ESTE TRAMO (tu única fuente):
=========================================
${clipNotes}
=========================================`,
                      },
                    ],
                    config: {
                      ...getGeminiConfig(
                        cardFormat,
                        8,
                        existingCards.length,
                        coreExhaustedPrevious,
                        existingTopicsList,
                        false,
                        pedagogicalMode,
                        docenteFormat,
                        targetAudience,
                        isPracticalMode
                      ),
                      abortSignal: signal,
                    },
                  }),
                60_000
              );
              return parseGeminiBatchResponse(clipResponse.text, true).cards;
            })
          );
          let waveFailed = false;
          waveResults.forEach((r, j) => {
            if (r.status === 'fulfilled') {
              segmentCards.push(...r.value);
            } else {
              waveFailed = true;
              console.warn(`[Audio/Vídeo] Falló el tramo ${formatClock(wave[j].start)}:`, r.reason);
            }
          });
          // Si falla un tramo, no se da por visto: el lote se cierra justo antes de él
          if (waveFailed) {
            const firstFailed = waveResults.findIndex((r) => r.status !== 'fulfilled');
            processedEnd = firstFailed > 0 ? wave[firstFailed - 1].end : wave[0].start;
            break;
          }
          processedEnd = wave[wave.length - 1].end;
        }

        const nextStart = processedEnd < mediaDurationSeconds - 5 ? processedEnd : null;
        mediaSegment = { durationSeconds: mediaDurationSeconds, nextStart };
        console.log(
          `[Audio/Vídeo] Lote por tramos: ${formatClock(startSec)}–${formatClock(processedEnd)} de ${formatClock(mediaDurationSeconds)}, ${segmentCards.length} tarjetas candidatas`
        );

        if (segmentCards.length === 0) {
          const nothingNew = nextStart !== null && processedEnd > startSec;
          return {
            success: false,
            error: nothingNew
              ? language === 'en'
                ? `No new cards in minutes ${formatClock(startSec)}–${formatClock(processedEnd)}. Press generate again to continue with the rest of the ${isVideoFile ? 'video' : 'audio'}. No generation has been used.`
                : `No han salido tarjetas nuevas entre los minutos ${formatClock(startSec)} y ${formatClock(processedEnd)}. Vuelve a generar para seguir con el resto del ${mediaLabel}. No se ha gastado ninguna generación.`
              : nextStart === null && processedEnd > startSec
                ? language === 'en'
                  ? 'No new cards: everything in this part was already in the deck. No generation has been used.'
                  : 'No han salido tarjetas nuevas: lo que queda ya estaba en el mazo. No se ha gastado ninguna generación.'
                : language === 'en'
                  ? 'The AI could not read this part of the file. Please try again in a moment. No generation has been used.'
                  : `La IA no pudo leer esta parte del ${mediaLabel}. Vuelve a intentarlo en un momento. No se ha gastado ninguna generación.`,
            nextVideoStartSeconds: processedEnd > startSec ? nextStart : startSec,
            videoDurationSeconds: mediaDurationSeconds,
          };
        }
        candidateCards = segmentCards.map((card, idx) => ({ ...card, generation_index: idx + 1 }));
        coreExhausted = nextStart === null;
      } else if (targetCount >= 20) {
        // =========================================================================
        // CONCURRENT BATCHING (Peticiones Paralelas con Partición de Páginas)
        // =========================================================================
        // Dividimos la solicitud en 2 llamadas concurrentes (Promise.all) solicitando la mitad de tarjetas a cada una.
        // Cada promesa se enfoca en una mitad distinta de las páginas del micro-chunk para erradicar el límite de maxOutputTokens.
        const totalRequestedCards = targetCount; // Sin sobreaprovisionamiento masivo
        const batch1Target = Math.ceil(totalRequestedCards / 2);
        const batch2Target = totalRequestedCards - batch1Target;

        const { directive: dirBatch1 } = buildTargetCountDirective(
          batch1Target,
          existingCards.length
        );
        const { directive: dirBatch2 } = buildTargetCountDirective(
          batch2Target,
          existingCards.length
        );

        let contentsBatch1: Array<{ text?: string; fileData?: { fileUri?: string; mimeType?: string } }>;
        let contentsBatch2: Array<{ text?: string; fileData?: { fileUri?: string; mimeType?: string } }>;

        if (isWordDocument) {
          const halfLen = Math.floor(extractedWordText.length / 2);
          const splitIdx = extractedWordText.indexOf('\n\n', halfLen);
          const effectiveSplit = splitIdx !== -1 && splitIdx < extractedWordText.length * 0.75 ? splitIdx : halfLen;
          const wordPart1 = extractedWordText.slice(0, effectiveSplit);
          const wordPart2 = extractedWordText.slice(effectiveSplit);

          const prompt1 = `Eres un pedagogo experto en diseño pedagógico. LOTE PARALELO (1/2): Concéntrate en la PRIMERA MITAD del documento. ${dirBatch1} ${getGlobalRules(cardFormat, batch1Target, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, isExhaustiveMode, isPracticalMode)} ${getFormatInstructions(cardFormat)} ${buildLanguageDirective(language)}`;
          const prompt2 = `Eres un pedagogo experto en diseño pedagógico. LOTE PARALELO (2/2): Concéntrate en la SEGUNDA MITAD del documento. ${dirBatch2} ${getGlobalRules(cardFormat, batch2Target, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, isExhaustiveMode, isPracticalMode)} ${getFormatInstructions(cardFormat)} ${buildLanguageDirective(language)}`;

          contentsBatch1 = [{ text: `${prompt1}\n\n${wordPart1}` }];
          contentsBatch2 = [{ text: `${prompt2}\n\n${wordPart2}` }];
        } else {
          const prompt1 = `Eres un pedagogo experto en diseño pedagógico. LOTE PARALELO (1/2): Concéntrate en la primera mitad del audio/archivo. ${dirBatch1} ${getGlobalRules(cardFormat, batch1Target, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, isExhaustiveMode, isPracticalMode)} ${getFormatInstructions(cardFormat)} ${buildLanguageDirective(language)}`;
          const prompt2 = `Eres un pedagogo experto en diseño pedagógico. LOTE PARALELO (2/2): Concéntrate en la segunda mitad del audio/archivo. ${dirBatch2} ${getGlobalRules(cardFormat, batch2Target, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, isExhaustiveMode, isPracticalMode)} ${getFormatInstructions(cardFormat)} ${buildLanguageDirective(language)}`;

          contentsBatch1 = [
            {
              fileData: {
                fileUri: uploadedMediaFile?.uri,
                mimeType: uploadedMediaFile?.mimeType || normalizedMime,
              },
            },
            { text: prompt1 },
          ];
          contentsBatch2 = [
            {
              fileData: {
                fileUri: uploadedMediaFile?.uri,
                mimeType: uploadedMediaFile?.mimeType || normalizedMime,
              },
            },
            { text: prompt2 },
          ];
        }

        console.log(
          `[Concurrent Batching Documento] Invocando 2 llamadas paralelas a Gemini Flash-Lite (${batch1Target} y ${batch2Target} tarjetas objetivo)...`
        );

        const [res1, res2] = await Promise.allSettled([
          callGeminiRaw(ai, {
            model: GEMINI_MODEL,
            contents: contentsBatch1,
            config: getGeminiConfig(
              cardFormat,
              batch1Target,
              existingCards.length,
              coreExhaustedPrevious,
              existingTopicsList,
              isExhaustiveMode,
              pedagogicalMode,
              docenteFormat,
              targetAudience,
              isPracticalMode
            ),
          }, { clock, metrics, timeoutMs: TEXT_CALL_TIMEOUT_MS, label: 'Texto lote 1' }),
          callGeminiRaw(ai, {
            model: GEMINI_MODEL,
            contents: contentsBatch2,
            config: getGeminiConfig(
              cardFormat,
              batch2Target,
              existingCards.length,
              coreExhaustedPrevious,
              existingTopicsList,
              isExhaustiveMode,
              pedagogicalMode,
              docenteFormat,
              targetAudience,
              isPracticalMode
            ),
          }, { clock, metrics, timeoutMs: TEXT_CALL_TIMEOUT_MS, label: 'Texto lote 2' }),
        ]);

        let b1Exhausted = false;
        let b2Exhausted = false;
        let atLeastOneSuccess = false;

        if (res1.status === 'fulfilled' && res1.value.text) {
          try {
            const parsed1 = parseGeminiBatchResponse(res1.value.text);
            candidateCards.push(...parsed1.cards);
            b1Exhausted = parsed1.coreExhausted;
            atLeastOneSuccess = true;
            console.log(`[Concurrent Batching Documento] Lote 1 OK: ${parsed1.cards.length} tarjetas.`);
          } catch (e1) {
            console.warn('[Concurrent Batching Documento] Error parseando Lote 1:', e1);
          }
        } else if (res1.status === 'rejected') {
          console.warn('[Concurrent Batching Documento] Lote 1 falló:', res1.reason);
        }

        if (res2.status === 'fulfilled' && res2.value.text) {
          try {
            const parsed2 = parseGeminiBatchResponse(res2.value.text);
            candidateCards.push(...parsed2.cards);
            b2Exhausted = parsed2.coreExhausted;
            atLeastOneSuccess = true;
            console.log(`[Concurrent Batching Documento] Lote 2 OK: ${parsed2.cards.length} tarjetas.`);
          } catch (e2) {
            console.warn('[Concurrent Batching Documento] Error parseando Lote 2:', e2);
          }
        } else if (res2.status === 'rejected') {
          console.warn('[Concurrent Batching Documento] Lote 2 falló:', res2.reason);
        }

        if (!atLeastOneSuccess || candidateCards.length === 0) {
          const suggestedCount = targetCount >= 20 ? 10 : 5;
          const formatSuffix = cardFormat === 'multiple_choice' ? ' tipo test' : '';
          return {
            success: false,
            error:
              res1.status === 'rejected' && res2.status === 'rejected'
                ? 'La IA está saturada en este momento y no ha respondido. No se ha gastado ninguna generación. Vuelve a intentarlo en unos segundos.'
                : `El documento es demasiado denso para ${targetCount} tarjetas${formatSuffix}. Por favor, intenta generar ${suggestedCount}.`,
          };
        }

        coreExhausted = b1Exhausted && b2Exhausted;
      } else {
        // Flujo de lote individual para targetCount < 20 (ej. 5, 10, 15)
        const requestCount = targetCount; // Sin sobreaprovisionamiento masivo
        const { directive: targetCountDirective, integrityNote } = buildTargetCountDirective(
          requestCount,
          existingCards.length
        );

        const rangeLabel = parsedRange.rangeLabel ? ` [${parsedRange.rangeLabel}]` : '';
        const coverageText = isContinuation
          ? `ATENCIÓN: Este es un lote de continuación sobre el documento${rangeLabel}. El usuario ya ha extraído ${existingCards.length} tarjetas de los conceptos iniciales y troncales. TIENES ESTRICTAMENTE PROHIBIDO repetir preguntas o formular tarjetas equivalentes sobre los conceptos ya evaluados. Avanza en profundidad: extrae tarjetas EXCLUSIVAMENTE de las secciones, tablas, detalles técnicos, fórmulas y páginas del fragmento que aún no hayan sido exploradas.`
          : (focusInstruction
            ? `Debes analizar el documento dando PRIORIDAD ABSOLUTA a la sección solicitada ("${focusInstruction}"${rangeLabel}). ${targetCountDirective} Extrae la información EXCLUSIVAMENTE de esa parte del documento.`
            : `Debes analizar el documento completo${rangeLabel}. ${targetCountDirective} Cubre los conceptos clave de forma equitativa desde el principio hasta el final del contenido.`);

        const promptText = `Eres un pedagogo experto en diseño pedagógico y repetición espaciada (algoritmo FSRS).
${coverageText}${fileName ? ` Documento de referencia: "${fileName}".` : ''}

${RIGOR_WARNING_DIRECTIVE}

${focusRuleSection ? `${focusRuleSection}\n\n` : ''}${getGlobalRules(cardFormat, requestCount, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, isExhaustiveMode, isPracticalMode)}

${getFormatInstructions(cardFormat)}

${progressMemoryPrompt ? `${progressMemoryPrompt}\n\n` : ''}REGLA CRÍTICA DE INTEGRIDAD:
La integridad estructural del JSON es prioridad absoluta y DEBES devolver un objeto con "conceptos_identificados" (array de strings como mapa de extracción), "core_exhausted" (booleano con rigor matemático) y "cards" (${integrityNote} "${cardFormat}", numeradas estrictamente con generation_index del 1 al N). Para garantizar que quepan las tarjetas dentro del límite de tokens sin que el JSON se corte, mantén cada pregunta, texto, opción (si aplica) y respuesta rigurosa pero concisa y directa.

${buildLanguageDirective(language)}`;

        let contents: Array<{ text?: string; fileData?: { fileUri?: string; mimeType?: string } }>;

        if (isWordDocument) {
          contents = [
            {
              text: `${promptText}\n\n=========================================\nCONTENIDO DEL DOCUMENTO DE WORD:\n=========================================\n${extractedWordText}\n=========================================`,
            },
          ];
        } else {
          contents = [
            {
              fileData: {
                fileUri: uploadedMediaFile?.uri,
                mimeType: uploadedMediaFile?.mimeType || normalizedMime,
              },
            },
            {
              text: promptText,
            },
          ];
        }

        const response = await callGeminiRaw(ai, {
          model: GEMINI_MODEL,
          contents,
          config: getGeminiConfig(
            cardFormat,
            requestCount,
            existingCards.length,
            coreExhaustedPrevious,
            existingTopicsList,
            isExhaustiveMode,
            pedagogicalMode,
            docenteFormat,
            targetAudience,
            isPracticalMode
          ),
        }, { clock, metrics, timeoutMs: TEXT_CALL_TIMEOUT_MS, label: 'Texto' });

        try {
          const parsed = parseGeminiBatchResponse(response.text);
          candidateCards = parsed.cards;
          coreExhausted = parsed.coreExhausted;
        } catch (err: unknown) {
          console.warn('Fallo al parsear el JSON de Gemini en generateCardsFromDocumentAction:', err);
          const suggestedCount = targetCount >= 20 ? 10 : 5;
          const formatSuffix = cardFormat === 'multiple_choice' ? ' tipo test' : '';
          return {
            success: false,
            error: `El documento es demasiado denso para ${targetCount} tarjetas${formatSuffix}. Por favor, intenta generar ${suggestedCount}.`,
          };
        }
      }
    } finally {
      if (uploadedMediaFile?.name) {
        try {
          await ai.files.delete({ name: uploadedMediaFile.name });
          console.log(`[Gemini File API] Archivo temporal ${uploadedMediaFile.name} eliminado de Google con éxito.`);
        } catch (delErr) {
          console.warn(`[Gemini File API] Advertencia al eliminar archivo temporal ${uploadedMediaFile.name}:`, delErr);
        }
      }
    }

    const isDocenteModeFallback =
      pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente';
    // Por tramos se entregan todas las tarjetas del lote (salvo en modo docente, que es exacto)
    const mediaSliceCount =
      mediaSegment && !isDocenteModeFallback ? Math.max(targetCount, candidateCards.length) : targetCount;

    if (isDocenteModeFallback && candidateCards.length > 0) {
      for (const card of candidateCards) {
        if (!card.front || FORMAT_LABEL_REGEX.test(card.front.trim())) {
          card.front = (card.question || '').trim();
        }
        if (!card.question || FORMAT_LABEL_REGEX.test(card.question.trim())) {
          card.question = card.front;
        }
        normalizeDocenteCandidateCard(card);
      }
    }

    // =========================================================================
    // BARRERA DETERMINISTA SEMÁNTICA Y LÉXICA (Gatekeeper Anti-Duplicados)
    // =========================================================================
    const { uniqueCards, duplicateCount } = await deduplicateCandidateCards({
      candidateCards: candidateCards,
      existingCards,
      apiKey,
      similarityThreshold: isExhaustiveMode ? 0.94 : 0.88,
      targetCount: mediaSliceCount,
      isExhaustiveMode,
    });

    if (duplicateCount > 0) {
      console.log(
        `[Documento] 🛡️ Barrera Determinista activada: Se eliminaron ${duplicateCount} tarjetas duplicadas de la tirada.`
      );
    }

    const processedCards = await finalizeGeneratedCards(
      processGeneratedCards(
        uniqueCards,
        mediaSliceCount,
        cardFormat,
        isDocenteModeFallback,
        isDocenteModeFallback
      ),
      { apiKey, clock, language, existingCards }
    );

    // Si tras purgar duplicados no se alcanzó la cuota solicitada, la materia troncal está agotándose
    if (mediaSegment) {
      coreExhausted = mediaSegment.nextStart === null;
    } else if (processedCards.length < targetCount) {
      coreExhausted = true;
    }

    const otherDocMetrics = {
      source: 'documento_otro',
      docente: isDocenteModeFallback,
      format: cardFormat,
      requested: targetCount,
      candidates: candidateCards.length,
      duplicatesRemoved: duplicateCount,
      existingInDeck: existingCards.length,
      elapsedMs: clock.elapsedMs(),
      ...metrics,
    };

    // Nunca se cobra una generación que no entrega tarjetas
    if (processedCards.length === 0) {
      logGenerationMetrics({ ...otherDocMetrics, delivered: 0, stopReason: 'no_cards' });
      return {
        success: false,
        core_exhausted: true,
        error: mediaSegment?.nextStart != null
          ? 'No han salido tarjetas nuevas en este tramo: ya estaban en el mazo. Vuelve a generar para seguir con el resto. No se ha gastado ninguna generación.'
          : 'No han salido tarjetas nuevas: todo lo que hay en este archivo ya estaba en el mazo o no se pudo leer. No se ha gastado ninguna generación.',
        ...(mediaSegment
          ? {
              nextVideoStartSeconds: mediaSegment.nextStart,
              videoDurationSeconds: mediaSegment.durationSeconds,
            }
          : {}),
      };
    }

    logGenerationMetrics({ ...otherDocMetrics, delivered: processedCards.length, stopReason: 'completed' });

    // Registrar uso en api_limits tras generación exitosa (solo si se entregan tarjetas)
    if (apiCheck) {
      await recordApiUsage(apiCheck.userId, apiCheck.deviceId);
    }

    // Procesar y garantizar 4 opciones con aleatorización Fisher-Yates
    return {
      success: true,
      core_exhausted: coreExhausted,
      cards: processedCards,
      ...(mediaSegment
        ? {
            nextVideoStartSeconds: mediaSegment.nextStart,
            videoDurationSeconds: mediaSegment.durationSeconds,
          }
        : {}),
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error desconocido al procesar el documento con Gemini';
    console.error('Error in generateCardsFromDocumentAction:', err);
    return {
      success: false,
      error: `Error al procesar el archivo multimodal con Gemini: ${message}`,
    };
  }
}

/**
 * Limpia y extrae el texto legible de un documento HTML estándar
 */
function extractTextFromHtml(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, ' ')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, ' ')
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, ' ')
    .replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, ' ')
    .replace(/<nav\b[^<]*(?:(?!<\/nav>)<[^<]*)*<\/nav>/gi, ' ')
    .replace(/<footer\b[^<]*(?:(?!<\/footer>)<[^<]*)*<\/footer>/gi, ' ')
    .replace(/<header\b[^<]*(?:(?!<\/header>)<[^<]*)*<\/header>/gi, ' ')
    .replace(/<aside\b[^<]*(?:(?!<\/aside>)<[^<]*)*<\/aside>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&#x27;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Extrae el identificador de un vídeo de YouTube a partir de cualquier formato de URL:
 * - https://www.youtube.com/watch?v=ID
 * - https://youtu.be/ID
 * - https://www.youtube.com/embed/ID
 * - https://www.youtube.com/shorts/ID
 * - https://www.youtube.com/live/ID
 */
function extractYouTubeVideoId(url: string): string | null {
  if (!url) return null;
  const match = url.match(
    /(?:youtube\.com\/(?:watch\?.*v=|embed\/|shorts\/|v\/|live\/)|youtu\.be\/)([a-zA-Z0-9_-]{11})/i
  );
  return match ? match[1] : null;
}

/**
 * Duración en segundos de un vídeo de YouTube leída de su página pública. null si no se puede leer.
 */
async function fetchYouTubeDurationSeconds(videoId: string): Promise<number | null> {
  try {
    const res = await fetch(`https://www.youtube.com/watch?v=${videoId}`, {
      headers: {
        'User-Agent':
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept-Language': 'es-ES,es;q=0.9,en;q=0.8',
        // Evita la página de consentimiento de cookies que YouTube muestra a servidores en Europa
        Cookie: 'SOCS=CAI; CONSENT=YES+cb',
      },
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) return null;
    const html = await res.text();
    const match =
      html.match(/"lengthSeconds":"(\d+)"/) || html.match(/itemprop="duration" content="PT(\d+)M(\d+)S"/);
    if (!match) return null;
    const seconds = match.length === 3 ? Number(match[1]) * 60 + Number(match[2]) : Number(match[1]);
    return Number.isFinite(seconds) && seconds > 0 ? seconds : null;
  } catch {
    return null;
  }
}

/**
 * Respaldo: pregunta la duración a la IA viendo el vídeo a muy baja frecuencia de fotogramas (barato).
 */
async function askGeminiYouTubeDurationSeconds(ai: GoogleGenAI, videoUrl: string): Promise<number | null> {
  try {
    const response = await runWithTimeout(
      (signal) =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: [
            { fileData: { fileUri: videoUrl }, videoMetadata: { fps: 0.05 } },
            { text: '¿Cuánto dura este vídeo en total? Responde SOLO con la duración en formato HH:MM:SS, sin más texto.' },
          ],
          config: {
            maxOutputTokens: 20,
            temperature: 0,
            mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
            abortSignal: signal,
          },
        }),
      30_000
    );
    const match = (response.text || '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!match) return null;
    const seconds = match[3]
      ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
      : Number(match[1]) * 60 + Number(match[2]);
    return seconds > 0 && seconds < 4 * 3600 ? seconds : null;
  } catch {
    return null;
  }
}

const YOUTUBE_CLIP_SECONDS = 120;
const YOUTUBE_MAX_CLIPS = 30; // hasta 60 minutos de vídeo
const YOUTUBE_CLIP_CONCURRENCY = 4;

function formatClock(totalSeconds: number): string {
  const m = Math.floor(totalSeconds / 60);
  const s = Math.floor(totalSeconds % 60);
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

/**
 * Apuntes exhaustivos de un único tramo del vídeo (recorte con startOffset/endOffset).
 */
async function buildYouTubeClipNotes(
  ai: GoogleGenAI,
  videoUrl: string,
  clip: { start: number; end: number },
  focusInstruction: string,
  language: string
): Promise<string> {
  const languageName = language === 'en' ? 'inglés' : 'español';
  const response = await runWithTimeout(
    (signal) =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: [
          {
            fileData: { fileUri: videoUrl },
            videoMetadata: { startOffset: `${clip.start}s`, endOffset: `${clip.end}s` },
          },
          {
            text: `Eres un estudiante modélico tomando apuntes de una clase en vídeo para preparar un examen.
Estás viendo SOLO el tramo ${formatClock(clip.start)}–${formatClock(clip.end)} del vídeo. Escribe apuntes EXHAUSTIVOS de este tramo, en orden, con marcas de tiempo. En una clase, 2 minutos suelen contener entre 8 y 15 datos evaluables distintos: anota cada uno en su propia línea.
- Anota TODO lo evaluable: definiciones, cada paso de cada proceso en orden, nombres de moléculas, enzimas o elementos, cifras y unidades, causas y consecuencias, comparaciones, ejemplos y excepciones.
- Incluye lo que se dice y lo que aparece escrito o dibujado en pantalla (diapositivas, esquemas, fórmulas, tablas, rótulos).
- No resumas ni generalices. No añadas información que no esté en el vídeo.
${focusInstruction ? `- Céntrate en lo relacionado con: "${focusInstruction}".
` : ''}Si este tramo no existe en el vídeo o no tiene contenido educativo, responde exactamente SIN_CONTENIDO y nada más.
Escribe en ${languageName}. Devuelve solo los apuntes, en texto plano.`,
          },
        ],
        config: { maxOutputTokens: 8192, temperature: 0.2, abortSignal: signal },
      }),
    60_000
  );
  const text = (response.text || '').trim();
  return text.startsWith('SIN_CONTENIDO') ? '' : text;
}

/**
 * Respaldo para audios y vídeos subidos: pregunta la duración a la IA (si el navegador no la mandó).
 */
async function askGeminiMediaDurationSeconds(
  ai: GoogleGenAI,
  file: { uri: string; mimeType?: string },
  fallbackMime: string
): Promise<number | null> {
  try {
    const response = await runWithTimeout(
      (signal) =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: [
            { fileData: { fileUri: file.uri, mimeType: file.mimeType || fallbackMime } },
            { text: '¿Cuánto dura este archivo en total? Responde SOLO con la duración en formato HH:MM:SS, sin más texto.' },
          ],
          config: {
            maxOutputTokens: 20,
            temperature: 0,
            mediaResolution: MediaResolution.MEDIA_RESOLUTION_LOW,
            abortSignal: signal,
          },
        }),
      45_000
    );
    const match = (response.text || '').match(/(\d{1,2}):(\d{2})(?::(\d{2}))?/);
    if (!match) return null;
    const seconds = match[3]
      ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3])
      : Number(match[1]) * 60 + Number(match[2]);
    return seconds > 0 && seconds < 6 * 3600 ? seconds : null;
  } catch {
    return null;
  }
}

/**
 * Apuntes exhaustivos de un único tramo de un audio o vídeo subido.
 * En vídeo se recorta con startOffset/endOffset; en audio se indica el tramo con marcas MM:SS.
 */
async function buildMediaClipNotes(
  ai: GoogleGenAI,
  file: { uri: string; mimeType?: string },
  fallbackMime: string,
  isVideoFile: boolean,
  clip: { start: number; end: number },
  focusInstruction: string,
  language: string
): Promise<string> {
  const languageName = language === 'en' ? 'inglés' : 'español';
  const label = isVideoFile ? 'vídeo' : 'audio';
  const response = await runWithTimeout(
    (signal) =>
      ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: [
          {
            fileData: { fileUri: file.uri, mimeType: file.mimeType || fallbackMime },
            ...(isVideoFile
              ? { videoMetadata: { startOffset: `${clip.start}s`, endOffset: `${clip.end}s` } }
              : {}),
          },
          {
            text: `Eres un estudiante modélico tomando apuntes de una clase en ${label} para preparar un examen.
Trabaja SOLO con el tramo que va del minuto ${formatClock(clip.start)} al ${formatClock(clip.end)} del ${label} (formato MM:SS). Ignora todo lo que se dice antes o después de ese tramo.
Escribe apuntes EXHAUSTIVOS de este tramo, en orden, con marcas de tiempo. En una clase, 2 minutos suelen contener entre 8 y 15 datos evaluables distintos: anota cada uno en su propia línea.
- Anota TODO lo evaluable: definiciones, cada paso de cada proceso en orden, nombres, cifras y unidades, causas y consecuencias, comparaciones, ejemplos y excepciones.
${isVideoFile ? '- Incluye lo que se dice y lo que aparece escrito o dibujado en pantalla (diapositivas, esquemas, fórmulas, tablas, rótulos).\n' : ''}- No resumas ni generalices. No añadas información que no esté en el ${label}.
${focusInstruction ? `- Céntrate en lo relacionado con: "${focusInstruction}".
` : ''}Si este tramo no existe o no tiene contenido educativo, responde exactamente SIN_CONTENIDO y nada más.
Escribe en ${languageName}. Devuelve solo los apuntes, en texto plano.`,
          },
        ],
        config: {
          maxOutputTokens: 8192,
          temperature: 0.2,
          abortSignal: signal,
        },
      }),
    60_000
  );
  const text = (response.text || '').trim();
  return text.startsWith('SIN_CONTENIDO') ? '' : text;
}

/**
 * PASO 1 de la generación desde YouTube: apuntes exhaustivos del vídeo.
 * Si se conoce la duración, el vídeo se trocea en tramos de 2 minutos que se analizan por separado
 * (el modelo resume demasiado cuando ve un vídeo largo entero). Si no, se pide en una sola pasada.
 */
async function buildYouTubeVideoNotes(
  ai: GoogleGenAI,
  videoUrl: string,
  durationSeconds: number | null,
  focusInstruction: string,
  language: string
): Promise<string> {
  const languageName = language === 'en' ? 'inglés' : 'español';
  const baseRules = `- Anota TODO lo evaluable: definiciones, cada paso de cada proceso en orden, nombres de moléculas, enzimas o elementos, cifras y unidades, causas y consecuencias, comparaciones, ejemplos y excepciones.
- Incluye lo que se dice y lo que aparece escrito o dibujado en pantalla (diapositivas, esquemas, fórmulas, tablas, rótulos).
- No resumas ni generalices. No añadas información que no esté en el vídeo.
${focusInstruction ? `- Céntrate en lo relacionado con: "${focusInstruction}".\n` : ''}Escribe en ${languageName}. Devuelve solo los apuntes, en texto plano.`;

  const callNotes = async (prompt: string, videoMetadata?: { startOffset: string; endOffset: string }) => {
    const response = await runWithTimeout(
      (signal) =>
        ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: [
            { fileData: { fileUri: videoUrl }, ...(videoMetadata ? { videoMetadata } : {}) },
            { text: prompt },
          ],
          config: { maxOutputTokens: 8192, temperature: 0.2, abortSignal: signal },
        }),
      90_000
    );
    return (response.text || '').trim();
  };

  if (!durationSeconds || durationSeconds <= YOUTUBE_CLIP_SECONDS + 60) {
    return callNotes(`Eres un estudiante modélico tomando apuntes de una clase en vídeo para preparar un examen.
Escribe unos APUNTES EXHAUSTIVOS del vídeo completo, desde el primer hasta el último minuto, organizados por tramos de 1 a 2 minutos con su marca de tiempo (por ejemplo "[07:30]").
${baseRules}`);
  }

  const clips: Array<{ start: number; end: number }> = [];
  for (let start = 0; start < durationSeconds && clips.length < YOUTUBE_MAX_CLIPS; start += YOUTUBE_CLIP_SECONDS) {
    clips.push({ start, end: Math.min(durationSeconds, start + YOUTUBE_CLIP_SECONDS) });
  }

  const results: string[] = new Array(clips.length).fill('');
  for (let i = 0; i < clips.length; i += YOUTUBE_CLIP_CONCURRENCY) {
    const wave = clips.slice(i, i + YOUTUBE_CLIP_CONCURRENCY);
    const settled = await Promise.allSettled(
      wave.map((clip) =>
        callNotes(
          `Eres un estudiante modélico tomando apuntes de una clase en vídeo para preparar un examen.
Estás viendo SOLO el tramo ${formatClock(clip.start)}–${formatClock(clip.end)} del vídeo. Escribe apuntes EXHAUSTIVOS de este tramo, en orden, con marcas de tiempo. En una clase, 2 minutos suelen contener entre 8 y 15 datos evaluables distintos: anota cada uno en su propia línea. Si este tramo no existe en el vídeo o no tiene contenido educativo, responde exactamente SIN_CONTENIDO y nada más.
${baseRules}`,
          { startOffset: `${clip.start}s`, endOffset: `${clip.end}s` }
        )
      )
    );
    settled.forEach((r, j) => {
      const clip = wave[j];
      if (r.status === 'fulfilled' && r.value && !r.value.startsWith('SIN_CONTENIDO')) {
        results[i + j] = `### Tramo ${formatClock(clip.start)}–${formatClock(clip.end)}\n${r.value}`;
      } else if (r.status === 'rejected') {
        console.warn(`[URL/YouTube] Falló el tramo ${formatClock(clip.start)}:`, r.reason);
      }
    });
  }

  const okClips = results.filter(Boolean).length;
  console.log(`[URL/YouTube] Tramos analizados: ${okClips}/${clips.length} (duración ${formatClock(durationSeconds)})`);
  return results.filter(Boolean).join('\n\n');
}

/**
 * Server Action para procesar URLs de YouTube y artículos web en entornos Serverless (Vercel).
 * Para YouTube: Utiliza la integración nativa directa de Gemini con URLs de YouTube
 * (procesamiento directo en la nube de Google, evitando por completo los bloqueos IP 429/403 de Vercel)
 * con fallback resiliente mediante múltiples mecanismos de extracción de subtítulos.
 * Para páginas web: Descarga y limpia el contenido textual con fallback a proxy si la web bloquea peticiones de servidor.
 */
export async function generateCardsFromUrlAction(
  input: UrlCardInput
): Promise<GenerateCardsResult> {
  const {
    url,
    deckId,
    customPrompt,
    focusInstruction: rawFocus,
    cardFormat = 'multiple_choice',
    cardCount = 10,
    existingQuestions,
    language = 'es',
    coreExhaustedPrevious = false,
    isPracticalMode = false,
    pedagogicalMode = 'academic',
    docenteFormat = 'mixed_test',
    targetAudience = 'auto',
  } = input;
  const urlStartedAt = Date.now();

  const cleanUrl = (url || '').trim();
  if (!cleanUrl) {
    return { success: false, error: 'Por favor introduce una URL válida.' };
  }

  // Validar formato de URL
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(cleanUrl.startsWith('http') ? cleanUrl : `https://${cleanUrl}`);
  } catch {
    return {
      success: false,
      error: 'La URL proporcionada no tiene un formato válido (ej. https://www.youtube.com/watch?v=...)',
    };
  }

  const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY;
  if (!apiKey) {
    return {
      success: false,
      error:
        'Clave GEMINI_API_KEY no configurada. Por favor define GEMINI_API_KEY en tu archivo .env.local para usar la generación automática.',
    };
  }

  // 0. Protección estricta de Cuotas API / Bypass VIP (sin bypass si no hay usuario resoluble)
  const resolvedUserId = await resolveUserId(input.deckId, input.userId, input.accessToken);
  if (!resolvedUserId) {
    console.warn('No se pudo resolver user_id para control de cuota en URL. Sesión requerida.');
    return { success: false, error: 'AUTH_REQUIRED' };
  }

  const checkResult = await enforceApiLimit(resolvedUserId, input.deviceId);
  if ('error' in checkResult) {
    return {
      success: false,
      error: checkResult.error,
      message: 'message' in checkResult ? checkResult.message : undefined,
    };
  }
  const apiCheck = checkResult.check;

  const maxAllowed =
    pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente'
      ? 40
      : 30;
  const targetCount = Math.max(1, Math.min(maxAllowed, cardCount || 10));

  try {
    const youtubeVideoId = extractYouTubeVideoId(parsedUrl.href);
    const isYouTube = Boolean(youtubeVideoId);
    const canonicalYouTubeUrl = youtubeVideoId ? `https://www.youtube.com/watch?v=${youtubeVideoId}` : '';

    // Gatekeeper PRO: Validación estricta de suscripción para extracción de Vídeos de YouTube
    if (isYouTube && apiCheck.tier !== 'pro' && apiCheck.tier !== 'vip' && apiCheck.tier !== 'admin') {
      return {
        success: false,
        error:
          'La generación de tarjetas a partir de vídeos de YouTube es exclusiva para miembros PRO. Por favor actualiza tu suscripción en Flashmente PRO para desbloquear esta funcionalidad.',
      };
    }

    // 1. Consultar historial de tarjetas existentes en este mazo para la Memoria de Progreso
    const existingCards = await fetchExistingCardsHistory(deckId, existingQuestions);
    const existingTopicsList = extractUniqueTopicsList(existingCards);
    const progressMemoryPrompt = buildProgressMemorySection(existingCards);

    // FASE 3: SALVAVIDAS ANTI-DUPLICACIÓN (LÍMITE DINÁMICO RELAJADO)
    const { directive: targetCountDirective, integrityNote } = buildTargetCountDirective(
      targetCount,
      existingCards.length
    );

    // 2. Procesar instrucción de enfoque
    const focusInstruction = (rawFocus || customPrompt || '').trim();
    const focusRuleSection = focusInstruction
      ? `🚨 REGLA DE ENFOQUE CRÍTICA (PRIORIDAD ABSOLUTA):
El usuario ha indicado la siguiente instrucción de enfoque: "${focusInstruction}".
REGLA ESTRICTA: Debes ignorar el resto del contenido y extraer la información EXCLUSIVAMENTE de los conceptos relacionados con la instrucción solicitada.`
      : '';

    const sourceLabel = isYouTube ? 'Vídeo de YouTube' : 'Enlace Web';
    const sourceRef = isYouTube ? canonicalYouTubeUrl : parsedUrl.href;

    const requestCount = existingCards.length > 0 ? Math.min(30, targetCount + 6) : targetCount;

    const coverageText = existingCards.length > 0
      ? `ATENCIÓN: Este es un lote de continuación sobre ${sourceLabel}. El usuario ya ha extraído ${existingCards.length} tarjetas de los conceptos iniciales. TIENES ESTRICTAMENTE PROHIBIDO repetir preguntas o formular tarjetas equivalentes sobre los conceptos ya evaluados. Avanza en profundidad hacia secciones, detalles y aspectos no explorados previamente.`
      : (focusInstruction
        ? `Debes analizar el contenido dando PRIORIDAD ABSOLUTA a la sección solicitada ("${focusInstruction}"). ${targetCountDirective} Extrae la información EXCLUSIVAMENTE de esa parte.`
        : `Debes analizar el contenido completo. ${targetCountDirective} Cubre los conceptos clave de forma equitativa desde el principio hasta el final del contenido.`);

    // Los vídeos largos tienden a resumirse en pocos conceptos: se obliga a recorrerlos por tramos.
    const videoCoverageDirective = isYouTube
      ? `
COBERTURA OBLIGATORIA DEL VÍDEO COMPLETO:
- Recorre el vídeo ENTERO, del primer al último minuto, por tramos de unos 2 minutos. No te quedes con un resumen general: en cada tramo anota en "conceptos_identificados" TODOS los hechos evaluables (definiciones, pasos de cada proceso, nombres de enzimas o elementos, cifras, causas y consecuencias, ejemplos y excepciones), empezando cada uno con su minuto aproximado, por ejemplo "[07:30] ...".
- Usa tanto lo que se dice como lo que aparece en pantalla (diapositivas, esquemas, fórmulas, tablas y rótulos).
- Un proceso con varios pasos da para varias tarjetas: una por paso, enzima o dato relevante, no una sola tarjeta global.
- Un vídeo de clase de más de 10 minutos casi siempre contiene material para el objetivo de ${targetCount} tarjetas: solo devuelve menos si de verdad has evaluado ya cada hecho de cada tramo.
`
      : '';

    const promptText = `Eres un pedagogo experto en diseño pedagógico y repetición espaciada (algoritmo FSRS).
${coverageText} Fuente: ${sourceLabel} ("${sourceRef}").
${videoCoverageDirective}
${RIGOR_WARNING_DIRECTIVE}

${focusRuleSection ? `${focusRuleSection}\n\n` : ''}${getGlobalRules(cardFormat, targetCount, existingCards.length, pedagogicalMode, docenteFormat, targetAudience, false, isPracticalMode)}

${getFormatInstructions(cardFormat)}

${progressMemoryPrompt ? `${progressMemoryPrompt}\n\n` : ''}REGLA CRÍTICA DE INTEGRIDAD:
La integridad estructural del JSON es prioridad absoluta y DEBES devolver un objeto con "conceptos_identificados" (array de strings como mapa de extracción), "core_exhausted" (booleano con rigor matemático) y "cards" (${integrityNote} "${cardFormat}", numeradas estrictamente con generation_index del 1 al N). Para garantizar que quepan las tarjetas dentro del límite de tokens sin que el JSON se corte, mantén cada pregunta, texto, opción (si aplica) y respuesta rigurosa pero concisa y directa.

${buildLanguageDirective(language)}`;

    const ai = new GoogleGenAI({ apiKey });

    let responseText: string | undefined;

    // =========================================================================
    // ESTRATEGIA PARA YOUTUBE:
    // 1. Primaria: Integración nativa de Gemini con fileUri de YouTube (100% inmune a bloqueos IP de Vercel)
    // 2. Secundaria (Fallback): Extracción de subtítulos vía youtube-transcript
    // =========================================================================
    let videoSegment: { durationSeconds: number; nextStart: number | null } | null = null;
    if (isYouTube) {
      let nativeError: unknown = null;

      // PASO 1 (dos pasos): la IA escribe apuntes detallados del vídeo tramo a tramo.
      // En una sola pasada el modelo resume el vídeo en pocas ideas; con apuntes previos
      // las tarjetas se generan desde texto, como un documento, y cubren todo el vídeo.
      let videoNotes = '';
      const durationSeconds =
        (youtubeVideoId ? await fetchYouTubeDurationSeconds(youtubeVideoId) : null) ??
        (await askGeminiYouTubeDurationSeconds(ai, canonicalYouTubeUrl));

      // VÍDEOS DE MÁS DE 4 MINUTOS: se recorren como las páginas de un PDF.
      // Tramos de 2 minutos en orden; de cada tramo, apuntes y todas las tarjetas que dé.
      // Se para al llegar al objetivo del lote (o por tiempo) y el siguiente clic sigue donde se quedó.
      if (durationSeconds && durationSeconds > YOUTUBE_CLIP_SECONDS * 2) {
        const startSec = Math.min(
          Math.max(0, Math.floor(input.videoStartSeconds ?? 0)),
          Math.max(0, durationSeconds - 1)
        );
        const segmentClips: Array<{ start: number; end: number }> = [];
        for (let st = startSec; st < durationSeconds; st += YOUTUBE_CLIP_SECONDS) {
          segmentClips.push({ start: st, end: Math.min(durationSeconds, st + YOUTUBE_CLIP_SECONDS) });
        }

        const segmentCards: GeneratedCard[] = [];
        let processedEnd = startSec;
        for (let w = 0; w < segmentClips.length; w += YOUTUBE_CLIP_CONCURRENCY) {
          if (segmentCards.length >= targetCount) break;
          if (Date.now() - urlStartedAt > 110_000) {
            console.log('[URL/YouTube] Se para el lote por tiempo; el siguiente clic sigue donde se quedó.');
            break;
          }
          const wave = segmentClips.slice(w, w + YOUTUBE_CLIP_CONCURRENCY);
          const waveResults = await Promise.allSettled(
            wave.map(async (clip) => {
              const clipNotes = await buildYouTubeClipNotes(ai, canonicalYouTubeUrl, clip, focusInstruction, language);
              if (!clipNotes || clipNotes.length < 80) return [] as GeneratedCard[];
              const clipResponse = await runWithTimeout(
                (signal) =>
                  ai.models.generateContent({
                    model: GEMINI_MODEL,
                    contents: [
                      {
                        text: `${promptText}

TRAMO ${formatClock(clip.start)}–${formatClock(clip.end)} DEL VÍDEO: genera TODAS las tarjetas que den estos apuntes (normalmente entre 3 y 8), una por cada dato evaluable distinto, sin repetir lo que ya está en el historial. Este objetivo por tramo sustituye al objetivo total indicado arriba. No hagas preguntas de fuera de este tramo.

APUNTES DETALLADOS DE ESTE TRAMO DEL VÍDEO DE YOUTUBE (tu única fuente):
=========================================
${clipNotes}
=========================================`,
                      },
                    ],
                    config: {
                      ...getGeminiConfig(
                        cardFormat,
                        8,
                        existingCards.length,
                        coreExhaustedPrevious,
                        existingTopicsList,
                        false,
                        pedagogicalMode,
                        docenteFormat,
                        targetAudience,
                        isPracticalMode
                      ),
                      abortSignal: signal,
                    },
                  }),
                60_000
              );
              return parseGeminiBatchResponse(clipResponse.text, true).cards;
            })
          );
          let waveFailed = false;
          waveResults.forEach((r, j) => {
            if (r.status === 'fulfilled') {
              segmentCards.push(...r.value);
            } else {
              waveFailed = true;
              console.warn(`[URL/YouTube] Falló el tramo ${formatClock(wave[j].start)}:`, r.reason);
            }
          });
          // Si falla un tramo, no se da por visto: el lote se cierra justo antes de él
          if (waveFailed) {
            const firstFailed = waveResults.findIndex((r) => r.status !== 'fulfilled');
            processedEnd = firstFailed > 0 ? wave[firstFailed - 1].end : wave[0].start;
            break;
          }
          processedEnd = wave[wave.length - 1].end;
        }

        const nextStart = processedEnd < durationSeconds - 5 ? processedEnd : null;
        videoSegment = { durationSeconds, nextStart };
        console.log(
          `[URL/YouTube] Lote por tramos: ${formatClock(startSec)}–${formatClock(processedEnd)} de ${formatClock(durationSeconds)}, ${segmentCards.length} tarjetas candidatas`
        );
        if (segmentCards.length > 0) {
          responseText = JSON.stringify({
            conceptos_identificados: [],
            core_exhausted: nextStart === null,
            cards: segmentCards.map((card, idx) => ({ ...card, generation_index: idx + 1 })),
          });
        } else if (nextStart !== null && processedEnd > startSec) {
          return {
            success: false,
            error:
              language === 'en'
                ? `No new cards in minutes ${formatClock(startSec)}–${formatClock(processedEnd)}. Press generate again to continue with the rest of the video. No generation has been used.`
                : `No han salido tarjetas nuevas entre los minutos ${formatClock(startSec)} y ${formatClock(processedEnd)}. Vuelve a generar para seguir con el resto del vídeo. No se ha gastado ninguna generación.`,
            nextVideoStartSeconds: nextStart,
            videoDurationSeconds: durationSeconds,
          };
        }
        if (!responseText) {
          return {
            success: false,
            error:
              language === 'en'
                ? 'The AI could not read this part of the video. Please try again in a moment. No generation has been used.'
                : 'La IA no pudo leer esta parte del vídeo. Vuelve a intentarlo en un momento. No se ha gastado ninguna generación.',
            nextVideoStartSeconds: startSec,
            videoDurationSeconds: durationSeconds,
          };
        }
      }

      if (!videoSegment) try {
        const notesStartedAt = Date.now();
        videoNotes = await buildYouTubeVideoNotes(ai, canonicalYouTubeUrl, durationSeconds, focusInstruction, language);
        console.log(
          `[URL/YouTube] Apuntes del vídeo: ${videoNotes.length} caracteres en ${Date.now() - notesStartedAt} ms (duración leída: ${durationSeconds ?? 'desconocida'} s)`
        );
      } catch (notesErr: unknown) {
        console.warn('Advertencia: no se pudieron generar los apuntes del vídeo, se usa una sola pasada:', notesErr);
      }

      // PASO 2: tarjetas a partir de los apuntes, por bloques de tramos.
      // Con todos los apuntes en una sola llamada el modelo devuelve muy pocas tarjetas,
      // así que se reparte el objetivo entre bloques consecutivos (como las páginas de un PDF).
      if (!videoSegment && videoNotes.length >= 500) {
        try {
          const sections = videoNotes.split(/\n\n(?=### Tramo )/).filter((x) => x.trim());
          const groupCount = Math.max(1, Math.min(sections.length, Math.ceil(requestCount / 5)));
          const perGroup = Math.ceil(sections.length / groupCount);
          const groups: string[] = [];
          for (let g = 0; g < sections.length; g += perGroup) {
            groups.push(sections.slice(g, g + perGroup).join('\n\n'));
          }
          const cardsPerGroup = Math.max(3, Math.ceil(requestCount / groups.length) + 2);

          const groupResults = await Promise.allSettled(
            groups.map((groupNotes, gi) =>
              ai.models.generateContent({
                model: GEMINI_MODEL,
                contents: [
                  {
                    text: `${promptText}

BLOQUE ${gi + 1} DE ${groups.length} DEL VÍDEO: genera entre ${Math.max(2, cardsPerGroup - 3)} y ${cardsPerGroup} tarjetas SOLO con los apuntes de este bloque, repartidas por todos sus tramos (este objetivo por bloque sustituye al objetivo total indicado arriba). No hagas preguntas de otros bloques.${existingCards.length > 0 ? ' Este es un lote de continuación: elige SOLO datos de este bloque que todavía no tengan tarjeta en el historial; prefiere detalles concretos (cifras, nombres, pasos intermedios, excepciones) a ideas generales ya preguntadas.' : ''}

APUNTES DETALLADOS DE ESTE BLOQUE DEL VÍDEO DE YOUTUBE (tu única fuente):
=========================================
${groupNotes}
=========================================`,
                  },
                ],
                config: getGeminiConfig(
                  cardFormat,
                  cardsPerGroup,
                  existingCards.length,
                  coreExhaustedPrevious,
                  existingTopicsList,
                  false,
                  pedagogicalMode,
                  docenteFormat,
                  targetAudience,
                  isPracticalMode
                ),
              })
            )
          );

          const mergedCards: GeneratedCard[] = [];
          const mergedConcepts: string[] = [];
          let allExhausted = true;
          groupResults.forEach((r, gi) => {
            if (r.status !== 'fulfilled') {
              console.warn(`[URL/YouTube] Falló el bloque ${gi + 1} de tarjetas:`, r.reason);
              allExhausted = false;
              return;
            }
            try {
              const parsedGroup = parseGeminiBatchResponse(r.value.text, true);
              mergedCards.push(...parsedGroup.cards);
              if (parsedGroup.conceptosIdentificados) mergedConcepts.push(...parsedGroup.conceptosIdentificados);
              if (!parsedGroup.coreExhausted) allExhausted = false;
            } catch (groupParseErr) {
              console.warn(`[URL/YouTube] Bloque ${gi + 1} con respuesta no válida:`, groupParseErr);
              allExhausted = false;
            }
          });
          console.log(
            `[URL/YouTube] Tarjetas desde apuntes: ${mergedCards.length} en ${groups.length} bloques (${cardsPerGroup} pedidas por bloque)`
          );

          if (mergedCards.length > 0) {
            responseText = JSON.stringify({
              conceptos_identificados: mergedConcepts,
              core_exhausted: allExhausted,
              cards: mergedCards.map((card, idx) => ({ ...card, generation_index: idx + 1 })),
            });
          }
        } catch (notesCardsErr: unknown) {
          console.warn('Advertencia al generar tarjetas desde los apuntes del vídeo, se usa una sola pasada:', notesCardsErr);
        }
      }

      if (!responseText && !videoSegment) try {
        const nativeResponse = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: [
            {
              fileData: {
                fileUri: canonicalYouTubeUrl,
              },
            },
            {
              text: promptText,
            },
          ],
          config: getGeminiConfig(
            cardFormat,
            requestCount,
            existingCards.length,
            coreExhaustedPrevious,
            existingTopicsList,
            false,
            pedagogicalMode,
            docenteFormat,
            targetAudience,
            isPracticalMode
          ),
        });
        responseText = nativeResponse.text;
      } catch (err: unknown) {
        nativeError = err;
        console.warn('Advertencia en integración nativa Gemini YouTube, probando estrategia fallback de transcripción:', err);
      }

      // Si la llamada nativa falló por alguna razón (ej. restricciones del vídeo o API preview), probamos fallback de transcripción
      if (!responseText) {
        let fallbackTranscript = '';
        try {
          const transcriptItems = await YoutubeTranscript.fetchTranscript(canonicalYouTubeUrl);
          if (transcriptItems && transcriptItems.length > 0) {
            fallbackTranscript = transcriptItems
              .map((t) => t.text)
              .join(' ')
              .replace(/\s+/g, ' ')
              .trim();
          }
        } catch (subErr) {
          console.warn('Fallback youtube-transcript falló también:', subErr);
        }

        if (fallbackTranscript && fallbackTranscript.length >= 50) {
          const truncatedTranscript =
            fallbackTranscript.length > 80000
              ? fallbackTranscript.slice(0, 80000) + '... [truncado por límite]'
              : fallbackTranscript;

          const fallbackResponse = await ai.models.generateContent({
            model: GEMINI_MODEL,
            contents: [
              {
                text: `${promptText}\n\nTRANSCRIPCIÓN DEL VÍDEO DE YOUTUBE:\n=========================================\n${truncatedTranscript}\n=========================================`,
              },
            ],
            config: getGeminiConfig(
              cardFormat,
              requestCount,
              existingCards.length,
              coreExhaustedPrevious,
              existingTopicsList,
              false,
              pedagogicalMode,
              docenteFormat,
              targetAudience,
              isPracticalMode
            ),
          });
          responseText = fallbackResponse.text;
        } else {
          // Si ni nativo ni fallback pudieron procesar el vídeo
          const nativeMsg = nativeError instanceof Error ? nativeError.message : String(nativeError || '');
          return {
            success: false,
            error: `No se pudo procesar el vídeo de YouTube (${canonicalYouTubeUrl}). Asegúrate de que sea público y accesible. Detalle: ${nativeMsg || 'Vídeo restringido o no disponible para la IA'}. Recuerda que también puedes subir el audio en formato .mp3 en la pestaña "Subir Documento".`,
          };
        }
      }
    } else {
      // =========================================================================
      // ESTRATEGIA PARA ENLACES WEB GENERALES (Artículos, Documentación):
      // Descarga directa con User-Agent y fallback a proxy público si el servidor es bloqueado
      // =========================================================================
      let extractedWebText = '';
      try {
        const res = await fetch(parsedUrl.href, {
          headers: {
            'User-Agent':
              'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
            Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
          },
          signal: AbortSignal.timeout(12000),
        });
        if (res.ok) {
          const html = await res.text();
          extractedWebText = extractTextFromHtml(html);
        }
      } catch (directErr) {
        console.warn('Fallo al obtener URL web de forma directa, intentando proxy:', directErr);
      }

      // Fallback a proxy si la descarga directa fue bloqueada o vacía
      if (!extractedWebText || extractedWebText.length < 50) {
        try {
          const proxyUrl = `https://api.allorigins.win/raw?url=${encodeURIComponent(parsedUrl.href)}`;
          const proxyRes = await fetch(proxyUrl, { signal: AbortSignal.timeout(10000) });
          if (proxyRes.ok) {
            const html = await proxyRes.text();
            extractedWebText = extractTextFromHtml(html);
          }
        } catch (proxyErr) {
          console.warn('Fallback de proxy falló:', proxyErr);
        }
      }

      if (!extractedWebText || extractedWebText.length < 50) {
        return {
          success: false,
          error:
            'No se pudo extraer suficiente contenido de texto legible de la página web proporcionada. Verifica que el enlace sea público y accesible.',
        };
      }

      const truncatedWebText =
        extractedWebText.length > 80000
          ? extractedWebText.slice(0, 80000) + '... [contenido truncado]'
          : extractedWebText;

      // Pre-generación en paralelo no bloqueante del Resumen Completo para artículos web
      if (deckId && resolvedUserId && extractedWebText && extractedWebText.trim().length > 100) {
        void generateExhaustiveSummaryFromRawText(
          deckId,
          resolvedUserId,
          extractedWebText,
          'es'
        ).catch((guideErr) => {
          console.warn('[generateCardsFromUrlAction] Advertencia en pre-generación de guía Web:', guideErr);
        });
      }

      const webResponse = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: [
          {
            text: `${promptText}\n\nCONTENIDO EXTRAÍDO DEL ENLACE WEB:\n=========================================\n${truncatedWebText}\n=========================================`,
          },
        ],
        config: getGeminiConfig(
          cardFormat,
          requestCount,
          existingCards.length,
          coreExhaustedPrevious,
          existingTopicsList,
          false,
          pedagogicalMode,
          docenteFormat,
          targetAudience,
          isPracticalMode
        ),
      });
      responseText = webResponse.text;
    }

    if (!responseText) {
      return { success: false, error: 'Gemini no devolvió contenido de texto para el enlace.' };
    }

    let parsedCards: GeneratedCard[] = [];
    let coreExhausted = false;

    try {
      const parsed = parseGeminiBatchResponse(responseText);
      parsedCards = parsed.cards;
      coreExhausted = parsed.coreExhausted;
      if (parsed.conceptosIdentificados) {
        console.log(
          `[DEBUG - Chain of Thought URL] Conceptos identificados (${parsed.conceptosIdentificados.length}):`,
          parsed.conceptosIdentificados
        );
      }
    } catch (parseError: unknown) {
      console.warn('Fallo al parsear JSON de Gemini en generateCardsFromUrlAction:', parseError);
      const suggestedCount = targetCount >= 20 ? 10 : 5;
      const formatSuffix = cardFormat === 'multiple_choice' ? ' tipo test' : '';
      return {
        success: false,
        error: `El contenido del enlace es demasiado denso para ${targetCount} tarjetas${formatSuffix}. Por favor, intenta generar ${suggestedCount}.`,
      };
    }

    const isDocenteModeUrl =
      pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente';

    if (isDocenteModeUrl && parsedCards.length > 0) {
      for (const card of parsedCards) {
        if (!card.front || FORMAT_LABEL_REGEX.test(card.front.trim())) {
          card.front = (card.question || '').trim();
        }
        if (!card.question || FORMAT_LABEL_REGEX.test(card.question.trim())) {
          card.question = card.front;
        }
        normalizeDocenteCandidateCard(card);
      }
    }

    // =========================================================================
    // BARRERA DETERMINISTA SEMÁNTICA Y LÉXICA (Gatekeeper Anti-Duplicados)
    // =========================================================================
    // En vídeos por tramos se entregan todas las tarjetas de los tramos vistos (no se recorta ninguna)
    const urlSliceCount = videoSegment ? Math.max(targetCount, parsedCards.length) : targetCount;
    const { uniqueCards, duplicateCount } = await deduplicateCandidateCards({
      candidateCards: parsedCards,
      existingCards,
      apiKey,
      similarityThreshold: 0.88,
      targetCount: urlSliceCount,
    });

    if (duplicateCount > 0) {
      console.log(
        `[URL/YouTube] 🛡️ Barrera Determinista activada: Se eliminaron ${duplicateCount} tarjetas duplicadas de la tirada.`
      );
    }

    if (videoSegment) {
      // En vídeos por tramos, el material solo se agota al llegar al final del vídeo
      coreExhausted = videoSegment.nextStart === null;
    } else if (uniqueCards.length < targetCount) {
      coreExhausted = true;
    }

    const processedCards = await finalizeGeneratedCards(
      processGeneratedCards(
        uniqueCards,
        urlSliceCount,
        cardFormat,
        isDocenteModeUrl,
        isDocenteModeUrl
      ),
      { apiKey, language, existingCards }
    );

    const urlMetrics = {
      source: 'url',
      docente: isDocenteModeUrl,
      format: cardFormat,
      requested: targetCount,
      candidates: parsedCards.length,
      duplicatesRemoved: duplicateCount,
      existingInDeck: existingCards.length,
      elapsedMs: Date.now() - urlStartedAt,
    };

    // Nunca se cobra una generación que no entrega tarjetas
    if (processedCards.length === 0) {
      logGenerationMetrics({ ...urlMetrics, delivered: 0, stopReason: 'no_cards' });
      return {
        success: false,
        core_exhausted: true,
        error:
          language === 'en'
            ? 'No new cards: everything in this link was already in the deck or could not be read. No generation has been used.'
            : 'No han salido tarjetas nuevas: todo lo de este enlace ya estaba en el mazo o no se pudo leer. No se ha gastado ninguna generación.',
      };
    }

    logGenerationMetrics({ ...urlMetrics, delivered: processedCards.length, stopReason: 'completed' });

    // Registrar uso en api_limits tras generación exitosa (solo si se entregan tarjetas)
    if (apiCheck) {
      await recordApiUsage(apiCheck.userId, apiCheck.deviceId);
    }

    // Procesar y garantizar 4 opciones con aleatorización Fisher-Yates
    return {
      success: true,
      core_exhausted: coreExhausted,
      cards: processedCards,
      ...(videoSegment
        ? {
            nextVideoStartSeconds: videoSegment.nextStart,
            videoDurationSeconds: videoSegment.durationSeconds,
          }
        : {}),
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error desconocido al procesar el enlace';
    console.error('Error in generateCardsFromUrlAction:', err);
    return {
      success: false,
      error: `Error al procesar el enlace con Gemini: ${message}`,
    };
  }
}
