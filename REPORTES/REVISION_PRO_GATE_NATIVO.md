# REVISIÓN Y AJUSTE: OCULTAR BOTÓN "HACERME PRO" EN APPS NATIVAS (iOS Y ANDROID)

**Fecha:** 29 de noviembre de 2026  
**Rama:** `main`  
**Control de calidad:**
- `npx tsc --noEmit`: 0 errores (código de salida `0`)
- `npx eslint src/ --quiet`: 0 errores (código de salida `0`)

---

## 1. HALLAZGOS DE LA REVISIÓN

Se revisaron todos los componentes implicados en el flujo de compartir e importar mazos (`src/components/decks/ShareImportGateCard.tsx`, `src/components/decks/ShareDeckModal.tsx`, `src/app/shared/[shareId]/page.tsx` y `src/lib/platform.ts`):

1. **Dónde existe el botón morado `"Hacerme PRO (10/mes sin vídeos) • 3,50 €/mes"`:**
   - Exclusivamente dentro de `src/components/decks/ShareImportGateCard.tsx` (en dos puntos: cuando el usuario Free alcanza el tope mensual `3/3` y cuando está `< 3/mes` y se muestra la alternativa web).
   - Ni `ShareDeckModal.tsx` ni `src/app/shared/[shareId]/page.tsx` renderizan ningún botón o enlace de suscripción PRO por fuera de `ShareImportGateCard`.
2. **Hueco detectado en la versión previa:**
   - `usePlatform()` en `src/lib/platform.ts` inicializa su estado SSR-safe con `isNativeApp: false` y `isWebDesktop: true` hasta que se ejecuta su `useEffect`. Durante ese primer frame de montaje en Android o iOS nativos, `ShareImportGateCard` podía mostrar momentáneamente la rama web con el botón morado `"Hacerme PRO..."`.
   - Además, en el bloque de límite mensual alcanzado (`isLimitReached`), el texto descriptivo (`free_limit_ios_desc` vs `free_limit_desc`) solo comprobaba `platform.isNativeIOS` en lugar de cubrir también Android nativo (`isNativeAndroid` / `Capacitor.isNativePlatform()` / `isTWA` / `isAndroidWebView`).

---

## 2. CORRECCIÓN APLICADA (`src/components/decks/ShareImportGateCard.tsx`)

1. **Detección *fail-closed* antes del primer pintado:**
   - Se sustituyó el estado inicial por `clientPlatform: PlatformInfo | null = null` calculado con `detectPlatform()` al montar en cliente. Mientras `clientPlatform === null`, el componente retorna `null`, evitando cualquier parpadeo inicial del botón PRO/Stripe dentro de apps nativas.
2. **Guardia unificada `isNativeContainer` para iOS y Android:**
   - Combina `Capacitor.isNativePlatform()`, `clientPlatform.isNativeApp`, `clientPlatform.isNativeIOS`, `clientPlatform.isNativeAndroid`, `clientPlatform.isTWA` y `clientPlatform.isAndroidWebView`.
   - Cuando `isNativeContainer === true`:
     - El botón morado **"Hacerme PRO..."**, la llamada a `/api/stripe/checkout`, los enlaces externos de descarga a tiendas y cualquier precio (`3,50 €/mes`) quedan **completamente ocultos** tanto en el estado `< 3/mes` como en el estado límite `3/3`.
     - En estado `< 3/mes` dentro de Capacitor (`isNativeAdCapable`), se muestra únicamente el botón de vídeo bonificado AdMob (`Ver vídeo corto y compartir enlace` / `Ver vídeo corto e importar mazo`).
     - En estado límite `3/3` para Free en app nativa (iOS y Android), se muestra únicamente el aviso neutro de renovación mensual automática el próximo mes (`share_quota.free_limit_ios_desc`).

---

## 3. MATRIZ DE COMPORTAMIENTO POR ENTORNO

| Entorno | Botón morado `"Hacerme PRO..."` / precio Stripe | Qué ve el usuario Free en su lugar |
| :--- | :--- | :--- |
| **App nativa iOS (Capacitor / App Store / TestFlight)** | **Oculto por completo** | Botón de vídeo corto AdMob (`< 3/mes`) o aviso neutro de renovación mensual (`3/3`) |
| **App nativa Android (Capacitor / Google Play)** | **Oculto por completo** | Botón de vídeo corto AdMob (`< 3/mes`) o aviso neutro de renovación mensual (`3/3`) |
| **Android TWA / Android WebView embebido** | **Oculto por completo** | Aviso de app oficial (`< 3/mes`) o aviso neutro de renovación mensual (`3/3`) |
| **Navegador Web Desktop (PC / Mac)** | **Visible** | Botón Stripe PRO (`3,50 €/mes`) + flujo híbrido con App móvil |
| **Navegador móvil estándar (Safari iPhone / Chrome Android fuera de la app)** | **Visible** | Botón Stripe PRO (`3,50 €/mes`) + enlaces a tiendas y comprobación de crédito |

*(Modo Docente, diseño/PDF de guías y consumo de IA permanecen intactos).*
