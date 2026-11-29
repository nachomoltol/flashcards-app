# AUDITORÍA ÍNTEGRA: INTERVALOS DE REPASO, POSIBLES DUPLICADOS, INCONGRUENCIAS Y MEJORAS EN FLASHMENTE

> **Modo de ejecución:** Estrictamente de solo lectura (0 modificaciones de código, prompts, esquemas o configuraciones; 0 commits).  
> **Fecha de auditoría:** 29 de noviembre de 2026  
> **Repositorio auditado:** `flashcards-app` (rama `main`, HEAD `76215d1`)  
> **Alcance:** Motor FSRS y colas de estudio (`/study/[deckId]`, `/study/combined`, `useCardStore`, `useDeckStore`, `useSettingsStore`, `usePanicStore`), deduplicación y generación IA (`cardDeduplication.ts`, `generateCards.ts`, `generateCardsFromNotes.ts`), Tutor Socrático (`socraticTutor.ts`), Guías/PDF (`generateDeckSummary.ts`, `getDeckForPrint.ts`, `PrintExamSheet.tsx`), Cuotas (`quotaGuard.ts`, `getUserLimits.ts`) y Vista de Tarjeta (`FormattedCardView.tsx`).

---

## RESUMEN EJECUTIVO

La auditoría en profundidad sobre el código real de Flashmente revela una base arquitectónica muy madura en varios frentes (cuotas unificadas con escudo `device_limits`, cumplimiento Apple 3.1.1, impresión segura con tokens HMAC, Modo Docente bien encapsulado y un motor FSRS v5 cuidadosamente adaptado). Sin embargo, el análisis línea por línea identifica **causas técnicas exactas y verificables** detrás de tres síntomas clave que percibe el usuario:

1. **Reaparición temprana o inconsistente de tarjetas en el repaso:** No se debe a un único fallo, sino a la combinación de:
   - Un bug real en `useDeckStore.ts` que **omite `last_review`** al consultar tarjetas, desactivando la guarda de descanso nocturno de 18h en el panel de mazos (`dueCount`) respecto a la sesión de estudio.
   - **Fallos silenciosos de guardado** en `handleRate` / `handleCustomDaysSelect` (si falla la red o el token, la UI avanza igual sin guardar el nuevo `due` y la tarjeta reaparece al volver a entrar).
   - **Falta de bloqueo anti-doble-tap** en `handleRate` (salta tarjetas y duplica logs en `reviews`).
   - **Pasos intradía (`10m` en Fallo, `3h` en Difícil para nuevas)** y reencolado en la misma sesión, más una confusión visual de `formatInterval` (`19h` en vez de `1d`).
   - Un **bug de control de flujo (`return` faltante)** en `applyShortTermGraduationSafeguards` que dispara tarjetas recién olvidadas (`Relearning + Good`) hasta **12 días** si tenían `reps >= 5`, rompiendo la curva de reaprendizaje.
2. **Duplicados o preguntas casi idénticas que simulan reaparición prematura:**
   - **Paso 1 (intra-lote) no ejecuta embeddings vectoriales**; cuando un mazo es nuevo (`existingCards.length === 0`) o dentro de un mismo lote de 20-30 tarjetas, los duplicados parafraseados escapan sin filtro semántico.
   - El **Concurrent Batching paralelo (`targetCount >= 20`)** ejecuta 2 llamadas sin visibilidad mutua y mantiene un **sesgo médico hardcodeado** (*etiología/fisiopatología* vs *diagnóstico/tratamiento*) en generación por tema.
   - En mazos grandes y **Modo Exhaustivo**, el historial vectorial está recortado a las últimas 80 filas **sin `.order(...)` en SQL**, el prompt a las últimas 18 tarjetas y el umbral semántico se relaja hasta **`0.97`**, anulando de facto la detección de paráfrasis.
   - En **fotos de apuntes manuscritos**, no se inyecta el historial previo al prompt de Gemini.
3. **Funcionalidad "Elegir días hasta el próximo repaso":**
   - **Ya existe implementada a nivel de motor, store y UI** (`scheduleCustomDaysReviewWithLog`, `recordCustomDaysReview`, botón `📅 Elegir días...` en `/study/[deckId]` y `/study/combined`), pero presenta **flecos concretos** (sin claves i18n en `en.json`/`es.json`, sin control de error en red, desajuste menor de rating sintético en el resumen de sesión, tope inconsistente `3650` vs `36500` vs `maximum_interval`, y exposición solo tras revelar).

---

## 1. PROGRAMACIÓN DE REPASO Y REAPARICIÓN TEMPRANA DE TARJETAS

### 1.1. Cómo funciona hoy el motor de programación
- **Motor base (`src/lib/fsrs/scheduler.ts`):** Utiliza `ts-fsrs` v5 con pesos iniciales propios (`w[1] = 1.0`, `w[2] = 2.3`, `w[3] = 4.5`), `learning_steps: ['10m']`, `relearning_steps: ['10m']`, `enable_fuzz: true` y saneamiento de `request_retention` en `[0.70, 0.97]`.
- **Anclaje de días naturales (`getScheduledDayAnchor`, L98-114):** Ancla vencimientos en días a las **04:00 AM hora local** del día correspondiente, imponiendo un mínimo real de `(addDays * 24 - 6)` horas (mínimo 18h para 1 día).
- **Criterio de elegibilidad (`isCardDueForStudy`, L146-191):**
  - Nuevas (`state === 0 && reps === 0`): siempre elegibles.
  - Aprendizaje / Reaprendizaje (`state === 1 || 3`): `due <= now`.
  - Repaso en días (`state === 2`): `due <= now`, o `due <= 23:59:59.999` local **siempre que hayan pasado $\ge 18$ horas desde `last_review`**.
- **Orden y mezcla de cola (`sortStudyQueuePrioritizingReviews`, L274-303 y `roundRobin.ts`):** Prioriza repasos frescos (estudiados ayer/hoy) sobre remanente antiguo (`compareDueReviewsFreshFirst`) e intercala en proporción **3 repasos : 1 nueva**. En `/study/combined`, aplica Round-Robin por mazo.

### 1.2. Causas concretas por las que una tarjeta reaparece antes de lo esperado

| # | Causa detectada | Evidencia exacta en código | Impacto percibido por el usuario |
|---|---|---|---|
| **1** | **Omisión de `last_review` en `useDeckStore.ts`** | `src/stores/useDeckStore.ts` L48, L103, L151: `.select('*, cards(id, due, state, reps)')` NO trae `last_review`. | El panel de mazos ignora el freno nocturno de 18h de `isCardDueForStudy` (L178) y marca tarjetas como "pendientes hoy" a la mañana siguiente, pero al entrar en `/study/[deckId]` (`select('*')`) la cola difiere o marca Zero Inbox. |
| **2** | **Fallo silencioso al persistir el repaso en Supabase** | `src/app/(dashboard)/study/[deckId]/page.tsx` L209-248 y `study/combined/page.tsx` L225-268: si `recordReview()` o `recordCustomDaysReview()` retornan `null` (red caída, token expirado, móvil en segundo plano), la UI avanza `currentIndex + 1` sin avisar. | El usuario cree haber repasado 10 tarjetas, pero su `due` jamás se guardó en Supabase. Al reentrar al mazo, **todas reaparecen de inmediato**. |
| **3** | **Falta de mutex/bloqueo en `handleRate`** | `study/[deckId]/page.tsx` L200 y `study/combined/page.tsx` L216: no existe flag `isSubmittingRate` (a diferencia de `isApplyingCustomDays`). | Un doble tap táctil o pulsación rápida de teclado ejecuta 2 veces `handleRate` en paralelo, duplica inserciones en `reviews` y salta una tarjeta (`currentIndex + 2`) sin mostrarla; esa tarjeta saltada reaparece al volver a abrir el mazo. |
| **4** | **Pasos intradía (`10m` / `3h`) y reencolado en sesión** | `scheduler.ts` L74-75 (`10m`), L323 (`New + Hard = +3h`); `study/[deckId]/page.tsx` L231 (`Again` reencola si `remainingAhead >= 4 && priorRequeues < 1`). | - En una sesión larga, fallar una tarjeta la devuelve al final de la **misma sesión** tras pocos minutos.<br>- En sesión corta (`remainingAhead < 4`), muestra "Sesión completada", pero 10 minutos después reaparece como pendiente.<br>- Pulsar "Difícil" en una tarjeta nueva la programa a **+3 horas el mismo día**; si el usuario vuelve por la tarde, reaparece ese mismo día. |
| **5** | **Etiqueta visual engañosa en `formatInterval` vs `04:00 AM`** | `study/[deckId]/page.tsx` L32-35 y `combined/page.tsx` L39-40: si `diffHours < 24`, muestra `${diffHours}h`. | Si el usuario estudia a las 09:00 AM y `getScheduledDayAnchor(now, 1)` ancla mañana a las 04:00 AM (`19h` de diferencia), el botón muestra **`19h`** en vez de **`1d`**, generando sensación de intervalo más corto que un día. |
| **6** | **Fuzz aleatorio distinto entre preview y guardado** | `study/[deckId]/page.tsx` L167 (`previewNextIntervals` con `enable_fuzz: true`) vs `useCardStore.ts` L290 (`scheduleReviewWithLog` con otra tirada de fuzz). | El intervalo previsualizado en el botón puede diferir del realmente persistido en Supabase (ej. mostrar `5d` y guardar `4d`), además de que `nextIntervals` usa el `Date.now()` del render inicial. |
| **7** | **Bug de `return;` faltante en graduación desde `Relearning`** | `scheduler.ts` L320-391 vs L396-462: `rating === 2` en `Learning/Relearning` hace `return;` (L339 -> 1 día), pero `rating === 3 (Good)` y `rating === 4 (Easy)` **NO retornan** y caen en el bloque de `State.Review` (L396). | Si una tarjeta madura (`reps >= 5`) se falla (`Again`) y 10m después se acierta con `Good`, cae en `nextReps >= 5` (L457) y salta forzosamente a **12 días** (`minAllowedDays = 12`) en lugar de 1 día, rompiendo la coherencia frente a `Hard` (1 día) y frente a la consolidación tras un olvido. |
| **8** | **Límite de 1.000 filas de PostgREST sin paginar** | `useCardStore.ts` L76 (`fetchCardsByDeck`) y L112 (`fetchCardsByDecks`) sin `.range()` ni paginación. | En mazos masivos o sesiones combinadas de >1.000 tarjetas, las tarjetas más antiguas quedan cortadas y luego aparecen en bloque al vaciar las primeras. |

---

## 2. DETECCIÓN DE PREGUNTAS REPETIDAS O CASI DUPLICADAS

### 2.1. Qué hace bien el deduplicador actual (`src/lib/cardDeduplication.ts`)
- Normalización cuidada de texto y unidades científicas (`kcal -> calorias`, `mg/dl`, `%`, limpieza de `Explicación:` y prefijos `a)-d)`).
- Reglas específicas para **Verdadero/Falso** que detectan polaridad similar o invertida sobre el mismo hecho.
- Protección inteligente contra falsos positivos en tablas/esquemas (`hasDistinctEvaluatedSubject` y `hasDistinctEvaluatedFact`), evitando destruir preguntas sobre variables distintas con el mismo encabezamiento (*Stem Collision*).

### 2.2. Grietas reales por las que se cuelan duplicados (simulando reaparición temprana)

1. **Ausencia total de embeddings vectoriales en la deduplicación intra-lote (`cardDeduplication.ts` L424-578 y L760-854):**
   - **Paso 1** (intra-lote) solo aplica similitud léxica (Jaccard/Containment).
   - Cuando el mazo está vacío (`existingCards.length === 0`, la 1.ª generación del usuario), la línea **571 retorna inmediatamente** sin llamar jamás a `gemini-embedding-001`.
   - Incluso cuando sí hay tarjetas previas en BD, **Paso 3** únicamente compara `candidateVectors[i]` contra `existingVectors[j]`, **nunca `candidateVectors[i]` contra `candidateVectors[k]`**.
   - **Efecto:** Dos preguntas generadas en la misma tirada que preguntan lo mismo con sinónimos o distinta construcción sintáctica pasan sin ser detectadas, apareciendo luego en la misma sesión de estudio como si la app repitiera preguntas.

2. **Concurrent Batching paralelo sin visibilidad mutua + sesgo médico hardcodeado (`generateCards.ts` L1755-1841 y L3804-3865):**
   - Cuando el usuario solicita `targetCount >= 20` tarjetas desde un tema/texto, `generateCardsAction` lanza **2 peticiones simultáneas** (`Promise.allSettled`) que no conocen lo que genera la otra mitad.
   - Además, los prompts de partición están **hardcodeados a medicina**:
     - Lote 1 (L1775): `"DEFINICIÓN, ETIOLOGÍA, MECANISMOS FISIOPATOLÓGICOS Y CONCEPTOS FUNDAMENTALES"`
     - Lote 2 (L1791): `"DIAGNÓSTICO, TRATAMIENTO, CRITERIOS CLÍNICOS, CASOS ESPECIALES Y EXCEPCIONES"`
   - En asignaturas no médicas (Derecho, Historia, Informática, Idiomas), ambos lotes tienden a solaparse en conceptos generales y, al no haber embeddings intra-lote, se cuelan gemelas parafraseadas.

3. **Ventana ciega en mazos grandes y Modo Exhaustivo (`cardDeduplication.ts` L740 + `generateCards.ts` L788, L2760, L3452):**
   - `fetchExistingCardsHistory` consulta `cards` **sin `.order(...)`**; en PostgreSQL, cada `UPDATE` de FSRS mueve la fila al final del heap, por lo que el orden devuelto es arbitrario.
   - Paso 3 recorta el historial a `existingCards.slice(-80)`. En mazos exhaustivos (>80 tarjetas, habituales con 4-10 páginas de PDF), las tarjetas fuera de esa ventana arbitraria quedan **totalmente desprotegidas frente a duplicados semánticos**.
   - Adicionalmente, en el bucle página a página de PDF/DOCX en Modo Exhaustivo, al prompt de Gemini solo se le pasan las últimas **18 tarjetas** (`accumulatedHistory.slice(-18)`). Si páginas posteriores recapitulan conceptos de páginas iniciales, Gemini vuelve a generarlos.

4. **Umbral semántico `0.97` en Modo Exhaustivo/Focus (`cardDeduplication.ts` L404-408, L814-827):**
   - El umbral base sube de `0.88` a `0.94` en Exhaustivo/Focus.
   - Si `distinctSubject || distinctFact` es `true` —lo cual se activa en cuanto exista **una única palabra sustantiva distinta en cada tarjeta** (ej. `"deficiencia"` vs `"carencia"`, `"hígado"` vs `"hepático"`)— la línea 826 eleva `effectiveThreshold` a **`0.97`**.
   - Con `gemini-embedding-001`, paráfrasis claras del mismo hecho suelen puntuar entre `0.83` y `0.92`, casi nunca `>= 0.97`. En la práctica, esto neutraliza la barrera vectorial en Modo Exhaustivo.

5. **Doble ejecución redundante de embeddings en PDF/DOCX (`generateCards.ts` L2916 + L2956 y L3638 + L3678):**
   - Dentro del `while` por página se invoca `deduplicateCandidateCards` pasando `apiKey` (pese a que el log dice `"Gatekeeper léxico"`), disparando embeddings en cada página.
   - Al salir del `while`, se vuelve a invocar `deduplicateCandidateCards` con `apiKey` sobre `tarjetasAcumuladas` vs `existingCards`. Esto duplica llamadas y latencia sin añadir deduplicación vectorial intra-lote.

6. **Apuntes manuscritos sin memoria previa en prompt (`generateCardsFromNotes.ts` L496-578):**
   - `generateCardsFromNotesAction` no consulta las tarjetas existentes antes de invocar a Gemini (el prompt no recibe `coveredTopics`), por lo que si el usuario sube una segunda tanda de fotos del mismo tema/cuaderno, Gemini tiende a repetir conceptos base.
   - Además, ejecuta `deduplicateCandidateCards` **antes** de `processGeneratedCards` (cuando los campos `front`/`back` de opción múltiple aún no han sido normalizados y ensamblados).

---

## 3. AUDITORÍA GENERAL DEL SISTEMA: QUÉ FUNCIONA BIEN VS. QUÉ FLOJEA O TIENE INCONGRUENCIAS

### 3.1. Puntos sólidos que funcionan bien
- **Arquitectura multiplataforma y cumplimiento Apple App Store:** Despliegue Hosted Remote Server en Vercel (`flashmente.com`) consumido por Android (Google Play) e iOS (App Store v1.0 Build 7), con aislamiento estricto de Stripe/precios externos bajo `isNativeIOS`, safe-area insets (`viewport-fit: cover`, `pb-safe`, `SceneDelegate.swift` adaptativo claro/oscuro) y CI independiente en `main` (`ci-main.yml`) e iOS (`ios-build.yml`).
- **Control de cuotas y escudo anti-abuso:** Alineación consistente en UI, acciones y RPCs SQL (`Free: 20 gen/mes`, `PRO: 100 gen/mes`, `Guías: 3/mes con anuncio`, `Tutor: 3 gratis/mes + ilimitado con anuncios`), respaldado por `device_limits` y bypass limpio para admins/test devices.
- **Impresión y exportación PDF segura:** Tokens HMAC-SHA256 de 20 min (`src/lib/printToken.ts`, `getDeckForPrint.ts`), diferenciación de `mode=exam` y `mode=guide` para Safari externo iOS y saneamiento robusto de huecos Cloze y veredictos en `PrintExamSheet.tsx`.
- **Pipeline pedagógico y Modo Docente:** Extracción página a página con inventario factual previo, clasificación de páginas (`standard_content` / `catalog_table_only` / `review_or_case_exercises`), aleatorización Fisher-Yates de opciones y preservación íntegra del Modo Docente (`buildDidacticModeDirective`, `partitionPagesIntoChunks`, `getDidacticFormatSection`).
- **Modos de estudio complementarios:** Modo Pánico 100% en memoria (`usePanicStore`) sin contaminar FSRS, Modo Examen móvil corregido (`100dvh`, `pb-safe`, barra inferior compacta), e i18n completa en `/stats`.
- **Privacidad y eficiencia en fotos manuscritas:** Compresión cliente a 1600px JPEG 0.75 (`compressNoteImage`) y envío efímero en RAM sin ocupar Supabase Storage.

### 3.2. Qué flojea o presenta incongruencias / fallos

| Área | Incongruencia / fallo detectado | Evidencia | Severidad |
|---|---|---|---|
| **Vista de Tarjeta (Cloze)** | En `FormattedCardView.tsx` (L148-160), cuando el formato es `cloze` con notación `[...]` y el usuario revela la respuesta (`isRevealed = true`), devuelve `null`, haciendo **desaparecer el hueco** del enunciado y dejando dos palabras pegadas con frase rota. | `FormattedCardView.tsx` L159 | Alta (UX) |
| **Vista de Tarjeta (Selección MC)** | `selectedOption` solo se reinicia cuando cambia `front` (`useEffect(..., [front])`), no `cardId`. Si dos tarjetas tienen el mismo anverso o una tarjeta fallada se reencola seguidamente, puede arrastrar estado visual. | `FormattedCardView.tsx` L276-278 | Baja |
| **Estudio Combinado (Práctica libre)** | `fetchCardsByDecks(deckIds)` carga por defecto `onlyDue = true` (solo vencidas hoy). Al pulsar **"Práctica libre (sin alterar intervalos)"** en la pantalla final, `setQueue(allCards)` solo repite las vencidas de hoy (o nada si había 0 vencidas), contradiciendo el tooltip `"Repasa todas las tarjetas seleccionadas"`. | `study/combined/page.tsx` L155, L723 y `useCardStore.ts` L103-119 | Media-Alta |
| **Persistencia y Cuota en Generación** | `generateCardsAction`, `generateCardsFromDocumentAction` y `generateCardsFromUrlAction` descuentan la cuota en servidor (`recordApiUsage`) **antes** de que el cliente guarde las tarjetas con `createCardsBatch`. Si el móvil pierde red o se cierra tras una generación larga, el usuario pierde el crédito y todas las tarjetas. En cambio `generateCardsFromNotesAction` sí inserta en servidor antes de cobrar cuota. | `generateCards.ts` L1988, L4510 vs `DocumentUploader.tsx` L793 vs `generateCardsFromNotes.ts` L603-619 | Alta |
| **Autenticación en Server Actions (Capacitor)** | `generateCards.ts` (`resolveUserId`) no acepta `accessToken` desde `DocumentUploader` ni `decks/[id]/page.tsx`. Y `socraticTutor.ts` (L160) usa el cliente anon `supabase` en su fallback `.from('api_limits')`, que fallaría bajo RLS si no hay cookies en WebView. | `generateCards.ts` L1326, `socraticTutor.ts` L120, L160 | Media |
| **Latencia en cada repaso** | `recordReview` y `recordCustomDaysReview` llaman a `await supabase.auth.getUser()` (petición de red) en **cada calificación individual**, solo para obtener `currentUser.id` que ya existe en `useAuthStore`. | `useCardStore.ts` L313, L369 | Media (Rendimiento) |
| **i18n incompleta en estudio** | Las claves `study.custom_days_*` y `study.free_practice_*` usadas en `/study/[deckId]` y `/study/combined` no existen en `es.json` ni `en.json`: en inglés se muestran en español. | `study/[deckId]/page.tsx` L703-707, L1085-1154 vs `src/locales/en.json` | Media |
| **Rating sintético en resumen de sesión** | `handleCustomDaysSelect` empuja siempre `{ rating: 3 }` a `sessionReviews`, mientras que `scheduleCustomDaysReviewWithLog` guarda en Supabase `rating: 2 | 3 | 4` según los días elegidos. | `study/[deckId]/page.tsx` L275 vs `scheduler.ts` L657 | Baja |
| **Permiso de impresión de guía (Free)** | `createPrintGrantAction(deckId, 'guide')` verifica `guides_unlocked_this_month > 0` a nivel global de cuenta y no si la guía de **ese `deckId` concreto** fue desbloqueada. | `getDeckForPrint.ts` L188 | Baja |
| **Desfase documental de modelo IA** | `FICHA_TECNICA.md` indica `gemini-2.5-flash`, mientras que `src/lib/aiConfig.ts` fija `gemini-3.1-flash-lite` como modelo único de plataforma. | `FICHA_TECNICA.md` vs `src/lib/aiConfig.ts` L8 | Baja |
| **Modo offline FSRS** | No existe cola local (IndexedDB) para diferir mutaciones de `cards`/`reviews` si el usuario estudia sin cobertura (ej. metro/avión). | `useCardStore.ts` L293-323 | Media |

---

## 4. VIABILIDAD DE "ELEGIR DÍAS HASTA EL PRÓXIMO REPASO" Y PROPUESTAS DE MEJORA

### 4.1. Evaluación técnica: ¿Cómo encaja "Elegir días" en el sistema actual?
**Hallazgo clave:** La capacidad de elegir puntualmente cuántos días deben pasar hasta volver a ver una tarjeta **ya está construida y operativa** en la base de código actual:
- **Motor (`src/lib/fsrs/scheduler.ts`, L641-679):** `scheduleCustomDaysReviewWithLog(card, customDays)` fija `due = getScheduledDayAnchor(now, safeDays)`, `stability = safeDays`, `state = State.Review`, `reps + 1` y genera un `reviewLog` coherente.
- **Store (`src/stores/useCardStore.ts`, L346-399):** `recordCustomDaysReview(card, days)` persiste la tarjeta y el log en Supabase.
- **Interfaz (`/study/[deckId]` L1080-1155 y `/study/combined`):** Botón `📅 Elegir días...` debajo de los 4 botones FSRS con accesos rápidos `[1, 2, 3, 5, 7, 14, 30]` e input numérico manual.

**Ventajas del enfoque actual:**
- No requiere nuevas columnas en Supabase (reutiliza limpiamente `due`, `stability`, `state`, `reps` y `reviews`).
- Mantiene intactas las estadísticas de `/stats`, la racha diaria y el descanso nocturno de 18h.
- Da control real a opositores y estudiantes que preparan exámenes en fechas concretas o desean apartar tarjetas ya dominadas sin pelear con el algoritmo.

**Riesgos y puntos pendientes para dejar la funcionalidad redonda:**
1. **Regresión o salto brusco en la siguiente revisión FSRS:** Si un usuario programa manualmente `1d` en una tarjeta madura (`reps >= 5`), al responderla `Good` al día siguiente el bug de `applyShortTermGraduationSafeguards` (`minAllowedDays = Math.max(12, prevStability + 2)`) la hará saltar a 12 días. Conviene que la progresión respete `prevStability` real (`1d -> 2-3d`) y no imponga un suelo rígido de 12d por `reps` acumulado.
2. **Coherencia de tope máximo:** Unificar el límite entre UI (`max={3650}`), motor (`36500`) y la preferencia `settings.maximum_interval` (o advertir si se supera).
3. **Resiliencia e i18n:** Añadir las claves de traducción en `es.json` y `en.json`, alinear el `syntheticRating` en el resumen de sesión y evitar avanzar `currentIndex` si `recordCustomDaysReview` falla en red.
4. **Nuevos puntos de entrada de alto valor (opcionales y no intrusivos):**
   - **Acceso rápido desde el Tutor Socrático:** tras entender un fallo, ofrecer `"Volver a ver en: 1d / 2d / 3d"` además de continuar.
   - **Reprogramación puntual desde `/decks/[id]`:** poder posponer una tarjeta concreta N días desde la lista del mazo sin entrar a estudiarla.
   - **Preferencia de "Fecha de examen" por mazo o en `/settings` (fase posterior):** sin tocar el motor FSRS base, sugerir automáticamente un `maximum_interval` acorde a los días restantes hasta el examen.

---

### 4.2. Hoja de ruta de mejoras priorizada (por Impacto, Sencillez y Bajo Riesgo)

> Todas las propuestas preservan intactos el Modo Docente, el diseño/PDF actual y el control de consumo de tokens.

#### Prioridad P0 — Correcciones rápidas de máximo impacto y riesgo casi nulo
1. **Incluir `last_review` en `useDeckStore.ts` (`fetchDecks` y `fetchDeckById`):**
   - *Cambio:* `.select('*, cards(id, due, state, reps, last_review)')`.
   - *Beneficio:* Sincroniza al 100% el contador de pendientes del dashboard con la cola real de `/study`.
2. **Proteger `handleRate` y `handleCustomDaysSelect` contra fallos silenciosos y doble-tap:**
   - *Cambio:* Añadir lock `isSubmittingRate`, deshabilitar botones durante la petición y solo incrementar `currentIndex` si `result !== null` (mostrando aviso reintentable si hay error de red).
   - *Beneficio:* Erradica tarjetas que "reaparecen mágicamente" por fallos de guardado o saltos por doble toque.
3. **Corregir `return;` faltante en `applyShortTermGraduationSafeguards` (`scheduler.ts` L374 y L391):**
   - *Cambio:* Retornar explícitamente tras normalizar `Learning/Relearning` en `Good` y `Easy` (igual que ya hace `Hard` en L339), y suavizar el suelo de `nextReps >= 5` cuando `prevStability` es baja.
   - *Beneficio:* Evita saltos incoherentes de 10 minutos a 12 días tras fallar una tarjeta madura y hace totalmente predecible el comportamiento tras usar "Elegir días".
4. **Reparar Cloze `[...]` al revelar y reset por `cardId` en `FormattedCardView.tsx`:**
   - *Cambio:* En L159, en lugar de `return null`, renderizar un marcador discreto `[...]` (o el término resaltado si existe) para no romper la frase del anverso; cambiar `useEffect(..., [front])` a `[cardId, front]`.
   - *Beneficio:* Lectura limpia en tarjetas Cloze al revisar la respuesta.
5. **Completar claves i18n (`es.json` / `en.json`) y alinear `syntheticRating` en resumen de sesión:**
   - *Cambio:* Añadir `study.custom_days_*` y `study.free_practice_*` a ambos idiomas y usar `result.rating` / `syntheticRating` en `setSessionReviews`.

#### Prioridad P1 — Mejoras clave en deduplicación, calidad y coherencia UX
6. **Deduplicación vectorial intra-lote + eliminar doble llamada a embeddings (`cardDeduplication.ts` y `generateCards.ts`):**
   - *Cambio:*
     - Ejecutar embeddings entre candidatos del mismo lote (`candidateVectors[i]` vs `candidateVectors[k]`) incluso cuando `existingCards.length === 0`.
     - Quitar el segundo pase redundante en PDF/DOCX (ahorra llamadas API y tiempo).
     - Ordenar `fetchExistingCardsHistory` por `created_at DESC` y elevar la ventana vectorial (o cachear embeddings ligeros en sesión) ajustando el techo `0.97` de Exhaustivo a `0.92-0.93` cuando hay paráfrasis con misma respuesta o alta similitud semántica.
   - *Beneficio:* Reduce drásticamente duplicados parafraseados en lotes grandes y Modo Exhaustivo sin aumentar el coste de tokens de generación.
7. **Universalizar los prompts de Concurrent Batching en `generateCardsAction` (`generateCards.ts` L1775 y L1791):**
   - *Cambio:* Sustituir las referencias médicas hardcodeadas (*etiología, fisiopatología, diagnóstico, tratamiento*) por ejes universales (*Lote 1: Definiciones, fundamentos, estructuras y mecanismos*; *Lote 2: Clasificaciones, aplicaciones prácticas, comparaciones, límites y excepciones*).
   - *Beneficio:* Mejora la cobertura conceptual y reduce solapamientos en cualquier disciplina no médica con 0 tokens extra.
8. **Corregir "Práctica libre" en `/study/combined`:**
   - *Cambio:* Al pulsar "Práctica libre", cargar `await fetchCardsByDecks(deckIds, false)` para repasar todas las tarjetas de los mazos seleccionados (no solo las vencidas hoy).
9. **Coherencia visual de intervalos en botones FSRS (`formatInterval` y `previewNextIntervals`):**
   - *Cambio:* Formatear en días (`1d`, `2d`...) cualquier vencimiento anclado a un día futuro (`getScheduledDayAnchor`), y calcular el preview con `enable_fuzz: false` (o fuzz determinista por `card.id + reps`) para que el intervalo mostrado coincida exactamente con el guardado.
10. **Inyectar historial previo en `generateCardsFromNotes.ts` y deduplicar tras `processGeneratedCards`:**
    - *Cambio:* Consultar `cards` existentes antes de invocar Gemini para pasar `coveredTopics` al prompt OCR y ejecutar la deduplicación sobre tarjetas ya normalizadas.

#### Prioridad P2 — Evolución de robustez y rendimiento
11. **Unificar persistencia server-side antes de descontar cuota y eliminar `auth.getUser()` por tarjeta:**
    - *Cambio:* Persistir tarjetas en servidor antes de `recordApiUsage` (o devolver rollback/reintento seguro) en `generateCards.ts` igual que en `generateCardsFromNotes.ts`; leer `userId` desde `useAuthStore.getState().user?.id` en `useCardStore.recordReview` (con fallback a `getUser()` solo si falta).
    - *Beneficio:* Cero créditos perdidos por microcortes móviles y respuesta instantánea (~150-300ms más rápida) en cada tarjeta repasada.
12. **Paginación en `fetchCardsByDeck` / `fetchCardsByDecks` (>1.000 tarjetas) y cola offline IndexedDB:**
    - *Cambio:* Paginar con `.range()` en mazos grandes y encolar repasos offline en IndexedDB para sincronizarlos al volver la conexión.
13. **Expansión opcional de "Elegir días" y limpieza menor:**
    - *Cambio:* Ofrecer selector rápido de días al cerrar el Tutor Socrático y desde la lista de tarjetas de `/decks/[id]`; validar el desbloqueo por `deckId` en `createPrintGrantAction(..., 'guide')`; alinear `socraticTutor.ts` con cliente servidor autenticado y actualizar `FICHA_TECNICA.md` a `gemini-3.1-flash-lite`.
