'use client';

import { useEffect, useRef } from 'react';
import { supabase } from '@/lib/supabase';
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
 * - PRO/VIP, web, iOS sin bloque configurado o cualquier error: no se muestra nada.
 * - Si el anuncio no está listo, se sigue estudiando sin esperar y se reintenta en la siguiente tarjeta.
 */
const CARDS_PER_BREAK = 15;
const PRELOAD_AT = 10;
const MIN_MS_BETWEEN_ADS = 3 * 60 * 1000;
const PAUSE_SCREEN_MS = 1300;
const COUNTER_KEY = 'fm_study_ad_counter';
const LAST_AD_KEY = 'fm_study_ad_last';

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

export function useStudyAdBreak(currentIndex: number) {
  const eligibleRef = useRef(false);
  const prevIndexRef = useRef(currentIndex);
  const busyRef = useRef(false);
  const { t } = useLanguageStore();
  const tRef = useRef(t);
  tRef.current = t;

  // 1. Saber si el usuario es gratuito y está en la app nativa con bloque configurado.
  useEffect(() => {
    let cancelled = false;
    if (!isInterstitialSupported()) return;
    (async () => {
      try {
        const { data } = await supabase.auth.getSession();
        const accessToken = data?.session?.access_token;
        if (!accessToken) return;
        const deviceId = await getClientDeviceId();
        const limits = await getUserLimitsAction(undefined, accessToken, deviceId);
        if (cancelled) return;
        eligibleRef.current = !!limits?.success && limits.tier === 'free';
        if (eligibleRef.current && readNumber(COUNTER_KEY) >= PRELOAD_AT) {
          preloadInterstitialAd().catch(() => {});
        }
      } catch {
        eligibleRef.current = false;
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 2. Contar cada paso a la siguiente tarjeta y lanzar la pausa cuando toque.
  useEffect(() => {
    const prev = prevIndexRef.current;
    prevIndexRef.current = currentIndex;
    if (currentIndex <= prev) return; // reinicio de sesión o sin avance
    if (!eligibleRef.current) return;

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
