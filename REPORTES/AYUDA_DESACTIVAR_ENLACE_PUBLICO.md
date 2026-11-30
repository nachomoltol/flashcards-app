# Mejora UX: Ayuda Contextual (`?`) en "Desactivar enlace público" (`ShareDeckModal`)

**Fecha:** 2026-11-30  
**Archivos modificados:**  
- `src/components/decks/ShareDeckModal.tsx`  
- `src/locales/es.json`  
- `src/locales/en.json`

---

## 1. Descripción del Cambio

Se ha incorporado un botón accesible de ayuda contextual (`?` mediante el icono `HelpCircle`) junto al botón **Desactivar enlace público** en `ShareDeckModal.tsx`, diseñado para móvil (iOS/Android) y escritorio sin apilar un segundo modal encima ni generar scroll innecesario.

### Detalles de implementación (`src/components/decks/ShareDeckModal.tsx`)
- **Botón `?` independiente:**
  - Colocado en la misma fila horizontal (`flex items-center gap-2`) junto a **Desactivar enlace público** (`flex-1 min-w-0` + botón `w-9 h-9 shrink-0`).
  - Usa `e.stopPropagation()` para evitar disparar la revocación del enlace, además de atributos de accesibilidad (`aria-expanded`, `aria-controls="revoke-link-help-panel"`, `aria-label`, `title`).
- **Panel explicativo inline compacto (`#revoke-link-help-panel`):**
  - Se despliega/oculta mediante el estado local `showRevokeHelp` (se reinicia al abrir/cerrar el modal y al completar una revocación).
  - Muestra los 3 puntos informativos claros:
    1. El enlace deja de funcionar al momento y el mazo vuelve a estado **Privado**.
    2. Tu mazo, tus tarjetas y tu progreso no se borran (y quien ya lo importó conserva su copia).
    3. Desactivarlo no devuelve el cupo gastado este mes; volver a activarlo contará como una nueva compartición.
- **Cero bucles:** No modifica ninguna dependencia del `useEffect` de carga/sincronización (`[isOpen, deckId, loadQuota, syncDeckShareState]`).

### Internacionalización (`src/locales/es.json` y `src/locales/en.json`)
Añadidas bajo `share_modal` (26 claves en ambos idiomas):
- `revoke_help_aria`
- `revoke_help_title`
- `revoke_help_point_1`
- `revoke_help_point_2`
- `revoke_help_point_3`

---

## 2. Reglas Estrictas y Verificación

- **Modo Docente intacto:** 0 cambios.
- **Diseño y PDF de la Guía de Repaso intactos:** 0 cambios.
- **Cero gasto extra en IA:** 0 llamadas ni tokens adicionales.
- **Validación JSON (`es.json`, `en.json`):** `JSON OK { esKeys: 26, enKeys: 26 }`.
- **TypeScript (`npx tsc --noEmit`):** Código de salida `0` (0 errores).
- **ESLint (`npx eslint src/ --quiet` y `npx eslint src/components/decks/ShareDeckModal.tsx`):** Código de salida `0` (0 errores y 0 advertencias).
