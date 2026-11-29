# REPORTE DE IMPLEMENTACIÓN (TANDA 3 - UX FRONTEND)

**Fecha:** 29 de noviembre de 2026  
**Rama:** `main`  
**Control de calidad:**
- `JSON.parse` (`src/locales/es.json`, `src/locales/en.json`): OK
- `npx tsc --noEmit`: 0 errores (código de salida `0`)
- `npx eslint src/ --quiet`: 0 errores (código de salida `0`)

---

## 1. RESUMEN DE CAMBIOS IMPLEMENTADOS

### 1.1. Atajo discreto de días al cerrar el Tutor Socrático
- **Archivos modificados:**
  - `src/components/study/SocraticTutorDrawer.tsx`
  - `src/app/(dashboard)/study/[deckId]/page.tsx`
  - `src/app/(dashboard)/study/combined/page.tsx`
  - `src/locales/es.json` y `src/locales/en.json`
- **Qué se hizo:**
  - Se añadieron las props opcionales `onScheduleDays?: (days: number) => Promise<void> | void` e `isSchedulingDays?: boolean` a `SocraticTutorDrawer`.
  - Cuando el tutor muestra la explicación resuelta (`explanation && !isLoading`) y existe `onScheduleDays`, aparece una barra discreta justo encima de *"Continuar a la siguiente tarjeta"* con botones rápidos (`1d`, `2d`, `3d`) y un selector *"Elegir días..."* (`Choose days...` en inglés) con campo numérico (`1–3650`) y botón *"Fijar"* (`Set`).
  - Se reutilizó directamente `handleCustomDaysSelect` en `study/[deckId]/page.tsx` y `study/combined/page.tsx` (que invoca `recordCustomDaysReview` del store), evitando crear rutas nuevas ni llamadas extra a IA.
  - Al reprogramar desde el Tutor Socrático tras un `Again` (`1`), además de cerrar el panel y avanzar a la siguiente tarjeta, se elimina de la cola futura de esa sesión cualquier copia reencolada de esa misma tarjeta (`idx <= currentIndex || c.id !== currentCard.id`) y se evita duplicar la entrada en `sessionReviews`. En modo práctica libre (`isFreePracticeMode`), el atajo no se ofrece porque los intervalos FSRS están protegidos.
  - Si falla el guardado, `saveError` se muestra también sobre el cajón del Tutor Socrático para dar visibilidad al usuario.

### 1.2. Aplazar una tarjeta concreta desde la vista del mazo (`/decks/[id]`)
- **Archivos modificados:**
  - `src/app/(dashboard)/decks/[id]/page.tsx`
  - `src/locales/es.json` y `src/locales/en.json`
- **Qué se hizo:**
  - En el pie de cada tarjeta dentro de `/decks/[id]` se añadió el estado actual de programación (`Pendiente hoy` / `Próximo repaso: {interval}` mediante `isCardDueForStudy` y `formatReviewInterval`) junto con un botón compacto *"Aplazar"* (`Postpone` en inglés).
  - Al pulsarlo, se despliega un panel inline en esa tarjeta con accesos rápidos (`1d`, `3d`, `7d`) y entrada personalizada de días + botón *"Fijar"* (`Set`).
  - Al confirmar, se invoca `recordCustomDaysReview(card, safeDays)` (actualizando la tarjeta en Supabase, `reviews` y el store `useCardStore`) y se ejecuta `await fetchDeckById(id)` para refrescar de inmediato `currentDeck.dueCount` y el estado del mazo en pantalla.

### 1.3. Limpieza visual de opciones entre tarjetas
- **Archivos modificados:**
  - `src/components/cards/FormattedCardView.tsx`
  - `src/app/(dashboard)/study/[deckId]/page.tsx`
  - `src/app/(dashboard)/study/combined/page.tsx`
  - `src/app/(dashboard)/panic/[deckId]/page.tsx`
- **Qué se hizo:**
  - En `FormattedCardView.tsx`, se sustituyó el reinicio diferido basado únicamente en `useEffect` por un estado síncrono vinculado al ámbito de tarjeta (`selectionScopeKey = "${cardId ?? ''}\0${front}\0${resetKey ?? ''}"`), eliminando cualquier parpadeo de 1 frame con la opción anterior marcada al cambiar de tarjeta.
  - Se añadieron claves únicas basadas en `selectionScopeKey` también en los botones de Verdadero/Falso (antes sin `key`) y en Opción Múltiple para forzar el refresco limpio del nodo DOM sin arrastrar estilos de `:focus` o transiciones CSS.
  - Se añadió la prop opcional `resetKey` y se asignó `key` explícita por turno en:
    - `study/[deckId]/page.tsx`: `key={`${currentCard.id}-${currentIndex}`}` tanto en `FormattedCardView` como en `SocraticTutorDrawer` (y limpieza de `selectedOptionForTutor` también al borrar tarjeta).
    - `study/combined/page.tsx`: `key={`${currentCard.id}-${currentIndex}`}` en ambos componentes (y limpieza de `selectedOptionForTutor` al borrar).
    - `panic/[deckId]/page.tsx`: contador de turno `cardTurn` incrementado al iniciar, acertar (`handleKnown`) y fallar (`handleFailed`), pasado como `key={`${currentCard.id}-${cardTurn}`}` y `resetKey={cardTurn}` para garantizar limpieza incluso al reencolar la última tarjeta en memoria.

---

## 2. VERIFICACIÓN DE REGLAS ESTRICTAS

- **Modo Docente intacto:** 0 modificaciones en `buildDidacticModeDirective`, `partitionPagesIntoChunks`, `getDidacticFormatSection`, `docenteFormat` o generación IA.
- **Diseño y PDF de la guía intactos:** 0 cambios en `QuickStudyGuideModal.tsx`, `PrintExamSheet.tsx`, `decks/[id]/print/page.tsx` ni `generateDeckSummary.ts`.
- **Cobertura y volumen protegidos:** 0 filtros ni recortes añadidos.
- **Cero gasto extra en IA:** 0 llamadas o tokens adicionales a Gemini.
- **Validaciones:** `npx tsc --noEmit` y `npx eslint src/ --quiet` superados con 0 errores.
