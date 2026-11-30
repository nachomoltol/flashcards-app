# AUDITORÍA DE SOLO LECTURA: REINICIO DÍA 1, CERO PAGOS EN iOS Y PARIDAD DE MODALES

**Fecha:** 2026-11-30  
**Modo:** Estrictamente de solo lectura (`0` modificaciones de código, base de datos, configuraciones o `git`)  
**Commit auditado:** `7e27add` (`origin/main`)  
**Base de datos auditada:** Supabase (`fapjackhdqtnrpteujum`)

---

## RESUMEN EJECUTIVO

| Pilar auditado | Estado general | Hallazgo principal |
| :--- | :--- | :--- |
| **1. Reinicio mensual (Día 1)** | **CON RIESGO PUNTUAL** | En `api_limits` el reinicio está cubierto (cron + reinicios perezosos), pero en **`device_limits`** las 4 RPCs antiguas (`check_api_limit`, `increment_api_generation`, `add_bonus_credit`, `unlock_deck_summary_with_ad`) adelantan `reset_at` al mes siguiente sin poner a `0` `shares_count_this_month` ni `imports_count_this_month`. Si el día 1 el usuario genera tarjetas antes de compartir/importar, los contadores de dispositivo de Compartir/Importar quedarán bloqueados con los valores de noviembre hasta enero. |
| **2. Cero pagos externos en iOS (`isNativeIOS`)** | **CUMPLE EN FLUJOS DE COMPRA** | No existe ningún botón de suscripción, pasarela Stripe, enlace a checkout ni precio mostrado dentro de la app nativa de iOS (`isNativeIOS`). Únicamente quedan 2 textos estáticos informativos en `/privacidad` mencionando `Plan Gratuito / PRO`, `Flashmente PRO` y un enlace general a `https://flashmente.com`, además de mensajes de texto plano sobre funciones web en Audio/Vídeo y YouTube (sin enlaces ni precios). |
| **3. Paridad de modales y enlaces (Web / iPhone / Android)** | **BUENA CON ASIMETRÍA EN ENLACES** | Los modales críticos (`ProModal`, `ShareDeckModal`, `/shared/[shareId]`, `QuickStudyGuideModal`) respetan `safe-area-inset-*` y límites de altura con scroll. iOS ancla además el `WKWebView` en `safeAreaLayoutGuide` desde `SceneDelegate.swift`. Sin embargo, iOS **no tiene** `apple-app-site-association` ni `CFBundleURLTypes`, por lo que los enlaces `/shared/...` desde WhatsApp siempre abren en navegador externo en iPhone (donde no hay AdMob), a diferencia de Android que sí tiene App Links (`autoVerify="true"` y `assetlinks.json`). |

---

## 1. AUDITORÍA DEL REINICIO MENSUAL (DÍA 1 DE MES)

### 1.1 Estado real observado en Supabase (`fapjackhdqtnrpteujum`)

- **Cron programado (`cron.job`):**
  - Existe `jobid = 1` con programación `'0 0 1 * *'` y `active = true`.
  - Ejecuta únicamente la actualización de `api_limits.generations_count = 0, last_generation_date = CURRENT_DATE WHERE last_generation_date < CURRENT_DATE`.
  - `cron.job_run_details` figura actualmente vacío (`[]`), ya que el cron aún no ha disparado ningún cambio de mes desde su alta.
- **Tabla `api_limits` (45 filas):**
  - `null_share_import_reset`: `42` filas (las 42 previas a la migración; el código SQL contempla `IF v_rec.share_import_reset_at IS NULL OR ...`, por lo que disparan reinicio perezoso limpio al primer uso).
  - `null_guides_reset`: `0`
  - `null_last_gen_date`: `0`
  - `null_last_tutor_date`: `0`
  - `old_guides_reset`: `0`
  - `active_guides_used`: `0`
- **Tabla `device_limits` (7 filas):**
  - `null_reset_at`: `0`
  - `min_reset_at`: `'2026-12-01 00:00:00+00'`
  - `max_reset_at`: `'2026-12-01 00:00:00+00'`
  - `expired_reset_at`: `0`

### 1.2 Comportamiento por contador al llegar el Día 1

| Contador / Campo | Tabla | Cómo se reinicia el Día 1 | ¿Vuelve a 0 el Día 1? | Notas críticas |
| :--- | :--- | :--- | :--- | :--- |
| `generations_count` | `api_limits` | Cron día 1 (`00:00 UTC`) + reinicio perezoso en RPCs y `src/lib/quotaGuard.ts` | **Sí** | Si fallara el cron, `check_api_limit` y `increment_api_generation` lo resetean perezosamente. |
| `guides_unlocked_this_month` | `api_limits` | Reinicio perezoso en `unlock_deck_summary_with_ad` y `checkAndResetMonthlyGuideQuota` (`src/app/actions/generateDeckSummary.ts:446-470`) | **Sí** | Resetea cuando `guides_reset_at < currentMonthStart` (UTC) o han transcurrido `>= 32` días. |
| `shares_count_this_month`, `imports_count_this_month` | `api_limits` | Reinicio perezoso en `get_share_import_quota`, `claim_share_import_ad_credit`, `activate_deck_share`, `import_shared_deck_v2` | **Sí** | Usa `share_import_reset_at < v_current_month_start` (o `IS NULL`). |
| `share_credits`, `import_credits` | `api_limits` | Se ponen a **`0`** junto a `shares_count_this_month` e `imports_count_this_month` cuando `share_import_reset_at < v_current_month_start` | **Sí (se pierden al cambiar de mes)** | Los créditos de vídeo para compartir/importar no consumidos en noviembre caducan el 1 de diciembre. |
| `bonus_credits` | `api_limits` | No existe en `cron.job` ni en los reinicios perezosos | **No (se arrastran)** | Actualmente 1 usuario (`b9960774-87a5-4432-b713-539516b9801b`) tiene `bonus_credits = 1` y lo conservará el día 1. |
| `tutor_ad_credits` | `api_limits` | No existe en `cron.job` ni en los reinicios perezosos | **No (se arrastran)** | Los créditos por vídeo del Tutor Socrático se mantienen entre meses hasta consumirse. |
| `tutor_daily_count` | `api_limits` | Reinicio diario perezoso (`last_tutor_date < CURRENT_DATE`) | **Diario (UTC)** | Se reinicia cada día al cambiar `CURRENT_DATE` en UTC. |
| `generations_count`, `guides_unlocked_this_month` | `device_limits` | Reinicio perezoso cuando `reset_at IS NULL OR reset_at <= NOW()` | **Sí** | Todas las RPCs de dispositivo los ponen a `0`. |
| `shares_count_this_month`, `imports_count_this_month` | `device_limits` | Solo los resetean las 4 RPCs de compartir/importar | **CONDICIONADO (BUG)** | **Ver detalle en 1.3.** |

### 1.3 Hallazgo crítico detectado: Bug en `device_limits.reset_at` el Día 1

La tabla `device_limits` comparte **una sola columna `reset_at`** (actualmente fijada en `'2026-12-01 00:00:00+00'` en las 7 filas existentes) para controlar los 4 contadores mensuales por dispositivo:
1. `generations_count`
2. `guides_unlocked_this_month`
3. `shares_count_this_month`
4. `imports_count_this_month`

Al revisar las definiciones reales en `pg_proc`:
- **Las 4 RPCs anteriores** (`check_api_limit`, `increment_api_generation`, `add_bonus_credit`, `unlock_deck_summary_with_ad`) ejecutan:
  ```sql
  IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
    ...
    UPDATE public.device_limits
    SET generations_count = 0, guides_unlocked_this_month = 0, reset_at = v_next_month_start
    ...
  ```
  **Omiten poner a `0` `shares_count_this_month` e `imports_count_this_month`.**
- **Las 4 RPCs nuevas de compartir/importar** (`get_share_import_quota`, `claim_share_import_ad_credit`, `activate_deck_share`, `import_shared_deck_v2`) sí ejecutan:
  ```sql
  IF v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW() THEN
    ...
    UPDATE public.device_limits
    SET generations_count = 0, guides_unlocked_this_month = 0, shares_count_this_month = 0, imports_count_this_month = 0, reset_at = v_next_month_start
    ...
  ```

**Impacto real el 1 de diciembre:**
- Si un usuario Free en su móvil **primero** consulta o genera tarjetas (o desbloquea una guía) el 1 de diciembre, `device_limits.reset_at` saltará a `2027-01-01 00:00:00+00` dejando en el dispositivo los contadores `shares_count_this_month` e `imports_count_this_month` acumulados en noviembre.
- Cuando después intente compartir o importar ese mismo mes desde ese dispositivo, las RPCs verán `reset_at = 2027-01-01 > NOW()`, **no entrarán en el `IF` de reinicio**, y si alcanzó el tope en noviembre el bloqueo de dispositivo persistirá erróneamente durante todo diciembre (aunque `api_limits` sí haya vuelto a `0`).
- *(Nota: si el usuario hiciera compartir/importar antes de generar el día 1, sí se reiniciarían los 4 contadores a la vez).*

### 1.4 Expiración de PRO y zona horaria (UTC)

- **Degradación perezosa de PRO (`tier = 'pro'` -> `'free'`):** comprobada (`current_period_end < NOW()`) en **9 RPCs** (`check_api_limit`, `increment_api_generation`, `get_tutor_quota_status`, `record_tutor_consultation`, `unlock_deck_summary_with_ad`, `get_share_import_quota`, `claim_share_import_ad_credit`, `activate_deck_share`, `import_shared_deck_v2`), además de `getUserLimitsAction`, `checkAndResetMonthlyGuideQuota` (`src/app/actions/generateDeckSummary.ts:432-444`) y `askSocraticTutorAction` (`src/app/actions/socraticTutor.ts:168`).  
  *(Únicamente `add_bonus_credit` omite la comprobación `current_period_end < NOW()`, sin impacto práctico salvo invocación directa de un PRO caducado al añadir créditos por vídeo).*
- **Huso horario UTC:** todos los reinicios mensuales y diarios en Postgres (`CURRENT_DATE`, `NOW() AT TIME ZONE 'UTC'`) y cliente/servidor (`quotaGuard.ts` con `toISOString().slice(0, 7)`) trabajan en **UTC**. En España peninsular el cambio de mes ocurre a las **01:00** en horario de invierno (CET, UTC+1) y a las **02:00** en verano (CEST, UTC+2).

---

## 2. AUDITORÍA DE CERO PAGOS EXTERNOS EN iOS NATIVO (`isNativeIOS`)

Se revisaron todas las vistas, modales, tooltips, componentes de privacidad y Server Actions accesibles desde la app nativa de iPhone.

| Ubicación / Archivo | Qué oculta en `isNativeIOS` | Estado en iPhone nativo |
| :--- | :--- | :--- |
| `src/app/(dashboard)/layout.tsx` (líneas 375, 568, 777) | Oculta los 3 accesos/botones de suscripción del menú lateral/móvil/cabecera (`!platform.isNativeIOS`) | **Oculto** |
| `src/app/(dashboard)/settings/page.tsx` (líneas 456-560) | Oculta la tarjeta de suscripción Stripe PRO y el canje de códigos promocionales; muestra la sección neutra `"Acceso y Generaciones en iOS"` | **Oculto** |
| `src/components/subscription/ProModal.tsx` (líneas 700, 811, 1184-1207, 1284, 1413, 1486) | Oculta precios, pasarela Stripe, enlace a checkout, URLs web y campo de promo cuando `isNativeIOS` está activo | **Oculto** *(ver matiz en 2.1)* |
| `src/components/decks/ShareImportGateCard.tsx` | Usa bloqueo fail-closed (`clientPlatform === null -> return null`) y con `isNativeContainer` oculta Stripe, botón `"Hacerme PRO"`, precios, `flashmente.com` y enlaces de App Store / Play Store | **Oculto** |
| `src/components/decks/QuickStudyGuideModal.tsx` (líneas 364, 875) | `!isNativeIOS && onOpenPro` oculta el botón PRO; en límite agotado muestra el aviso específico de iOS | **Oculto** |
| `src/components/cards/UrlCardGenerator.tsx` (líneas 112-118, 444) | Evita `openProModal(false)` y oculta la etiqueta `👑 PRO` | **Oculto** *(ver matiz en 2.1)* |
| `src/components/cards/HandwrittenNotesUploader.tsx` (líneas 330-415) y `src/components/study/SocraticTutorDrawer.tsx` (líneas 70-140) | Solo invocan `openProModal(true, ...)` al agotar cuota diaria/mensual (flujo de vídeo rewarded/espera, nunca flujo promocional de pago) | **Limpio** |
| `src/components/privacy/DeleteAccountRequestButton.tsx` (líneas 7-71) | En `isNativeIOS` oculta las secciones `PrivacyProExemptionText`, `PrivacyStripeProviderBlock` y `PrivacyTermsModelProSection` | **Oculto** *(ver matiz en 2.1)* |

### 2.1 Matices detectados en iOS (sin enlaces de pago ni precios, pero conviene conocerlos)

1. **Textos planos en funciones exclusivas web (`DocumentUploader.tsx` y `UrlCardGenerator.tsx`):**
   - `src/components/cards/DocumentUploader.tsx:410-425` (Audio/Vídeo) y `src/components/cards/UrlCardGenerator.tsx:113-118` (YouTube) muestran en `isNativeIOS` un aviso de texto indicando que la función `"está disponible para cuentas sincronizadas en la versión web de Flashmente"`.
   - **Verificado:** no contiene enlace clicable, no menciona precios y no abre Stripe ni Safari.
2. **Textos estáticos en `src/app/privacidad/page.tsx`:**
   - Aunque `DeleteAccountRequestButton.tsx` sí oculta los bloques de Stripe y PRO en iOS, el texto estático de `privacidad/page.tsx` conserva menciones generales a `"Plan Gratuito / PRO"` (línea 146), `"en el modelo Flashmente PRO"` (línea 203) y un enlace al sitio general `<a href="https://flashmente.com">` (línea 112). No enlaza a pagos ni suscripciones, pero aparece si el usuario consulta `/privacidad` dentro de la app iOS.
3. **Etiqueta en `ProModal.tsx` cuando se abriera con `isLimitReached === false`:**
   - `src/components/subscription/ProModal.tsx:1184-1207` oculta Stripe, precios, URL y código promocional en `isNativeIOS`, aunque `ProModal.tsx:668` muestra el badge `'IOS'`. En la práctica, todas las entradas visibles de compra (`layout.tsx`, `settings/page.tsx`, `UrlCardGenerator.tsx`, `QuickStudyGuideModal.tsx`, `ShareImportGateCard.tsx`) están deshabilitadas en `isNativeIOS`.
4. **Banner de retorno Stripe en `DecksView.tsx` (líneas 172-187 y 531-580):**
   - Solo se renderiza si la URL recibe `?stripe_status=success|cancelled`. Al no existir flujo que inicie Stripe desde iOS, no es alcanzable de forma normal dentro de la app nativa.
5. **Server Action `unlockDeckSummaryWithAdAction` (`src/app/actions/generateDeckSummary.ts:1034-1039`):**
   - Devuelve el texto `'...Suscríbete a PRO (3,50 €/mes)...'` **únicamente** si `!platformProof?.isNative`. Desde iPhone nativo `QuickStudyGuideModal.tsx:859` envía `platform: 'ios'` (que marca `isNative: true`), por lo que esa respuesta nunca llega a iOS nativo.
6. **Llamadas `window.open(..., '_system')` en iOS (`QuickStudyGuideModal.tsx:949`, `DocumentUploader.tsx:1282`, `decks/[id]/page.tsx:151`, `ShareDeckModal.tsx`):**
   - Todas corresponden exclusivamente a abrir `/print` (exportar/imprimir cuaderno o guía PDF) o abrir una vista previa pública `/shared/[shareId]`. Ninguna abre checkout, precios ni pasarela de pago.

---

## 3. PARIDAD DE MODALES Y FLUJOS ENTRE WEB, iPHONE Y ANDROID

### 3.1 Contenedor nativo, `safe-area` y enlaces profundos (`/shared/...`)

- **iPhone (iOS nativo):**
  - `ios/App/App/SceneDelegate.swift` (`SafeAreaBridgeViewController`) ancla el `WKWebView` dentro de `view.safeAreaLayoutGuide` (arriba y abajo), evitando de raíz que la isla dinámica, el notch o la barra Home pisen la interfaz.
  - **Sin enlaces universales ni esquema propio:** `ios/App/App/Info.plist` no declara `CFBundleURLTypes` y el proyecto carece de `public/.well-known/apple-app-site-association` y entitlement de Associated Domains.
  - **Efecto práctico al abrir `/shared/...` desde WhatsApp/Mensajes en iPhone:** siempre se abre en **Safari/Chrome móvil** (web externa), **nunca** dentro de la app nativa. En el navegador externo el modal de `/shared/[shareId]` se muestra centrado correctamente, pero al intentar ver un vídeo rewarded se informa que los anuncios están disponibles en la app nativa y se guía al usuario a abrir Flashmente (`Crear -> Importar mazo compartido`) y pegar el enlace/código.
- **Android nativo:**
  - `android/app/src/main/AndroidManifest.xml` define un `<intent-filter android:autoVerify="true">` para `https://www.flashmente.com` y `https://flashmente.com`, respaldado por `public/.well-known/assetlinks.json`.
  - Cuando Android valida el dominio, tocar un enlace `/shared/...` permite abrir directamente la app instalada (con acceso a AdMob nativo); si el usuario decide abrirlo en Chrome móvil, funciona igual que en Web móvil.

### 3.2 Encaje visual (`safe-area`, altura y `scroll`) de todos los modales

| Modal / Archivo | Centrado / Márgenes | Control de altura y `scroll` | Valoración Web / iPhone / Android |
| :--- | :--- | :--- | :--- |
| `ProModal.tsx` | `safe-area-inset-*`, centrado | `max-h-[min(94dvh,94vh)]` con scroll interno | **Óptimo** en las 3 plataformas |
| `ShareDeckModal.tsx` | `safe-area-inset-*`, centrado | `max-h-[92dvh] overflow-y-auto` | **Óptimo** en las 3 plataformas |
| `src/app/shared/[shareId]/page.tsx` (modal desbloqueo) | `safe-area-inset-*`, centrado | `max-h-[min(94dvh,94vh)]` con scroll | **Óptimo** en las 3 plataformas |
| `QuickStudyGuideModal.tsx` | Padding `safe-area`, centrado | `max-h-[min(94dvh,92vh)]` con scroll interno | **Óptimo** en las 3 plataformas |
| `FeedbackModal.tsx` | `items-end sm:items-center` (bottom-sheet en móvil) | `max-h-[92vh]` | **Muy bueno** (buena adaptación táctil en móvil) |
| `src/app/(dashboard)/decks/[id]/page.tsx` (modal añadir IA) | `p-4`, centrado | `max-h-[92vh]` | **Bueno** |
| `InfoTooltip.tsx` | `p-4`, `w-[90vw] max-w-md` centrado | Sin `max-h` explícito (textos cortos) | **Bueno** |
| `StudyModesHelpModal.tsx`, `StudyRatingHelpModal.tsx`, `WelcomeTutorial.tsx`, `ExamHelpModal.tsx`, `ExamConfirmSubmitModal.tsx`, `exam/[deckId]/page.tsx` | `p-4`, centrado | Adaptados al contenido | **Bueno** |
| `DecksView.tsx` (crear, editar, eliminar, mover carpeta) | `p-4`, centrado | Sin `max-h` explícito (formularios cortos de 1 campo) | **Bueno** (funciona bien; en pantalla muy pequeña con teclado abierto queda justo) |
| `DocumentUploader.tsx` (`isPageRangeRequiredModalOpen` y `pageKeypadModal`) | `p-4` / `w-[92vw] max-w-xs` | **`isPageRangeRequiredModalOpen` no tiene `max-h` ni `overflow-y-auto`** | **Ajustado en móviles bajos** |
| `DeleteAccountModal.tsx` | `safe-area-inset-*` en contenedor externo | **Caja interior sin `max-h` ni `overflow-y-auto`** | **Ajustado si se abre teclado** en móvil pequeño |
| `study/[deckId]/page.tsx` (editar tarjeta / `isNoteModalOpen` líneas 1352-1353) y `study/combined/page.tsx` (líneas 1305, 1414) | `p-4`, centrado | **Sin `max-h` ni `overflow-y-auto` explícitos** | **Riesgo menor en móvil con teclado virtual abierto** al editar notas o preguntas largas |

---

## 4. CONCLUSIONES Y RECOMENDACIONES PARA UN PRÓXIMO PASE (SIN APLICAR CAMBIOS AQUÍ)

1. **Corregir el reinicio compartido en `device_limits` (Prioridad Alta antes del día 1):**
   - Unificar las 4 RPCs anteriores (`check_api_limit`, `increment_api_generation`, `add_bonus_credit`, `unlock_deck_summary_with_ad`) para que, cuando `v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW()`, pongan a `0` los **4 contadores** (`generations_count = 0, guides_unlocked_this_month = 0, shares_count_this_month = 0, imports_count_this_month = 0`) antes de avanzar `reset_at = v_next_month_start`.
2. **Validar si se desea ampliar el `cron.job` del día 1 (Opcional / Recomendado):**
   - Aunque el reinicio perezoso funciona en el primer uso de cada usuario, ampliar el cron mensual para limpiar también `guides_unlocked_this_month`, `shares_count_this_month`, `imports_count_this_month`, `share_credits` e `import_credits` en `api_limits` y resetear `device_limits` mantendría la base de datos limpia desde las `00:00 UTC` del día 1 incluso para usuarios que aún no hayan iniciado sesión.
3. **Pulido menor opcional en iOS y modales con formularios:**
   - Si se quiere limpieza total en `/privacidad` dentro de iOS, envolver también los 2 textos estáticos restantes de `src/app/privacidad/page.tsx` (líneas 146 y 203) y el enlace de línea 112 con la misma condición `!platform.isNativeIOS`.
   - Añadir `max-h-[90dvh] overflow-y-auto` a la caja interior de `DeleteAccountModal.tsx`, `isPageRangeRequiredModalOpen` (`DocumentUploader.tsx`) y los modales de edición/nota en `study/[deckId]/page.tsx` y `study/combined/page.tsx` para evitar cualquier recorte cuando se despliega el teclado virtual en iPhone/Android.
   - Si en el futuro se quisiera que los enlaces `/shared/...` desde WhatsApp abran directamente la app nativa en iPhone igual que en Android, habría que configurar `apple-app-site-association` + Associated Domains en Xcode (o un Custom URL Scheme).
