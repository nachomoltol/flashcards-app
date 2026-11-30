# Revisión Puntual: Fallo en PC y Modal al Importar en Web Móvil (`/shared`)

**Fecha:** 2026-11-30  
**Alcance:** Diagnóstico forense (logs reales de Supabase `fapjackhdqtnrpteujum` + código fuente) y corrección acotada sin modificar Modo Docente, diseño/PDF de guías ni consumo de IA.

---

## 1. Diagnóstico Forense de los 2 Comportamientos Observados

### 1.1 Por qué el flujo desde el PC seguía fallando al compartir / importar (Plan Free)

Los logs de `edge_logs` y `auth_logs` de Supabase (`23:42`–`23:53` UTC) y la revisión de `ShareDeckModal.tsx`, `ShareImportGateCard.tsx` y `src/app/shared/[shareId]/page.tsx` confirmaron **tres causas combinadas**:

1. **Al compartir en el móvil tras abrirlo en PC, el crédito se consumía al instante y el PC no sincronizaba el mazo ya público:**
   - En la prueba real (`23:42:14` PC Windows → `23:45:29`–`23:45:34` Android con `asesorynutricion@gmail.com` sobre el mazo `"flujo pc/móvil"`), al ver el vídeo bonificado en Android se ejecutó `claim_share_import_ad_credit` (`+1 share_credits`) e inmediatamente `activate_deck_share` (activando `is_public = true`, `share_id = b3c2735b1c44` y dejando `share_credits = 0`).
   - Al volver al PC:
     - `ShareDeckModal` solo leía `is_public` y `share_id` de la prop `deck` local en memoria (que seguía `is_public: false` hasta recargar con F5).
     - Al pulsar **"Ya vi el vídeo en el móvil / Comprobar crédito"**, `ShareImportGateCard.handleCheckWebCredit()` comprobaba únicamente `fresh.shareCredits > 0`, que ya volvía a ser `0`, mostrando *"Aún no detectamos tu crédito de vídeo"* pese a que el mazo ya estaba compartido en Supabase.
2. **Al intentar importar desde PC o navegador móvil (WhatsApp) como usuario Free, existía un callejón sin salida:**
   - En web (PC o Safari/Chrome móvil), AdMob no puede reproducirse y el modal indicaba al usuario que abriese la app móvil iOS/Android para ver el vídeo bonificado.
   - Sin embargo, en la app nativa (iOS/Android) **no existía ningún acceso en el menú para pegar un enlace `/shared/...` o código de mazo**, ni Universal Links / App Links configurados. En los logs reales (`23:53:21`–`23:53:48` con `lanzat2@autoreisen.es`) se observó exactamente este bloqueo: inició sesión en Chrome iOS (`CriOS`), `import_shared_deck_v2` devolvió `AD_REQUIRED`, abrió la app nativa iOS 23 segundos después, pero no tenía dónde abrir el enlace compartido dentro de la app.
3. **Tokens de sesión en caché sin refresco previo:**
   - `ShareDeckModal`, `ShareImportGateCard`, `SharedDeckPage` y `useDeckStore` llamaban directamente a `supabase.auth.getSession()`, que puede devolver un `access_token` expirado o revocado en `localStorage` (como el `403 Session not found` registrado en `auth_logs`), provocando respuestas `AUTH_REQUIRED` en los Server Actions.

---

### 1.2 Por qué en Web Móvil (`/shared/...`) aparecía directamente el modal `"Desbloquear importación"` con aviso de sesión/cuota

En `src/app/shared/[shareId]/page.tsx` había dos fallos en la lógica de preflight (`handleImport`) y carga de sesión:

1. **Secuestro de `AUTH_REQUIRED` por el modal `"Desbloquear importación"`:**
   - Si el navegador tenía una sesión caducada o revocada en caché (`user?.id` aún presente en `useAuthStore`, pero `getShareImportQuotaAction` devolvía `{ success: false, error: 'AUTH_REQUIRED' }`), `handleImport` pasaba el `if (!user?.id)` y entraba en el bloque `if (!quota.success)` -> refrescaba cuota -> seguía `!refreshed.success` -> ejecutaba `setShowImportGate(true)` **en lugar de limpiar la sesión inválida y redirigir a `/login?next=...`**.
   - El resultado visual era exactamente el observado: al pulsar **"Importar a mis Mazos"**, se abría el modal `"Desbloquear importación"` mostrando el aviso rojo de sesión/cuota en vez de enviar al inicio de sesión.
2. **Condición de carrera con `isAuthLoading` y `autoImport=1`:**
   - `SharedDeckPage` no esperaba a `isLoading` (`isAuthLoading`) de `useAuthStore` ni validaba la frescura del token antes de ejecutar el preflight o `autoImport=1`. Además, si al refrescar la cuota resultaba válida y con cupo/crédito disponible (o PRO), no continuaba directamente hacia la importación cuando había fallado una carga inicial previa.

---

## 2. Correcciones Implementadas

1. **Sesión cliente siempre fresca (`src/lib/supabase/clientSession.ts`):**
   - Nuevo helper `getValidClientSession()` que verifica `expires_at` (margen de 60 s) y llama a `supabase.auth.refreshSession()` automáticamente antes de invocar Server Actions, descartando JWT caducados e irrecuperables.
   - Integrado en `src/app/shared/[shareId]/page.tsx`, `src/components/decks/ShareDeckModal.tsx`, `src/components/decks/ShareImportGateCard.tsx` y `src/stores/useDeckStore.ts` (`activateShareDeck` y `revokeShareDeck`).

2. **Redirección limpia a Login y flujo correcto en `/shared/[shareId]` (`src/app/shared/[shareId]/page.tsx`):**
   - Si `loadQuota()` o `handleImport()` detectan ausencia de sesión válida o `AUTH_REQUIRED`, limpian la sesión local caducada (`supabase.auth.signOut({ scope: 'local' })` + `setSession(null)`) y redirigen inmediatamente a `/login?next=/shared/<shareId>?autoImport=1` (guardando `pending_import_share_id`), **sin abrir nunca el modal `"Desbloquear importación"` por un fallo de sesión**.
   - Si al refrescar la cuota el usuario es Admin/PRO con cupo o Free con `importCredits > 0`, continúa y completa la importación directamente.
   - El efecto `autoImport` ahora espera a `!isAuthLoading`.
   - Pasa `shareCode={shareId}` y `onAuthRequired={redirectToLogin}` a `<ShareImportGateCard />`.

3. **Sincronización real PC ↔ Móvil al compartir (`src/components/decks/ShareDeckModal.tsx` y `src/components/decks/ShareImportGateCard.tsx`):**
   - Añadido `syncDeckShareState()` en `ShareDeckModal`: consulta en Supabase (`decks.is_public`, `decks.share_id`) al abrir el modal y al pulsar **"Ya vi el vídeo en el móvil / Comprobar crédito"** (`onAlreadyCompletedCheck`).
   - Si el enlace ya fue activado desde la app móvil, el PC lo detecta al instante, actualiza `useDeckStore` y muestra el enlace listo para copiar en lugar de responder *"Aún no detectamos tu crédito"*.
   - Si `ShareImportGateCard` recibe `AUTH_REQUIRED` y dispone de `onAuthRequired`, muestra el botón directo **"Iniciar sesión"** en lugar de un bucle de reintentos.
   - En Web (PC y navegador móvil) al importar, muestra el **código copiable del mazo** y pasos claros para abrirlo dentro de la app móvil.
   - Mantiene intacta la ocultación fail-closed de botones PRO/Stripe y precios en apps nativas iOS y Android (`isNativeContainer`).

4. **Entrada directa para importar enlaces/códigos en la App móvil y Web (`src/components/ui/NewMenuDropdown.tsx`):**
   - Añadida la opción **"Importar mazo compartido"** en el menú **Crear** (disponible en App iOS, App Android, Web móvil y PC).
   - Permite pegar cualquier enlace `https://.../shared/<código>` o solo el código corto (ej. `b3c2735b1c44`) y abrir `/shared/<código>` **dentro de la propia app nativa**, donde el usuario Free puede ver el vídeo bonificado de AdMob e importar el mazo sin callejón sin salida.

5. **Traducciones (`src/locales/es.json` y `src/locales/en.json`):**
   - Añadidas las claves de `dashboard.import_shared_*` y `share_quota` (`sign_in_btn`, `web_mobile_share_hint`, `web_mobile_import_hint`, `deck_code_label`).

---

## 3. Reglas Protegidas y Verificación Técnica

- **Modo Docente intacto:** 0 cambios.
- **Diseño y PDF de la Guía de Repaso intactos:** 0 cambios.
- **Cero gasto extra en IA:** 0 llamadas ni tokens adicionales.
- **Validación JSON (`es.json`, `en.json`):** `JSON OK { esShareQuota: 29, enShareQuota: 29, esImportKey: 'Importar mazo compartido', enImportKey: 'Import shared deck' }`.
- **TypeScript (`npx tsc --noEmit`):** Exit code `0` (0 errores).
- **ESLint (`npx eslint src/ --quiet`):** Exit code `0` (0 errores).
