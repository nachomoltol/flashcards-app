# REPORTE DE IMPLEMENTACIÓN: COMPARTIR E IMPORTAR MAZOS (CUOTAS, REVOCACIÓN Y SEGURIDAD)

**Fecha:** 29 de noviembre de 2026  
**Rama:** `main`  
**Control de calidad:**
- `JSON.parse` (`src/locales/es.json`, `src/locales/en.json`): OK
- `npx tsc --noEmit`: 0 errores (código de salida `0`)
- `npx eslint src/ --quiet`: 0 errores (código de salida `0`)

> [!IMPORTANT]
> **Acción pendiente en Supabase (`fapjackhdqtnrpteujum`):** La migración [20261129230000_shared_decks_security_and_quotas.sql](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/supabase/migrations/20261129230000_shared_decks_security_and_quotas.sql) queda incluida y documentada en el repositorio, **lista para aplicarse en Supabase** (`supabase db push` o SQL Editor / MCP `apply_migration`). Hasta que se aplique en la instancia remota, las nuevas RPCs de cuota y activación devolverán `MIGRATION_REQUIRED`.

---

## 1. SEGURIDAD EN IMPORTACIÓN Y ENLACES PÚBLICOS

### 1.1. Blindaje de `import_shared_deck` y nuevas RPCs (`20261129230000_shared_decks_security_and_quotas.sql`)
- Se revoca `EXECUTE` a `PUBLIC` y `anon` sobre `import_shared_deck`, `import_shared_deck_v2`, `get_share_import_quota`, `claim_share_import_ad_credit`, `activate_deck_share` y `revoke_deck_share`, concediendo acceso únicamente a `authenticated` y `service_role`.
- Dentro de las funciones `SECURITY DEFINER`, cuando la llamada no proviene de `service_role` (`COALESCE(auth.role(), '') <> 'service_role'`), se exige `auth.uid() IS NOT NULL`, se rechaza cualquier `p_target_user_id <> auth.uid()` (`UNAUTHORIZED`) y se ignoran flags de privilegio (`p_is_admin_email`, `p_is_test_device`).
- En [src/lib/supabase/serverAuth.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/lib/supabase/serverAuth.ts), [src/app/actions/importSharedDeck.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/actions/importSharedDeck.ts) y [src/app/actions/sharedDeck.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/actions/sharedDeck.ts), la identidad se resuelve estrictamente en servidor mediante `supabase.auth.getUser(token)` o cookie de sesión, eliminando el parámetro no verificado `targetUserId` que antes aceptaba el cliente.

### 1.2. Cierre de exposición pública indiscriminada y vista previa acotada
- En la migración SQL se eliminan las políticas abiertas `decks_select_public` y `cards_select_public` (que permitían consultar todos los mazos públicos y todas sus tarjetas vía PostgREST sin conocer un `share_id`).
- Se crea la RPC pública segura `get_shared_deck_preview(p_share_id)` (accesible vía [getSharedDeckPreviewAction](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/actions/sharedDeck.ts)), que exige `share_id` exacto con `is_public = true` y devuelve únicamente metadatos públicos, `cards_count` y **como máximo 3 tarjetas de vista previa**, sin descargar el mazo entero en red ni exponer `notes`, `note_image_url` o `summary_guide`.
- Al importar, `import_shared_deck_v2` sigue clonando el **100% de las tarjetas** del mazo (`COALESCE` intacto, sin recortes ni filtros) con parámetros FSRS vírgenes (`state = 0`, `reps = 0`, `due = now()`).
- Se mantiene intacto el flujo de login/registro y regreso automático (`pending_import_share_id` + `/login?next=/shared/<id>?autoImport=1`) en [src/app/shared/[shareId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/shared/%5BshareId%5D/page.tsx).

---

## 2. REVOCAR / DESACTIVAR ENLACE COMPARTIDO

- **Backend / Store:** Nueva RPC `revoke_deck_share(p_deck_id, p_user_id)` + Server Action `revokeDeckShareAction` + acción `revokeShareDeck(deckId)` en [src/stores/useDeckStore.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/stores/useDeckStore.ts), que fija `is_public = false` sin consumir cuota.
- **Interfaz:** En [src/components/decks/ShareDeckModal.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/decks/ShareDeckModal.tsx), cuando un mazo está público muestra la insignia `Público` y el botón **"Desactivar enlace público"** (*Disable public link*). Al desactivarlo, la tarjeta pasa a estado `Privado` con aviso explícito de que el enlace deja de estar disponible hasta volver a activarlo.
- En [src/components/decks/DecksView.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/decks/DecksView.tsx) se sustituyó la instantánea estática `sharingDeck` por `sharingDeckId` reactivo para que el modal refleje al instante cambios entre público y privado.

---

## 3. LÍMITES MENSUALES INDEPENDIENTES DE LAS 20 GENERACIONES

### 3.1. Esquema de contadores independientes (`api_limits` y `device_limits`)
- **Nuevas columnas en `public.api_limits`:** `shares_count_this_month`, `share_credits`, `imports_count_this_month`, `import_credits`, `share_import_reset_at`.
- **Nuevas columnas en `public.device_limits`:** `shares_count_this_month`, `imports_count_this_month` (escudo anti-multicuentas por dispositivo en plan Free).
- **Reinicio mensual limpio:** Todas las nuevas RPCs aplican *lazy reset* al cambiar de mes UTC (`date_trunc('month', NOW() AT TIME ZONE 'UTC')`) únicamente sobre estos contadores, **sin modificar ni descontar en ningún caso `generations_count` (cuota de 20 generaciones) ni `guides_unlocked_this_month`**.

### 3.2. Reglas por plan y experiencia Web vs App Móvil
- **Plan Free (`3/mes` compartir + `3/mes` importar):**
  - Compartir por primera vez (o reactivar un enlace revocado) y cada importación de un mazo compartido requieren tener 1 crédito bonificado por vídeo (`share_credits` / `import_credits`), hasta un tope mensual de **3** por acción. Copiar un enlace que ya estaba activo no consume cuota ni pide vídeo.
  - **En App Nativa (Android / iOS):** [ShareImportGateCard.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/decks/ShareImportGateCard.tsx) muestra el botón para ver un vídeo corto con `showAdMobRewardedAd()` + `claimShareImportAdCreditAction`, ejecutando automáticamente la activación o importación al terminar el anuncio. En `isNativeIOS` no se muestra ningún enlace ni precio de Stripe (cumplimiento App Store 3.1.1).
  - **En Navegador Web (PC / Safari / Chrome fuera de app):** Al abrir un enlace `/shared/...` o intentar compartir desde Web en plan Free sin crédito previo, muestra claramente:
    1. Opción PRO via Stripe Checkout (hasta 10/mes sin vídeos).
    2. Opción gratuita desde App móvil (enlaces oficiales App Store / Google Play + botón **"Ya vi el vídeo en el móvil / Comprobar crédito"** para validar el crédito en Supabase y continuar al instante en la web).
- **Plan PRO / VIP (`10/mes` compartir + `10/mes` importar):**
  - Hasta **10** comparticiones y **10** importaciones al mes sin requisito de vídeo, mostrando contador actualizado y aviso claro al alcanzar `10/10`.

---

## 4. ARCHIVOS TOCADOS Y CREADOS

- `supabase/migrations/20261129230000_shared_decks_security_and_quotas.sql` *(nuevo)*
- `src/types/database.ts`
- `src/lib/supabase/serverAuth.ts` *(nuevo)*
- `src/app/actions/sharedDeck.ts` *(nuevo)*
- `src/app/actions/importSharedDeck.ts`
- `src/stores/useDeckStore.ts`
- `src/components/decks/ShareImportGateCard.tsx` *(nuevo)*
- `src/components/decks/ShareDeckModal.tsx`
- `src/components/decks/DecksView.tsx`
- `src/components/decks/index.ts`
- `src/app/shared/[shareId]/page.tsx`
- `src/locales/es.json` y `src/locales/en.json`

*(Modo Docente, diseño/PDF de guías, cobertura de tarjetas y consumo de IA permanecen 100% intactos).*
