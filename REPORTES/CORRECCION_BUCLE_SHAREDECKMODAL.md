# Corrección Quirúrgica: Eliminar Bucle en `ShareDeckModal` y Restaurar Flujo Limpio en PC

**Fecha:** 2026-11-30  
**Commit de referencia corregido:** `3077588`  
**Archivo modificado:** `src/components/decks/ShareDeckModal.tsx`

---

## 1. Problema Corregido

En el commit `3077588`, al abrir `ShareDeckModal` sobre un mazo ya público (`is_public = true` y `share_id` definido), se producía un bucle infinito de re-renderizados y peticiones a Supabase / Server Actions:

1. El `useEffect` de apertura dependía del objeto completo `deck`.
2. `syncDeckShareState()` llamaba incondicionalmente a `useDeckStore.setState(...)` cuando el mazo era público, creando siempre nuevas referencias de objeto para el mazo en `decks` y `currentDeck`.
3. Esa nueva referencia de `deck` disparaba de nuevo el `useEffect`, provocando ~10 consultas/segundo de `GET decks?select=is_public,share_id` y una cola acumulada de `getShareImportQuotaAction` que saturaba la navegación al intentar entrar en gestionar mazo en PC.

---

## 2. Solución Implementada en `src/components/decks/ShareDeckModal.tsx`

1. **Dependencias primitivas en `useEffect` (`[isOpen, deckId, loadQuota, syncDeckShareState]`):**
   - Extraído `deckId = deck?.id || null` y almacenada la referencia actual del objeto en `latestDeckRef` para leer `is_public` y `share_id` iniciales al abrir el modal sin volver a disparar el efecto ante cambios de referencia del objeto `deck` en Zustand.
2. **Actualización condicional y bidireccional en `syncDeckShareState()`:**
   - Solo ejecuta `useDeckStore.setState(...)` si `Boolean(d.is_public) !== remoteIsPublic` o `(d.share_id || null) !== remoteShareId` en `decks` o `currentDeck`. Si el estado local ya coincide con el remoto en Supabase, devuelve `state` sin modificar referencias.
   - También actualiza `isPublic` y `shareId` locales solo cuando cambian de valor.
3. **Bloqueo anti-solapamiento (`isSyncingRef` e `isLoadingQuotaRef`):**
   - Evita lanzar llamadas concurrentes duplicadas tanto para `syncDeckShareState()` como para `loadQuota()`.

---

## 3. Funcionalidad Preservada y Reglas Estrictas

- **Cuotas y seguridad intactas:** `3/mes` Free con vídeo bonificado en app móvil, `10/mes` Pro sin vídeo, sin consumir la cuota de generaciones de IA, y con ocultación de PRO/Stripe en apps nativas iOS/Android.
- **Mejoras del commit `3077588` conservadas:** Sesión fresca vía `getValidClientSession()`, redirección limpia a `/login` en `/shared/[shareId]` ante `AUTH_REQUIRED`, sincronización PC ↔ móvil al pulsar comprobar crédito/enlace y acceso **"Importar mazo compartido"** en el menú **Crear**.
- **Modo Docente intacto:** Sin cambios en prompts, `buildDidacticModeDirective`, `partitionPagesIntoChunks`, `getDidacticFormatSection` ni `docenteFormat`.
- **Diseño y PDF de la Guía de Repaso intactos:** 0 cambios.
- **Cobertura de tarjetas protegida y cero gasto extra en IA:** 0 cambios.

---

## 4. Verificación Técnica

- `npx tsc --noEmit`: Código de salida `0` (0 errores).
- `npx eslint src/ --quiet`: Código de salida `0` (0 errores).
- `npx eslint src/components/decks/ShareDeckModal.tsx`: Código de salida `0` (0 errores y 0 advertencias).
