# AUDITORÍA DE SOLO LECTURA: ORDEN DE OPCIONES X4 Y MEZCLA DE NUEVAS / REPASADAS

**Fecha:** 2026-12-03  
**Modo de ejecución:** Estrictamente de solo lectura (`0` modificaciones en código, base de datos, configuraciones o `git`)  
**Objetivo:** Verificar cómo se muestran, barajan y evalúan hoy las opciones en preguntas tipo test (`x4`) y cómo se ordenan/seleccionan las tarjetas al estudiar un mazo, proponiendo mejoras seguras sin alterar FSRS ni el Modo Docente.

---

## 1. OPCIONES X4 (`multiple_choice`): ORDEN ACTUAL Y EVALUACIÓN

### 1.1 Diagnóstico directo: **NO se barajan al estudiar, hacer examen ni en Modo Pánico**

- **Único momento en que hoy se barajan:** en el momento de **generar** la tarjeta con IA (`randomizeMultipleChoiceCard` en `src/lib/cardUtils.ts:110-294`), antes de guardarla en Supabase.
- Una vez guardada en la base de datos (`cards.front` con `a) ... b) ... c) ... d) ...` y `cards.back` empezando por la letra ganadora, ej. `c) Texto...`), **el orden de las 4 opciones queda fijo para siempre**.
- **Consecuencia en el aprendizaje:** cuando una tarjeta vuelve a salir (al fallarla con `Again`, en repasos posteriores, en Simulacro de Examen o en Modo Pánico), la respuesta correcta aparece **siempre en la misma posición y con la misma letra**, lo que favorece recordar la ubicación/letra en lugar del concepto.

### 1.2 Mapa exacto por vista (dónde se renderizan y cómo se evalúan)

| Vista / Módulo | Archivo y líneas | ¿Baraja opciones x4? | Cómo parsea y evalúa la respuesta correcta |
| :--- | :--- | :---: | :--- |
| **Estudio individual** (`/study/[deckId]`) | `src/components/cards/FormattedCardView.tsx` (`301-311`, `402-466`, `533-554`) + `study/[deckId]/page.tsx` (`962-977`, `1031-1036`) | **No** | `parseMultipleChoice(front)` mantiene el orden literal `a, b, c, d`. La respuesta correcta se extrae por regex de la letra inicial de `back`: `back.match(/^\s*([a-dA-D])[.)\]\-:]/)` (`correctKey === opt.key`). En el reverso muestra `Opción Correcta: ({correctKey})` y `parsedBack.verdict`. Al Tutor Socrático le pasa `parseMultipleChoice(currentCard.front).options` y `selectedOptionForTutor` (letra `opt.key`). |
| **Estudio combinado** (`/study/combined`) | `FormattedCardView.tsx` + `study/combined/page.tsx` (`1042`, `1097-1102`) | **No** | Exactamente igual que Estudio individual. |
| **Modo Pánico** (`/panic/[deckId]`) | `src/app/(dashboard)/panic/[deckId]/page.tsx` (`528-543`) -> `FormattedCardView.tsx` | **No** | Renderiza con `FormattedCardView`; baraja las *tarjetas* solo en el filtro `all` (`usePanicStore.ts:90-92`), nunca las opciones internas. |
| **Simulacro de Examen** (`/exam/[deckId]`) | `src/components/exam/ExamQuestionView.tsx` (`62-138`), `src/stores/useExamStore.ts` (`74-79`, `138`), `src/components/exam/ExamResultsView.tsx` (`380`, `441`) | **No** *(solo baraja el orden de preguntas)* | `ExamQuestionView` usa `parseMultipleChoice(card.front)` en orden fijo y guarda la letra en `answers[card.id]`. `evaluateObjectiveAnswer` (`useExamStore.ts:74-79`) compara esa letra contra `card.back.match(/^\s*([a-dA-D])[.)\]\-:]/)`. |
| **Impresión / Compartido** (`/print`, `/shared/[shareId]`) | `PrintExamSheet.tsx` y `shared/[shareId]/page.tsx` | **No** *(intencionado)* | Conviene mantenerlas fijas para que el examen impreso coincida con su hoja de soluciones. |

---

## 2. SELECCIÓN Y ORDEN DE TARJETAS AL INICIAR UNA SESIÓN DE ESTUDIO

### 2.1 Cómo se construye hoy la cola en un mazo individual (`study/[deckId]/page.tsx:125`)

La función `sortStudyQueuePrioritizingReviews` (`src/lib/fsrs/scheduler.ts:316-345`) hace 4 pasos deterministas:

1. **Filtrado de elegibles hoy (`isCardDueForStudy`, líneas `188-233`):**
   - Tarjetas **Nuevas** (`state === 0 && reps === 0`): siempre elegibles.
   - Tarjetas en **Aprendizaje / Reaprendizaje** (`state === 1 || 3`): elegibles si `due <= now`.
   - Tarjetas en **Repaso** (`state === 2`): elegibles si `due <= now`, o si vencen hoy (`due <= 23:59:59.999` hora local) y han pasado al menos **18 horas** desde `last_review`.
2. **Orden interno de repasos vencidos (`compareDueReviewsFreshFirst`, líneas `252-280`):**
   - Pone **primero** todas las tarjetas "frescas" (las estudiadas o vencidas desde ayer a las `00:00`, `aLast >= yesterdayStart || aDue >= yesterdayStart`) ordenadas por `due` ascendente.
   - Después coloca las vencidas más antiguas (remanente).
3. **Orden interno de tarjetas nuevas (`scheduler.ts:336-342`):**
   - Se ordenan **estrictamente por `created_at` ascendente** (de la primera creada a la última, sin ninguna mezcla).
4. **Mezcla de repasos y nuevas (`mixReviewsAndNewCards`, líneas `287-310` y `344`):**
   - Aplica un patrón fijo **`3:1` (3 repasos vencidos seguidos -> 1 nueva -> 3 repasos -> 1 nueva...)**, empezando siempre por 3 repasos ya vistos.

*(En **Estudio combinado**, `src/lib/fsrs/roundRobin.ts:95-149` usa exactamente las mismas reglas —`compareDueReviewsFreshFirst`, `newCards` por `created_at ASC` y patrón `3:1`— intercalando los mazos con Round-Robin).*

### 2.2 Por qué en un mazo grande se percibe repetición cuando se estudian pocas tarjetas al día

Si un mazo tiene **150–190 tarjetas** y el usuario estudia **8–15 tarjetas al día**:

1. **El patrón `3:1` reserva el 75% de la sesión a tarjetas ya vistas:**
   - En una sesión de **12 tarjetas**, las 3 primeras son siempre repasos ya vistos y en total solo aparecen **3 tarjetas nuevas** (en una sesión corta de 6 tarjetas, solo aparece **1 nueva**).
2. **Bucle sobre las mismas tarjetas recientes (`compareDueReviewsFreshFirst`):**
   - Al priorizar siempre al inicio las tarjetas estudiadas/vencidas ayer u hoy (`aLast >= yesterdayStart || aDue >= yesterdayStart`), si el usuario tiene 8–12 tarjetas recientes en ciclo corto (por ejemplo, marcadas con `Again` o `Hard` / 1–2 días), **ese mismo grupito vuelve a ocupar los primeros puestos de la cola al día siguiente**, desplazando tanto a las tarjetas nuevas como a los repasos vencidos de hace varios días.
3. **Orden rígido en tarjetas nuevas y en Práctica Libre:**
   - Las tarjetas nuevas salen siempre en el mismo bloque secuencial (`created_at ASC`).
   - Al pulsar **"Práctica libre (sin alterar intervalos)"** (`study/[deckId]/page.tsx:721`), la cola se carga como `setQueue(allCards)` (orden fijo `created_at DESC`), repitiendo siempre exactamente las mismas primeras tarjetas del mazo en el mismo orden.

---

## 3. PROPUESTA SEGURA (SIN ROMPER FSRS NI MODO DOCENTE)

### 3.1 Barajar opciones `x4` solo en presentación (cero cambios en BD ni en IA)

Crear un helper puro (por ejemplo `getShuffledMultipleChoice(front, back, seed)` en `src/lib/cardUtils.ts` o `FormattedCardView.tsx`):

1. **Semilla estable por sesión y turno (`seed`):**
   - En Estudio / Combinado / Pánico: `seed = "${sessionSeed}-${cardId}-${turn}"`. Así las opciones **no cambian al hacer re-render ni al pulsar "Mostrar respuesta"**, pero **sí cambian** en una nueva sesión o cuando la tarjeta vuelve a salir tras fallar con `Again`.
   - En Simulacro de Examen: generar un `examSeed` en `useExamStore.initExam`, de modo que si el alumno navega hacia atrás/adelante entre preguntas del mismo examen el orden de esa pregunta permanece estable, y cambia al iniciar un examen nuevo.
2. **Mapeo seguro `displayKey <-> originalKey`:**
   - Cada opción barajada conserva su `originalKey` (`a/b/c/d` original en BD) y recibe una `displayKey` visual secuencial (`a, b, c, d`).
   - La evaluación sigue comparando contra `originalKey` (por ejemplo, en `ExamQuestionView`, `selectAnswer(card.id, opt.originalKey)` mantiene `evaluateObjectiveAnswer` intacto y retrocompatible al 100%).
   - En `FormattedCardView`:
     - Marca verde/roja comprobando `opt.originalKey === correctOriginalKey`.
     - En el reverso, muestra el badge `"Opción Correcta: ({correctDisplayKey})"` y sustituye únicamente el prefijo de letra visual de `parsedBack.verdict` (ej. `"c) Mitocondria"` -> `"a) Mitocondria"`) sin modificar `explanation` ni la base de datos.
     - Al Tutor Socrático (`SocraticTutorDrawer`) se le pasan las opciones con la `displayKey` que vio el usuario y el texto/letra elegida por el usuario para evitar contradicciones de letra.
   - En `ExamResultsView`: mostrar el texto completo de la opción elegida (y de la solución) junto a la letra correspondiente para que sea 100% claro al revisar el examen.
3. **Protección para tarjetas manuales con referencias posicionales:**
   - Antes de barajar, comprobar si alguna opción contiene expresiones como `"todas las anteriores"`, `"ninguna de las anteriores"`, `"ambas son correctas"` o `"a y b"`; si aparecen, **no barajar** esa tarjeta y respetar su orden original.

### 3.2 Mezcla más equilibrada entre nuevas y ya vistas (manteniendo FSRS 100% intacto)

Sin tocar ningún parámetro ni fórmula de intervalos FSRS (`stability`, `difficulty`, `due`, `lapses`):

1. **Equilibrar la proporción de `mixReviewsAndNewCards` (`3:1` -> `1:1` o adaptativo `1:1` / `2:1`):**
   - Cuando existan tanto repasos vencidos como tarjetas nuevas:
     - Usar **`1:1`** (1 repaso vencido, 1 nueva) como patrón base —o **`2:1`** solo cuando se acumulen muchos repasos vencidos (p. ej. `dueReviewCards.length >= 20`)—, para que en una sesión corta de 10 tarjetas el usuario vea **4–5 nuevas y 5–6 repasos** en lugar de quedar atrapado en 8–9 repasos y solo 1–2 nuevas.
2. **Evitar el monopolio de las mismas tarjetas recientes dentro de `dueReviewCards`:**
   - Mantener máxima prioridad solo a tarjetas de paso intradía vencidas ahora (`state === 1 || state === 3` con `due <= now`, pasos de 10 min / 3 h).
   - Para el resto de repasos vencidos (`state === 2`), alternar **1 repaso reciente (ayer/hoy) con 1 repaso más antiguo**, o aplicar un barajado ligero dentro de los vencidos de hoy, evitando que las mismas 8–10 tarjetas de ayer se repitan en bucle al inicio todos los días.
3. **Variedad en tarjetas nuevas y en Práctica Libre:**
   - En `newCards` (cuando haya muchas nuevas en un mazo grande), aplicar un barajado ligero (o barajado por sesión) en lugar de seguir siempre un `created_at ASC` rígido, o bien mezclar aleatoriamente en **Práctica libre** (`shuffleArray(allCards)` en `study/[deckId]/page.tsx:721`) para que repetir práctica libre no muestre siempre las mismas tarjetas iniciales en idéntico orden.

---

## 4. RESUMEN DE ARCHIVOS IMPACTADOS EN UNA FUTURA IMPLEMENTACIÓN

- **Opciones x4:** `src/lib/cardUtils.ts` (helper determinista de barajado), `src/components/cards/FormattedCardView.tsx`, `src/app/(dashboard)/study/[deckId]/page.tsx`, `src/app/(dashboard)/study/combined/page.tsx`, `src/stores/useExamStore.ts`, `src/components/exam/ExamQuestionView.tsx`, `src/components/exam/ExamResultsView.tsx`.
- **Mezcla nuevas / repasadas:** `src/lib/fsrs/scheduler.ts`, `src/lib/fsrs/roundRobin.ts`, `src/app/(dashboard)/study/[deckId]/page.tsx` (Práctica libre).
- **Intactos:** Modo Docente (`generateCards.ts` / `aiDirectives.ts`), diseño/PDF de guías (`PrintExamSheet.tsx`, `QuickStudyGuideModal.tsx`), cálculo de intervalos FSRS y gasto de IA (`0` llamadas nuevas).
