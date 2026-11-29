# REPORTE DE EJECUCIÓN (TANDA 1): RITMO DE REPASO, FIABILIDAD AL PUNTUAR Y LECTURA DE TARJETAS

**Fecha:** 29 de Noviembre de 2026  
**Rama:** `main`  
**Objetivo:** Mejorar la fiabilidad del repaso diario (sin pérdida silenciosa de repasos ni saltos por doble toque), unificar el contador del panel de mazos con la sesión de estudio, mostrar intervalos de días siguientes como `1d` en lugar de horas sueltas (`19h`), suavizar la curva de recuperación tras reaprendizaje, mantener visible el hueco `[...]` al revelar tarjetas Cloze y completar las traducciones en español e inglés.

---

## 1. Reglas y Límites Respetados
- **Modo Docente intacto:** 0 modificaciones en `buildDidacticModeDirective`, `partitionPagesIntoChunks`, `getDidacticFormatSection`, `docenteFormat` o lógica exclusiva docente.
- **Diseño y PDF de guía intactos:** 0 modificaciones en `PrintExamSheet.tsx`, `QuickStudyGuideModal.tsx` ni flujos de impresión/exportación.
- **Cobertura y gasto en IA:** 0 cambios en generación ni llamadas adicionales a Gemini (`0` tokens extra).

---

## 2. Cambios Aplicados

### 1. Guardado fiable sin avance silencioso ante fallos (`study/[deckId]/page.tsx`, `study/combined/page.tsx`)
- En `handleRate` y `handleCustomDaysSelect`, si `recordReview` o `recordCustomDaysReview` devuelven `null` por corte de red o error temporal:
  - Se detiene la ejecución inmediatamente **sin avanzar `currentIndex`** y sin registrar el repaso en el resumen de sesión.
  - Se muestra un aviso visible (`role="alert"`) con el mensaje traducido (`study.save_review_error`) para que el usuario pueda reintentar al recuperar la conexión.
- Al revelar respuesta (`handleReveal`) o continuar tras el Tutor Socrático (`handleContinueAfterAgain`), el aviso se limpia automáticamente.

### 2. Bloqueo anti-doble toque accidental (`study/[deckId]/page.tsx`, `study/combined/page.tsx`)
- Se añadió un bloqueo síncrono inmediato (`rateLockRef`) junto con el estado `isSubmittingRate`.
- Mientras se guarda una calificación o un selector de días personalizados:
  - Cualquier segunda pulsación táctil o de teclado (`1`–`4`) es ignorada antes de que avance la tarjeta.
  - Los 4 botones de calificación (`Again`, `Hard`, `Good`, `Easy`) y los botones de días personalizados quedan deshabilitados (`disabled={isSubmittingRate || isApplyingCustomDays}`) para evitar registros duplicados en `reviews` o saltos accidentales de tarjetas.

### 3. Unificación entre contador del mazo y sesión de estudio (`src/stores/useDeckStore.ts`)
- Se añadió `last_review` a la selección de tarjetas en `fetchDecks` y `fetchDeckById` (`.select('*, cards(id, due, state, reps, last_review)')`) y en la interfaz `DeckWithCardsQuery`.
- Con esto, `isCardDueForStudy(card, now)` evalúa el descanso nocturno mínimo de **18 horas** exactamente con los mismos datos tanto en el contador `dueCount` del panel de mazos como en la cola real de `/study/[deckId]`.

### 4. Visualización clara en días (`1d`) frente a horas sueltas (`19h`) (`src/lib/fsrs/scheduler.ts`)
- Se creó la función compartida `formatReviewInterval(dueIso, now)` exportada desde `@/lib/fsrs` (eliminando además la duplicación previa de `formatInterval` en las dos vistas de estudio).
- Cuando una tarjeta está programada para un día natural futuro (`calendarDays >= 1`) y faltan $\ge 12$ horas (como las tarjetas ancladas a las `04:00 AM` del día siguiente), se muestra en días (`1d`, `2d`, etc.) en vez de horas sueltas (`19h`).
- Los pasos intradía cortos (`10m` en `Again` y `3h` en tarjetas nuevas calificadas `Hard`) siguen mostrándose con precisión en minutos/horas incluso si se estudia de noche.

### 5. Recuperación gradual tras olvidar una tarjeta (`src/lib/fsrs/scheduler.ts`)
- En `applyShortTermGraduationSafeguards`:
  - Se corrigió la ausencia de `return;` al graduar desde `Learning` / `Relearning` con `Good` (`3`) y `Easy` (`4`), evitando que una tarjeta madura (`reps >= 5`) recién olvidada cayera en la rama general de `State.Review` y saltase de `10m` a `12d` / `16d`.
  - Ahora en `Relearning`, `Good` gradúa gradualmente a **1–2 días** y `Easy` a **3–4 días** (respetando `maximum_interval`).
  - Además, en la progresión de `State.Review`, se introdujo `effectiveTier` acotado por `stabilityBasedTier` cuando `prevStability` es baja (`< 10`), asegurando que tanto las tarjetas recién recuperadas de un lapso como las ajustadas manualmente a `1d`–`2d` sigan creciendo de forma progresiva (`2d -> 3–5d -> 6–12d`) en lugar de dispararse por el historial acumulado de `reps`.
- También se alineó el rating sintético guardado en `sessionReviews` al usar `Elegir días...` (`safeDays <= 1 ? 2 : safeDays >= 7 ? 4 : 3`).

### 6. Preservación del hueco `[...]` al girar tarjetas Cloze (`src/components/cards/FormattedCardView.tsx`)
- En `renderClozeContent`, al revelar la respuesta (`isRevealed = true`) en tarjetas con marcador literal `[...]`, en lugar de devolver `null` (lo que borraba el hueco y pegaba palabras contiguas), ahora se renderiza el marcador visual `[...]` en estilo esmeralda suave, manteniendo íntegra la lectura del enunciado.
- Adicionalmente, se actualizó el reset de `selectedOption` a `[cardId, front]` para evitar arrastrar selección entre tarjetas consecutivas.

### 7. Traducciones completas en Español e Inglés (`src/locales/es.json`, `src/locales/en.json`)
- Se añadieron todas las claves faltantes en el bloque `"study"`:
  - `custom_days_title`, `custom_days_apply`, `custom_days_btn`, `custom_days_placeholder`
  - `free_practice_tooltip`, `review_again_free_btn`, `free_practice_badge_hint`, `free_practice_badge`
  - `save_review_error`

---

## 3. Verificaciones Ejecutadas

```bash
npx tsc --noEmit
# Resultado: TSC_OK:0 (0 errores)

npx eslint src/ --quiet
# Resultado: ESLINT_OK:0 (0 errores ni warnings)
```

### Archivos modificados en esta tanda:
- `src/stores/useDeckStore.ts`
- `src/lib/fsrs/scheduler.ts`
- `src/components/cards/FormattedCardView.tsx`
- `src/app/(dashboard)/study/[deckId]/page.tsx`
- `src/app/(dashboard)/study/combined/page.tsx`
- `src/locales/es.json`
- `src/locales/en.json`
