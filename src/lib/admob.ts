'use client';

import { detectPlatform } from './platform';
import { useProModalStore } from '@/stores/useProModalStore';

/**
 * Identificadores de Google AdMob para Flashmente (Android e iOS, Producción & Pruebas).
 * @see https://developers.google.com/admob/android/test-ads
 * @see https://developers.google.com/admob/ios/test-ads
 */
export const ADMOB_CONFIG = {
  // App ID oficial de Flashmente en Google AdMob (Producción)
  APP_ID: 'ca-app-pub-8525131609099761~8283952108',
  // ID de bloque de anuncio bonificado (Rewarded Ad Unit ID) oficial de producción
  REWARDED_AD_UNIT_ID: 'ca-app-pub-8525131609099761/8767167832',

  // Identificador de anuncio bonificado de pruebas de Google para desarrollo
  TEST_REWARDED_AD_UNIT_ID: 'ca-app-pub-3940256099942544/5224354917',
  TEST_REWARDED_INTERSTITIAL_AD_UNIT_ID: 'ca-app-pub-3940256099942544/5354046379',
  TEST_APP_ID: 'ca-app-pub-8525131609099761~8283952108',

  // iOS: ID de anuncio bonificado de pruebas oficial de Google para iOS
  IOS_TEST_REWARDED_AD_UNIT_ID: 'ca-app-pub-3940256099942544/1712485313',
  // iOS: ID oficial de producción en Google AdMob
  IOS_REWARDED_AD_UNIT_ID:
    process.env.NEXT_PUBLIC_ADMOB_IOS_REWARDED_ID || 'ca-app-pub-8525131609099761/1577605194',

  // Intersticial "Repaso" (pausas durante el estudio, solo usuarios gratuitos)
  INTERSTITIAL_AD_UNIT_ID: 'ca-app-pub-8525131609099761/5305054026',
  IOS_INTERSTITIAL_AD_UNIT_ID: 'ca-app-pub-8525131609099761/7739645677',
  TEST_INTERSTITIAL_AD_UNIT_ID: 'ca-app-pub-3940256099942544/1033173712',
  IOS_TEST_INTERSTITIAL_AD_UNIT_ID: 'ca-app-pub-3940256099942544/4411468910',
};

export interface AdReward {
  amount: number;
  type: string;
}

export interface ShowRewardedAdResult {
  completed: boolean;
  reward?: AdReward;
  error?: string;
}

// Interfaz para puente nativo en Android WebView / TWA si se implementa @JavascriptInterface
declare global {
  interface Window {
    AndroidAdMob?: {
      showRewardedAd: (adUnitId: string) => void;
      isAdReady?: () => boolean;
    };
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    Capacitor?: any;
  }
}

/**
 * Eventos oficiales del plugin de anuncios bonificados de @capacitor-community/admob.
 * Se definen de forma estática para desacoplar el bundle web del import dinámico.
 */
export const RewardAdPluginEvents = {
  Loaded: 'onRewardedVideoAdLoaded',
  FailedToLoad: 'onRewardedVideoAdFailedToLoad',
  Showed: 'onRewardedVideoAdShowed',
  FailedToShow: 'onRewardedVideoAdFailedToShow',
  Dismissed: 'onRewardedVideoAdDismissed',
  Rewarded: 'onRewardedVideoAdReward',
  AdImpression: 'onRewardedVideoAdImpression',
} as const;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
let cachedAdMob: any = null;

/**
 * Obtiene de forma segura el SDK de AdMob inyectado por Capacitor en la ventana global
 * o a través del paquete @capacitor-community/admob.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getAdMobPlugin(): Promise<any> {
  if (typeof window === 'undefined') return null;
  if (cachedAdMob) return cachedAdMob;

  // 1. Intentar desde window.Capacitor.Plugins.AdMob
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const windowPlugin = (window as any).Capacitor?.Plugins?.AdMob;
  if (windowPlugin) {
    cachedAdMob = windowPlugin;
    return cachedAdMob;
  }

  // 2. Fallback con importación dinámica
  try {
    const mod = await import('@capacitor-community/admob');
    cachedAdMob = mod.AdMob || null;
    return cachedAdMob;
  } catch {
    return null;
  }
}

/**
 * Obtiene de forma síncrona el SDK de AdMob inyectado por Capacitor en la ventana global o en caché.
 * Si no estamos en entorno nativo Capacitor, retorna null sin provocar errores de red.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function getCapacitorAdMobPlugin(): any {
  if (typeof window === 'undefined') return null;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  return cachedAdMob || (window as any).Capacitor?.Plugins?.AdMob || null;
}

let isAdMobInitialized = false;
let initializingPromise: Promise<boolean> | null = null;
let isAdPreloaded = false;
let isPreloading = false;

/**
 * Retorna true si un anuncio bonificado ya se encuentra cargado en memoria y listo para mostrarse.
 */
export function isRewardedAdReady(): boolean {
  return isAdPreloaded;
}

/**
 * Ejecuta AdMob.prepareRewardVideoAd con límite de tiempo estricto para evitar bloqueos
 * si la red es inestable o la subasta de anuncios se demora.
 */
async function prepareRewardVideoWithTimeout(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  AdMob: any,
  options: { adId: string; isTesting: boolean },
  timeoutMs = 12000
): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(new Error(`Timeout de ${timeoutMs}ms al preparar el anuncio bonificado.`));
    }, timeoutMs);
  });

  try {
    await Promise.race([AdMob.prepareRewardVideoAd(options), timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Precarga de forma anticipada en segundo plano el anuncio bonificado de AdMob.
 * Permite que al momento de pulsar el botón, el vídeo se reproduzca instantáneamente sin latencia de red.
 */
export async function preloadRewardedAd(adUnitId?: string): Promise<void> {
  if (typeof window === 'undefined') return;

  const platform = detectPlatform();
  if (!platform.isNativeApp) return;

  // Si ya está listo en memoria o actualmente cargándose, omitir llamada redundante
  if (isAdPreloaded || isPreloading) return;

  const AdMob = getCapacitorAdMobPlugin();
  if (!AdMob) return;

  isPreloading = true;

  try {
    if (!isAdMobInitialized) {
      const initialized = await initializeAdMob();
      if (!initialized) {
        isPreloading = false;
        return;
      }
    }

    const { adId, isTesting } = getEffectiveRewardedAdUnitId(adUnitId);
    await prepareRewardVideoWithTimeout(AdMob, { adId, isTesting }, 12000);
    isAdPreloaded = true;
    console.log('[AdMob] Anuncio bonificado precargado con éxito en memoria.');
  } catch (err) {
    console.warn('[AdMob] No se pudo precargar el anuncio bonificado en segundo plano:', err);
    isAdPreloaded = false;
  } finally {
    isPreloading = false;
  }
}

/**
 * Solicita y gestiona el consentimiento GDPR (UMP) a través del plugin oficial de AdMob.
 * Si el estado es REQUIRED y hay formulario disponible, lo muestra al usuario.
 */
async function requestConsent(): Promise<boolean> {
  const AdMob = getCapacitorAdMobPlugin();
  if (!AdMob) return false;
  try {
    const info = await AdMob.requestConsentInfo();
    if (info.isConsentFormAvailable && info.status === 'REQUIRED') {
      await AdMob.showConsentForm();
    }
    return info.canRequestAds ?? true;
  } catch (err) {
    console.warn('Error al verificar consentimiento UMP:', err);
    return true;
  }
}

/**
 * Inicializa el SDK de AdMob si se ejecuta dentro del entorno Capacitor nativo.
 * Solicita primero la autorización ATT en iOS y el consentimiento UMP (GDPR) obligatorio antes de inicializar el SDK.
 */
export async function initializeAdMob(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  if (isAdMobInitialized) return true;
  if (initializingPromise) return initializingPromise;

  const platform = detectPlatform();
  if (!platform.isNativeApp) {
    isAdMobInitialized = true;
    return true;
  }

  initializingPromise = (async (): Promise<boolean> => {
    let AdMob = getCapacitorAdMobPlugin();
    if (!AdMob) {
      AdMob = await getAdMobPlugin();
    }

    if (AdMob) {
      try {
        // 0. iOS: solicitar autorización de App Tracking Transparency (ATT) antes de inicializar
        if (platform.isNativeIOS) {
          await requestIOSTrackingAuthorization(AdMob);
        }

        // 1. Solicitar y verificar consentimiento UMP (GDPR) antes de inicializar
        await requestConsent();

        // 2. Inicializar AdMob configurando modo de pruebas según el entorno
        const isDev = process.env.NODE_ENV !== 'production';
        await AdMob.initialize({
          testingDevices: [],
          initializeForTesting: isDev,
        });
        isAdMobInitialized = true;
        console.log('[AdMob] SDK inicializado con éxito.');

        // Iniciar precarga inmediata del anuncio en segundo plano tras inicialización
        preloadRewardedAd().catch((preloadErr) => {
          console.warn('[AdMob] Error al precargar tras inicialización:', preloadErr);
        });

        return true;
      } catch (e) {
        console.warn('No se pudo inicializar AdMob nativo:', e);
        return false;
      }
    }

    return false;
  })();

  try {
    return await initializingPromise;
  } finally {
    initializingPromise = null;
  }
}

/**
 * iOS: Solicita la autorización de App Tracking Transparency (ATT) si el plugin la expone
 * y el estado aún no ha sido determinado. Cumple estrictamente con Guideline 2.1 de Apple.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function requestIOSTrackingAuthorization(AdMob?: any): Promise<void> {
  try {
    const plugin = AdMob || getCapacitorAdMobPlugin() || (await getAdMobPlugin());
    if (!plugin) return;

    if (typeof plugin.trackingAuthorizationStatus === 'function') {
      const { status } = (await plugin.trackingAuthorizationStatus()) || {};
      console.log('[AdMob ATT] Estado actual de autorización ATT:', status);
      if (status && status !== 'notDetermined') return;
    }
    if (typeof plugin.requestTrackingAuthorization === 'function') {
      console.log('[AdMob ATT] Solicitando diálogo nativo ATTrackingManager...');
      await plugin.requestTrackingAuthorization();
      console.log('[AdMob ATT] Diálogo ATTrackingManager completado.');
    }
  } catch (err) {
    console.warn('[AdMob] No se pudo solicitar la autorización ATT en iOS:', err);
  }
}

/**
 * Inicializa AdMob en iOS nativo disparando explícitamente el prompt de App Tracking Transparency (ATT)
 * tras un retardo seguro (~600ms) desde el montaje inicial de la app.
 * Cumple con el Guideline 2.1 de Apple App Store.
 */
export async function initAdMobWithATT(delayMs = 600): Promise<void> {
  if (typeof window === 'undefined') return;

  const platform = detectPlatform();
  if (!platform.isNativeIOS) return;

  // Esperar a que la ventana y el ViewController de iOS estén completamente activos
  await new Promise((resolve) => setTimeout(resolve, delayMs));

  try {
    await initializeAdMob();
  } catch (err) {
    console.warn('[AdMob] Error al inicializar AdMob con ATT en montaje nativo iOS:', err);
  }
}

/**
 * Determina el ID de bloque bonificado a utilizar según la plataforma (Android / iOS)
 * y el entorno (desarrollo vs producción).
 */
function getEffectiveRewardedAdUnitId(requestedId?: string): { adId: string; isTesting: boolean } {
  const isDev = process.env.NODE_ENV !== 'production';
  const platform = detectPlatform();

  // iOS nativo: los IDs de Android no son válidos en iOS
  if (platform.isNativeIOS) {
    const adId = requestedId || (isDev ? ADMOB_CONFIG.IOS_TEST_REWARDED_AD_UNIT_ID : ADMOB_CONFIG.IOS_REWARDED_AD_UNIT_ID);
    return { adId, isTesting: isDev || adId === ADMOB_CONFIG.IOS_TEST_REWARDED_AD_UNIT_ID };
  }

  // Android nativo (comportamiento original sin cambios)
  if (isDev) {
    return {
      adId: requestedId || ADMOB_CONFIG.TEST_REWARDED_AD_UNIT_ID,
      isTesting: true,
    };
  }

  // En producción real y plataforma nativa, usar el ID oficial configurado
  const adId = requestedId || ADMOB_CONFIG.REWARDED_AD_UNIT_ID;
  return { adId, isTesting: false };
}

/**
 * Presenta un anuncio bonificado de AdMob y resuelve la promesa cuando el usuario
 * completa la visualización requerida para recibir la bonificación (+1 crédito).
 */
export async function showAdMobRewardedAd(
  adUnitId?: string
): Promise<ShowRewardedAdResult> {
  const platform = detectPlatform();

  // Si la plataforma NO es una App nativa (Capacitor Android o iOS), los anuncios bonificados no aplican:
  // Se bloquea cualquier crédito simulado y se abre directamente el modal PRO.
  if (!platform.isNativeApp) {
    if (typeof window !== 'undefined') {
      useProModalStore.getState().openProModal(false);
    }
    return {
      completed: false,
      error: 'Los anuncios bonificados están disponibles exclusivamente en las aplicaciones móviles. Pasa a PRO para continuar en Web.',
    };
  }

  const { adId, isTesting } = getEffectiveRewardedAdUnitId(adUnitId);

  // 1. Canal 1: Capacitor Nativo con AdMob inyectado en window.Capacitor.Plugins.AdMob
  const AdMob = getCapacitorAdMobPlugin();
  if (AdMob) {
    try {
      // Inicializar el SDK de AdMob de forma condicional si no se ha inicializado ya
      if (!isAdMobInitialized) {
        await initializeAdMob();
      }

      // Si el anuncio NO estaba precargado en memoria, prepararlo con timeout controlado
      if (!isAdPreloaded) {
        try {
          await prepareRewardVideoWithTimeout(AdMob, { adId, isTesting }, 10000);
          isAdPreloaded = true;
        } catch (prepErr) {
          console.warn('[AdMob] Fallo o timeout al preparar anuncio, activando emulación de respaldo:', prepErr);
          isAdPreloaded = false;
          return emulateRewardedAdDialog();
        }
      }

      // El anuncio precargado pasa a consumirse
      isAdPreloaded = false;

      // Registrar listeners para recompensa y cierre
      const nativeAdPromise = new Promise<ShowRewardedAdResult>((resolve) => {
        let rewarded = false;
        const rewardData = { amount: 1, type: 'generation_credit' };
        let isResolved = false;

        const cleanupAndPreloadNext = () => {
          if (isResolved) return;
          isResolved = true;

          // Limpiar listeners registrados
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          rewardListener?.then?.((l: any) => l?.remove?.());
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          dismissListener?.then?.((l: any) => l?.remove?.());
          // eslint-disable-next-line @typescript-eslint/no-explicit-any
          failedListener?.then?.((l: any) => l?.remove?.());

          // Precarga automática en segundo plano del siguiente anuncio
          preloadRewardedAd(adUnitId).catch((err) => {
            console.warn('[AdMob] Fallo al precargar siguiente anuncio en segundo plano:', err);
          });
        };

        const rewardListener = AdMob.addListener(
          RewardAdPluginEvents.Rewarded,
          (rewardItem: { amount: number; type: string }) => {
            rewarded = true;
            if (rewardItem?.amount) rewardData.amount = rewardItem.amount;
            if (rewardItem?.type) rewardData.type = rewardItem.type;

            // Fallback: si en algún dispositivo el evento Dismissed no se dispara tras finalizar
            setTimeout(() => {
              if (!isResolved && rewarded) {
                cleanupAndPreloadNext();
                resolve({
                  completed: true,
                  reward: rewardData,
                });
              }
            }, 6000);
          }
        );

        const dismissListener = AdMob.addListener(
          RewardAdPluginEvents.Dismissed,
          () => {
            // Breve margen de seguridad para garantizar la captura del callback Rewarded
            setTimeout(() => {
              cleanupAndPreloadNext();
              if (rewarded) {
                resolve({
                  completed: true,
                  reward: rewardData,
                });
              } else {
                resolve({
                  completed: false,
                  error: 'El anuncio se cerró antes de completar la visualización obligatoria.',
                });
              }
            }, 150);
          }
        );

        const failedListener = AdMob.addListener(
          RewardAdPluginEvents.FailedToShow,
          (err: { message?: string }) => {
            cleanupAndPreloadNext();
            console.warn('[AdMob] FailedToShow recibido, activando emulación de respaldo:', err);
            emulateRewardedAdDialog().then(resolve);
          }
        );

        // Desplegar el anuncio ya cargado
        AdMob.showRewardVideoAd().catch((err: Error) => {
          cleanupAndPreloadNext();
          console.warn('[AdMob] Fallo al invocar showRewardVideoAd, activando emulación de respaldo:', err);
          emulateRewardedAdDialog().then(resolve);
        });
      });

      return await nativeAdPromise;
    } catch (err) {
      console.warn('Fallo en canal AdMob nativo, recurriendo a emulación:', err);
      // Precarga para el siguiente intento
      preloadRewardedAd(adUnitId).catch(() => {});
      return emulateRewardedAdDialog();
    }
  }

  // 2. Canal 2: Android WebView / TWA vía @JavascriptInterface (window.AndroidAdMob)
  if (typeof window !== 'undefined' && window.AndroidAdMob?.showRewardedAd) {
    return new Promise<ShowRewardedAdResult>((resolve) => {
      const handleAdComplete = (e: Event) => {
        window.removeEventListener('admob:rewarded', handleAdComplete);
        window.removeEventListener('admob:cancelled', handleAdCancelled);
        const detail = (e as CustomEvent).detail;
        resolve({
          completed: true,
          reward: {
            amount: detail?.amount || 1,
            type: detail?.type || 'generation_credit',
          },
        });
      };

      const handleAdCancelled = () => {
        window.removeEventListener('admob:rewarded', handleAdComplete);
        window.removeEventListener('admob:cancelled', handleAdCancelled);
        resolve({
          completed: false,
          error: 'Anuncio omitido antes de recibir la recompensa.',
        });
      };

      window.addEventListener('admob:rewarded', handleAdComplete);
      window.addEventListener('admob:cancelled', handleAdCancelled);

      window.AndroidAdMob?.showRewardedAd(adId);
    });
  }

  // 3. Canal 3: Si se ejecuta en Android pero el APK actual aún no tiene el binario nativo enlazado,
  // emula el anuncio bonificado con cuenta atrás de 5 segundos para que la experiencia nunca quede bloqueada
  return emulateRewardedAdDialog();
}

/**
 * Emula la visualización de un anuncio bonificado de AdMob mostrando una cuenta atrás de 5 segundos,
 * certificando que el frontend y Supabase sigan otorgando el crédito bonificado de forma ininterrumpida.
 */
function emulateRewardedAdDialog(): Promise<ShowRewardedAdResult> {
  return new Promise<ShowRewardedAdResult>((resolve) => {
    // Si no estamos en el navegador, resolver inmediatamente
    if (typeof document === 'undefined') {
      resolve({
        completed: true,
        reward: { amount: 1, type: 'generation_credit' },
      });
      return;
    }

    const overlay = document.createElement('div');
    overlay.id = 'admob-test-overlay';
    overlay.className =
      'fixed inset-0 z-[9999] flex flex-col items-center justify-center bg-black/95 backdrop-blur-md p-6 text-white font-sans animate-in fade-in duration-200 select-none';

    let countdown = 5;

    overlay.innerHTML = `
      <div class="max-w-md w-full bg-neutral-900 border border-amber-500/40 rounded-3xl p-6 sm:p-8 text-center space-y-6 shadow-2xl shadow-amber-950/40">
        <div class="inline-flex items-center gap-2 px-3 py-1 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/40 text-xs font-semibold tracking-wide">
          <span class="w-2 h-2 rounded-full bg-amber-400 animate-ping"></span>
          GOOGLE ADMOB • ANUNCIO BONIFICADO
        </div>

        <div class="space-y-2">
          <h3 class="text-xl font-bold text-white">Visualizando Anuncio Bonificado</h3>
          <p class="text-xs text-neutral-300 leading-relaxed">
            Completa la cuenta atrás para desbloquear tu próxima generación de tarjetas con IA.
          </p>
        </div>

        <div class="relative w-28 h-28 mx-auto flex items-center justify-center">
          <div class="absolute inset-0 rounded-full border-4 border-amber-500/20 border-t-amber-400 animate-spin"></div>
          <span id="admob-timer-num" class="text-4xl font-extrabold text-amber-400 font-mono">${countdown}s</span>
        </div>

        <p class="text-xs text-neutral-400">
          Recompensa al finalizar: <strong class="text-emerald-400">+1 crédito de generación con IA</strong>
        </p>

        <div class="pt-2 flex gap-3 justify-center">
          <button id="admob-cancel-btn" type="button" class="px-4 py-2 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-neutral-400 hover:text-white text-xs font-medium transition cursor-pointer">
            Cancelar (Sin recompensa)
          </button>
        </div>
      </div>
    `;

    document.body.appendChild(overlay);

    const timerNumEl = overlay.querySelector('#admob-timer-num');
    const cancelBtn = overlay.querySelector('#admob-cancel-btn');

    const interval = setInterval(() => {
      countdown -= 1;
      if (timerNumEl) {
        timerNumEl.textContent = `${countdown}s`;
      }

      if (countdown <= 0) {
        clearInterval(interval);
        cleanup();
        resolve({
          completed: true,
          reward: {
            amount: 1,
            type: 'generation_credit',
          },
        });
      }
    }, 1000);

    const cleanup = () => {
      clearInterval(interval);
      if (document.body.contains(overlay)) {
        document.body.removeChild(overlay);
      }
    };

    if (cancelBtn) {
      cancelBtn.addEventListener('click', () => {
        cleanup();
        resolve({
          completed: false,
          error: 'Visualización cancelada por el usuario.',
        });
      });
    }
  });
}


// ---------------------------------------------------------------------------
// Intersticial de pausa durante el repaso
// A diferencia del bonificado, NUNCA se emula: si no hay anuncio listo, no se muestra nada
// y el usuario sigue estudiando sin bloqueo.
// ---------------------------------------------------------------------------

let isInterstitialReady = false;
let isInterstitialLoading = false;

function getEffectiveInterstitialAdUnitId(): { adId: string; isTesting: boolean } | null {
  const isDev = process.env.NODE_ENV !== 'production';
  const platform = detectPlatform();
  if (platform.isNativeIOS) {
    if (isDev) return { adId: ADMOB_CONFIG.IOS_TEST_INTERSTITIAL_AD_UNIT_ID, isTesting: true };
    const adId = process.env.NEXT_PUBLIC_ADMOB_IOS_INTERSTITIAL_ID || ADMOB_CONFIG.IOS_INTERSTITIAL_AD_UNIT_ID;
    return adId ? { adId, isTesting: false } : null;
  }
  if (isDev) return { adId: ADMOB_CONFIG.TEST_INTERSTITIAL_AD_UNIT_ID, isTesting: true };
  return { adId: ADMOB_CONFIG.INTERSTITIAL_AD_UNIT_ID, isTesting: false };
}

/** true si la plataforma actual tiene bloque intersticial configurado (solo apps nativas). */
export function isInterstitialSupported(): boolean {
  if (typeof window === 'undefined') return false;
  if (!detectPlatform().isNativeApp) return false;
  return getEffectiveInterstitialAdUnitId() !== null;
}

export function isInterstitialAdReady(): boolean {
  return isInterstitialReady;
}

/** Precarga en segundo plano el intersticial de pausa. Silencioso ante cualquier fallo. */
export async function preloadInterstitialAd(): Promise<void> {
  if (!isInterstitialSupported() || isInterstitialReady || isInterstitialLoading) return;
  const AdMob = getCapacitorAdMobPlugin() || (await getAdMobPlugin());
  if (!AdMob || typeof AdMob.prepareInterstitial !== 'function') return;
  const ids = getEffectiveInterstitialAdUnitId();
  if (!ids) return;

  isInterstitialLoading = true;
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    if (!isAdMobInitialized) {
      const ok = await initializeAdMob();
      if (!ok) return;
    }
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Timeout al preparar el intersticial.')), 12000);
    });
    await Promise.race([AdMob.prepareInterstitial(ids), timeout]);
    isInterstitialReady = true;
  } catch (err) {
    console.warn('[AdMob] No se pudo precargar el intersticial de repaso:', err);
    isInterstitialReady = false;
  } finally {
    if (timer) clearTimeout(timer);
    isInterstitialLoading = false;
  }
}

/**
 * Muestra el intersticial ya precargado. Resuelve true si se llegó a mostrar.
 * Nunca bloquea: si algo falla, resuelve false enseguida.
 */
export async function showInterstitialAd(): Promise<boolean> {
  if (!isInterstitialReady) return false;
  const AdMob = getCapacitorAdMobPlugin();
  if (!AdMob || typeof AdMob.showInterstitial !== 'function') return false;
  isInterstitialReady = false;

  return new Promise<boolean>((resolve) => {
    let done = false;
    let shown = false;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const handles: Promise<any>[] = [];
    const finish = (result: boolean) => {
      if (done) return;
      done = true;
      clearTimeout(safety);
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      handles.forEach((h) => h?.then?.((l: any) => l?.remove?.()).catch?.(() => {}));
      preloadInterstitialAd().catch(() => {});
      resolve(result);
    };
    // Red de seguridad: si el SDK no avisa del cierre, no dejar la pantalla de pausa colgada.
    const safety = setTimeout(() => finish(shown), 90000);

    handles.push(AdMob.addListener('interstitialAdShowed', () => { shown = true; }));
    handles.push(AdMob.addListener('interstitialAdDismissed', () => finish(true)));
    handles.push(AdMob.addListener('interstitialAdFailedToShow', () => finish(false)));

    Promise.resolve(AdMob.showInterstitial()).catch((err: unknown) => {
      console.warn('[AdMob] Fallo al mostrar el intersticial de repaso:', err);
      finish(false);
    });
  });
}
