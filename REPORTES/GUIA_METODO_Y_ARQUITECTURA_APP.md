# GUÍA DE ARQUITECTURA, HERRAMIENTAS Y MÉTODO DE TRABAJO (BASADO EN FLASHMENTE)

> **Propósito de este documento:** Explicar de forma clara, comprensible y fiel a la realidad técnica cómo está construida **Flashmente**, qué herramientas y servicios externos la sostienen, por qué se eligieron sus piezas internas y cómo está configurado **Antigravity** para trabajar con orden y seguridad — de modo que puedas **replicar exactamente este mismo método en un proyecto nuevo**.

---

## 1. LA IDEA CENTRAL DE ARQUITECTURA: "UN SOLO CÓDIGO, TRES PLATAFORMAS"

La decisión más importante que explica la velocidad y bajo coste de mantenimiento de Flashmente es su arquitectura de **código único (`Single Codebase`)**:

1. Toda la aplicación (pantallas, lógica de estudio, IA, idiomas, diseño) vive en **una sola base web** construida con Next.js y React y alojada en **Vercel** bajo `https://www.flashmente.com`.
2. Las aplicaciones móviles de **Android** y **iOS** usan **Capacitor**, que envuelve la aplicación en un contenedor nativo (`com.flashmente.app`) configurado en `capacitor.config.ts` para cargar directamente `https://www.flashmente.com` con navegación segura HTTPS (`cleartext: false`).
3. **Qué significa esto en la práctica para una fundadora:**
   - Cuando se corrige un fallo visual, se mejora un texto o se ajusta una pantalla y se sube a la rama `main` de GitHub, **Vercel lo publica en minutos y tanto la Web como Android e iOS muestran la mejora automáticamente**, sin esperar varios días de revisión en App Store o Google Play.
   - Solo hace falta compilar y subir una nueva versión a las tiendas cuando cambian piezas nativas del teléfono: permisos de cámara o tracking, iconos nativos, apariencia nativa de iOS/Android o plugins nativos de Capacitor.

---

## 2. MAPA COMPLETO DE HERRAMIENTAS Y SERVICIOS EXTERNOS (EL STACK DE LA APP)

### 2.1. Qué sostiene la Web, Android e iOS (Piezas base)

| Capa | Herramienta exacta | Versión en `package.json` | Para qué sirve en lenguaje claro |
| :--- | :--- | :--- | :--- |
| **Motor Web y Servidor** | **Next.js** (con App Router y `--turbopack`) | `15.5.27` | Es el esqueleto principal. Renderiza las pantallas y ejecuta acciones seguras en el servidor (*Server Actions* y rutas `/api/*`) donde van las claves privadas. |
| **Interfaz visual** | **React** + **TypeScript** (`strict: true`) | React `19.1.0` / TS `^5` | React construye los botones, tarjetas y vistas interactivas; TypeScript revisa que no haya errores de datos antes de publicar. |
| **Diseño y estilos** | **Tailwind CSS** (`@tailwindcss/postcss`) | `^4` | Permite dar forma, colores, modo claro/oscuro y márgenes seguros de móvil (`.pt-safe`, `.pb-safe`, `dvh`) de forma rápida y consistente. |
| **Memoria en pantalla (Estado)** | **Zustand** | `5.0.15` | Mantiene sincronizados los datos mientras usas la app (sesión, mazos, tarjetas, racha, idioma, tema) mediante 14 *stores* pequeños en `src/stores/`. |
| **Idiomas (i18n)** | Sistema propio con `useLanguageStore` | Propio | Cambia toda la app entre español e inglés usando únicamente dos archivos de texto: `src/locales/es.json` y `src/locales/en.json`. |
| **Web instalable (PWA)** | `manifest.json` + `sw.js` + `ServiceWorkerRegister.tsx` | Estándar web | Permite instalar la web como app desde el navegador y gestionar caché controlada (`flashmente-pwa-v3`). |
| **Contenedor móvil** | **Capacitor** (`@capacitor/core`, `cli`, `android`, `ios`) | `8.5.3` / iOS `^8.6.0` | Convierte la web en app nativa instalable de Google Play y App Store y le da acceso a funciones reales del teléfono. |

#### Plugins nativos de Capacitor instalados:
- `@capacitor/camera` (`^8.2.6`): Abre cámara y galería del móvil para fotografiar apuntes o crear atlas visuales.
- `@capacitor/local-notifications` (`^8.3.1`): Recordatorios locales de estudio en el dispositivo.
- `@capacitor/device` (`^8.0.3`): Identifica el dispositivo de forma controlada (`src/lib/deviceId.ts`) para el escudo anti-multicuentas.
- `@capacitor-community/admob` (`^8.3.0`): Muestra anuncios bonificados reales en Android e iOS.

---

### 2.2. Servicios externos en la nube y para qué sirve cada uno

| Servicio | Paquete / Integración | Para qué se usa exactamente |
| :--- | :--- | :--- |
| **Supabase** | `@supabase/supabase-js` (`^2.117.2`) + `supabase/migrations/` | **El cerebro de datos y usuarios:** Base de datos PostgreSQL con seguridad por filas (**RLS**), funciones internas protegidas (**RPCs** para cuotas y dispositivo), login/registro con JWT y almacenamiento de archivos (**Storage**). |
| **Vercel** | Hosting + `vercel.json` + `next.config.ts` | **El servidor donde vive la app:** Compila y sirve `www.flashmente.com` al instante en cada subida a `main`. Amplía a `60s` el tiempo máximo de ejecución (`maxDuration: 60`) para que la IA procese apuntes largos sin cortarse, y redirige `flashmente.com` a `www.flashmente.com`. |
| **GitHub + GitHub Actions** | Repositorio + `.github/workflows/` | **La caja fuerte del código y control automático:** Guarda todo el historial de cambios en la rama `main` y ejecuta comprobaciones automáticas (`ci-main.yml` e `ios-build.yml`). |
| **Google Gemini API** | `@google/genai` (`^2.27.0`) + `src/lib/aiConfig.ts` | **La inteligencia artificial:** Lee textos, fotos de apuntes, PDFs, Word, audio y YouTube para crear tarjetas de estudio, guías rápidas y alimentar el Tutor Socrático (`GEMINI_DEFAULT_MODEL` en `src/lib/aiConfig.ts`, configurable por variable de entorno `GEMINI_MODEL`, más `gemini-embedding-001`). |
| **Stripe** | `stripe` (`^23.0.0`) + `/api/stripe/*` | **Pagos y suscripciones PRO en Web Desktop:** Checkout y webhooks para activar planes de pago. En iOS nativo se ocultan enlaces y botones de pago externos para cumplir la norma 3.1.1 de Apple. |
| **Google AdMob** | `@capacitor-community/admob` + `src/lib/admob.ts` | **Anuncios bonificados en móvil:** Permite a usuarios gratuitos desbloquear generaciones y guías extra viendo un anuncio, con control de concurrencia (*mutex* `initializingPromise`), solicitud previa de permiso **ATT** en iOS y límite por dispositivo (`device_limits`). |
| **Resend** | `resend` (`^6.32.1`) + `src/lib/resend.ts` | **Envío de correos:** Gestiona el envío de mensajes de feedback y soporte desde la app hacia el correo administrador. |

---

### 2.3. Qué se necesita para compilar y publicar en cada tienda

#### A. Web (Vercel)
- **Requisitos:** Cuenta de GitHub + proyecto conectado en Vercel + variables de entorno cargadas en Vercel (las definidas en `.env.local.example`, como URL y claves de Supabase, `GEMINI_API_KEY`, `RESEND_API_KEY`, claves de Stripe y secreto de firma).
- **Cómo se publica:** Basta con hacer `git push origin main`. GitHub Actions valida el código (`ci-main.yml`) y Vercel despliega automáticamente en producción.

#### B. Android (Google Play Store)
- **Identificador actual:** `com.flashmente.app` (`versionName "1.3.6"`, `versionCode 12` en `android/app/build.gradle`).
- **Requisitos:** Cuenta de Google Play Console, archivo de firma keystore (almacenado de forma segura fuera del repositorio) y Android Studio / Java + Gradle en tu ordenador (Windows o Mac).
- **Flujo cuando hay cambios nativos en Android:**
  1. Sincronizar plugins y configuración: `npx cap sync android`
  2. Generar el paquete oficial `.aab` desde `android/`: `./gradlew bundleRelease`
  3. Subir el `.aab` a Google Play Console.
- **Extra importante:** En `next.config.ts` y `vercel.json` se protege la ruta `/.well-known/assetlinks.json` para verificación de dominio sin redirecciones indebidas.

#### C. iOS (App Store y TestFlight)
- **Identificador actual:** `com.flashmente.app` (Apple ID `6831512051`, `MARKETING_VERSION = 1.0`, `CURRENT_PROJECT_VERSION = 7` en `ios/App/App.xcodeproj/project.pbxproj`).
- **Requisitos:**
  - Cuenta activa de **Apple Developer Program** y ficha en **App Store Connect**.
  - **Un Mac con Xcode** para firmar con tus certificados de Apple, archivar (`Product -> Archive`) y subir a **TestFlight / App Store Connect** (o un servicio de firma en nube).
  - En GitHub Actions existe `.github/workflows/ios-build.yml` (corre en `macos-15` con Xcode 16 al hacer push a `feature/ios-build`), pensado para comprobar que el proyecto iOS compila limpio (`CODE_SIGNING_ALLOWED=NO`), aunque la firma y subida final a TestFlight se realiza con los certificados de Apple desde Xcode/App Store Connect.
- **Puntos críticos aprendidos en Flashmente iOS (para no repetir bloqueos de Apple):**
  - `ios/App/App/Info.plist` debe llevar descripciones exactas en `NSCameraUsageDescription`, `NSPhotoLibraryUsageDescription`, `NSPhotoLibraryAddUsageDescription`, `NSUserTrackingUsageDescription`, el `GADApplicationIdentifier` de AdMob y `SKAdNetworkItems`.
  - El permiso **ATT** (*App Tracking Transparency*) se solicita en el arranque nativo (`NativeAppInit.tsx` + `initAdMobWithATT` en `src/lib/admob.ts`) **antes** de inicializar AdMob.
  - El icono oficial de App Store en `ios/App/App/Assets.xcassets/AppIcon.appiconset/AppIcon-512@2x.png` debe ser `1024x1024` RGB sin canal alfa (sin transparencia).
  - La zona segura superior/inferior (`SceneDelegate.swift`) adapta dinámicamente su color a tema claro y oscuro del sistema.

---

## 3. ESTRUCTURA INTERNA DEL PROYECTO Y ELECCIÓN DE LIBRERÍAS

### 3.1. Mapa rápido de carpetas

```text
flashcards-app/
├── src/
│   ├── app/                  # Pantallas y rutas (Next.js App Router)
│   │   ├── (auth)/           # Login y registro
│   │   ├── (dashboard)/      # Decks, Study, Exam, Panic, Atlas, Stats, Settings
│   │   ├── actions/          # Server Actions seguras (IA, cuotas, impresión, tutor)
│   │   └── api/              # Endpoints HTTP (generate, stripe, feedback, cleanup)
│   ├── components/           # Piezas visuales reutilizables (cards, exam, study, native...)
│   ├── stores/               # 14 stores de Zustand (estado global ligero)
│   ├── lib/                  # Lógica de negocio (FSRS, AdMob, Stripe, cuotas, deduplicación...)
│   ├── locales/              # Textos de la app en español (es.json) e inglés (en.json)
│   ├── hooks/                # Hooks reutilizables (ej. useExamTimer.ts)
│   └── types/                # Definiciones estrictas de tipos TypeScript
├── supabase/migrations/      # 11 migraciones SQL versionadas (tablas, RLS, RPCs)
├── ios/ y android/           # Proyectos nativos generados y mantenidos con Capacitor
├── scripts/                  # Utilidades auxiliares (iconos Android, matrices de test IA)
├── .github/workflows/        # Automatización CI (ci-main.yml e ios-build.yml)
├── REPORTES/                 # Historial de auditorías, fixes, tandas y builds Apple
├── FICHA_TECNICA.md          # Foto técnica resumida del sistema
└── DOSSIER_TECNICO.md        # Documento técnico de referencia / traspaso
```

### 3.2. Por qué se eligieron librerías ligeras y de bajo coste

1. **`ts-fsrs` (`^5.4.2`) para la repetición espaciada:**
   - Implementa el algoritmo científico **FSRS** directamente en TypeScript dentro de la propia app, evitando depender de un microservicio externo en Python o de APIs de pago.
2. **`zustand` (`^5.0.15`) en lugar de gestores pesados (como Redux):**
   - Menos código repetitivo, curvas de aprendizaje muy bajas y facilidad para aislar cada dominio (`useStudy`, `useExamStore`, `useLanguageStore`, `useStreakStore`).
3. **`lucide-react` (`^1.53.0`) para iconografía:**
   - Iconos limpios y modernos que solo empaquetan los iconos realmente usados en pantalla, manteniendo la web rápida en 4G/móvil.
4. **`pdf-lib` (`^1.17.1`) + `mammoth` (`^1.13.0`) + `youtube-transcript` (`^1.3.1`):**
   - Procesan PDFs, documentos Word (`.docx`) y subtítulos de YouTube directamente desde Node.js/Next.js sin levantar servidores adicionales ni pagar servicios intermedios de extracción documental (`pdf-lib` además está declarado en `serverExternalPackages` en `next.config.ts`).
5. **Seguridad y control de costes hechos en casa (`src/lib/`):**
   - **`printToken.ts`:** Tokens firmados con HMAC-SHA256 de 15 minutos para imprimir o abrir guías/exámenes en Safari iOS sin exponer datos a terceros.
   - **`imageCompression.ts`:** Comprime imágenes antes de enviarlas a la IA o guardarlas, reduciendo ancho de banda, tiempo de respuesta y coste de tokens.
   - **`quotaGuard.ts` + RPCs en Supabase:** Verifica límites gratuitos, PRO y por dispositivo (`device_limits`) en base de datos para impedir que un fallo o abuso dispare la factura de Gemini.

---

## 4. CONFIGURACIÓN ACTUAL DE ANTIGRAVITY Y MÉTODO DE TRABAJO

### 4.1. Cómo está configurado Antigravity en este equipo

Revisando los archivos reales de configuración de Antigravity en este entorno (`C:\Users\Nacho\.gemini\config\`):

1. **Plugins activados (`config.json`):**
   - **`gemini-api`:** Integra capacidades, guías y CLI oficiales de la API de Gemini.
   - **`android-cli-plugin`:** Herramientas y skills específicas para desarrollo, emuladores/dispositivos y compilación Android.
2. **Servidores MCP conectados (`mcp_config.json` y herramientas activas):**
   - **`supabase` (activo):** Permite consultar esquema, tablas, migraciones, logs y tipos directamente contra el proyecto sin copiar y pegar capturas a mano.
   - **`gemini-api_gemini-api-docs` (activo):** Consulta documentación oficial actualizada de la SDK `@google/genai` para no usar sintaxis obsoleta.
   - **`StitchMCP` y `cloudrun` (disponibles en configuración):** Herramientas auxiliares de diseño/despliegue configuradas en el perfil.
   - *(Otros MCPs como `lovable`, `mobbin`, `vertex-ai-search` y `windsor` figuran expresamente deshabilitados en `mcp_config.json`, manteniendo limpio el entorno activo).*
3. **Preferencias de ritmo de trabajo (`userSettings` en `config.json`):**
   - `ARTIFACT_REVIEW_MODE_TURBO` y `CASCADE_COMMANDS_AUTO_EXECUTION_EAGER`: configuración ágil para que el agente pueda ejecutar lecturas, `tsc`, `eslint` y reportes con fluidez sin frenar cada comando rutinario.
4. **Reglas dentro del repositorio (`flashcards-app`):**
   - **Hallazgo importante:** Este repositorio **no tiene** actualmente archivos `.cursorrules`, `AGENTS.md`, ni carpetas `.agent/` o `.gemini/` dentro del proyecto.
   - Hasta ahora, las reglas y la disciplina se han aplicado **mediante instrucciones explícitas en cada encargo** y apoyándose en los documentos de referencia del repositorio (`FICHA_TECNICA.md`, `DOSSIER_TECNICO.md` y `REPORTES/`). *(En el apartado 5 verás cómo mejorar esto en tu próximo proyecto dejando esas reglas fijas dentro del repositorio desde el día 1).*

---

### 4.2. El Método de Trabajo que hace que Flashmente no se rompa al evolucionar

El éxito operativo en Flashmente no viene solo de la tecnología, sino de **seis reglas de disciplina aplicadas de forma constante**:

1. **Separar siempre "Diagnóstico (Solo Lectura)" de "Ejecución":**
   - Antes de tocar código en un problema complejo, se lanza una tarea de **SOLO LECTURA** (*Radiografía* o *Auditoría*), con prohibición expresa de modificar código o hacer commits, guardando el diagnóstico en `REPORTES/`.
   - Solo después de revisar ese diagnóstico se aprueba una **Orden de Implementación** acotada ("Tanda 1", "Tanda 2", etc.).
2. **Definir "Zonas Intocables" en cada encargo:**
   - Cuando se trabaja en un área (por ejemplo, repaso FSRS o diseño móvil), se indica explícitamente qué **NO** se puede tocar: por ejemplo, Modo Docente (`buildDidacticModeDirective`, `partitionPagesIntoChunks`, `getDidacticFormatSection`, `docenteFormat`), diseño/exportación PDF de la guía, lógica de deduplicación (`src/lib/cardDeduplication.ts`), o carpetas `ios/` y `android/` cuando el cambio es solo web.
3. **Regla de "Cero gasto extra y cero recorte silencioso":**
   - En proyectos con IA de pago por uso, cada tarea protege explícitamente dos cosas: no añadir llamadas extra a Gemini sin aprobarlo, y no introducir filtros que reduzcan la calidad o volumen de extracción sin querer.
4. **Puerta de calidad obligatoria antes de cerrar o subir nada:**
   - Todo cambio de código se verifica localmente con dos comandos sin concesiones:
     - `npx tsc --noEmit` → **0 errores de tipos**.
     - `npx eslint src/ --quiet` → **0 errores de código/estilo**.
   - Además, `.github/workflows/ci-main.yml` vuelve a ejecutar exactamente esos dos comandos automáticamente en la nube cada vez que algo llega a `main`.
5. **Trazabilidad escrita en `REPORTES/` y `FICHA_TECNICA.md`:**
   - Cada hito importante (auditorías de seguridad, escudo anti-multicuentas, builds 6 y 7 de Apple, Tanda 1, Tanda 2...) queda guardado en `REPORTES/*.md` y resumido en `FICHA_TECNICA.md`. Así, aunque cambies de conversación o pasen semanas, el agente lee los reportes y recupera el contexto exacto sin adivinar.
6. **Flujo limpio de publicación en ramas:**
   - Se valida en local → se hace commit claro y descriptivo → se sube a `main` (Vercel despliega Web + contenedores Capacitor actualizados) → solo cuando toca compilar binario nuevo de iOS se sincroniza y empuja `feature/ios-build`.

---

## 5. GUÍA PRÁCTICA PARA REPLICAR ESTE MÉTODO EN UN PROYECTO NUEVO

Si vas a empezar una aplicación nueva desde cero con la misma filosofía (rápida de iterar, barata de operar, publicable en Web + Android + iOS y segura frente a regresiones), sigue esta hoja de ruta:

### Paso 1 — Blindar la forma de trabajar de Antigravity desde el Día 1
En Flashmente las reglas iban en cada prompt; en tu nuevo proyecto **déjalas escritas en la raíz del repositorio** creando un archivo `AGENTS.md` con estas 6 reglas fijas:
1. **Regla de Radiografía previa:** Ante bugs complejos o cambios transversales, ejecutar primero una fase de solo lectura y entregar diagnóstico antes de editar.
2. **Mapa de Zonas Protegidas:** Lista clara de archivos/módulos críticos que nadie (ni el agente) puede alterar sin orden expresa (por ejemplo: pagos, cuotas, prompts principales o carpetas nativas).
3. **Control de costes de IA:** Prohibido añadir llamadas adicionales a modelos de pago o cambiar modelos sin aprobación explícita.
4. **Verificación obligatoria:** Ninguna tarea termina sin ejecutar y reportar `npx tsc --noEmit` y `npx eslint src/ --quiet` con 0 errores.
5. **Regla de no inventar ni filtrar secretos:** Nunca imprimir claves ni subir `.env*` al repositorio; usar siempre `.env.example` como plantilla.
6. **Documentación continua:** Crear carpeta `REPORTES/` y mantener un archivo `FICHA_TECNICA.md` actualizado tras cada hito relevante.

### Paso 2 — Replicar la estructura base del stack
1. **Web + Backend ligero:** `Next.js` (App Router) + `TypeScript` (`strict: true`) + `Tailwind CSS` + `Zustand`.
2. **Base de datos y Auth:** `Supabase` con **RLS activado en todas las tablas desde la primera migración SQL** y `supabase/migrations/` versionadas en Git.
3. **Despliegue automático:** `Vercel` conectado a la rama `main` de GitHub + workflow `.github/workflows/ci-main.yml` ejecutando `tsc` y `eslint` en cada push.
4. **Móvil sin duplicar código:** Añadir `Capacitor` apuntando a tu dominio HTTPS de producción (`server.url`), instalando únicamente los plugins nativos que realmente uses (cámara, notificaciones, anuncios, device ID).
5. **Monetización y cumplimiento:**
   - Si usas **Stripe**, mostrarlo únicamente en web y ocultarlo limpiamente en iOS nativo (`isNativeIOS`) salvo que implementes In-App Purchase de Apple.
   - Si usas **AdMob en iOS**, implementar desde el inicio el diálogo **ATT** antes de inicializar anuncios y redactar permisos claros en `Info.plist`.

### Paso 3 — La rutina semanal recomendada para trabajar con el agente
1. **Cuando quieras investigar un fallo o diseñar una mejora:** Pide una **"Radiografía / Auditoría (SOLO LECTURA)"** que guarde su informe en `REPORTES/`.
2. **Cuando apruebes lo que hay que cambiar:** Pide una **"Orden de Implementación (Tanda)"** pequeña, enumerando:
   - Qué se cambia exactamente.
   - Qué zonas quedan intactas.
   - Que valide con `npx tsc --noEmit` y `npx eslint src/ --quiet`.
   - Que genere un breve reporte final en `REPORTES/`.
3. **Cuando esté verificado en local:** Pide **commit + push a `main`** para que Vercel lo publique al instante y GitHub Actions lo certifique en verde.
4. **Cada vez que acumules varios hitos:** Pide actualizar `FICHA_TECNICA.md` para que el "manual vivo" de tu app nunca quede desfasado.
