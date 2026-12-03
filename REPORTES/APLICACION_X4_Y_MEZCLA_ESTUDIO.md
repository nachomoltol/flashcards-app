# APLICACIÓN: MEZCLA DE OPCIONES X4 Y EQUILIBRIO DE NUEVAS / REPASADAS EN ESTUDIO

**Fecha:** 2026-12-03  
**Rama:** `main`  
**Reglas protegidas:** Modo Docente intacto, diseño y PDF de las guías intactos, fórmulas de intervalos/estabilidad/dificultad FSRS intactas, cobertura completa de tarjetas y `0` llamadas extra de IA.

---

## 1. Barajado seguro y determinista de opciones `x4` en presentación

### 1.1 Helper puro compartido
- **Archivo creado:** [src/lib/multipleChoiceShuffle.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/lib/multipleChoiceShuffle.ts)
- **Funcionamiento:**
  - `buildMultipleChoiceDisplay(question, options, back, shuffleSeed)` baraja las opciones `a/b/c/d` únicamente en memoria con Fisher-Yates determinista (FNV-1a + Mulberry32) basado en la semilla recibida, **sin modificar los textos guardados en Supabase**.
  - Conserva el mapeo `displayKey <-> originalKey` para que la evaluación siga comprobándose siempre contra la opción ganadora original.
  - Remapea únicamente el prefijo de letra inicial en `displayBack` para mostrar la letra visual coherente en el reverso, en el Tutor Socrático y en los resultados del examen, sin alterar la explicación técnica.
  - **Protección automática (`hasPositionalOptionReference`):** si alguna opción incluye expresiones posicionales o cruzadas (*"todas las anteriores"*, *"ninguna de las anteriores"*, *"ambas son correctas"*, *"a y b"*, *"all/none of the above"*), omite el barajado para esa tarjeta y respeta su orden original.

### 1.2 Vistas integradas (y vistas preservadas fijas)
- **[src/components/cards/FormattedCardView.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/cards/FormattedCardView.tsx):**
  - Añadida prop opcional `shuffleSeed`. Cuando se recibe, baraja las opciones en pantalla, marca acierto/fallo evaluando contra `correctOriginalKey`, actualiza el badge `"Opción Correcta: (X)"` y el prefijo del veredicto a `correctDisplayKey`, y envía `${opt.displayKey}) ${opt.text}` a `onOptionSelect`.
  - Cuando no se pasa `shuffleSeed` (gestión de mazo, vista compartida `/shared`, editor manual, previsualizaciones e impresión/PDF), las opciones se mantienen exactamente en su orden original.
- **[src/app/(dashboard)/study/[deckId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/study/[deckId]/page.tsx) y [src/app/(dashboard)/study/combined/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/study/combined/page.tsx):**
  - Semilla por sesión (`sessionShuffleSeed`) combinada con `${currentCard.id}-${currentIndex}`: estable al revelar la tarjeta, pero diferente en una nueva sesión o cuando la tarjeta vuelve a salir tras `Again`.
  - `SocraticTutorDrawer` recibe el enunciado, las opciones y la respuesta correcta alineadas con el mismo orden visual mostrado al alumno.
- **[src/app/(dashboard)/panic/[deckId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/panic/[deckId]/page.tsx):**
  - Semilla `panicShuffleSeed` regenerada al iniciar/repetir sesión y combinada con `${currentCard.id}-${cardTurn}` para que cada reintento presente un orden nuevo.
- **[src/stores/useExamStore.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/stores/useExamStore.ts), [src/components/exam/ExamQuestionView.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/exam/ExamQuestionView.tsx) y [src/components/exam/ExamResultsView.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/exam/ExamResultsView.tsx):**
  - `useExamStore` genera `examSeed` en `initExam`, manteniendo estable el orden de cada pregunta al navegar dentro del mismo examen y cambiándolo al iniciar un examen nuevo.
  - `ExamQuestionView` guarda en `answers[card.id]` la `originalKey` (preservando intacto `evaluateObjectiveAnswer`), mientras `ExamResultsView` reconstruye con `examSeed` el enunciado barajado, la opción elegida (`letra + texto`) y la solución oficial coherente.

---

## 2. Equilibrio entre tarjetas nuevas y ya vistas en sesiones de estudio

Sin modificar ninguna fórmula de intervalos, estabilidad, dificultad ni `lapses` de FSRS:

- **[src/lib/fsrs/scheduler.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/lib/fsrs/scheduler.ts):**
  - `orderDueReviewCardsBalanced`: mantiene prioridad absoluta para tarjetas en aprendizaje/reaprendizaje inmediato (`state 1` o `3`, pasos de 10m/3h ordenados por `due ASC`), y para repasos maduros (`state 2`) alterna `1:1` repasos recientes (ayer/hoy) con vencidos más antiguos (ambos ligeramente barajados) para evitar que un pequeño grupo reciente monopolice el principio día tras día.
  - `getBalancedReviewsPerNew`: pasa de `3:1` fijo a proporción adaptativa **`1:1`** en carga normal (`< 20` repasos vencidos) y **`2:1`** solo cuando hay un acumulado alto (`>= 20` repasos vencidos).
  - `sortStudyQueuePrioritizingReviews`: aplica `shuffleQueueItems(newCards)` para dar variedad real en las tarjetas nuevas de mazos grandes en lugar de seguir siempre un `created_at ASC` rígido.
- **[src/lib/fsrs/roundRobin.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/lib/fsrs/roundRobin.ts):**
  - `buildInterleavedCombinedQueue` aplica exactamente la misma ordenación equilibrada (`orderDueReviewCardsBalanced`), variedad en nuevas (`shuffleQueueItems`) y ratio adaptativo `1:1` / `2:1` manteniendo el Round-Robin entre mazos seleccionados.
- **Práctica libre:** en [study/[deckId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/study/[deckId]/page.tsx) y [study/combined/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/study/combined/page.tsx), al pulsar *"Práctica libre (sin alterar intervalos)"* se barajan las tarjetas (`shuffleArray`) y se regenera `sessionShuffleSeed`.

---

## 3. Verificación final

- **TypeScript (`npx tsc --noEmit`):** `0` errores (código de salida `0`).
- **ESLint (`npx eslint src/ --quiet`):** `0` errores (código de salida `0`).
