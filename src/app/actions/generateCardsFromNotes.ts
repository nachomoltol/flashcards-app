'use server';

import { GoogleGenAI, Type } from '@google/genai';
import { createClient } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { createInitialCardValues } from '@/lib/fsrs';
import { deduplicateCandidateCards } from '@/lib/cardDeduplication';
import { randomizeMultipleChoiceCard } from '@/lib/cardUtils';
import { GEMINI_DEFAULT_MODEL } from '@/lib/aiConfig';
import { isAdminEmail, isTestDevice } from '@/lib/config/whitelist';
import {
  buildDidacticModeDirective,
  PRACTICAL_MODE_DIRECTIVE,
  ZERO_MISMATCH_DIRECTIVE,
  DISTRACTOR_VEROSIMILITUDE_DIRECTIVE,
  buildUniversalTablesDirective,
} from '@/lib/aiDirectives';
import type {
  CardFormat,
  GeneratedCard,
  GenerateCardsResult,
  HandwrittenNotesInput,
} from '@/types/cards';

const GEMINI_MODEL = GEMINI_DEFAULT_MODEL;

// Cubrir todo el texto: primero se listan todos los datos de la foto y después se hace una tarjeta por cada uno
const photoFactsSchema = {
  type: Type.OBJECT,
  properties: {
    facts: {
      type: Type.ARRAY,
      description: 'Todos los datos evaluables de la foto, uno por elemento, en el orden en que aparecen.',
      items: { type: Type.STRING },
    },
  },
  required: ['facts'],
};
const MAX_FACTS_PER_PHOTO = 40;

const flashcardSchema = {
  type: Type.OBJECT,
  description:
    'Objeto con tarjetas de estudio de alta precisión extraídas de fotos de apuntes manuscritos',
  properties: {
    conceptos_identificados: {
      type: Type.ARRAY,
      description:
        'Lista de conceptos clave, definiciones, fórmulas o hechos identificados en las notas manuscritas.',
      items: {
        type: Type.STRING,
      },
    },
    core_exhausted: {
      type: Type.BOOLEAN,
      description:
        'true si todos los conceptos principales de las notas ya han sido convertidos en tarjetas; false si aún queda materia evaluable.',
    },
    cards: {
      type: Type.ARRAY,
      description:
        'Array de tarjetas de estudio adaptadas al formato solicitado.',
      items: {
        type: Type.OBJECT,
        properties: {
          generation_index: {
            type: Type.INTEGER,
            description: 'Índice correlativo de la tarjeta (1, 2, 3...).',
          },
          justification: {
            type: Type.STRING,
            description:
              'Fundamento o cita directa extraída de los apuntes manuscritos que justifica la respuesta correcta (Chain of Thought).',
          },
          question: {
            type: Type.STRING,
            description: 'Enunciado limpio y directo de la pregunta.',
          },
          options: {
            type: Type.ARRAY,
            description:
              'Array con exactamente 4 opciones de respuesta para multiple_choice. Vacío en otros formatos.',
            items: {
              type: Type.STRING,
            },
          },
          correct_option_index: {
            type: Type.INTEGER,
            description:
              'Índice de 0 a 3 de la opción verdadera en el array options (solo multiple_choice).',
          },
          front: {
            type: Type.STRING,
            description:
              'Anverso de la tarjeta (pregunta para basic, texto con [...] para cloze, afirmación para true_false o pregunta con opciones a-d para multiple_choice).',
          },
          back: {
            type: Type.STRING,
            description:
              'Reverso de la tarjeta con respuesta precisa y justificación técnica basada en los apuntes.',
          },
          cardFormat: {
            type: Type.STRING,
            description: 'Formato: "multiple_choice", "basic", "cloze" o "true_false"',
          },
        },
        required: ['generation_index', 'front', 'back', 'cardFormat'],
      },
    },
  },
  required: ['conceptos_identificados', 'core_exhausted', 'cards'],
};

function getFormatInstructions(format: CardFormat = 'multiple_choice'): string {
  switch (format) {
    case 'multiple_choice':
      return `FORMATO OBLIGATORIO: multiple_choice (Opción Múltiple / Test Determinista con Chain of Thought):
- "justification": Micro-explicación directa de 1-2 frases (30-50 palabras máx., sin tono conversacional): 1) porqué causal o, en definiciones/ítems de escalas, matiz práctico/criterio de aplicación basado en los apuntes sin repetir ni parafrasear la opción correcta; 2) contraste breve descartando el distractor más cercano o confusión habitual. Concluye obligatoriamente con "VEREDICTO_EXACTO: [texto exacto de la opción ganadora]".
- "question": Enunciado limpio de la pregunta sin letras ni opciones.
- "options": Exactamente 4 alternativas plausibles, equilibradas en longitud/estructura y con ortografía/gramática impecable (verbos bien conjugados, puntuación cuidada, sin confundir 'O' con '0') [opción 0, opción 1, opción 2, opción 3]. Prohibido usar "Todas las anteriores", "Ninguna de las anteriores" o referencias a letras.
- "correct_option_index": Número entero (0 a 3) de la opción verdadera.
- "front": Enunciado seguido de las 4 opciones en líneas separadas: a) ..., b) ..., c) ..., d) ...
- "back": Para optimizar tokens, escribe únicamente "[letra]) [texto exacto de la opción verdadera]" (el sistema anexará automáticamente la explicación desde "justification").
- "cardFormat": "multiple_choice"`;

    case 'cloze':
      return `FORMATO OBLIGATORIO: cloze (Rellenar huecos):
- "front": Texto conceptual riguroso con la palabra o fórmula clave oculta usando la notación [...] (ejemplo: "En los apuntes, la ley de [...] establece que...").
- "back": Texto completo con la solución resaltada en negrita (ejemplo: "En los apuntes, la ley de **Ohm** establece que...").
- "options": Debe ser un array vacío ([]).
- "cardFormat": "cloze"`;

    case 'true_false':
      return `FORMATO OBLIGATORIO: true_false (Verdadero o Falso):
- "front": Afirmación conceptual rotunda basada en los apuntes.
- "back": Debe iniciar con '**Verdadero**' o '**Falso**' seguido de una línea en blanco y: 'Explicación: [Justificación fundamentada en los apuntes]'.
- "options": Debe ser un array vacío ([]).
- "cardFormat": "true_false"`;

    case 'basic':
    default:
      return `FORMATO OBLIGATORIO: basic (Pregunta y Respuesta Directa):
- "front": Pregunta directa y precisa para evaluar un concepto o fórmula de los apuntes.
- "back": Respuesta rigurosa y concisa, seguida de una explicación técnica que aporte contexto.
- "options": Debe ser un array vacío ([]).
- "cardFormat": "basic"`;
  }
}

async function resolveUserId(
  deckId?: string,
  explicitUserId?: string,
  accessToken?: string
): Promise<string | null> {
  // 1. Sesión por cookies en servidor
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (user?.id) {
      if (explicitUserId && explicitUserId.trim() && explicitUserId.trim() !== user.id) {
        console.warn('[generateCardsFromNotes] Discrepancia de userId con sesión de cookie; usando id autenticado.');
      }
      return user.id;
    }
  } catch {
    // Siguiente intento
  }

  // 2. Token JWT enviado desde WebView Capacitor (iOS / Android)
  if (accessToken && accessToken.trim()) {
    try {
      const {
        data: { user: tokenUser },
        error: tokenErr,
      } = await supabase.auth.getUser(accessToken.trim());
      if (!tokenErr && tokenUser?.id) {
        if (explicitUserId && explicitUserId.trim() && explicitUserId.trim() !== tokenUser.id) {
          console.warn('[generateCardsFromNotes] Discrepancia de userId con token JWT; usando id verificado.');
        }
        return tokenUser.id;
      }
    } catch {
      // Siguiente intento
    }
  }

  // Sin sesión ni token verificados: no se acepta el userId del cliente ni el propietario del mazo
  void deckId;
  return null;
}

function processGeneratedCards(
  parsedCards: GeneratedCard[],
  targetCount: number,
  cardFormat: CardFormat
): GeneratedCard[] {
  return parsedCards.slice(0, targetCount).map((card, idx) => {
    let front = (card.front || '').trim();
    let back = (card.back || '').trim();
    const resolvedFormat = (card.cardFormat as CardFormat) || cardFormat;
    const isMultipleChoice = resolvedFormat === 'multiple_choice';
    let cleanedOpts: string[] | undefined = undefined;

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
        .map((opt) => String(opt).replace(/^(?:[a-d][\)\.\:\-]\s*)+/i, '').trim());
      const correctIdx = Math.min(Math.max(0, Math.floor(card.correct_option_index)), 3);
      const correctText = rawOpts[correctIdx];
      cleanedOpts = rawOpts;

      const qText = (card.question || front)
        .replace(/(?:^|\r?\n|\s+)(?:\(?a\s*[\)\.\-\]\:]|\ba\))\s+[\s\S]*$/i, '')
        .trim();

      const formattedOpts = rawOpts.map((opt, i) => `${letters[i]}) ${opt}`).join('\n');
      front = `${qText}\n\n${formattedOpts}`;

      const rawExplanation = (card.justification || back)
        .replace(/^[a-d][\)\.\:\-]\s*/i, '')
        .replace(/VEREDICTO_EXACTO\s*[:=]\s*[^\r\n]+/gi, '')
        .replace(/^(?:Explicación|Justificación):\s*/i, '')
        .trim();

      back = `${letters[correctIdx]}) ${correctText}${
        rawExplanation ? `\n\nExplicación: ${rawExplanation}` : ''
      }`;
    }

    const cleaned: GeneratedCard = {
      generation_index: idx + 1,
      front,
      back,
      cardFormat: resolvedFormat,
      cardType: resolvedFormat === 'cloze' ? 'cloze' : 'basic',
      options: isMultipleChoice && cleanedOpts ? cleanedOpts : undefined,
      question: card.question,
      justification: card.justification,
      correct_option_index: card.correct_option_index,
    };

    return isMultipleChoice ? randomizeMultipleChoiceCard(cleaned) : cleaned;
  });
}

/**
 * Valida la cuota de generación del usuario y del dispositivo en api_limits / device_limits
 * desde el servidor mediante el RPC atómico 'check_api_limit' (fail-closed en caso de fallo).
 */
async function checkServerQuota(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  dbClient: any,
  userId: string,
  deviceId?: string,
  isUserAdmin: boolean = false,
  isDeviceTest: boolean = false
): Promise<{ allowed: boolean; reason?: 'LIMIT_REACHED' | 'AD_REQUIRED' | 'DEVICE_LIMIT_REACHED' }> {
  if (isUserAdmin) {
    return { allowed: true };
  }

  try {
    const { data: rpcData, error: rpcError } = await dbClient.rpc('check_api_limit', {
      p_user_id: userId,
      p_device_id: deviceId || null,
      p_is_admin_email: isUserAdmin,
      p_is_test_device: isDeviceTest,
    });

    if (!rpcError && rpcData) {
      const res = rpcData as {
        allowed?: boolean;
        error?: 'LIMIT_REACHED' | 'AD_REQUIRED' | 'DEVICE_LIMIT_REACHED';
      };

      if (res.allowed === false) {
        return {
          allowed: false,
          reason: res.error || 'LIMIT_REACHED',
        };
      }

      return { allowed: true };
    }

    if (rpcError) {
      console.warn('[generateCardsFromNotes] RPC check_api_limit error, fallback to table:', rpcError);
    }

    // Fallback coherente a consulta directa sobre api_limits y device_limits
    const { data: directData } = await dbClient
      .from('api_limits')
      .select('tier, generations_count, last_generation_date, bonus_credits, welcome_generations, current_period_end')
      .eq('user_id', userId)
      .maybeSingle();

    if (directData) {
      let tier = (directData.tier as 'free' | 'pro' | 'vip') || 'free';
      if (tier === 'pro' && directData.current_period_end && new Date(directData.current_period_end).getTime() < Date.now()) {
        tier = 'free';
      }

      const currentMonth = new Date().toISOString().slice(0, 7);
      const lastMonth = directData.last_generation_date
        ? String(directData.last_generation_date).slice(0, 7)
        : null;
      const count = lastMonth === currentMonth ? (directData.generations_count || 0) : 0;
      const bonus = typeof directData.bonus_credits === 'number' ? directData.bonus_credits : 0;
      const welcome = typeof directData.welcome_generations === 'number' ? directData.welcome_generations : 0;

      if (tier === 'pro' || tier === 'vip') {
        if (count >= 100) return { allowed: false, reason: 'LIMIT_REACHED' };
        return { allowed: true };
      }

      let deviceBlocksWelcome = false;
      if (deviceId && deviceId.trim() && !isDeviceTest) {
        const { data: devData } = await dbClient
          .from('device_limits')
          .select('generations_count, welcome_generations_used, reset_at')
          .eq('device_id', deviceId.trim())
          .maybeSingle();

        if (devData) {
          const isDevExpired = devData.reset_at ? new Date(devData.reset_at) <= new Date() : false;
          const devCount = isDevExpired ? 0 : (devData.generations_count || 0);
          if (devCount >= 20) return { allowed: false, reason: 'DEVICE_LIMIT_REACHED' };
          if ((devData.welcome_generations_used || 0) >= 5) {
            deviceBlocksWelcome = true;
          }
        }
      }

      if (count >= 20) return { allowed: false, reason: 'LIMIT_REACHED' };
      if (welcome < 5 && !deviceBlocksWelcome) return { allowed: true };
      if (bonus <= 0) return { allowed: false, reason: 'AD_REQUIRED' };

      return { allowed: true };
    }

    return { allowed: false, reason: 'LIMIT_REACHED' };
  } catch (err) {
    console.error('[generateCardsFromNotes] Error en checkServerQuota (fail-closed):', err);
    return { allowed: false, reason: 'LIMIT_REACHED' };
  }
}

/**
 * Server Action: Genera tarjetas a partir de fotos de apuntes manuscritos.
 * Procesamiento 100% efímero en memoria RAM:
 * - Recibe imágenes en base64.
 * - Transmite inlineData a Gemini 3.1 Flash-Lite.
 * - Inserta tarjetas en la tabla `cards` de Supabase.
 * - 0 bytes guardados en Supabase Storage o File API.
 */
export async function generateCardsFromNotesAction(
  input: HandwrittenNotesInput
): Promise<GenerateCardsResult> {
  try {
    if (!input || typeof input !== 'object') {
      return { success: false, error: 'Parámetros de entrada inválidos.', cards: [] };
    }

    const {
      deckId,
      userId: explicitUserId,
      accessToken,
      deviceId,
      images = [],
      cardFormat = 'multiple_choice',
      cardCount = 10,
      customPrompt,
      focusInstruction,
      language = 'es',
      isPracticalMode = false,
      pedagogicalMode = 'academic',
      docenteFormat = 'mixed_test',
      targetAudience = 'auto',
      photoCardSkip = 0,
    } = input;

    if (!deckId) {
      return { success: false, error: 'Identificador del mazo (deckId) no proporcionado.', cards: [] };
    }

    if (!images || !Array.isArray(images) || images.length === 0) {
      return { success: false, error: 'Debes seleccionar al menos una foto de apuntes.', cards: [] };
    }

    if (images.length > 10) {
      return { success: false, error: 'Se permite un máximo de 10 fotos por lote para asegurar calidad.', cards: [] };
    }

    const apiKey = process.env.GEMINI_API_KEY || process.env.GOOGLE_GENAI_API_KEY;
    if (!apiKey) {
      return {
        success: false,
        error:
          'Clave GEMINI_API_KEY no configurada. Por favor define GEMINI_API_KEY en tu entorno.',
        cards: [],
      };
    }

    // Inicializar cliente de base de datos en servidor (service_role o JWT autenticado)
    const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
    const supabaseUrl =
      process.env.NEXT_PUBLIC_SUPABASE_URL ||
      process.env.SUPABASE_URL ||
      'https://placeholder.supabase.co';
    const supabaseAnonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key';

    const dbClient = serviceRoleKey
      ? createClient(supabaseUrl, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : accessToken && accessToken.trim()
      ? createClient(supabaseUrl, supabaseAnonKey, {
          global: {
            headers: {
              Authorization: `Bearer ${accessToken.trim()}`,
            },
          },
          auth: { persistSession: false, autoRefreshToken: false },
        })
      : supabase;

    // 1. Control de cuota de generación 100% Server-Side con soporte de device_limits
    const resolvedUserId = await resolveUserId(deckId, explicitUserId, accessToken);
    if (!resolvedUserId) {
      return { success: false, error: 'LIMIT_REACHED', cards: [] };
    }

    let userEmail: string | undefined;
    try {
      const { data: profile } = await dbClient
        .from('profiles')
        .select('email')
        .eq('id', resolvedUserId)
        .maybeSingle();
      if (profile?.email) {
        userEmail = profile.email;
      }
    } catch {
      // Silencioso
    }

    const isUserAdmin = isAdminEmail(userEmail);
    const isDeviceTest = isTestDevice(deviceId);

    const quotaCheck = await checkServerQuota(
      dbClient,
      resolvedUserId,
      deviceId,
      isUserAdmin,
      isDeviceTest
    );
    if (!quotaCheck.allowed) {
      return {
        success: false,
        error: quotaCheck.reason || 'LIMIT_REACHED',
        cards: [],
      };
    }

    // 2. Consultar tarjetas existentes en el mazo antes de llamar a Gemini para evitar repetir conceptos ya cubiertos
    const { data: existingRows } = await dbClient
      .from('cards')
      .select('front, back')
      .eq('deck_id', deckId);

    const existingCards = existingRows || [];
    const coveredTopicsList = existingCards
      .slice(-30)
      .map((c) => {
        let topic = (c.front || '').split(/\r?\n/)[0].trim();
        topic = topic.replace(/^(\d+[\.\)\-:]|\(?[a-dA-D]\))\s*/, '').replace(/^[¿\?]+/, '').replace(/[\?]+$/, '').replace(/\[\.\.\.\]/g, '').replace(/\s+/g, ' ').trim();
        return topic.length > 60 ? `${topic.slice(0, 57).trim()}...` : topic;
      })
      .filter(Boolean);
    const coveredTopics = Array.from(new Set(coveredTopicsList)).join(', ');

    const ai = new GoogleGenAI({ apiKey });

    // 3. Ordenar secuencialmente las imágenes. Se recorren foto a foto, como las páginas de un PDF:
    // de cada foto salen todas las tarjetas posibles y el lote se para hacia el objetivo pedido.
    const startedAt = Date.now();
    const sortedImages = [...images].sort((a, b) => a.order - b.order);
    const photoStart = Math.min(
      Math.max(0, Math.floor(input.photoStartIndex ?? 0)),
      sortedImages.length - 1
    );

    const effectiveInstruction = (customPrompt || focusInstruction || '').trim();

    const isDocenteMode = pedagogicalMode === 'didactic' || (pedagogicalMode as unknown as string) === 'docente';
    const didacticDirective = isDocenteMode ? `\n\n${buildDidacticModeDirective(docenteFormat, targetAudience)}\n` : '';
    const distractorDirective = !isDocenteMode ? `\n\n${DISTRACTOR_VEROSIMILITUDE_DIRECTIVE}\n` : '';
    const practicalDirective = isPracticalMode ? `\n\n${PRACTICAL_MODE_DIRECTIVE}\n` : '';
    // Siempre se cubre todo el texto de cada foto (lista de datos + una tarjeta por dato), como con los PDF.
    // El modo docente tiene su propio reparto y no lo usa.
    const isExhaustive = !isDocenteMode;

    // 4. Prompt pedagógico especializado para OCR de caligrafía
    const systemPromptText = `ERES UN PROFESOR UNIVERSITARIO Y ANALISTA CALIGRÁFICO MULTIMODAL ESPECIALIZADO EN EXTRACCIÓN DIDÁCTICA DE APUNTES MANUSCRITOS.
Has recibido UNA foto de apuntes manuscritos (cuaderno, esquema conceptual, pizarra o ficha de estudio): __PHOTO_LABEL__.

TUS REGLAS DE ORO:
1. TRANSCRIPCIÓN Y OCR CALIGRÁFICO ROBUSTO:
   - Lee con máxima fidelidad la caligrafía (cursiva, imprenta, anotaciones rápidas, glosas en márgenes).
   - Interpreta la jerarquía visual de los apuntes: títulos subrayados, esquemas con llaves/flechas, tablas comparativas y diagramas.
   - Corrige erratas o faltas evidentes del autor, pero mantén intacto el rigor científico y técnico de la materia.
   - OMITIR ESTRICTAMENTE: Tachones, palabras tachadas, notas personales del estudiante ("comprar pan", "recordar examen") y garabatos irrelevantes.

2. ATOMICIDAD DIDÁCTICA Y PRECISIÓN FACTUAL:
   - Extrae los principios esenciales, definiciones, clasificaciones, reglas mnemotécnicas, fechas y fórmulas.
   - Genera TODAS las tarjetas que dé esta foto (normalmente entre 3 y 10), una por cada dato evaluable distinto, de alta calidad pedagógica. No inventes contenido que no esté en la foto.
   - Cada tarjeta debe ser autocontenida y evaluar un concepto concreto.

3. REGLAS DE FORMATO SOLICITADO ("${cardFormat}"):
${getFormatInstructions(cardFormat)}${didacticDirective}${distractorDirective}${practicalDirective}

4. TRATAMIENTO DE TABLAS Y ESQUEMAS:
${buildUniversalTablesDirective(false)}

5. AUTO-AUDITORÍA LÓGICA (ZERO-MISMATCH):
${ZERO_MISMATCH_DIRECTIVE}
${coveredTopics ? `\n6. CONCEPTOS YA CUBIERTOS EN ESTE MAZO (NO REPETIR LO BÁSICO):\nYa existen tarjetas en este mazo sobre: ${coveredTopics}.\nExtrae conceptos, detalles, ejemplos o matices NUEVOS presentes en estas fotos sin duplicar preguntas ya cubiertas.\n` : ''}
${effectiveInstruction ? `INSTRUCCIÓN ESPECÍFICA DEL ESTUDIANTE:\n"${effectiveInstruction}"\n` : ''}

IDIOMA DE SALIDA: ${language === 'en' ? 'Inglés' : 'Español'}.`;

    // 5. Inferencia con Gemini 3.1 Flash-Lite, una llamada por foto (hasta 4 a la vez)
    const PHOTO_CONCURRENCY = 4;
    // Modo "cubrir todo el texto": lista de datos de la foto (si falla, se genera de la forma normal)
    const extractPhotoFacts = async (img: (typeof sortedImages)[number]): Promise<string[]> => {
      try {
        const res = await ai.models.generateContent({
          model: GEMINI_MODEL,
          contents: [
            { inlineData: { data: img.base64Data, mimeType: img.mimeType } },
            {
              text: `Lee esta foto de apuntes de arriba abajo y enumera TODOS los datos evaluables que contiene, sin saltarte ninguno:
- cada definición y cada término destacado (negrita, subrayado, color),
- cada elemento de cada lista o clasificación, con su explicación (si una lista tiene 5 elementos, son 5 datos),
- cada causa y efecto, ejemplo, fecha, cifra o fórmula.
Escribe cada dato como una frase breve y fiel al texto de la foto. No añadas nada que no esté escrito.
Ignora tachones, notas personales y garabatos. Si el texto empieza o acaba cortado, incluye lo que se pueda entender.
Idioma: ${language === 'en' ? 'inglés' : 'español'}.`,
            },
          ],
          config: {
            temperature: 0.1,
            responseMimeType: 'application/json',
            responseSchema: photoFactsSchema,
          },
        });
        const parsed = JSON.parse(res.text?.trim() || '{}') as { facts?: unknown };
        return Array.isArray(parsed.facts)
          ? parsed.facts
              .map((x) => String(x).trim())
              .filter((x) => x.length > 0)
              .slice(0, MAX_FACTS_PER_PHOTO)
          : [];
      } catch (err) {
        console.warn('[Fotos] No se pudo listar los datos de la foto; se genera de la forma normal.', err);
        return [];
      }
    };

    const processPhoto = async (index: number): Promise<GeneratedCard[]> => {
      const img = sortedImages[index];
      let photoPrompt = systemPromptText.replace(
        '__PHOTO_LABEL__',
        `foto ${index + 1} de ${sortedImages.length}`
      );
      if (isExhaustive) {
        const facts = await extractPhotoFacts(img);
        if (facts.length > 0) {
          photoPrompt = photoPrompt.replace(
            'Genera TODAS las tarjetas que dé esta foto (normalmente entre 3 y 10), una por cada dato evaluable distinto, de alta calidad pedagógica.',
            'Genera EXACTAMENTE UNA tarjeta por cada dato de la LISTA DE DATOS A CUBRIR que va al final, sin saltarte ninguno, de alta calidad pedagógica.'
          );
          photoPrompt += `\n\nLISTA DE DATOS A CUBRIR (${facts.length} datos; una tarjeta por cada uno, en este orden):\n${facts
            .map((fact, i) => `${i + 1}. ${fact}`)
            .join('\n')}`;
        }
      }
      const response = await ai.models.generateContent({
        model: GEMINI_MODEL,
        contents: [
          { inlineData: { data: img.base64Data, mimeType: img.mimeType } },
          { text: photoPrompt },
        ],
        config: {
          temperature: 0.1,
          responseMimeType: 'application/json',
          responseSchema: flashcardSchema,
        },
      });
      const responseText = response.text?.trim() || '';
      if (!responseText) {
        throw new Error('Gemini no retornó contenido en la respuesta.');
      }
      const parsedPhoto = JSON.parse(responseText) as { cards?: GeneratedCard[] };
      return parsedPhoto.cards || [];
    };

    const candidateCards: GeneratedCard[] = [];
    const photoBuckets: { index: number; cards: GeneratedCard[]; skipped: number }[] = [];
    const firstPhotoSkip = Math.max(0, Math.floor(Number(photoCardSkip) || 0));
    let processedUntil = photoStart; // primera foto aún no vista
    for (let w = photoStart; w < sortedImages.length; w += PHOTO_CONCURRENCY) {
      if (candidateCards.length >= cardCount) break;
      if (Date.now() - startedAt > 110_000) {
        console.log('[Fotos] Se para el lote por tiempo; el siguiente clic sigue donde se quedó.');
        break;
      }
      const waveIdx: number[] = [];
      for (let k = w; k < Math.min(sortedImages.length, w + PHOTO_CONCURRENCY); k++) waveIdx.push(k);
      const results = await Promise.allSettled(waveIdx.map((k) => processPhoto(k)));
      const firstFailed = results.findIndex((r) => r.status !== 'fulfilled');
      results.forEach((r, j) => {
        if (firstFailed !== -1 && j >= firstFailed) return; // lo que va tras un fallo se repite en el siguiente lote
        if (r.status === 'fulfilled') {
          const index = waveIdx[j];
          // Si la foto se cortó en la generación anterior, se quitan las tarjetas que ya se entregaron
          const skipped = index === photoStart ? firstPhotoSkip : 0;
          const cards = skipped > 0 ? r.value.slice(skipped) : r.value;
          photoBuckets.push({ index, cards, skipped });
          candidateCards.push(...cards);
        }
      });
      if (firstFailed !== -1) {
        console.warn(`[Fotos] Falló la foto ${waveIdx[firstFailed] + 1}:`, (results[firstFailed] as PromiseRejectedResult).reason);
        processedUntil = waveIdx[firstFailed];
        break;
      }
      processedUntil = waveIdx[waveIdx.length - 1] + 1;
    }
    // Tope exacto (como en teórico y práctico): como mucho las tarjetas pedidas, en el orden de las fotos.
    // Si una foto se queda a medias, la siguiente generación sigue desde esa foto y salta lo ya entregado.
    let nextPhotoCardSkip = 0;
    if (!isDocenteMode && candidateCards.length > cardCount) {
      const kept: GeneratedCard[] = [];
      for (const bucket of photoBuckets) {
        const room = cardCount - kept.length;
        if (room <= 0) {
          processedUntil = bucket.index;
          nextPhotoCardSkip = bucket.skipped;
          break;
        }
        if (bucket.cards.length > room) {
          kept.push(...bucket.cards.slice(0, room));
          processedUntil = bucket.index;
          nextPhotoCardSkip = bucket.skipped + room;
          break;
        }
        kept.push(...bucket.cards);
      }
      console.log(`[Fotos] Tope de ${cardCount} tarjetas alcanzado; la siguiente generación sigue en la foto ${processedUntil + 1}.`);
      candidateCards.splice(0, candidateCards.length, ...kept);
    }
    const nextPhotoIndex = processedUntil < sortedImages.length ? processedUntil : null;
    const photoProgress = {
      nextPhotoIndex,
      totalPhotos: sortedImages.length,
      nextPhotoCardSkip: nextPhotoIndex !== null ? nextPhotoCardSkip : 0,
    };

    if (candidateCards.length === 0) {
      return {
        success: false,
        error:
          nextPhotoIndex !== null && processedUntil > photoStart
            ? `No han salido tarjetas de las fotos ${photoStart + 1} a ${processedUntil}. Vuelve a generar para seguir con el resto. No se ha gastado ninguna generación.`
            : processedUntil === photoStart
              ? 'La IA no pudo leer esta foto. Vuelve a intentarlo en un momento. No se ha gastado ninguna generación.'
              : 'No se pudieron extraer conceptos legibles de las fotos proporcionadas. Asegúrate de que las fotos tengan buena iluminación y enfoque.',
        cards: [],
        ...photoProgress,
      };
    }
    const isDocentePhotos = isDocenteMode;
    // Por fotos se entregan todas las tarjetas del lote (salvo en modo docente, que es exacto)
    const photoSliceCount = isDocentePhotos ? cardCount : Math.min(cardCount, Math.max(1, candidateCards.length));

    // 6. Deduplicación con tarjetas existentes en el mazo
    const { uniqueCards, duplicateCount } = await deduplicateCandidateCards({
      candidateCards,
      existingCards,
      apiKey,
      similarityThreshold: 0.85,
      targetCount: photoSliceCount,
    });

    const processedCards = processGeneratedCards(uniqueCards, photoSliceCount, cardFormat);

    const notesMetrics = {
      source: 'fotos',
      format: cardFormat,
      requested: cardCount,
      photos: images.length,
      candidates: candidateCards.length,
      duplicatesRemoved: duplicateCount,
      existingInDeck: existingCards.length,
    };

    // Nunca se cobra una generación que no entrega tarjetas
    if (processedCards.length === 0) {
      console.log(`[GEN_METRICS] ${JSON.stringify({ ...notesMetrics, delivered: 0, stopReason: 'no_cards' })}`);
      return {
        success: false,
        core_exhausted: true,
        error:
          nextPhotoIndex !== null
            ? 'No han salido tarjetas nuevas en estas fotos: ya estaban en el mazo. Vuelve a generar para seguir con el resto. No se ha gastado ninguna generación.'
            : 'No han salido tarjetas nuevas: lo que hay en estas fotos ya estaba en el mazo. No se ha gastado ninguna generación.',
        cards: [],
        ...photoProgress,
      };
    }

    console.log(`[GEN_METRICS] ${JSON.stringify({ ...notesMetrics, delivered: processedCards.length, stopReason: 'completed' })}`);

    // 6. Inserción directa en la base de datos Supabase (cards table)
    const initialFSRS = createInitialCardValues();
    const cardsToInsert = processedCards.map((card) => {
      const resolvedFormat: CardFormat =
        card.cardFormat || (card.cardType === 'cloze' ? 'cloze' : 'basic');
      return {
        deck_id: deckId,
        front: card.front.trim(),
        back: card.back.trim(),
        card_type: card.cardType || (card.cardFormat === 'cloze' ? 'cloze' : 'basic'),
        card_format: resolvedFormat,
        cardFormat: resolvedFormat,
        due: initialFSRS.due,
        stability: initialFSRS.stability,
        difficulty: initialFSRS.difficulty,
        state: initialFSRS.state,
        reps: initialFSRS.reps,
        lapses: initialFSRS.lapses,
        last_review: null,
      };
    });

    if (cardsToInsert.length > 0) {
      const { error: insertErr } = await dbClient
        .from('cards')
        .insert(cardsToInsert);

      if (insertErr) {
        console.error('Error al insertar flashcards en Supabase:', insertErr);
        throw insertErr;
      }
    }

    // 7. Registro de uso de cuota en api_limits y device_limits
    await dbClient.rpc('increment_api_generation', {
      p_user_id: resolvedUserId,
      p_device_id: deviceId || null,
      p_is_admin_email: isUserAdmin,
      p_is_test_device: isDeviceTest,
    });

    const isExhausted = nextPhotoIndex === null;

    return {
      success: true,
      cards: processedCards,
      core_exhausted: isExhausted,
      ...photoProgress,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error al procesar notas';
    console.error('[generateCardsFromNotesAction] Error:', err);
    return {
      success: false,
      error: message,
      cards: [],
    };
  }
}
