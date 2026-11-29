# AUDITORÍA DE SOLO LECTURA: COMPARATIVA DE VÍDEO BONIFICADO Y MODAL (GENERAR MAZO VS. COMPARTIR/IMPORTAR EN MÓVIL)

**Fecha:** 29 de noviembre de 2026  
**Modo de ejecución:** Estrictamente de solo lectura (`0` modificaciones de código, base de datos o configuraciones; `0` commits).

---

## RESUMEN EJECUTIVO (POR QUÉ NO APARECE IGUAL EN MÓVIL HOY)

La auditoría ha verificado dos causas principales (una bloqueante en base de datos y otra de diseño/arquitectura UI) por las que en móvil el flujo de **Compartir / Importar** no se comporta como el de **Generar Mazo**:

1. **Causa raíz bloqueante en Supabase (`fapjackhdqtnrpteujum`):** Tras consultar directamente `pg_proc` e `information_schema.columns` en la base de datos activa, **la migración `20261129230000_shared_decks_security_and_quotas.sql` todavía NO está aplicada**. Solo existe la función antigua `import_shared_deck` y no existen las columnas (`shares_count_this_month`, `share_credits`, `imports_count_this_month`, `import_credits`, `share_import_reset_at`) ni las nuevas RPCs (`get_share_import_quota`, `claim_share_import_ad_credit`, `activate_deck_share`, `import_shared_deck_v2`). Por eso, en producción hoy:
   - Al intentar **Importar**, `importSharedDeck` recibe `MIGRATION_REQUIRED` y muestra un banner rojo de error **sin abrir el panel/vídeo** (`showImportGate` queda en `false`).
   - Al intentar **Compartir**, tras ver el vídeo `claimShareImportAdCreditAction` también falla con `MIGRATION_REQUIRED`.
2. **Diferencia visual y estructural respecto a Generar Mazo:** Al generar un mazo se abre el modal global **`ProModal`** (centrado, con fondo oscuro, precarga de AdMob y flujo estandarizado), mientras que Compartir/Importar usa **`ShareImportGateCard`** embebido dentro de `ShareDeckModal` o **inline debajo del botón** en `/shared/[shareId]` (donde `<ProModal />` ni siquiera está montado porque la ruta vive fuera de `(dashboard)/layout.tsx`).

---

## 1. FLUJO DE REFERENCIA: GENERAR MAZO EN PLAN FREE (MÓVIL iOS / ANDROID)

1. **Comprobación preventiva (*Zero Latency Guard*):**
   - Al pulsar *"Generar preguntas con IA"* (`src/app/(dashboard)/decks/[id]/page.tsx`) o desde `DocumentUploader.tsx`, `HandwrittenNotesUploader.tsx` o `UrlCardGenerator.tsx`, se llama a `checkUserGenerationQuota(user?.id)` (`src/lib/quotaGuard.ts`), que ejecuta la RPC `check_api_limit`.
   - Si `canGenerate === false` (`AD_REQUIRED` o `LIMIT_REACHED`), el componente llama inmediatamente a:
     ```ts
     useProModalStore.getState().openProModal(true, featureName, onRewardSuccess)
     ```
2. **Presentación unificada en `ProModal` (`src/components/subscription/ProModal.tsx`):**
   - Abre un modal centrado (`role="dialog"`, `z-50`, `bg-black/85 backdrop-blur-md`) visible en toda la pantalla sobre cualquier vista de `(dashboard)`.
   - Al abrirse en app nativa (`platform.isNativeApp`), ejecuta `preloadRewardedAd()` automáticamente en segundo plano para que el anuncio ya esté listo al pulsar.
   - En **Android nativo**: muestra información PRO (`flashmente.com`, sin checkout Stripe) + tarjeta ámbar protagonista con el contador de generaciones mensuales y el botón naranja **"Ver vídeo corto (+1 generación gratis)"**.
   - En **iOS nativo**: oculta cualquier referencia PRO/web de Stripe y muestra directamente la tarjeta ámbar con **"Ver vídeo corto (+1 generación gratis)"**.
3. **Ejecución del anuncio y reintento automático (`handleWatchAd`):**
   - Al pulsar el botón, invoca `showAdMobRewardedAd()` (`src/lib/admob.ts`).
   - Si `result.completed === true`, invoca `claimAdRewardAction(user?.id, accessToken, 'deck', clientDeviceId)` (que ejecuta `add_bonus_credit` en Supabase).
   - Actualiza inmediatamente los contadores locales, refresca límites en segundo plano y muestra la pantalla de confirmación **`rewardChoicePrompt`** (`🎉 ¡Crédito Acreditado con Éxito!`) con el botón **"Generar en este móvil"** / **"Continuar en este dispositivo"**, que cierra el modal y ejecuta `store.onRewardSuccess()` para abrir automáticamente el generador donde se había quedado el usuario.
4. **Nota sobre cuentas de prueba:** Si la cuenta usada en móvil está en `DEFAULT_ADMIN_EMAILS` (`src/lib/config/whitelist.ts`), `check_api_limit` devuelve `is_admin: true` y salta el requisito de vídeo y cuota.

---

## 2. FLUJO ACTUAL AL COMPARTIR E IMPORTAR EN MÓVIL

### 2.1. Qué pasa hoy en producción mientras no se aplique la migración SQL
Verificado directamente en la base de datos `fapjackhdqtnrpteujum`:
- **RPCs existentes de este flujo:** solo `import_shared_deck` (versión antigua).
- **RPCs ausentes:** `get_shared_deck_preview`, `get_share_import_quota`, `claim_share_import_ad_credit`, `activate_deck_share`, `revoke_deck_share`, `import_shared_deck_v2`.
- **Columnas ausentes en `api_limits`:** `shares_count_this_month`, `share_credits`, `imports_count_this_month`, `import_credits`, `share_import_reset_at`.

Consecuencias observables en el código actual (`src/app/actions/sharedDeck.ts`, `src/app/actions/importSharedDeck.ts`, `src/components/decks/ShareDeckModal.tsx`, `src/app/shared/[shareId]/page.tsx`):
- **Al abrir `/shared/[shareId]` y pulsar *"Importar a mis Mazos"*:** `importSharedDeck` llama a `import_shared_deck_v2`, recibe error `PGRST202` (`MIGRATION_REQUIRED`), y `shared/[shareId]/page.tsx` **solo** abre `setShowImportGate(true)` para `'AD_REQUIRED' | 'FREE_MONTHLY_LIMIT_REACHED' | 'PRO_MONTHLY_LIMIT_REACHED' | 'DEVICE_LIMIT_REACHED'`. Ante `MIGRATION_REQUIRED` simplemente pinta un banner rojo arriba y **nunca muestra el botón de vídeo ni el gate**.
- **Al abrir `ShareDeckModal` en un mazo privado:** `loadQuota()` falla con `MIGRATION_REQUIRED` (`quota.success = false`). Aunque renderiza `ShareImportGateCard`, muestra contador `3/3` por defecto, no detecta si el usuario es PRO/Admin, y al terminar el vídeo `claimShareImportAdCreditAction` falla con `MIGRATION_REQUIRED`.

### 2.2. Qué ocurre en móvil una vez aplicada la migración (y por qué puede seguir sintiéndose distinto)
1. **En Compartir (`ShareDeckModal.tsx`):**
   - Si el mazo ya era público (`deck.is_public && deck.share_id`), abre directamente el enlace copiable + botón *"Desactivar enlace público"* (no pide vídeo ni gasta cuota solo por volver a copiar un enlace ya activo).
   - Si el mazo es privado (`!is_public`) en cuenta Free (`< 3/mes` sin crédito previo): en lugar de abrir `ProModal`, muestra `ShareImportGateCard` **dentro del propio `ShareDeckModal`** con el botón *"Ver vídeo corto y compartir enlace"* (en Capacitor) o aviso de app oficial (en TWA/WebView) o límite alcanzado (`3/3`).
2. **En Importar (`src/app/shared/[shareId]/page.tsx`):**
   - Primero intenta `importSharedDeck`; si devuelve `AD_REQUIRED` o `*_LIMIT_REACHED`, activa `showImportGate = true`, pintando `ShareImportGateCard` **inline debajo del botón morado "Importar a mis Mazos"** dentro de la tarjeta Hero, en lugar de abrir un modal centrado sobre toda la pantalla. En pantallas móviles, si el bloque queda por debajo del pliegue o junto al resto de elementos de la página, resulta mucho menos evidente que `ProModal`.
3. **Caso enlace abierto desde fuera de la app (WhatsApp / Safari / Chrome móvil):**
   - Si alguien pulsa un enlace `https://www.flashmente.com/shared/...` en su móvil pero este se abre en **Safari / Chrome** (fuera de la app nativa Capacitor), `Capacitor.isNativePlatform()` es `false`, por lo que AdMob nativo **no existe** en navegador web y el componente muestra la guía web/PRO + enlaces a App Store / Google Play + botón de comprobación de crédito.

---

## 3. TABLA COMPARATIVA DE DIFERENCIAS CLAVE

| Aspecto | Generar Mazo (`ProModal`) | Compartir / Importar actual (`ShareImportGateCard`) |
| :--- | :--- | :--- |
| **Estado en Supabase (`fapjackhdqtnrpteujum`)** | Migraciones ya aplicadas (`check_api_limit`, `add_bonus_credit`) | **Migración `20261129230000` aún NO aplicada** (`MIGRATION_REQUIRED`) |
| **Contenedor visual en móvil** | Modal global centrado `ProModal` (`backdrop-blur-md`, `z-50`) | Compartir: dentro de `ShareDeckModal`; Importar: bloque **inline** en `/shared/[shareId]` |
| **Dónde vive el modal** | Montado en `src/app/(dashboard)/layout.tsx` (inaccesible en `/shared/[shareId]`) | Embebido por componente; `/shared/[shareId]` no tiene `<ProModal />` |
| **Precarga de AdMob** | `preloadRewardedAd()` al abrir `ProModal` | `preloadRewardedAd()` solo cuando ya aparece `ShareImportGateCard` (tarde en `/shared`, pues solo monta tras fallar `AD_REQUIRED`) |
| **UX post-vídeo** | Pantalla de éxito + botón *"Generar en este móvil"* (`onRewardSuccess`) | Reintento automático directo (`onUnlocked`) sin pantalla de confirmación |
| **Ocultación PRO en nativo** | Oculta Stripe checkout en iOS y Android nativos; iOS oculta incluso mención a web | Tras el ajuste `34595f2`, oculta botón/precio PRO en ambos nativos (iOS y Android) |

---

## 4. PROPUESTA CONCRETA DE ALINEACIÓN (PARA CUANDO SE APRUEBE EJECUTAR)

Para que Compartir e Importar se sientan idénticos, fluidos y previsibles en la app móvil (sin tocar Modo Docente, diseño/PDF de guías ni añadir gasto de IA):

1. **Paso 1 obligatorio — Aplicar la migración SQL en Supabase:**
   - Ejecutar `supabase/migrations/20261129230000_shared_decks_security_and_quotas.sql` en el proyecto `fapjackhdqtnrpteujum` para habilitar las 5 columnas de cuota y las 7 RPCs.
2. **Paso 2 — Mover `<ProModal />` a un alcance accesible también desde `/shared/[shareId]` (o usar un modal dedicado equivalente en `/shared`):**
   - Actualmente `<ProModal />` solo se monta en `(dashboard)/layout.tsx`. Si se añade soporte en `useProModalStore` para `featureName: 'share' | 'import'` (con textos dedicados `3/mes Free` / `10/mes PRO`, sin confundirlo con las `20/100` generaciones) o se convierte la vista de desbloqueo de `/shared/[shareId]` en un **modal centrado tipo `dialog`** idéntico al de `ProModal`, el usuario móvil tendrá exactamente la misma experiencia visual protagonista al pulsar *"Importar a mis Mazos"*.
3. **Paso 3 — Precargar AdMob antes del clic en móvil:**
   - En `/shared/[shareId]` (y en `ShareDeckModal` al abrirse), llamar a `preloadRewardedAd()` en cuanto se detecta usuario Free en app nativa, para que al pulsar *"Ver vídeo corto"* el anuncio arranque al instante sin esperas ni fallos de timeout.
4. **Paso 4 — Comprobar primero la cuota en `/shared/[shareId]` antes de disparar error y mantener transparencia en pruebas:**
   - Si `quota.error === 'MIGRATION_REQUIRED'`, mostrar un aviso explícito de mantenimiento/migración pendiente en lugar de simular cupos `3/3`.
   - En pruebas manuales en iOS/Android, verificar con una **cuenta Free que no esté en `DEFAULT_ADMIN_EMAILS`** (`whitelist.ts`) y probando sobre un mazo **privado** (si se prueba Compartir) o dentro de la **app nativa Capacitor** (no en Safari/Chrome externo, donde los anuncios AdMob no corren).
