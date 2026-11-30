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
  Copy,
  Check,
  LogIn,
} from 'lucide-react';
import { Capacitor } from '@capacitor/core';
import { useLanguageStore } from '@/stores';
import { detectPlatform, type PlatformInfo } from '@/lib/platform';
import { getValidClientSession } from '@/lib/supabase/clientSession';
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
  shareCode?: string | null;
  onUnlocked: () => Promise<void> | void;
  onQuotaUpdated?: (quota: ShareImportQuotaStatus) => void;
  onRetryQuota?: () => Promise<ShareImportQuotaStatus | null> | void;
  onAlreadyCompletedCheck?: () => Promise<boolean>;
  onAuthRequired?: () => void;
  onError?: (msg: string) => void;
}

export function ShareImportGateCard({
  action,
  quota,
  userId,
  userEmail,
  shareCode,
  onUnlocked,
  onQuotaUpdated,
  onRetryQuota,
  onAlreadyCompletedCheck,
  onAuthRequired,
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
  const [copiedCode, setCopiedCode] = useState(false);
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
      const [{ accessToken: token }, clientDeviceId] = await Promise.all([
        getValidClientSession(),
        getClientDeviceId(),
      ]);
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
        if (claim.error === 'AUTH_REQUIRED' && onAuthRequired) {
          onAuthRequired();
          return;
        }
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
      // 1. Si la acción ya se completó desde el móvil (ej. el enlace público del mazo ya fue activado), revelarlo al instante
      if (onAlreadyCompletedCheck) {
        const alreadyDone = await onAlreadyCompletedCheck();
        if (alreadyDone) {
          setFeedback({
            type: 'success',
            message: isEn
              ? 'Active share link synced from your mobile!'
              : '¡Enlace compartido detectado y sincronizado desde tu móvil!',
          });
          return;
        }
      }

      // 2. Comprobar saldo/crédito fresco en la nube
      const [{ accessToken: token }, clientDeviceId] = await Promise.all([
        getValidClientSession(),
        getClientDeviceId(),
      ]);
      const fresh = await getShareImportQuotaAction(token, clientDeviceId);

      if (!fresh.success) {
        if (fresh.error === 'AUTH_REQUIRED' && onAuthRequired) {
          onAuthRequired();
          return;
        }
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
          message: isShare
            ? isEn
              ? 'No share credit or active link detected yet. Open this deck in the Flashmente mobile app with this account, tap Share and watch the short video, then tap here again.'
              : 'Aún no detectamos tu crédito ni enlace activo. Abre este mazo en la app móvil de Flashmente con esta cuenta, pulsa Compartir para ver el vídeo corto y vuelve a pulsar aquí.'
            : isEn
            ? 'No video credit detected yet. Open the Flashmente mobile app with this account, go to Create → Import shared deck and paste the code to watch the short video.'
            : 'Aún no detectamos tu crédito de vídeo. Abre la app móvil de Flashmente con esta cuenta, pulsa Crear → Importar mazo compartido y pega el código para ver el vídeo corto.',
        });
      }
    } finally {
      setIsCheckingBalance(false);
    }
  };

  const handleCopyShareCode = async () => {
    if (!shareCode) return;
    try {
      await navigator.clipboard.writeText(shareCode);
      setCopiedCode(true);
      setTimeout(() => setCopiedCode(false), 2000);
    } catch {
      // Ignorar si clipboard no está disponible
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
    const isAuthError = quota?.error === 'AUTH_REQUIRED';
    const quotaErrorText =
      quota?.error === 'MIGRATION_REQUIRED'
        ? t('share_quota.migration_required', 'Falta aplicar la actualización de cuotas en el servidor.')
        : isAuthError
        ? t('share_quota.auth_required', 'Inicia sesión para comprobar tu cuota disponible.')
        : t('share_quota.quota_load_error', 'No se pudo consultar tu cuota en este momento. Revisa tu conexión e inténtalo de nuevo.');

    return (
      <div className="p-4 rounded-2xl border border-rose-500/35 bg-rose-500/10 space-y-3 text-left">
        <div className="flex items-start gap-2.5 text-xs text-rose-800 dark:text-rose-200">
          <AlertCircle className="w-4 h-4 text-rose-500 shrink-0 mt-0.5" />
          <p className="leading-relaxed font-medium">{quotaErrorText}</p>
        </div>
        {isAuthError && onAuthRequired ? (
          <button
            type="button"
            onClick={onAuthRequired}
            className="w-full py-2.5 px-3 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 transition cursor-pointer"
          >
            <LogIn className="w-3.5 h-3.5" />
            <span>{t('share_quota.sign_in_btn', isEn ? 'Sign in' : 'Iniciar sesión')}</span>
          </button>
        ) : (
          onRetryQuota && (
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
          )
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
          <div className="p-3 rounded-xl bg-white/80 dark:bg-neutral-950/70 border border-neutral-200 dark:border-neutral-800 space-y-2.5">
            <p className="text-[11px] font-semibold text-neutral-800 dark:text-neutral-200">
              {isShare
                ? t(
                    'share_quota.web_mobile_share_hint',
                    'Los vídeos bonificados solo se reproducen en la App móvil (iOS/Android). Para desbloquearlo gratis:'
                  )
                : t(
                    'share_quota.web_mobile_import_hint',
                    'Los vídeos bonificados solo se reproducen en la App móvil (iOS/Android). Para importarlo gratis:'
                  )}
            </p>

            <ol className="space-y-1 text-[11px] text-neutral-700 dark:text-neutral-300 leading-snug list-decimal list-inside">
              <li>
                {isEn ? 'Open the Flashmente app on iOS/Android with ' : 'Abre la app de Flashmente en iOS/Android con '}
                <strong className="font-semibold text-neutral-900 dark:text-white">
                  {userEmail || (isEn ? 'this account' : 'esta cuenta')}
                </strong>.
              </li>
              {isShare ? (
                <li>
                  {isEn
                    ? 'Open this deck, tap Share and watch the short video.'
                    : 'Abre este mazo, pulsa Compartir y mira el vídeo corto.'}
                </li>
              ) : (
                <li>
                  {isEn
                    ? 'Tap Create → Import shared deck and paste the link or code below to watch the short video.'
                    : 'Pulsa Crear → Importar mazo compartido y pega el enlace o código de abajo para ver el vídeo corto.'}
                </li>
              )}
              <li>
                {isShare
                  ? isEn
                    ? 'Come back here and tap the button below to copy your share link.'
                    : 'Vuelve aquí y pulsa el botón inferior para ver y copiar el enlace al instante.'
                  : isEn
                  ? 'Your deck will import right inside the app (or tap below if you already earned a credit).'
                  : 'El mazo se importará directamente en tu cuenta (o pulsa abajo si ya generaste tu crédito).'}
              </li>
            </ol>

            {!isShare && shareCode && (
              <div className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-neutral-100 dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-800">
                <div className="min-w-0">
                  <span className="block text-[10px] uppercase tracking-wider text-neutral-500 dark:text-neutral-400">
                    {t('share_quota.deck_code_label', isEn ? 'Deck code' : 'Código del mazo')}
                  </span>
                  <code className="text-xs font-mono font-bold text-indigo-600 dark:text-indigo-400 select-all">
                    {shareCode}
                  </code>
                </div>
                <button
                  type="button"
                  onClick={handleCopyShareCode}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-[11px] font-semibold transition shrink-0 cursor-pointer"
                >
                  {copiedCode ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>
                    {copiedCode
                      ? t('share_modal.copied', isEn ? 'Copied' : 'Copiado')
                      : t('share_modal.copy', isEn ? 'Copy' : 'Copiar')}
                  </span>
                </button>
              </div>
            )}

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
