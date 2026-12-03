# APLICACIÓN DE OPTIMIZACIONES DE TRÁFICO SALIENTE (EGRESS) — PRIORIDADES 1, 2 Y 3

**Fecha:** 2026-12-03  
**Proyecto Supabase:** `fapjackhdqtnrpteujum`  
**Rama:** `main`  
**Reglas protegidas:** Modo Docente intacto, diseño y PDF de las guías intactos, cobertura/volumen de tarjetas intactos, `0` llamadas extra de IA.

---

## 1. Prioridad 1 — Proyección de columnas en `/stats`

- **Archivo modificado:** [src/app/(dashboard)/stats/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/stats/page.tsx)
- **Cambios aplicados:**
  - Sustituido `decks.select('*')` por `decks.select('id')`.
  - Sustituido `cards.select('*')` (ambas ramas) por `cards.select('id, state, reps, stability, difficulty, lapses')`, evitando descargar `front`, `back`, `notes` y `note_image_url` de todas las tarjetas del usuario.
  - Sustituido `reviews.select('*')` (ambas ramas) por `reviews.select('rating, created_at')`.
  - Reutilizado `user?.id` desde `useAuthStore` (con fallback local a `supabase.auth.getSession()`) en lugar de ejecutar `supabase.auth.getUser()` en cada carga.
- **Ahorro estimado:** **-85% a -92%** de tráfico en cada visita a `/stats` (para el usuario con `4.700` tarjetas, baja de ~4 MB a ~350 KB).

---

## 2. Prioridad 2 — RPC ligera de Inicio, caché corta y eliminación de recargas redundantes

### 2.1 Migración y RPC en Supabase (`fapjackhdqtnrpteujum`)
- **Archivo:** [supabase/migrations/20261203103000_get_user_decks_with_stats_rpc.sql](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/supabase/migrations/20261203103000_get_user_decks_with_stats_rpc.sql) (aplicada como `get_user_decks_with_stats_rpc`).
- **Función creada:** `public.get_user_decks_with_stats(p_now TIMESTAMPTZ, p_end_of_local_day TIMESTAMPTZ)` (`SECURITY INVOKER`, respetando RLS).
- **Qué devuelve:** columnas de metadatos de `decks` (**excluyendo `summary_guide`**) más `cards_count` y `due_count` agregados en PostgreSQL replicando exactamente la lógica de `isCardDueForStudy` (tarjetas nuevas, pasos intradía `state IN (1, 3)` y regla de descanso mínimo de 18h respecto a `p_end_of_local_day`).

### 2.2 Stores y vista principal
- **[src/types/database.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/types/database.ts):** tipado de `get_user_decks_with_stats`.
- **[src/stores/useDeckStore.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/stores/useDeckStore.ts):**
  - `fetchDecks` usa `get_user_decks_with_stats` (con fallback automático y seguro sin `summary_guide`), resuelve el usuario mediante `userId` / `supabase.auth.getSession()` local antes de `getUser()`, y añade caché en memoria de `60 s` (`DECKS_CACHE_TTL_MS`) con `invalidateDecksCache()` y `syncDeckCardStats(deckId, cards)`.
  - `fetchDeckById(id, { skipCardsJoin })` permite reutilizar el mazo desde memoria o pedir únicamente metadatos (`DECK_METADATA_COLUMNS`) sin el join `cards(...)` cuando la vista ya carga las tarjetas por separado.
  - `createDeck` resuelve la sesión localmente y usa proyección explícita sin `summary_guide`.
- **[src/stores/useAtlasStore.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/stores/useAtlasStore.ts) y [src/stores/useAuthStore.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/stores/useAuthStore.ts):**
  - Caché en memoria de `60 s` en `fetchAtlasItems` (reseteada al cambiar o cerrar sesión en `useAuthStore`).
- **[src/components/decks/DecksView.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/decks/DecksView.tsx) y [src/app/shared/[shareId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/shared/[shareId]/page.tsx):**
  - Pasado `{ userId: user?.id }` a `fetchDecks`, eliminados los 3 `await fetchDecks()` redundantes tras crear, editar o mover mazos/carpetas (el store ya actualiza el estado local), botón reintentar con `{ force: true }`, e invalidación de caché tras importar un mazo compartido.

---

## 3. Prioridad 3 — Eliminación de dobles/cuádruples descargas en detalle, estudio y generación IA

- **[src/stores/useCardStore.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/stores/useCardStore.ts):**
  - Caché en memoria por mazo (`loadedDeckId` + `CARDS_CACHE_TTL_MS = 60 s`) en `fetchCardsByDeck(deckId, { force })`: al pasar de `decks/[id]` a `study/[deckId]`, `exam/[deckId]` o `panic/[deckId]` (o volver atrás) se reutilizan las tarjetas ya cargadas sin volver a descargarlas.
  - Sincronización automática de `cardsCount` y `dueCount` en `useDeckStore` (`syncDeckCardStats`) al cargar, crear, borrar o repasar tarjetas (invalidando la caché global al estudiar mazos combinados).
  - En `recordReview` y `recordCustomDaysReview`, se resuelve `user.id` desde `supabase.auth.getSession()` local para evitar una petición HTTP extra a Auth por cada tarjeta puntuada.
- **[src/app/(dashboard)/decks/[id]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/decks/[id]/page.tsx):**
  - `fetchDeckById(id, { skipCardsJoin: true })` en lugar de descargar las tarjetas dos veces.
  - Permiso de impresión (`createPrintGrantAction`) movido bajo demanda dentro de `handlePrintExam` únicamente cuando se pulsa Imprimir en móvil nativo (eliminando 3 consultas servidor en cada apertura del mazo).
  - Eliminadas las recargas redundantes (`fetchDeckById` / `fetchCardsByDeck`) tras borrar tarjeta, aplazar, crear manual o generar con IA (por tema, `DocumentUploader`, `HandwrittenNotesUploader`, `UrlCardGenerator`).
- **[src/components/cards/DocumentUploader.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/cards/DocumentUploader.tsx), [src/components/cards/UrlCardGenerator.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/cards/UrlCardGenerator.tsx) y [src/components/cards/HandwrittenNotesUploader.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/cards/HandwrittenNotesUploader.tsx):**
  - Eliminadas las descargas completas posteriores a `createCardsBatch` en `DocumentUploader` y `UrlCardGenerator`.
  - En `HandwrittenNotesUploader` (inserción en servidor), reducidas de 4 descargas completas a **1 sola** (`fetchCardsByDeck(deckId, { force: true })`), que además sincroniza los contadores del mazo en memoria.
- **[src/app/(dashboard)/study/[deckId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/study/[deckId]/page.tsx), [src/app/(dashboard)/exam/[deckId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/exam/[deckId]/page.tsx) y [src/app/(dashboard)/panic/[deckId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/panic/[deckId]/page.tsx):**
  - `fetchDeckById(deckId, { skipCardsJoin: true })` en las tres vistas.
  - En `study/[deckId]`, `fetchTodayReviewsCount` recibe los `cardIds` ya obtenidos por `fetchCardsByDeck` (eliminando la 3.ª consulta a `cards`) y usa `reviews.select('id', { count: 'exact', head: true })`, y al borrar tarjeta se elimina el `fetchDeckById` redundante.

---

## 4. Verificación final

- **Supabase (`fapjackhdqtnrpteujum`):** migración `get_user_decks_with_stats_rpc` aplicada con éxito (`{"success":true}`) y función `public.get_user_decks_with_stats` verificada en `pg_proc` (`SECURITY INVOKER`).
- **TypeScript (`npx tsc --noEmit`):** `0` errores (código de salida `0`).
- **ESLint (`npx eslint src/ --quiet`):** `0` errores (código de salida `0`).
