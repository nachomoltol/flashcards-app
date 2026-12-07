'use client';

import { useEffect, useRef } from 'react';
import { supabase } from '@/lib/supabase';
import { detectPlatform } from '@/lib/platform';
import { useProModalStore } from '@/stores/useProModalStore';
import { useLanguageStore } from '@/stores/useLanguageStore';
import { getClientDeviceId } from '@/lib/deviceId';
import { getUserLimitsAction } from '@/app/actions/getUserLimits';
import {
  isInterstitialSupported,
  isInterstitialAdReady,
  preloadInterstitialAd,
  showInterstitialAd,
} from '@/lib/admob';

/**
 * Pausa con anuncio durante el repaso (solo usuarios gratuitos en las apps nativas).
 *
 * Reglas:
 * - Cuenta tarjetas respondidas (también entre mazos y sesiones, guardado en el dispositivo).
 * - Al llegar a CARDS_PER_BREAK, en el paso a la siguiente tarjeta se muestra una pantalla breve
 *   de pausa y después el anuncio (pausa natural, nunca a mitad de una tarjeta).
 * - Nunca dos anuncios con menos de MIN_MS_BETWEEN_ADS de separación.
 * - En el navegador no hay anuncios: cada CARDS_PER_BREAK tarjetas, un aviso suave de PRO que no bloquea.
 * - PRO/VIP, iOS sin bloque configurado o cualquier error: no se muestra nada.
 * - Si el anuncio no está listo, se sigue estudiando sin esperar y se reintenta en la siguiente tarjeta.
 */
const CARDS_PER_BREAK = 15;
const PRELOAD_AT = 10;
const MIN_MS_BETWEEN_ADS = 3 * 60 * 1000;
const PAUSE_SCREEN_MS = 1300;
const COUNTER_KEY = 'fm_study_ad_counter';
const LAST_AD_KEY = 'fm_study_ad_last';
// Navegador (PC/tablet sin app): sin anuncios, solo un aviso suave de PRO que no bloquea.
const NUDGE_COUNTER_KEY = 'fm_study_pro_nudge_counter';
const NUDGE_LAST_KEY = 'fm_study_pro_nudge_last';
const MIN_MS_BETWEEN_NUDGES = 10 * 60 * 1000;
const NUDGE_VISIBLE_MS = 9000;

function readNumber(key: string): number {
  try {
    const v = Number(window.localStorage.getItem(key));
    return Number.isFinite(v) ? v : 0;
  } catch {
    return 0;
  }
}

function writeNumber(key: string, value: number) {
  try {
    window.localStorage.setItem(key, String(value));
  } catch {
    /* almacenamiento no disponible: se ignora */
  }
}

function showPauseScreen(message: string, subtitle: string): () => void {
  if (typeof document === 'undefined') return () => {};
  const overlay = document.createElement('div');
  overlay.id = 'study-ad-break';
  overlay.setAttribute('role', 'status');
  overlay.className =
    'fixed inset-0 z-[9998] flex items-center justify-center bg-black/80 backdrop-blur-sm p-6 text-white font-sans select-none';
  const box = document.createElement('div');
  box.className = 'max-w-sm w-full rounded-3xl bg-neutral-900 border border-white/10 p-6 text-center space-y-2 shadow-2xl';
  const title = document.createElement('p');
  title.className = 'text-lg font-bold';
  title.textContent = message;
  const sub = document.createElement('p');
  sub.className = 'text-xs text-neutral-400';
  sub.textContent = subtitle;
  box.appendChild(title);
  box.appendChild(sub);
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  return () => {
    if (document.body.contains(overlay)) document.body.removeChild(overlay);
  };
}

function showProNudge(message: string, cta: string, onCta: () => void): void {
  if (typeof document === 'undefined' || document.getElementById('study-pro-nudge')) return;
  const bar = document.createElement('div');
  bar.id = 'study-pro-nudge';
  bar.setAttribute('role', 'status');
  bar.className =
    'fixed bottom-4 left-1/2 -translate-x-1/2 z-[9997] w-[calc(100%-2rem)] max-w-md flex items-center gap-3 rounded-2xl bg-neutral-900/95 text-white border border-white/10 shadow-2xl px-4 py-3 font-sans';
  const text = document.createElement('p');
  text.className = 'flex-1 text-xs sm:text-sm leading-snug';
  text.textContent = message;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'shrink-0 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-900 text-xs font-bold px-3 py-2 cursor-pointer';
  button.textContent = cta;
  const close = document.createElement('button');
  close.type = 'button';
  close.setAttribute('aria-label', 'Cerrar');
  close.className = 'shrink-0 text-neutral-400 hover:text-white text-lg leading-none px-1 cursor-pointer';
  close.textContent = '×';
  const remove = () => {
    clearTimeout(timer);
    if (document.body.contains(bar)) document.body.removeChild(bar);
  };
  const timer = setTimeout(remove, NUDGE_VISIBLE_MS);
  button.addEventListener('click', () => {
    remove();
    onCta();
  });
  close.addEventListener('click', remove);
  bar.appendChild(text);
  bar.appendChild(button);
  bar.appendChild(close);
  document.body.appendChild(bar);
}

export function useStudyAdBreak(currentIndex: number) {
  const modeRef = useRef<'none' | 'ad' | 'nudge'>('none');
  const prevIndexRef = useRef(currentIndex);
  const busyRef = useRef(false);
  const { t } = useLanguageStore();
  const tRef = useRef(t);
  useEffect(() => {
    tRef.current = t;
  }, [t]);

  // 1. Saber si el usuario es gratuito y qué le corresponde: anuncio (app nativa) o aviso PRO (navegador).
  useEffect(() => {
    let cancelled = false;
    const isNative = detectPlatform().isNativeApp;
    if (isNative && !isInterstitialSupported()) return;
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const accessToken = data?.session?.access_token;
        if (!accessToken) return;
        const deviceId = await getClientDeviceId();
        const limits = await getUserLimitsAction(undefined, accessToken, deviceId);
        if (cancelled) return;
        const isFree = !!limits?.success && limits.tier === 'free';
        modeRef.current = !isFree ? 'none' : isNative ? 'ad' : 'nudge';
        if (modeRef.current === 'ad' && readNumber(COUNTER_KEY) >= PRELOAD_AT) {
          preloadInterstitialAd().catch(() => {});
        }
      } catch {
        modeRef.current = 'none';
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 2. Contar cada paso a la siguiente tarjeta y lanzar la pausa (o el aviso) cuando toque.
  useEffect(() => {
    const prev = prevIndexRef.current;
    prevIndexRef.current = currentIndex;
    if (currentIndex <= prev) return; // reinicio de sesión o sin avance
    const mode = modeRef.current;
    if (mode === 'none') return;

    if (mode === 'nudge') {
      const count = readNumber(NUDGE_COUNTER_KEY) + (currentIndex - prev);
      writeNumber(NUDGE_COUNTER_KEY, count);
      if (count < CARDS_PER_BREAK) return;
      if (Date.now() - readNumber(NUDGE_LAST_KEY) < MIN_MS_BETWEEN_NUDGES) return;
      writeNumber(NUDGE_COUNTER_KEY, 0);
      writeNumber(NUDGE_LAST_KEY, Date.now());
      showProNudge(
        tRef.current(
          'study.pro_nudge_text',
          { count },
          `¡${count} tarjetas repasadas! Con PRO tienes más generaciones con IA y estudias sin anuncios en el móvil.`
        ),
        tRef.current('study.pro_nudge_cta', 'Ver PRO'),
        () => useProModalStore.getState().openProModal(false)
      );
      return;
    }

    const count = readNumber(COUNTER_KEY) + (currentIndex - prev);
    writeNumber(COUNTER_KEY, count);

    if (count >= PRELOAD_AT && !isInterstitialAdReady()) {
      preloadInterstitialAd().catch(() => {});
    }
    if (count < CARDS_PER_BREAK || busyRef.current) return;
    if (Date.now() - readNumber(LAST_AD_KEY) < MIN_MS_BETWEEN_ADS) return;
    if (!isInterstitialAdReady()) return;

    busyRef.current = true;
    const removePause = showPauseScreen(
      tRef.current('study.ad_break_title', { count }, `¡Llevas ${count} tarjetas! Sigue así 💪`),
      tRef.current('study.ad_break_subtitle', 'Pausa breve · Anuncio')
    );
    setTimeout(async () => {
      try {
        const shown = await showInterstitialAd();
        if (shown) {
          writeNumber(COUNTER_KEY, 0);
          writeNumber(LAST_AD_KEY, Date.now());
        }
      } finally {
        removePause();
        busyRef.current = false;
      }
    }, PAUSE_SCREEN_MS);
  }, [currentIndex]);
}
