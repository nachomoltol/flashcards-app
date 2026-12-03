# AUDITORÍA DE SOLO LECTURA: OPTIMIZACIÓN DE TRÁFICO SALIENTE (EGRESS) EN SUPABASE

**Fecha:** 2026-12-03  
**Modo de ejecución:** Estrictamente de solo lectura (`0` modificaciones en código, base de datos, configuraciones o `git`)  
**Proyecto Supabase auditado:** `fapjackhdqtnrpteujum`  
**Objetivo:** Identificar las fuentes principales de tráfico saliente (*Database Egress* y *Storage / Cached Egress*) para mantener Flashmente con holgura dentro del límite gratuito de **5 GB/mes**, sin tocar el Modo Docente, el diseño/PDF de guías ni recortar tarjetas.

---

## 0. RADIOGRAFÍA REAL DE SUPABASE (`fapjackhdqtnrpteujum`)

### Tablas más leídas y peso actual (`pg_stat_user_tables`)

| Tabla | Filas vivas | Tamaño en disco | Escaneos (`seq` / `idx`) | Filas leídas acumuladas (`seq_tup_read` + `idx_tup_fetch`) | Lectura clave |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`cards`** | `7.428` | `7,14 MB` (`4,05 MB` en texto `front+back+notes`, media `545 B`/tarjeta) | `81` / `115.679` | **`5.839.296`** | Mayor fuente de Egress de base de datos. |
| **`decks`** | `239` | `248 kB` (`summary_guide` = `0` filas no nulas hoy) | `38.739` / `163.183` | **`3.683.330`** | Leída masivamente junto con join anidado `cards(...)`. |
| **`reviews`** | `7.596` | `1,78 MB` | `378` / `25.780` | `318.074` | Escala rápido al consultar hasta `2.500` filas en `/stats`. |
| **`profiles`** | `48` | `80 kB` | `9.123` / `1.570` | `245.920` | Lecturas repetidas por `visibilitychange` + 2 stores separados. |
| **`api_limits`** | `50` | `104 kB` | `7.851` / `4.938` | `171.501` | Verificaciones de cuota/tier en cliente y servidor. |
| **`interactive_images`** | `3` | `64 kB` (`8,6 KB` en `boxes+image_url`) | `3.350` / `81` | `9.202` | `3.350` lecturas completas en portada para solo 3 registros. |
| **`deck_summaries`** | `5` | `80 kB` (`16,8 KB` en `guide_data`, media `3,36 KB`/guía) | `4` / `30` | `49` | Volumen bajo hoy, crecerá al aumentar uso de guías. |

**Distribución real de usuarios (clave para estimar Egress):**
- Usuarios con mazos: **`48`**
- Media de tarjetas por usuario: **`1.138` tarjetas**
- Usuario con más datos: **`47` mazos y `4.700` tarjetas** (mazo más grande: **`190` tarjetas**)

### Estado actual de Supabase Storage (`storage.objects`)

| Bucket | Público | Archivos | Tamaño actual | Archivo máx. | Estado |
| :--- | :---: | :---: | :---: | :---: | :--- |
| **`atlas-images`** | Sí | `6` | `820 kB` | `273 kB` | Imágenes WebP comprimidas, pero `cacheControl` de solo `3600` s (1 hora). |
| **`study-notes`** | Sí | `1` | `33 kB` | `34 kB` | Imagen WebP comprimida, pero `cacheControl` de solo `3600` s (1 hora). |
| **`user-documents`** | No | `0` | `0 bytes` | `0` | **Limpio de huérfanos**, pero genera alto **Storage Egress transitorio** al descargar el PDF completo en cada lote de generación (ver sección 3). |

---

## 1. CONSULTAS REPETIDAS O SIN CACHÉ EN CLIENTE (`useDeckStore`, VISTAS Y MODALES)

### 1.1 Portada de Mazos (`DecksView.tsx` + `useDeckStore.fetchDecks`) — **IMPACTO MUY ALTO**
- **`src/components/decks/DecksView.tsx` (líneas `193-201`):** cada vez que el usuario entra o **vuelve atrás al listado principal (`/`)**, el `useEffect` dispara incondicionalmente:
  1. `fetchDecks()` (sin TTL ni caché en memoria).
  2. `fetchAtlasItems()` (`interactive_images.select('*')`, causando `3.350` escaneos completos).
  3. `fetchStreak(user.id)` (aunque `layout.tsx` ya lo llamó al montar y al volver a foco).
- **`src/stores/useDeckStore.ts` (líneas `74-76` y `111-115`):**
  - Llama primero a `supabase.auth.getUser()` (petición HTTP de red a Auth) aunque `useAuthStore` ya tenga `user.id` en memoria.
  - Ejecuta `decks.select('*, cards(id, due, state, reps, last_review)')`, descargando **los 5 campos de TODAS las tarjetas de TODOS los mazos del usuario** solo para calcular `cardsCount` y `dueCount` en JavaScript.
  - Para el usuario con `4.700` tarjetas, **una sola carga del Inicio transfiere ~590 KB de JSON** (para el usuario medio de `1.138` tarjetas, ~145 KB). Si entra/sale de mazos 15 veces al día, supera **8–9 MB diarios por un único usuario** solo en la pantalla principal.
- **Refetch redundante tras mutaciones en `DecksView.tsx` (líneas `458`, `487`, `524`):**
  - `createDeck`, `updateDeck` y `moveDeck` en `useDeckStore.ts` **ya actualizan el array `decks` en Zustand** con los datos devueltos; sin embargo, `DecksView.tsx` vuelve a ejecutar `await fetchDecks()` completo justo después de crear, editar o mover cualquier mazo o carpeta.

### 1.2 Doble y cuádruple descarga al abrir un mazo, estudiar o generar tarjetas — **IMPACTO ALTO**
- **Doble lectura simultánea de tarjetas al abrir cualquier vista de mazo:**
  - `src/app/(dashboard)/decks/[id]/page.tsx` (`70-71`), `study/[deckId]/page.tsx` (`124-126`), `exam/[deckId]/page.tsx` (`69-70`) y `panic/[deckId]/page.tsx` (`73-74`) lanzan **a la vez**:
    1. `fetchDeckById(id)` -> `decks.select('*, cards(id, due, state, reps, last_review)')` (baja todas las tarjetas del mazo).
    2. `fetchCardsByDeck(id)` -> `cards.select('*')` (vuelve a bajar todas las tarjetas del mismo mazo).
  - En `study/[deckId]/page.tsx` (`99-110`) se ejecuta además una **tercera lectura a `cards`** (`cards.select('id').eq('deck_id', deckId)`) dentro de `fetchTodayReviewsCount()` únicamente para obtener los `cardIds` que **ya está cargando `fetchCardsByDeck(deckId)`**.
  - Al pasar de `decks/[id]` a `study/[deckId]` (o a `exam` / `panic`) y volver atrás, `useCardStore` no comprueba si ya tiene las tarjetas de ese `deckId` en memoria y vuelve a descargar todo el mazo (`cards.select('*')`) en cada transición.
- **Cascada de 3 a 4 refetch redundantes tras generar tarjetas con IA:**
  - `DocumentUploader.tsx` (`815-816`) llama `fetchCardsByDeck(deckId)` + `fetchDeckById(deckId)` justo después de `createCardsBatch` (que ya insertó y añadió las tarjetas al store), y `decks/[id]/page.tsx` (`975`) vuelve a llamar `fetchDeckById(id)` en `onSuccess`.
  - `HandwrittenNotesUploader.tsx` (`410-411`) llama `fetchCardsByDeck` + `fetchDeckById` y `decks/[id]/page.tsx` (`991-992`) repite **ambas** en `onSuccess` (**4 descargas completas del mazo seguidas**).
  - `UrlCardGenerator.tsx` (`219-220`) + `decks/[id]/page.tsx` (`1003`) repiten `fetchDeckById(id)` (**3 descargas**).
- **Llamada especulativa al entrar en `decks/[id]/page.tsx` (`75-92`):**
  - Cada apertura del detalle de mazo dispara `createPrintGrantAction(id, 'exam', ...)` en servidor (consultando `decks`, `profiles` y `api_limits`), aunque el usuario no vaya a imprimir nunca.

### 1.3 Otras recargas repetitivas (bajo peso unitario, alta frecuencia)
- **`src/app/(dashboard)/layout.tsx` (`162-165`):** el listener `visibilitychange` ejecuta `fetchStreak(userId)` contra `profiles` cada vez que se vuelve a la pestaña o app móvil, sin *cooldown* (p. ej. 5–15 min).
- **`useProfileStore.ts` (`90`) y `useSettingsStore.ts` (`77`):** consultan `profiles.select('*')` por separado para el mismo usuario (una vez en `layout.tsx` y otra cada vez que se entra a `study/[deckId]` o `study/combined`).
- **`QuickStudyGuideModal.tsx` (`734-738`, `768`):** cada apertura del modal vuelve a leer `api_limits` y llama a `getOrGenerateDeckSummaryAction` descargando `deck_summaries.guide_data` (~3,4 KB hoy, mayor en guías largas) sin caché de sesión por `deckId`.

---

## 2. CONSULTAS QUE DESCARGAN COLUMNAS PESADAS INNECESARIAS (`select('*')`)

| Archivo y líneas | Consulta actual | Qué descarga de más | Qué necesita realmente la vista | Ahorro estimado por llamada |
| :--- | :--- | :--- | :--- | :---: |
| **`src/app/(dashboard)/stats/page.tsx`** (`44`, `67`, `77`, `101`, `119`) | `decks.select('*')`, **`cards.select('*')` de TODOS los mazos**, `reviews.select('*').limit(2500)` | Descarga **`front`, `back`, `notes`, `note_image_url`, `card_format`, `cardFormat`** de TODAS las tarjetas del usuario (**~3,5–4,5 MB en 1 visita** para 4.700 tarjetas; ~1 MB de media) y todas las columnas de 2.500 reviews. | `decks`: solo `id` (`select('id')`).<br>`cards`: solo `id, state, reps, stability, difficulty, lapses`.<br>`reviews`: solo `rating, created_at`. | **`-85%` a `-92%`** (o **`-99,9%`** con RPC agregada en SQL) |
| **`src/stores/useDeckStore.ts`** (`113`, `161`) | `decks.select('*, cards(id, due, state, reps, last_review)')` | En `decks`: descarga `summary_guide` (`jsonb`), `description`, etc. En el join `cards(...)`: descarga 5 campos × miles de tarjetas solo para contar `total` y `due`. | Columnas explícitas de `decks` sin `summary_guide`, y contadores `cardsCount`/`dueCount` calculados en SQL mediante una RPC ligera (`get_user_decks_with_stats`). | **`-90%` a `-97%`** en cada carga del Inicio |
| **`src/stores/useAtlasStore.ts`** (`55`) | `interactive_images.select('*')` en el listado | Descarga el JSON completo `boxes` de todos los atlas en el listado de portada, donde solo se muestra miniatura, título y conteo de zonas. | `id, title, image_url, created_at` (o contar `boxes` en SQL / cargar `boxes` solo al abrir `atlas/[id]`). | **`-60%` a `-80%`** según nº de cajas por atlas |
| **`src/stores/useCardStore.ts`** (`78`, `114`) | `cards.select('*')` y `cards.select('*, decks(id, title, color)')` | Devuelve columnas duplicadas/no necesarias en listados (`note_id`, `cardFormat` duplicada de `card_format`, `updated_at`, `created_at`) y en `decks/[id]` carga el texto completo de todas las tarjetas aunque haya 190 y el usuario solo vea las primeras. | Columnas explícitas necesarias (`id, deck_id, front, back, card_format, card_type, due, state, reps, lapses, stability, difficulty, last_review, notes, note_image_url`). | **`-10%` a `-20%`** (mayor ahorro evitando recargas duplicadas) |
| **`src/stores/useProfileStore.ts`** (`90`) y **`useSettingsStore.ts`** (`77`) | `profiles.select('*')` en ambos stores | Descarga toda la fila de `profiles` dos veces por separado. | Unificar o proyectar columnas exactas (`username, full_name, avatar_url` vs `request_retention, maximum_interval, enable_fuzz`). | **`-50%`** en lecturas de `profiles` |

---

## 3. LECTURAS EN STORAGE Y RECURSOS MULTIMEDIA

### 3.1 Descarga repetida del PDF/audio/vídeo completo en cada lote (`user-documents`) — **MAYOR RIESGO DE STORAGE EGRESS**
- **Dónde ocurre:** `src/components/cards/DocumentUploader.tsx` (`589-684`, `715-738`) + `src/app/actions/generateCards.ts` (`2195-2219`).
- **Qué ocurre hoy:**
  1. Al elegir un PDF (p. ej. un temario de **15 MB** y 150 páginas), `DocumentUploader` sube el archivo **entero** una vez al bucket privado `user-documents` y reutiliza su `storagePath` en memoria (`uploadedStorage`).
  2. Sin embargo, cada vez que el usuario genera un lote (*primer bloque*, *"Continuar desde pág. X"*, *"Generar más tarjetas"* o *"Fase Minuciosa"*), `generateCardsFromDocumentAction` en Vercel vuelve a ejecutar:
     ```ts
     storageAdminClient.storage.from(targetBucket).download(cleanPath)
     ```
  3. **Efecto multiplicador:** Supabase contabiliza como **Storage Egress** cada descarga de Supabase Storage hacia Vercel. Si un PDF de **15 MB** se procesa en **6 lotes**, consume **`6 × 15 MB = 90 MB` de Storage Egress** (con solo ~55 documentos así al mes se agotaría el cupo de 5 GB).
  4. Además, cuando el usuario define un rango acotado (p. ej. páginas `10–25` de un libro de `200` páginas), actualmente se sube y se vuelve a descargar el libro completo de `200` páginas en lugar de recortar el rango con `pdf-lib` antes de subir.
- **Punto positivo verificado:** `storageCleanup.ts` limpia correctamente los temporales (`user-documents` tiene actualmente **`0` archivos**), por lo que no hay fugas de almacenamiento en disco; el coste está en el **Egress por descarga repetida**.

### 3.2 Caché corta (`1 hora`) en imágenes públicas inmutables (`atlas-images` y `study-notes`)
- **Dónde ocurre:**
  - `src/app/(dashboard)/atlas/new/page.tsx` (`103`): `cacheControl: '3600'`
  - `src/app/(dashboard)/study/[deckId]/page.tsx` (`436`): `cacheControl: '3600'`
  - `src/app/(dashboard)/study/combined/page.tsx` (`457`): `cacheControl: '3600'`
- **Impacto:** todas las imágenes se comprimen ya a WebP antes de subir (buen diseño) y llevan nombres únicos con `${Date.now()}-${random}` (nunca se sobrescriben). Sin embargo, al marcar `cacheControl: '3600'`, el navegador y el CDN caducan la imagen cada hora y vuelven a pedirla a Supabase Storage (*Cached Egress*) en sesiones posteriores. Subir `cacheControl` a `'31536000'` (1 año) para nuevas subidas evita redescargas innecesarias en el navegador del usuario.

---

## 4. PLAN DE ACCIÓN PRIORIZADO (DE MAYOR AHORRO A MENOR ESFUERZO)

Todas las mejoras propuestas mantienen **100% intactos** el Modo Docente, el diseño/PDF de las guías, el algoritmo FSRS y la cobertura completa de tarjetas:

### Prioridad 1 — Sustituir `cards.select('*')` en `/stats` (Esfuerzo: **Muy bajo** · Ahorro: **Altísimo**)
- **Qué hacer:** En `src/app/(dashboard)/stats/page.tsx`, reemplazar:
  - `decks.select('*')` -> `decks.select('id')`
  - `cards.select('*')` -> `cards.select('id, state, reps, stability, difficulty, lapses')`
  - `reviews.select('*')` -> `reviews.select('rating, created_at')`
- **Impacto inmediato:** elimina la descarga de textos completos (`front`, `back`, `notes`) de todas las tarjetas del usuario en `/stats`, recortando el payload entre un **85% y 92%** (de ~4 MB a ~350 KB en el usuario más grande) en ~15 minutos de cambio. *(Paso avanzado opcional: mover las 4 métricas a una RPC SQL de < 1 KB).*

### Prioridad 2 — Calcular contadores del Inicio en SQL (`RPC`) + caché corta en `useDeckStore` (Esfuerzo: **Bajo–Medio** · Ahorro: **Altísimo**)
- **Qué hacer:**
  1. Crear una RPC ligera `get_user_decks_with_stats(p_user_id uuid)` que devuelva los metadatos de cada mazo (`id, title, description, color, is_folder, parent_id, is_public, share_id, created_at, updated_at` — **sin `summary_guide`**) junto con `cards_count` y `due_count` ya agregados en PostgreSQL, eliminando el join `.select('*, cards(id, due, state, reps, last_review)')`.
  2. Añadir una caché en memoria con TTL corto (p. ej. `30–60 s`, invalidada al crear/editar/borrar/estudiar/importar) en `useDeckStore.fetchDecks()` y `useAtlasStore.fetchAtlasItems()`, y eliminar los `await fetchDecks()` redundantes de `DecksView.tsx` (`458`, `487`, `524`) después de mutaciones que el store ya reflejó localmente.
  3. Leer `user.id` desde `useAuthStore.getState().user?.id` en lugar de llamar a `supabase.auth.getUser()` en cada `fetchDecks`.
- **Impacto inmediato:** reduce el Egress de la pantalla principal en **> 90%** (de ~590 KB a ~12 KB para 47 mazos / 4.700 tarjetas) y elimina millones de lecturas repetidas en `cards` y `decks`.

### Prioridad 3 — Eliminar dobles/cuádruples descargas al abrir mazo, estudiar o generar IA (Esfuerzo: **Bajo** · Ahorro: **Alto**)
- **Qué hacer:**
  1. En `decks/[id]/page.tsx`, `study/[deckId]/page.tsx`, `exam/[deckId]/page.tsx` y `panic/[deckId]/page.tsx`: evitar llamar a `fetchDeckById(id)` con join de todas las tarjetas cuando ya se llama a `fetchCardsByDeck(id)` (los contadores `cardsCount` y `dueCount` se calculan directamente a partir de las tarjetas ya cargadas en `useCardStore`, y el encabezado del mazo puede leerse desde `useDeckStore.decks` o con `decks.select('id, title, description, color, is_public, share_id, parent_id, is_folder')` sin join `cards(...)`).
  2. En `study/[deckId]/page.tsx`: usar `loaded.map(c => c.id)` ya recibido por `fetchCardsByDeck` dentro de `fetchTodayReviewsCount`, eliminando la 3.ª consulta a `cards`.
  3. En `decks/[id]/page.tsx`: eliminar los `fetchDeckById` / `fetchCardsByDeck` duplicados en `onSuccess` de `DocumentUploader`, `HandwrittenNotesUploader` y `UrlCardGenerator`, y emitir `createPrintGrantAction` bajo demanda al pulsar **Imprimir** (o al abrir el menú de impresión) en lugar de en cada carga de la vista.
  4. En `useCardStore`: guardar `lastLoadedDeckId` y reutilizar tarjetas en memoria cuando se pasa inmediatamente de `decks/[id]` -> `study/[deckId]` / `exam` / `panic` (invalidando al editar/crear/borrar/repasar).

### Prioridad 4 — Recortar rango PDF en cliente antes de subir / evitar redescargar el PDF entero por lote (Esfuerzo: **Medio** · Ahorro: **Muy alto en Storage Egress**)
- **Qué hacer:**
  1. En `DocumentUploader.tsx`: cuando el usuario suba un PDF con un rango definido (`pageStart`–`pageEnd`), recortar ese rango (p. ej. con `pdf-lib` en el navegador) antes de subirlo al bucket `user-documents` para que no se suba ni se descargue el libro completo en cada bloque.
  2. Si el archivo ya se procesó en varios lotes en el mismo rango, evaluar pasar solo el sub-PDF del rango activo (en lugar de un PDF completo de 200 páginas) para reducir drásticamente los MB descargados desde Supabase Storage hacia Vercel en cada invocación de `generateCardsFromDocumentAction`.

### Prioridad 5 — Caché de 1 año en Storage inmutable + throttle en `visibilitychange` (Esfuerzo: **Muy bajo** · Ahorro: **Moderado y creciente**)
- **Qué hacer:**
  1. Subir `cacheControl: '3600'` -> `cacheControl: '31536000'` en las subidas inmutables de `atlas-images` (`atlas/new/page.tsx:103`) y `study-notes` (`study/[deckId]/page.tsx:436`, `study/combined/page.tsx:457`).
  2. Añadir un *throttle* de 5 minutos al listener `visibilitychange` en `src/app/(dashboard)/layout.tsx:162-165` para `fetchStreak(userId)`, y cachear en memoria por sesión `guide_data` en `QuickStudyGuideModal` (invalidando solo si `force = true`).

---

## 5. RESUMEN EJECUTIVO DE IMPACTO ESTIMADO

| Mejora | Esfuerzo | Riesgo | Reducción de Egress en su flujo |
| :--- | :---: | :---: | :---: |
| **1. Proyección de columnas en `/stats`** | Muy bajo | Mínimo | **-85% a -92%** por visita a Estadísticas |
| **2. RPC de mazos con contadores + caché en `useDeckStore`** | Bajo–Medio | Bajo | **-90% a -97%** por visita a Inicio |
| **3. Eliminar dobles/cuádruples lecturas en detalle/estudio/IA** | Bajo | Bajo | **-50% a -75%** al entrar a mazos y generar |
| **4. Subir solo el rango PDF recortado en `DocumentUploader`** | Medio | Bajo–Medio | **-60% a -90%** en Storage Egress de PDFs grandes |
| **5. `cacheControl: '31536000'` + throttle `visibilitychange`** | Muy bajo | Mínimo | **-70% a -90%** en redescargas de imágenes y `profiles` |

Aplicando solo las **Prioridades 1, 2 y 3** (cambios puramente de consulta y caché local, sin tocar prompts, IA, Modo Docente ni PDF), el **Database Egress** se reducirá previsiblemente en **más de un 80%**, dejando un margen muy amplio dentro de los 5 GB/mes del plan gratuito.
