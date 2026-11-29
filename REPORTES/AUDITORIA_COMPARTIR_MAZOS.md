# AUDITORÍA DE SOLO LECTURA: FUNCIÓN COMPARTIR MAZOS (`/shared`) E IMPORTAR

**Fecha:** 29 de noviembre de 2026  
**Modo de ejecución:** Estrictamente de solo lectura (`0` modificaciones de código, base de datos o configuraciones; `0` commits).

---

## RESUMEN EJECUTIVO

Actualmente, la función de **Compartir Mazo** y su importación en **`/shared/[shareId]`** operan como un flujo **100% abierto, ilimitado y gratuito**, sin distinción entre usuarios **Free**, **Pro** o **VIP**, sin anuncios bonificados (*rewarded ads*) y sin fecha de caducidad ni botón para revocar un enlace público desde la interfaz.

La auditoría también ha identificado **riesgos técnicos críticos y de privacidad** importantes antes de añadir cuotas o monetización: el principal es que la función RPC `import_shared_deck` en Supabase tiene `SECURITY DEFINER`, permiso de ejecución para `anon` y `authenticated`, y acepta `p_target_user_id` sin verificar `auth.uid()`, mientras el Server Action `importSharedDeck` confía en el `targetUserId` recibido del cliente cuando se pasa explícitamente.

---

## 1. BOTÓN Y FLUJO DE "COMPARTIR" DENTRO DEL MAZO

### 1.1. Dónde aparece el botón
1. **Vista de detalle del mazo (`src/app/(dashboard)/decks/[id]/page.tsx`):** Botón **"Compartir"** dentro del panel de gestión del mazo, que abre `<ShareDeckModal>` (`setIsShareModalOpen(true)`).
2. **Dashboard de mazos (`src/components/decks/DecksView.tsx`):** Opción **"Compartir Mazo"** dentro del menú desplegable de tres puntos (`⋮`) en las tarjetas de mazos de estudio (no en tarjetas de carpetas), que llama a `handleOpenShare(deck)` y abre `<ShareDeckModal>`.

### 1.2. Qué hace exactamente al pulsarlo
Al abrirse `ShareDeckModal` (`src/components/decks/ShareDeckModal.tsx`):
- Si el mazo ya tiene `deck.share_id && deck.is_public`, reutiliza directamente ese `share_id` sin escribir nada en base de datos.
- En caso contrario, llama a `shareDeck(deck.id)` en `src/stores/useDeckStore.ts`:
  1. Genera un código aleatorio de 12 caracteres (`crypto.randomUUID().replace(/-/g, '').slice(0, 12)`, o fallback `Math.random().toString(36).substring(2, 14)`).
  2. Ejecuta desde el cliente un `UPDATE` en Supabase sobre `public.decks`:
     ```sql
     UPDATE decks SET is_public = true, share_id = <shareId> WHERE id = <deckId>
     ```
     *(Autorizado por la política RLS `decks_update_own`, que exige `user_id = auth.uid()`).*
  3. Actualiza el estado local de Zustand (`decks` y `currentDeck`) y construye la URL `${window.location.origin}/shared/${shareId}`.
  4. Permite copiar el enlace al portapapeles o abrir la página pública (`window.open(shareUrl, '_system')` en iOS nativo o enlace `target="_blank"` en web/Android).

### 1.3. Caducidad, revocación y límites al compartir
- **¿Caduca?** **No.** La tabla `decks` no tiene columna de expiración; el enlace sigue activo indefinidamente mientras `is_public = true` y el mazo exista.
- **¿Se puede revocar desde la app?** **No.** No existe botón, interruptor ni acción en `ShareDeckModal.tsx`, `DecksView.tsx`, `decks/[id]/page.tsx` ni `useDeckStore.ts` para desactivar `is_public = false` ni regenerar/borrar `share_id`. Una vez compartido, solo podría revertirse borrando el mazo o editando la fila directamente en Supabase.
- **¿Existe límite o control de uso al compartir?** **Ninguno.** No hay tope de mazos compartibles, ni comprobación de `tier` (`free`/`pro`/`vip`), ni uso de `api_limits` o `device_limits`.

---

## 2. VISTA PÚBLICA `/shared/[shareId]` Y BOTÓN "IMPORTAR A MIS MAZOS"

### 2.1. Qué consulta y qué muestra al abrir el enlace
La ruta `src/app/shared/[shareId]/page.tsx` es un **Client Component** (`'use client'`) fuera del layout autenticado `(dashboard)`:

- **Consulta en Supabase (directamente desde el navegador):**
  ```ts
  supabase
    .from('decks')
    .select('id, title, description, color, is_public, share_id, created_at, cards(id, front, back, card_format, card_type)')
    .eq('share_id', shareId)
    .eq('is_public', true)
    .single()
  ```
- **Por qué funciona sin sesión:** En la base de datos activa (`fapjackhdqtnrpteujum`) existen dos políticas RLS para el rol `{public}` (incluye `anon` y `authenticated`):
  - `decks_select_public`: `is_public = true`
  - `cards_select_public`: `EXISTS (SELECT 1 FROM decks WHERE decks.id = cards.deck_id AND decks.is_public = true)`
- **Qué renderiza en pantalla:**
  - Si no existe o `is_public` no es `true`: pantalla *"Mazo no disponible"* con enlace a `/decks`.
  - Si existe: badge *"Mazo Compartido Público"*, título, color, descripción, contador total (`cardsCount`), badge *"FSRS virgen (estudio desde cero)"*, el botón **"Importar a mis Mazos"** y una **vista previa de hasta 3 tarjetas** (`(deck.cards || []).slice(0, 3)`) usando `<FormattedCardView isRevealed={true} interactive={false} />` (pregunta + respuesta, sin `notes` ni `note_image_url`), más un bloque inferior con `+{remainingCardsCount} tarjetas adicionales más`.

### 2.2. Qué ocurre al pulsar "Importar a mis Mazos"
- **Con sesión iniciada (`user?.id` presente):**
  1. Llama al Server Action `importSharedDeck(shareId, user.id)` (`src/app/actions/importSharedDeck.ts`).
  2. Si tiene éxito y devuelve `newDeckId`, redirige inmediatamente con `router.push('/decks/' + result.newDeckId)`.
- **Sin sesión iniciada (`!user?.id`):**
  1. Muestra bajo el botón el aviso *"Inicia sesión o crea tu cuenta gratis para guardarlo en tu colección"*.
  2. Al pulsar, guarda `pending_import_share_id = shareId` en `sessionStorage` y redirige a `/login?next=%2Fshared%2F${shareId}%3FautoImport%3D1`.
  3. Tanto `AuthForm.tsx` (login directo, registro sin verificación o demo) como `/auth/callback/page.tsx` (si hay confirmación por correo) respetan el parámetro `next` y devuelven al usuario a `/shared/${shareId}?autoImport=1`.
  4. Al volver autenticado, un `useEffect` en `shared/[shareId]/page.tsx` detecta `?autoImport=1` o `sessionStorage.getItem('pending_import_share_id') === shareId`, limpia `sessionStorage` y dispara `handleImport()` automáticamente una vez (`autoImportTriggeredRef`).

---

## 3. COPIA EN SUPABASE Y ESTADO DE LOS DATOS AL IMPORTAR

Al invocar `importSharedDeck(shareId, targetUserId)`, este llama a la función PostgreSQL `public.import_shared_deck(p_share_id text, p_target_user_id uuid)` (`SECURITY DEFINER`, `SET search_path TO 'public'`). Inspeccionada directamente en la base de datos real:

### 3.1. Qué filas inserta en Supabase
1. **`public.decks`:** inserta **`1` nueva fila** asignada a `p_target_user_id`.
2. **`public.cards`:** inserta **`N` nuevas filas** (una por cada fila de `cards` perteneciente al `deck_id` origen) en un único `INSERT ... SELECT`.
3. **Tablas que NO toca:** no inserta nada en `reviews`, `notes`, `api_limits`, `device_limits` ni `daily_streaks`.

### 3.2. Qué campos se copian y qué campos se omiten o reinician
- **En `decks`:**
  - **Se copia:** `title`, `description`, `color`.
  - **Se reinicia/fija:** `user_id = p_target_user_id`, `parent_id = NULL` (siempre en raíz), `is_folder = false`, `is_public = false`, `share_id = NULL` (el mazo importado nace privado), `is_collaborative = false`.
  - **NO se copia:** `summary_guide` (la Guía Rápida / Cheat Sheet del autor queda en `NULL` en el mazo copiado).
- **En `cards`:**
  - **Se copia:** `front`, `back`, `card_type` (fallback `'standard'`), `card_format` (fallback `'basic'`), `"cardFormat"` (fallback `'basic'`).
  - **NO se copia:** `notes` (notas aclaratorias del usuario), `note_image_url` (imágenes en Supabase Storage asociadas a notas), ni `note_id`.
- **Estado FSRS inicial de cada tarjeta importada:**
  - `due = now()` (pendientes desde el primer momento), `stability = 0`, `difficulty = 0`, `state = 0` (`New`), `reps = 0`, `lapses = 0`, `last_review = NULL`.

### 3.3. Reimportación y cambios posteriores en el mazo original
- **Si se importa el mismo mazo más de una vez:** No existe control de duplicados ni campo de trazabilidad (`source_deck_id`). Cada importación crea **un mazo nuevo completo repetido** con sus `N` tarjetas duplicadas (incluso si lo importa el propio autor original).
- **Si el mazo original se edita o elimina después:** Es una **copia independiente (instantánea)** sin clave foránea al mazo padre. Los cambios o el borrado posterior del autor original no afectan al mazo ya importado por otros usuarios.

---

## 4. RELACIÓN CON PLAN FREE, PLAN PRO Y ANUNCIOS DE VÍDEO

### 4.1. Estado actual en Compartir e Importar
- **Cuotas y planes:** Actualmente **no existe ningún contador, límite mensual, validación de `tier` (`free`/`pro`/`vip`) ni comprobación de `device_id`** al compartir (`shareDeck`) ni al importar (`importSharedDeck` / `import_shared_deck`).
- **Anuncios de vídeo y `ProModal`:** Actualmente ni `ShareDeckModal` ni `/shared/[shareId]` interactúan con `useProModalStore`, `ProModal` ni `src/lib/admob.ts`.

### 4.2. Piezas reutilizables ya existentes en Flashmente
Si se decide limitar o monetizar la importación (o el número de compartidos/importaciones mensuales), el sistema ya dispone de:
1. **Tablas de cuota y escudo anti-abuso:**
   - `public.api_limits` (por `user_id`): ya guarda `tier` (`free`, `pro`, `vip`), `generations_count`, `bonus_credits`, `welcome_generations`, `tutor_consultations_count`, `tutor_ad_credits`, `guides_unlocked_this_month`, `guides_reset_at`.
   - `public.device_limits` (por `device_id`): controla topes mensuales por terminal físico (`generations_count`, `welcome_generations_used`, `guides_unlocked_this_month`, `reset_at`) para evitar elusión mediante multicuentas.
2. **Patrones de UI y desbloqueo existentes:**
   - **`ProModal` + `useProModalStore`:** soporta `featureName` (`'pdf' | 'audio' | 'video' | 'youtube' | 'print' | 'general' | 'tutor'`), recarga límites con `getUserLimitsAction`, lanza `showAdMobRewardedAd()` + `claimAdRewardAction` en app nativa Android/iOS, muestra Stripe Checkout en Web Desktop (oculto en `isNativeIOS`), y ofrece comprobación híbrida de saldo en Web PC tras ver anuncio en móvil.
   - **`QuickStudyGuideModal`:** usa el patrón de cupo mensual fijo + desbloqueo por anuncio con `unlock_deck_summary_with_ad` (tope mensual de 3 en Free tanto por cuenta como por dispositivo; ilimitado en PRO/VIP).
3. **Condicionante arquitectónico clave de `/shared/[shareId]`:**
   - `<ProModal />` solo está montado dentro de `src/app/(dashboard)/layout.tsx`. Como `/shared/[shareId]` está fuera de `(dashboard)`, **hoy no tiene `<ProModal />` montado**.
   - Además, los enlaces compartidos suelen abrirse **en navegador web** (por ejemplo desde WhatsApp/Telegram) y **no dentro de Capacitor Android/iOS**, donde sí funciona AdMob (`showAdMobRewardedAd()`). Un muro obligatorio de vídeo AdMob en `/shared/[shareId]` no podría reproducir anuncios nativos en navegador web salvo flujo alternativo web/híbrido o descarga desde la app.

---

## 5. RIESGOS, HUECOS Y PUNTOS CRÍTICOS DETECTADOS

1. **[CRÍTICO — Seguridad] RPC `import_shared_deck` abierta a `anon` y sin comprobar `auth.uid()`:**
   - En PostgreSQL, `import_shared_deck(p_share_id text, p_target_user_id uuid)` es `SECURITY DEFINER`, tiene permiso `EXECUTE` otorgado a **`anon` y `authenticated`**, y confía ciegamente en `p_target_user_id` sin comprobar `auth.uid() = p_target_user_id`.
   - Asimismo, en `src/app/actions/importSharedDeck.ts`, si el cliente pasa `targetUserId`, la Server Action **ni siquiera ejecuta `supabase.auth.getUser()`** y reenvía `targetUserId` directo al RPC con el cliente anónimo.
   - **Impacto:** Cualquiera con la `anon key` pública puede invocar el RPC por REST contra cualquier `user_id` conocido e inyectarle mazos en su cuenta, y **cualquier límite futuro aplicado solo en frontend o Server Action sería evitable** llamando directamente al RPC si no se blinda antes en SQL (`auth.uid()` y `REVOKE EXECUTE ON FUNCTION ... FROM anon`).

2. **[ALTO — Privacidad y control del autor] Imposibilidad de revocar el enlace + descarga completa de tarjetas y listado público:**
   - No hay UI para desactivar `is_public = false` una vez compartido el mazo.
   - En `/shared/[shareId]`, aunque solo se pintan 3 tarjetas en vista previa, el `.select('..., cards(...)')` descarga **todas** las tarjetas del mazo en la respuesta JSON de red incluso sin iniciar sesión.
   - La política `decks_select_public` (`is_public = true`) y `cards_select_public` permiten a cualquier usuario o script consultar vía API REST pública de Supabase **todos los mazos públicos del sistema** (`decks?is_public=eq.true`) y todas sus tarjetas, no únicamente conociendo un `share_id` concreto.

3. **[MEDIO — Abuso y volumen en BD] Importación ilimitada de mazos grandes y reimportaciones repetidas:**
   - No hay límite de frecuencia, tamaño ni deduplicación por origen (`share_id`): se puede importar el mismo mazo 10 veces seguidas (multiplicando filas en `decks` y `cards`) o crear miles de tarjetas clonadas sin coste de cuota.
   - Tampoco existe índice o restricción única por usuario+origen ni protección anti doble envío en base de datos si el usuario dispara dos peticiones concurrentes.

4. **[MEDIO — Experiencia de producto / IA indirecta] Pérdida de `summary_guide` y notas:**
   - Como `import_shared_deck` no copia `summary_guide`, si 20 estudiantes importan un mismo mazo y pulsan *"Guía Rápida"*, cada cuenta tendrá que regenerar la síntesis con Gemini (consumiendo su cuota mensual gratuita o llamadas PRO), aunque las tarjetas base sean idénticas.
   - Tampoco se copian `cards.notes` ni `cards.note_image_url` (lo que protege archivos privados de Storage del autor, pero conviene saberlo si se esperan tarjetas con anotaciones adjuntas).

5. **[BAJO — Borde en carpetas y URLs] Compartir en entorno local / carpetas:**
   - `ShareDeckModal` compone `shareUrl` con `window.location.origin` (correcto en producción `https://www.flashmente.com`, pero en local generaría URLs `localhost`).
   - En `DecksView.tsx`, solo los mazos (`!deck.is_folder`) muestran el botón `⋮` con *"Compartir Mazo"*, pero el método `shareDeck(deckId)` en el store no valida `is_folder = false` (y si ocurriera, `import_shared_deck` lo importaría igualmente con `is_folder = false`).
