# Diagnóstico de Solo Lectura: Bloqueo al Entrar en Gestionar Mazo en PC y Estado Real de Cuotas en Supabase

**Fecha:** 2026-11-30  
**Modo de ejecución:** Estrictamente de solo lectura (0 modificaciones de código, base de datos o configuraciones; 0 commits).  
**Proyecto Supabase auditado:** `fapjackhdqtnrpteujum`

---

## 1. Causa Exacta del Bloqueo al Entrar en Gestionar Mazo en PC

### 1.1 Hallazgo principal: Bucle infinito en `ShareDeckModal.tsx` (introducido en commit `3077588`)

Los logs reales de Supabase (`edge_logs` y `auth_logs`) y el análisis línea a línea de `src/components/decks/ShareDeckModal.tsx` confirman un **bucle infinito de re-renderizado y peticiones de red** cada vez que se abre el modal de **Compartir** sobre un mazo que ya es público (`is_public = true` y `share_id` presente, como `"flujo pc/móvil"`).

**Mecanismo exacto del bucle (`src/components/decks/ShareDeckModal.tsx`):**

1. En las líneas `99-118`, el `useEffect` depende del objeto completo **`deck`**:
   ```tsx
   useEffect(() => {
     if (!isOpen || !deck) { ... return; }
     ...
     syncDeckShareState();
     loadQuota();
   }, [isOpen, deck, loadQuota, syncDeckShareState]);
   ```
2. En las líneas `59-75`, `syncDeckShareState()` consulta `decks.is_public, decks.share_id` en Supabase. Cuando el mazo ya es público, llama **incondicionalmente** a `useDeckStore.setState(...)`:
   ```tsx
   useDeckStore.setState((state) => ({
     decks: state.decks.map((d) =>
       d.id === deck.id ? { ...d, is_public: true, share_id: cleanShareId } : d
     ),
     currentDeck:
       state.currentDeck?.id === deck.id
         ? { ...state.currentDeck, is_public: true, share_id: cleanShareId }
         : state.currentDeck,
   }));
   ```
3. `{ ...d, ... }` y `{ ...state.currentDeck, ... }` crean **siempre una nueva referencia de objeto en memoria** (y un nuevo array `decks`), aunque `is_public` y `share_id` ya tuvieran exactamente los mismos valores.
4. Tanto en `DecksView.tsx` (línea `2125`: `deck={sharingDeckId ? decks.find((d) => d.id === sharingDeckId) || null : null}`) como en `src/app/(dashboard)/decks/[id]/page.tsx` (línea `1257`: `deck={currentDeck}`), esa nueva referencia provoca que `ShareDeckModal` reciba un nuevo prop `deck` → el `useEffect` vuelve a dispararse → lanza otro `GET decks?select=is_public,share_id` + otro Server Action `getShareImportQuotaAction` (`POST /rpc/get_share_import_quota`) → vuelve a mutar `useDeckStore` → **bucle infinito**.

### 1.2 Evidencia forense directa en los logs de Supabase (`2026-11-30`)

- **08:06:01 – 08:06:04 UTC (PC Windows Chrome, cuenta `asesorynutricion@gmail.com`):**
  - Se registran **~10 peticiones por segundo** de `GET /rest/v1/decks?select=is_public,share_id&id=eq.374f1118-10f0-475b-98e2-80ab532417cd` (una cada ~100–120 ms).
- **08:08:29 – 08:08:47 UTC (cola de Server Actions Next.js desde el mismo origen):**
  - Decenas de llamadas encadenadas `GET /auth/v1/user` + `POST /rest/v1/rpc/get_share_import_quota` cada ~350–400 ms, acumuladas en la cola secuencial de Server Actions de Next.js.
- **08:08:47.095 → 08:08:47.896 UTC (desbloqueo al drenarse la cola):**
  - Exactamente **800 ms después** de completarse la última petición acumulada de `get_share_import_quota` (`08:08:47.095`), el navegador en PC por fin pudo cargar la pantalla de gestionar mazo (`GET /decks?id=eq.d878a08b-a9a6-4daf-bc0b-7e686ecfc6a4` y `GET /cards?deck_id=eq.d878a08b-a9a6-4daf-bc0b-7e686ecfc6a4` a las `08:08:47.949–951`).
- **Por qué bloquea "Gestionar mazo" en PC:** mientras el bucle dispara re-renders a ~10 Hz sobre `useDeckStore` y encola cientos de Server Actions `getShareImportQuotaAction` contra el mismo origen, satura el hilo principal y el pool de conexiones/cola de Next.js en el navegador, impidiendo navegar o cargar `/decks/[id]` hasta que se cierra el modal y se drenan las peticiones pendientes (o se recarga la pestaña).

### 1.3 Revisión del resto de archivos solicitados

| Archivo | Último commit | ¿Causa bloqueo en PC? | Observación |
|---|---|---|---|
| `src/components/decks/ShareDeckModal.tsx` | `3077588` | **SÍ (causa raíz directa)** | Bucle infinito entre `syncDeckShareState()` (`useDeckStore.setState` incondicional) y `useEffect` dependiente del objeto `deck`. |
| `src/app/(dashboard)/decks/[id]/page.tsx` | `235ed1b` | No por sí mismo | No fue modificado en la tanda de compartir/importar; sufre el bucle indirectamente al montar `<ShareDeckModal deck={currentDeck} />`. |
| `src/components/decks/DecksView.tsx` | `8cafe30` | No por sí mismo | Solo cambió `sharingDeck` por `sharingDeckId` + `decks.find(...)`; amplifica el bucle de `ShareDeckModal` porque `decks` se reemplaza en cada ciclo. |
| `src/stores/useDeckStore.ts` | `3077588` | No | Solo actualizó `activateShareDeck` y `revokeShareDeck` para usar `getValidClientSession()`; `fetchDecks` y `fetchDeckById` están intactos. |
| `src/lib/supabase/clientSession.ts` | `3077588` | No | Helper puro sin efectos de render; solo llama a `refreshSession()` si el token caduca en `< 60 s`. |
| `src/components/ui/NewMenuDropdown.tsx` | `3077588` | No | Sin bucles ni llamadas de red al montar; el modal de importar solo se renderiza al hacer clic en la opción del menú. |

### 1.4 Commits previos estables de referencia

- **Commit previo estable inmediato (recomendado si se desea revertir solo la última tanda): `4a82bbb`**  
  `4a82bbb feat(shared): aplicar migracion y alinear modal de video movil en compartir/importar`  
  - **Motivo:** No contiene `syncDeckShareState()` ni el bucle infinito (introducidos exclusivamente en `3077588`), y conserva toda la migración de cuotas 3/10, revocación de enlaces, modal centrado en móvil y ocultación de PRO/Stripe en apps nativas.
- **Alternativa sin revertir (corrección mínima recomendada cuando se autorice editar):**  
  Mantener las mejoras útiles de `3077588` (redirección a `/login` en web móvil ante `AUTH_REQUIRED`, opción *Importar mazo compartido* en menú *Crear* y `getValidClientSession`) y corregir únicamente `ShareDeckModal.tsx` (depender de `deck?.id` en `useEffect`, ejecutar `syncDeckShareState` solo si `!deck.is_public || !deck.share_id`, y no llamar a `useDeckStore.setState` si `is_public` y `share_id` ya coinciden).
- **Commit previo a toda la serie de compartir/importar (solo si se quisiera deshacer todo el bloque `/shared`):** **`235ed1b`**  
  `235ed1b feat(study,decks): atajo de dias en tutor socratico, aplazar en mazo y limpieza de opciones`

---

## 2. Estado Real de Cuotas y Mazos en Supabase (`fapjackhdqtnrpteujum`)

Consultas ejecutadas directamente en PostgreSQL el `2026-11-30` (solo lectura):

### 2.1 Tabla `public.api_limits`
*(Filas con `shares_count_this_month > 0`, `share_credits > 0`, `imports_count_this_month > 0`, `import_credits > 0` o `share_import_reset_at IS NOT NULL`)*

| Email | `user_id` | `tier` | `shares_count_this_month` | `share_credits` | `imports_count_this_month` | `import_credits` | `share_import_reset_at` | `updated_at` (UTC) |
|---|---|---|---:|---:|---:|---:|---|---|
| `asesorynutricion@gmail.com` | `6efe9cdc-692c-4caf-bcdd-f176e9623bcd` | `free` | **1** | 0 | 0 | 0 | `2026-11-01 00:00:00+00` | `2026-11-29 23:45:34` |
| `lanzat2@autoreisen.es` | `192c6fd7-e0b0-4308-b9dd-46732119e44f` | `free` | 0 | 0 | 0 | 0 | `2026-11-01 00:00:00+00` | `2026-11-29 23:53:24` |

- **Lectura:** Solo `asesorynutricion@gmail.com` completó 1 compartición con vídeo (Android, `23:45:34`, crédito acreditado y consumido → `shares_count_this_month = 1`, `share_credits = 0`). Ninguna cuenta ha completado aún una importación con el nuevo sistema `v2` (`imports_count_this_month = 0`, `import_credits = 0`).

### 2.2 Tabla `public.device_limits`
*(Filas con contadores > 0 o actualizadas desde `2026-11-29 22:00:00Z`)*

| `device_id` | `shares_count_this_month` | `imports_count_this_month` | Último usuario (`email`) | `reset_at` | `updated_at` (UTC) |
|---|---:|---:|---|---|---|
| `web_cc0f87a8-283e-44ee-bee0-d42bbe13cdf4` | **1** | 0 | `asesorynutricion@gmail.com` | `2026-12-01 00:00:00+00` | `2026-11-29 23:45:34` |
| `web_6b150c5d-8236-4d63-b0fe-cf0d003d8300` | 0 | 0 | `asesorynutricion@gmail.com` | `2026-12-01 00:00:00+00` | `2026-11-29 23:42:15` |
| `web_9b173f70-de90-4225-ba1c-a411f81ed8c9` | 0 | 0 | `lanzat2@autoreisen.es` | `2026-12-01 00:00:00+00` | `2026-11-29 23:53:24` |

- **Lectura:** El contador de dispositivo (`web_cc0f87a8...`) registró correctamente `shares_count_this_month = 1` en la prueba de Android; las otras dos pruebas (PC `web_6b150c5d...` y Chrome iOS `web_9b173f70...`) quedaron en `0/0`.

### 2.3 Tabla `public.decks`
*(Filas con `is_public = true` o `share_id IS NOT NULL`)*

| `id` | `title` | Propietario (`email`) | `is_public` | `share_id` | `updated_at` (UTC) |
|---|---|---|:-:|---|---|
| `374f1118-10f0-475b-98e2-80ab532417cd` | `flujo pc/móvil` | `asesorynutricion@gmail.com` | `true` | `b3c2735b1c44` | `2026-11-29 23:45:34` |
| `eebf0112-54b9-4b39-ba3f-89a908a914a7` | `Tema 7 Examen del estado mental completo` | `angelagmilla@gmail.com` | `true` | `37b45da533ac` | `2026-11-29 22:08:05` |
| `7ddb33f0-aa06-4216-a775-cdf93abf7325` | `La relación entre nutrición y salud` | `nachomoltol@gmail.com` | `true` | `9942595bc213` | `2026-11-13 13:55:43` |
| `ed508541-f7a5-4d3b-8251-57f90bd79c9d` | `Tema 2 Percepción visual. Reconocimiento de objetos` | `angelagmilla@gmail.com` | `true` | `b857ca8d284e` | `2026-10-30 07:31:57` |

*(Nota adicional: el último mazo creado por importación en `public.decks` fue `b81569aa-3f2e-404e-8587-9cc840d4b3da` — `"Tema 7 Examen del estado mental completo"` para `nachomoltol@gmail.com` a las `2026-11-29 22:09:24`, antes de aplicar la migración de cuotas `v2` a las `23:35`).*
