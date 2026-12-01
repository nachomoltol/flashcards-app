# CIERRE DE PENDIENTES: AYUDA (?) EN DESACTIVAR ENLACE Y UNIVERSAL LINKS EN iOS

**Fecha:** 2026-12-01  
**Bundle ID iOS:** `com.flashmente.app`  
**Reglas protegidas:** Modo Docente intacto, diseño y PDF de guías intactos, sin recortes de tarjetas, sin llamadas extra de IA y sin bucles de renderizado en `ShareDeckModal.tsx`.

---

## 1. Ayuda contextual (`?`) junto a "Desactivar enlace público" en `ShareDeckModal`

Se verificó que la implementación en [src/components/decks/ShareDeckModal.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/decks/ShareDeckModal.tsx) (líneas `363-425`), [src/locales/es.json](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/locales/es.json) (líneas `501-506`) y [src/locales/en.json](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/locales/en.json) (líneas `502-507`) cubre íntegramente el requisito sin introducir bucles de renderizado:

- Botón accesible `HelpCircle` (`?`) situado junto al botón rojo `"Desactivar enlace público"`, con `e.stopPropagation()`, `aria-expanded`, `aria-controls="revoke-link-help-panel"`, `aria-label` y `title`.
- Panel colapsable compacto inline (sin apilar un segundo modal ni provocar scroll innecesario) con los 3 puntos clave traducidos en ES y EN:
  1. `revoke_help_point_1`: el enlace deja de funcionar al momento y el mazo vuelve a Privado.
  2. `revoke_help_point_2`: no se borra el mazo, sus tarjetas ni el progreso (y quien ya importó una copia la conserva).
  3. `revoke_help_point_3`: no devuelve el cupo mensual ya utilizado; volver a activarlo contará como una nueva compartición.

---

## 2. Configuración de Universal Links (`/shared/...`) en iOS

### 2.1 Archivos creados y actualizados en el repositorio

1. **[public/.well-known/apple-app-site-association](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/public/.well-known/apple-app-site-association):**
   - Archivo AASA en formato oficial (`applinks.details` con `appIDs` y `components` cubriendo `"/": "/shared/*"`).
   - Incluye el marcador `TEAM_ID.com.flashmente.app` (ver paso manual en 2.2).
2. **[next.config.ts](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/next.config.ts) y [vercel.json](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/vercel.json):**
   - Exención en `redirects()` de `next.config.ts` para servir `/.well-known/apple-app-site-association` con **HTTP 200 directo** en el dominio apex `flashmente.com` (al igual que `assetlinks.json`), evitando redirecciones `301/308` que Apple rechaza.
   - Cabeceras explícitas `Content-Type: application/json` y `Access-Control-Allow-Origin: *` en `next.config.ts` y `vercel.json` para `/.well-known/apple-app-site-association`.
3. **[ios/App/App/App.entitlements](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/ios/App/App/App.entitlements) y [ios/App/App.xcodeproj/project.pbxproj](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/ios/App/App.xcodeproj/project.pbxproj):**
   - Creado `App.entitlements` con `com.apple.developer.associated-domains`:
     - `applinks:flashmente.com`
     - `applinks:www.flashmente.com`
   - Referenciado en el target `App` (`Debug` y `Release`) mediante `CODE_SIGN_ENTITLEMENTS = App/App.entitlements;`.
4. **[ios/App/App/SceneDelegate.swift](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/ios/App/App/SceneDelegate.swift):**
   - Añadido enrutamiento seguro en `SafeAreaBridgeViewController` y `SceneDelegate` (`willConnectTo` y `continue userActivity`) para que, al abrirse la app desde un Universal Link `/shared/...` (en arranque en frío o en segundo plano), el `WKWebView` navegue automáticamente a `https://www.flashmente.com/shared/...`.

### 2.2 Pasos manuales pendientes en Apple Developer / Xcode

Antes de compilar la nueva build para App Store / TestFlight es necesario completar una sola vez estos ajustes de cuenta/firma (no automatizables sin credenciales de Apple Developer):

1. **Sustituir `TEAM_ID` en [public/.well-known/apple-app-site-association](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/public/.well-known/apple-app-site-association):**
   - Reemplazar `"TEAM_ID.com.flashmente.app"` por tu **Apple Developer Team ID** real de 10 caracteres (por ejemplo, `"A1B2C3D4E5.com.flashmente.app"`) y desplegar a producción en Vercel.
2. **Habilitar la capacidad `Associated Domains` en Apple Developer Portal:**
   - En [developer.apple.com](https://developer.apple.com) -> **Certificates, Identifiers & Profiles** -> **Identifiers** -> seleccionar `com.flashmente.app` -> activar **Associated Domains** y guardar (si ya existían perfiles de aprovisionamiento, regenerarlos o usar firma automática en Xcode).
3. **Verificar en Xcode al abrir `ios/App/App.xcodeproj` en macOS:**
   - En **Target `App` -> Signing & Capabilities**, comprobar que **Team** está seleccionado, **Bundle Identifier** es `com.flashmente.app` y aparece la capacidad **Associated Domains** con `applinks:flashmente.com` y `applinks:www.flashmente.com`.
4. **Verificación tras el despliegue web:**
   - Comprobar que `https://www.flashmente.com/.well-known/apple-app-site-association` y `https://flashmente.com/.well-known/apple-app-site-association` devuelven `HTTP 200` y `Content-Type: application/json` sin redirecciones.

---

## 3. Verificación final

- **JSON (`JSON.parse`):** válido en `src/locales/es.json`, `src/locales/en.json`, `public/.well-known/apple-app-site-association` y `vercel.json`.
- **TypeScript (`npx tsc --noEmit`):** `0` errores (código de salida `0`).
- **ESLint (`npx eslint src/ --quiet`):** `0` errores (código de salida `0`).
