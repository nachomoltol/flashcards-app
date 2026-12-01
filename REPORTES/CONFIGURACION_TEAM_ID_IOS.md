# CONFIGURACIÓN DE TEAM ID REAL EN iOS (UNIVERSAL LINKS)

**Fecha:** 2026-12-01  
**Team ID configurado:** `Z67YUHP562`  
**App ID completo:** `Z67YUHP562.com.flashmente.app`  
**Reglas protegidas:** Modo Docente intacto, diseño y PDF de guías intactos, cero gasto extra de IA.

---

## 1. Cambio aplicado

- En [public/.well-known/apple-app-site-association](file:///c:/Users/Nacho/OneDrive/Desktop/flashcards-app/public/.well-known/apple-app-site-association), se sustituyó `"TEAM_ID.com.flashmente.app"` por `"Z67YUHP562.com.flashmente.app"` dentro de `applinks.details[0].appIDs`, manteniendo las rutas `/shared/*`.

## 2. Verificación

- **JSON (`JSON.parse`):** válido (`["Z67YUHP562.com.flashmente.app"]`).
- **TypeScript (`npx tsc --noEmit`):** `0` errores (código de salida `0`).
- **ESLint (`npx eslint src/ --quiet`):** `0` errores (código de salida `0`).
