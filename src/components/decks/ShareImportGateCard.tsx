'use client';

import React, { useEffect, useState } from 'react';
import {
  Tv,
  PlayCircle,
  CreditCard,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Crown,
  Download,
  ChevronRight,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { useLanguageStore } from '@/stores';
import { detectPlatform, type PlatformInfo } from '@/lib/platform';
import { supabase } from '@/lib/supabase';
import { getClientDeviceId } from '@/lib/deviceId';
import { showAdMobRewardedAd, preloadRewardedAd } from '@/lib/admob';
import {
  claimShareImportAdCreditAction,
  getShareImportQuotaAction,
  type ShareImportQuotaStatus,
} from '@/app/actions/sharedDeck';

export interface ShareImportGateCardProps {
  action: 'share' | 'import';
  quota: ShareImportQuotaStatus | null;
  userId?: string | null;
  userEmail?: string | null;
  onUnlocked: () => Promise<void> | void;
  onQuotaUpdated?: (quota: ShareImportQuotaStatus) => void;
  onRetryQuota?: () => Promise<ShareImportQuotaStatus | null> | void;
  onError?: (msg: string) => void;
}

export function ShareImportGateCard({
  action,
  quota,
  userId,
  userEmail,
  onUnlocked,
  onQuotaUpdated,
  onRetryQuota,
  onError,
}: ShareImportGateCardProps) {
  const { t, language } = useLanguageStore();
  const isEn = language === 'en';
  const [clientPlatform, setClientPlatform] = useState<PlatformInfo | null>(null);

  const [isWatchingAd, setIsWatchingAd] = useState(false);
  const [adPhase, setAdPhase] = useState<'idle' | 'preparing' | 'claiming'>('idle');
  const [isCheckingBalance, setIsCheckingBalance] = useState(false);
  const [isRetryingQuota, setIsRetryingQuota] = useState(false);
  const [isSubscribing, setIsSubscribing] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'info' | 'error'; message: string } | null>(null);

  useEffect(() => {
    const detected = detectPlatform();
    setClientPlatform(detected);
    if (detected.isNativeApp || Capacitor.isNativePlatform()) {
      preloadRewardedAd().catch(() => {});
    }
  }, []);

  // Fail-closed hasta detectar plataforma en cliente: nunca renderiza compra PRO en iOS/Android nativo
  if (!clientPlatform) {
    return null;
  }

  const isCapacitorNative = Capacitor.isNativePlatform();
  const isNativeContainer =
    isCapacitorNative ||
    clientPlatform.isNativeApp ||
    clientPlatform.isNativeIOS ||
    clientPlatform.isNativeAndroid ||
    clientPlatform.isTWA ||
    clientPlatform.isAndroidWebView;
  const isNativeAdCapable = isCapacitorNative || clientPlatform.isNativeApp;

  const isShare = action === 'share';
  const isProOrAdmin = Boolean(quota?.isPro || quota?.isAdmin);
  const limit = isShare ? quota?.shareLimit ?? (isProOrAdmin ? 10 : 3) : quota?.importLimit ?? (isProOrAdmin ? 10 : 3);
  const used = isShare ? quota?.sharesCount ?? 0 : quota?.importsCount ?? 0;
  const remaining = Math.max(0, limit - used);
  const deviceBlocked = isShare
    ? Boolean(quota?.deviceShareLimitReached)
    : Boolean(quota?.deviceImportLimitReached);
  const isLimitReached = used >= limit || (!isProOrAdmin && deviceBlocked);

  const handleWatchRewardedVideo = async () => {
    if (isWatchingAd) return;
    setIsWatchingAd(true);
    setAdPhase('preparing');
    setFeedback(null);

    try {
      const adRes = await showAdMobRewardedAd();
      if (!adRes.completed) {
        const msg =
          adRes.error ||
          t(
            'share_quota.ad_incomplete',
            isEn
              ? 'You must watch the full video to unlock this action.'
              : 'Debes completar el vídeo para desbloquear esta acción.'
          );
        setFeedback({ type: 'error', message: msg });
        onError?.(msg);
        return;
      }

      setAdPhase('claiming');
      const [{ data: sessionData }, clientDeviceId] = await Promise.all([
        supabase.auth.getSession(),
        getClientDeviceId(),
      ]);
      const token = sessionData?.session?.access_token;
      const claim = await claimShareImportAdCreditAction(
        action,
        token,
        {
          isNative: isNativeAdCapable,
          platform: clientPlatform.isNativeAndroid ? 'android' : clientPlatform.isNativeIOS ? 'ios' : 'web',
        },
        clientDeviceId
      );

      if (!claim.success) {
        const msg =
          claim.message ||
          t(
            'share_quota.claim_failed',
            isEn
              ? 'Could not credit the rewarded video. Please try again.'
              : 'No se pudo acreditar el vídeo bonificado. Inténtalo de nuevo.'
          );
        setFeedback({ type: 'error', message: msg });
        onError?.(msg);
        return;
      }

      const updatedQuota = await getShareImportQuotaAction(token, clientDeviceId);
      if (updatedQuota.success) {
        onQuotaUpdated?.(updatedQuota);
      }

      await onUnlocked();
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : isEn
          ? 'Unexpected error unlocking with video.'
          : 'Error inesperado al desbloquear con vídeo.';
      setFeedback({ type: 'error', message: msg });
      onError?.(msg);
    } finally {
      setIsWatchingAd(false);
      setAdPhase('idle');
    }
  };

  const handleCheckWebCredit = async () => {
    if (isCheckingBalance) return;
    setIsCheckingBalance(true);
    setFeedback(null);

    try {
      const [{ data: sessionData }, clientDeviceId] = await Promise.all([
        supabase.auth.getSession(),
        getClientDeviceId(),
      ]);
      const token = sessionData?.session?.access_token;
      const fresh = await getShareImportQuotaAction(token, clientDeviceId);

      if (!fresh.success) {
        setFeedback({
          type: 'error',
          message: isEn ? 'Could not verify your quota right now.' : 'No se pudo comprobar tu saldo en este momento.',
        });
        return;
      }

      onQuotaUpdated?.(fresh);

      const hasCreditOrPro = isShare
        ? (fresh.shareCredits > 0 && fresh.sharesCount < fresh.shareLimit && !fresh.deviceShareLimitReached) ||
          ((fresh.isPro || fresh.isAdmin) && fresh.sharesCount < fresh.shareLimit)
        : (fresh.importCredits > 0 && fresh.importsCount < fresh.importLimit && !fresh.deviceImportLimitReached) ||
          ((fresh.isPro || fresh.isAdmin) && fresh.importsCount < fresh.importLimit);

      if (hasCreditOrPro) {
        setFeedback({
          type: 'success',
          message: isEn ? 'Credit verified! Continuing...' : '¡Crédito detectado! Continuando...',
        });
        await onUnlocked();
      } else {
        setFeedback({
          type: 'info',
          message: isEn
            ? 'No video credit detected yet. Watch the short video in the Flashmente mobile app with this account and try again.'
            : 'Aún no detectamos tu crédito de vídeo. Mira el vídeo corto en la app móvil de Flashmente con esta cuenta y pulsa de nuevo.',
        });
      }
    } finally {
      setIsCheckingBalance(false);
    }
  };

  const handleSubscribePro = async () => {
    if (isSubscribing) return;
    setIsSubscribing(true);
    setFeedback(null);

    try {
      const res = await fetch('/api/stripe/checkout', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          plan: 'monthly',
          userId: userId || undefined,
          email: userEmail || undefined,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data.url) {
        setFeedback({
          type: 'error',
          message: data.error || (isEn ? 'Could not start PRO checkout.' : 'No se pudo abrir la pasarela PRO.'),
        });
        setIsSubscribing(false);
        return;
      }
      window.location.href = data.url;
    } catch {
      setFeedback({
        type: 'error',
        message: isEn ? 'Connection error starting PRO checkout.' : 'Error de conexión al abrir Stripe PRO.',
      });
      setIsSubscribing(false);
    }
  };

  // Caso 0: Error real de servidor / cuota (nunca simular cupos si no respondió Supabase)
  if (!quota || !quota.success) {
    const quotaErrorText =
      quota?.error === 'MIGRATION_REQUIRED'
        ? t('share_quota.migration_required', 'Falta aplicar la actualización de cuotas en el servidor.')
        : quota?.error === 'AUTH_REQUIRED'
        ? t('share_quota.auth_required', 'Inicia sesión para comprobar tu cuota disponible.')
        : t('share_quota.quota_load_error', 'No se pudo consultar tu cuota en este momento. Revisa tu conexión e inténtalo de nuevo.');

    return (
      <div className="p-4 rounded-2xl border border-rose-500/35 bg-rose-500/10 space-y-3 text-left">
        <div className="flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-200">
          <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
          <p className="leading-relaxed font-medium">{quotaErrorText}</p>
        </div>
        {onRetryQuota && (
          <button
            type="button"
            disabled={isRetryingQuota}
            onClick={async () => {
              setIsRetryingQuota(true);
              try {
                await onRetryQuota();
              } finally {
                setIsRetryingQuota(false);
              }
            }}
            className="w-full py-2 px-3 rounded-xl bg-neutral-900 hover:bg-neutral-800 dark:bg-neutral-800 dark:hover:bg-neutral-700 text-white text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-60"
          >
            {isRetryingQuota ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
            <span>{t('share_quota.retry_btn', 'Reintentar')}</span>
          </button>
        )}
      </div>
    );
  }

  // Caso 1: Límite mensual alcanzado (3/3 Free o 10/10 PRO)
  if (isLimitReached) {
    return (
      <div className="p-4 rounded-2xl border border-amber-500/35 bg-amber-50/80 dark:bg-amber-950/25 space-y-3 text-left">
        <div className="flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
          <div className="space-y-1 text-xs">
            <p className="font-bold text-neutral-900 dark:text-white">
              {isProOrAdmin
                ? isShare
                  ? t('share_quota.pro_share_limit_title', 'Límite mensual PRO alcanzado (10/10)')
                  : t('share_quota.pro_import_limit_title', 'Límite mensual PRO de importaciones alcanzado (10/10)')
                : isShare
                ? t('share_quota.free_share_limit_title', 'Límite mensual gratuito alcanzado (3/3)')
                : t('share_quota.free_import_limit_title', 'Límite mensual gratuito de importaciones alcanzado (3/3)')}
            </p>
            <p className="text-neutral-600 dark:text-neutral-300 leading-relaxed">
              {isProOrAdmin
                ? t(
                    'share_quota.pro_limit_desc',
                    'Has utilizado tus 10 cupos mensuales del plan PRO (independiente de tus 100 generaciones). Se renovará automáticamente el próximo mes.'
                  )
                : isNativeContainer
                ? t(
                    'share_quota.free_limit_ios_desc',
                    'Has alcanzado el límite mensual gratuito de 3 este mes. Tu cuota se renovará automáticamente el próximo mes.'
                  )
                : t(
                    'share_quota.free_limit_desc',
                    'Has usado tus 3 cupos gratuitos de este mes (sin consumir tus 20 generaciones). Con PRO tienes hasta 10 al mes sin vídeos.'
                  )}
            </p>
          </div>
        </div>

        {!isProOrAdmin && !isNativeContainer && (
          <button
            type="button"
            disabled={isSubscribing}
            onClick={handleSubscribePro}
            className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-purple-600 via-indigo-600 to-violet-600 hover:from-purple-500 hover:to-violet-500 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-md cursor-pointer disabled:opacity-60"
          >
            {isSubscribing ? <Loader2 className="w-4 h-4 animate-spin" /> : <Crown className="w-4 h-4" />}
            <span>
              {t('share_quota.upgrade_pro_btn', 'Hacerme PRO (10/mes sin vídeos) • 3,50 €/mes')}
            </span>
          </button>
        )}

        {feedback && (
          <p className="text-[11px] font-medium text-rose-600 dark:text-rose-400">{feedback.message}</p>
        )}
      </div>
    );
  }

  // Caso 2: Free (< 3/mes) -> requiere vídeo de recompensa
  return (
    <div className="p-4 rounded-2xl border border-amber-500/40 bg-amber-50/70 dark:bg-neutral-900/90 space-y-3 text-left">
      <div className="flex items-center justify-between gap-2">
        <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-500/15 border border-amber-500/30 text-amber-800 dark:text-amber-300 text-[10px] font-bold uppercase tracking-wider">
          <Tv className="w-3 h-3" />
          <span>{t('share_quota.free_video_badge', 'Plan Free • 1 vídeo corto')}</span>
        </div>
        <span className="text-[11px] font-mono font-semibold text-neutral-700 dark:text-neutral-300">
          {t('share_quota.remaining_counter', '{remaining}/{limit} este mes')
            .replace('{remaining}', String(remaining))
            .replace('{limit}', String(limit))}
        </span>
      </div>

      <p className="text-xs text-neutral-700 dark:text-neutral-300 leading-relaxed">
        {isShare
          ? t(
              'share_quota.share_video_desc',
              'En el plan Free puedes compartir hasta 3 mazos al mes viendo un vídeo corto (no consume tus 20 generaciones de IA).'
            )
          : t(
              'share_quota.import_video_desc',
              'En el plan Free puedes importar hasta 3 mazos compartidos al mes viendo un vídeo corto (no consume tus 20 generaciones de IA).'
            )}
      </p>

      {isNativeContainer ? (
        isNativeAdCapable ? (
          <button
            type="button"
            disabled={isWatchingAd}
            onClick={handleWatchRewardedVideo}
            className="w-full min-h-[46px] py-3 px-4 rounded-xl bg-gradient-to-r from-amber-500 via-orange-500 to-amber-600 hover:from-amber-400 hover:via-orange-400 hover:to-amber-500 text-neutral-950 font-bold text-xs sm:text-sm flex items-center justify-center gap-2 shadow-md shadow-amber-600/20 active:scale-[0.99] transition cursor-pointer disabled:opacity-70 group"
          >
            {isWatchingAd ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin shrink-0" />
                <span>
                  {adPhase === 'claiming'
                    ? t('share_quota.reward_processing', '¡Recompensa añadida! Procesando...')
                    : t('share_quota.loading_video', 'Preparando vídeo bonificado...')}
                </span>
              </>
            ) : (
              <>
                <PlayCircle className="w-4 h-4 fill-neutral-950 text-amber-300 group-hover:scale-110 transition-transform shrink-0" />
                <span>
                  {isShare
                    ? t('share_quota.watch_to_share', 'Ver vídeo corto y compartir enlace')
                    : t('share_quota.watch_to_import', 'Ver vídeo corto e importar mazo')}
                </span>
              </>
            )}
          </button>
        ) : (
          <p className="text-[11px] font-medium text-neutral-600 dark:text-neutral-300">
            {t(
              'share_quota.native_ad_app_required',
              isEn
                ? 'Rewarded videos require the official Flashmente app installed from App Store or Google Play.'
                : 'Los vídeos bonificados requieren la app oficial de Flashmente instalada desde App Store o Google Play.'
            )}
          </p>
        )
      ) : (
        <div className="space-y-2.5">
          {/* Opción 1 Web: PRO sin vídeos */}
          <button
            type="button"
            disabled={isSubscribing}
            onClick={handleSubscribePro}
            className="w-full py-2.5 px-4 rounded-xl bg-gradient-to-r from-purple-600 via-indigo-600 to-violet-600 hover:from-purple-500 hover:to-violet-500 text-white font-bold text-xs flex items-center justify-center gap-2 shadow-md transition active:scale-[0.99] cursor-pointer disabled:opacity-60"
          >
            {isSubscribing ? <Loader2 className="w-4 h-4 animate-spin" /> : <CreditCard className="w-4 h-4" />}
            <span>{t('share_quota.upgrade_pro_btn', 'Hacerme PRO (10/mes sin vídeos) • 3,50 €/mes')}</span>
          </button>

          {/* Opción 2 Web: Desbloquear gratis viendo el vídeo desde la App móvil */}
          <div className="p-3 rounded-xl bg-white/80 dark:bg-neutral-950/70 border border-neutral-200 dark:border-neutral-800 space-y-2">
            <p className="text-[11px] font-semibold text-neutral-800 dark:text-neutral-200">
              {t(
                'share_quota.web_mobile_hint',
                'Los vídeos bonificados solo están disponibles en la App móvil. Puedes desbloquearlo gratis abriendo tu cuenta en iOS/Android y comprobando el crédito aquí:'
              )}
            </p>
            <div className="flex flex-wrap items-center gap-2">
              <a
                href="https://apps.apple.com/app/flashmente/id6831512051"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-800 text-white text-[11px] font-medium hover:bg-neutral-800 dark:hover:bg-neutral-700 transition"
              >
                <Download className="w-3 h-3" />
                <span>App Store</span>
              </a>
              <a
                href="https://play.google.com/store/apps/details?id=com.flashmente.app"
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-neutral-900 dark:bg-neutral-800 text-white text-[11px] font-medium hover:bg-neutral-800 dark:hover:bg-neutral-700 transition"
              >
                <Download className="w-3 h-3" />
                <span>Google Play</span>
              </a>
            </div>
            <button
              type="button"
              disabled={isCheckingBalance}
              onClick={handleCheckWebCredit}
              className="w-full py-2 px-3 rounded-xl bg-amber-500 hover:bg-amber-400 text-neutral-950 font-bold text-xs flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-60"
            >
              {isCheckingBalance ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <RefreshCw className="w-3.5 h-3.5" />
              )}
              <span>{t('share_quota.check_mobile_credit', 'Ya vi el vídeo en el móvil / Comprobar crédito')}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-2.5 rounded-xl text-[11px] flex items-start gap-2 ${
            feedback.type === 'success'
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300 border border-emerald-500/30'
              : feedback.type === 'error'
              ? 'bg-rose-500/15 text-rose-700 dark:text-rose-300 border border-rose-500/30'
              : 'bg-amber-500/15 text-amber-800 dark:text-amber-200 border border-amber-500/30'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          ) : (
            <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
          )}
          <span>{feedback.message}</span>
        </div>
      )}
    </div>
  );
}
