# CIERRE: REINICIO DÍA 1 EN `device_limits`, MODALES SECUNDARIOS Y `/privacidad` EN iOS

**Fecha:** 2026-11-30  
**Proyecto Supabase:** `fapjackhdqtnrpteujum`  
**Reglas protegidas:** Modo Docente intacto, diseño y PDF de guías intactos, sin recortes de tarjetas ni llamadas extra de IA.

---

## 1. Reinicio mensual completo en `device_limits` (Día 1)

Se creó y aplicó la migración [20261130140000_fix_device_limits_monthly_reset_all_counters.sql](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/supabase/migrations/20261130140000_fix_device_limits_monthly_reset_all_counters.sql) (`fix_device_limits_monthly_reset_all_counters` en Supabase).

- **Problema corregido:** las 4 RPCs anteriores (`check_api_limit`, `increment_api_generation`, `add_bonus_credit`, `unlock_deck_summary_with_ad`) compartían la columna `device_limits.reset_at`, pero al detectar cambio de mes (`v_dev.reset_at IS NULL OR v_dev.reset_at <= NOW()`) solo ponían a `0` `generations_count` y `guides_unlocked_this_month` al avanzar `reset_at` al mes siguiente, dejando intactos `shares_count_this_month` e `imports_count_this_month`.
- **Corrección aplicada:** las 4 RPCs ahora ponen a `0` los **4 contadores mensuales del dispositivo** (`generations_count = 0`, `guides_unlocked_this_month = 0`, `shares_count_this_month = 0`, `imports_count_this_month = 0`) e inicializan ambos campos a `0` en `INSERT ... ON CONFLICT DO NOTHING`.
- **Verificación en Supabase (`pg_proc`):** comprobado mediante consulta directa en `fapjackhdqtnrpteujum` que las 8 RPCs activas que operan sobre `device_limits` (`check_api_limit`, `increment_api_generation`, `add_bonus_credit`, `unlock_deck_summary_with_ad`, `get_share_import_quota`, `claim_share_import_ad_credit`, `activate_deck_share`, `import_shared_deck_v2`) reinician tanto `shares_count_this_month = 0` como `imports_count_this_month = 0`.

---

## 2. Remate de modales secundarios con scroll / altura segura

Se añadió `max-h-[90dvh] overflow-y-auto` a los contenedores interiores para evitar recortes cuando se abre el teclado virtual en pantallas móviles:

- [src/components/auth/DeleteAccountModal.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/auth/DeleteAccountModal.tsx): añadidos `max-h-[90dvh] overflow-y-auto` al contenedor interior del diálogo.
- [src/components/cards/DocumentUploader.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/cards/DocumentUploader.tsx): añadidos `max-h-[90dvh] overflow-y-auto` al modal `isPageRangeRequiredModalOpen`.
- [src/app/(dashboard)/study/[deckId]/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/study/[deckId]/page.tsx): ajustado modal de edición de tarjeta a `max-h-[90dvh] overflow-y-auto` y añadidos `max-h-[90dvh] overflow-y-auto` al modal rápido de nota (`isNoteModalOpen`).
- [src/app/(dashboard)/study/combined/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/(dashboard)/study/combined/page.tsx): ajustado modal de edición de tarjeta a `max-h-[90dvh] overflow-y-auto` y añadidos `max-h-[90dvh] overflow-y-auto` al modal rápido de nota (`isNoteModalOpen`).

---

## 3. Limpieza de menciones PRO y enlace web en `/privacidad` para iOS nativo

Manteniendo `src/app/privacidad/page.tsx` como Server Component (preservando `metadata`), se encapsularon las cláusulas restantes en componentes cliente que leen `usePlatform().isNativeIOS`:

- [src/components/privacy/DeleteAccountRequestButton.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/components/privacy/DeleteAccountRequestButton.tsx): añadidos `PrivacyOfficialWebsiteItem` (oculta `<li>Sitio web oficial: https://flashmente.com</li>` en `isNativeIOS`), `PrivacyUserSubscriptionStatusText` (oculta `(Plan Gratuito / PRO)` en `isNativeIOS`), `PrivacyUsageAdsAndPlanText` (oculta `modelo Flashmente PRO` en `isNativeIOS`), `PrivacyTermsSectionHeading` (oculta `y Modelo PRO` en `isNativeIOS`) y `PrivacyBillingClauseText` (oculta `facturación del modelo PRO` en `isNativeIOS`).
- [src/app/privacidad/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/privacidad/page.tsx): sustituidos los textos estáticos afectados por los nuevos componentes adaptativos. ([src/app/privacy/page.tsx](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/src/app/privacy/page.tsx) reexporta esta página automáticamente).

---

## 4. Verificación final

- **Base de datos (`fapjackhdqtnrpteujum`):** migración `fix_device_limits_monthly_reset_all_counters` aplicada con éxito (`{"success":true}`) y comprobado en `pg_proc` que todas las RPCs principales resetean `shares_count_this_month = 0` e `imports_count_this_month = 0`.
- **TypeScript (`npx tsc --noEmit`):** 0 errores (código de salida `0`).
- **ESLint (`npx eslint src/ --quiet`):** 0 errores (código de salida `0`).
