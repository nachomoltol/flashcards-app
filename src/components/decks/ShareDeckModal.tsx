'use client';

import React, { useState, useEffect, useCallback, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { Capacitor } from '@capacitor/core';
import { useDeckStore, useAuthStore, useLanguageStore, type DeckWithStats } from '@/stores';
import type { DeckRow } from '@/stores/useDeckStore';
import { usePlatform, detectPlatform } from '@/lib/platform';
import { supabase } from '@/lib/supabase';
import { getValidClientSession } from '@/lib/supabase/clientSession';
import { getClientDeviceId } from '@/lib/deviceId';
import { preloadRewardedAd } from '@/lib/admob';
import { getShareImportQuotaAction, type ShareImportQuotaStatus } from '@/app/actions/sharedDeck';
import { ShareImportGateCard } from './ShareImportGateCard';
import { X, Check, Copy, Link2, ShieldOff, Loader2, AlertCircle, HelpCircle } from 'lucide-react';

interface ShareDeckModalProps {
  isOpen: boolean;
  onClose: () => void;
  deck: DeckWithStats | DeckRow | null;
}

export function ShareDeckModal({ isOpen, onClose, deck }: ShareDeckModalProps) {
  const router = useRouter();
  const { activateShareDeck, revokeShareDeck } = useDeckStore();
  const { user } = useAuthStore();
  const { t, language } = useLanguageStore();
  const isEn = language === 'en';
  const platform = usePlatform();

  const [shareId, setShareId] = useState<string | null>(null);
  const [isPublic, setIsPublic] = useState<boolean>(false);
  const [isLoadingQuota, setIsLoadingQuota] = useState(false);
  const [isActivating, setIsActivating] = useState(false);
  const [isRevoking, setIsRevoking] = useState(false);
  const [revokedNotice, setRevokedNotice] = useState(false);
  const [showRevokeHelp, setShowRevokeHelp] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [quota, setQuota] = useState<ShareImportQuotaStatus | null>(null);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState('');

  const deckId = deck?.id || null;
  const latestDeckRef = useRef(deck);
  latestDeckRef.current = deck;
  const isSyncingRef = useRef(false);
  const isLoadingQuotaRef = useRef(false);

  useEffect(() => {
    if (typeof window !== 'undefined') {
      setOrigin(window.location.origin);
    }
  }, []);

  const syncDeckShareState = useCallback(async (): Promise<boolean> => {
    if (!deckId || isSyncingRef.current) return false;
    isSyncingRef.current = true;
    try {
      const { data, error } = await supabase
        .from('decks')
        .select('is_public, share_id')
        .eq('id', deckId)
        .maybeSingle();

      if (error || !data) return false;

      const remoteShareId =
        typeof data.share_id === 'string' && data.share_id.trim() ? data.share_id.trim() : null;
      const remoteIsPublic = Boolean(data.is_public && remoteShareId);

      setIsPublic((prev) => (prev === remoteIsPublic ? prev : remoteIsPublic));
      setShareId((prev) => (prev === remoteShareId ? prev : remoteShareId));

      if (remoteIsPublic) {
        setErrorMsg(null);
        setRevokedNotice(false);
      }

      // Solo actualizar el store si is_public o share_id cambiaron realmente para evitar re-renders innecesarios
      useDeckStore.setState((state) => {
        const deckChanged = state.decks.some(
          (d) =>
            d.id === deckId &&
            (Boolean(d.is_public) !== remoteIsPublic || (d.share_id || null) !== remoteShareId)
        );
        const currentDeckChanged =
          state.currentDeck?.id === deckId &&
          (Boolean(state.currentDeck.is_public) !== remoteIsPublic ||
            (state.currentDeck.share_id || null) !== remoteShareId);

        if (!deckChanged && !currentDeckChanged) {
          return state;
        }

        return {
          decks: deckChanged
            ? state.decks.map((d) =>
                d.id === deckId ? { ...d, is_public: remoteIsPublic, share_id: remoteShareId } : d
              )
            : state.decks,
          currentDeck:
            currentDeckChanged && state.currentDeck
              ? { ...state.currentDeck, is_public: remoteIsPublic, share_id: remoteShareId }
              : state.currentDeck,
        };
      });

      return remoteIsPublic;
    } catch {
      return false;
    } finally {
      isSyncingRef.current = false;
    }
  }, [deckId]);

  const loadQuota = useCallback(async () => {
    if (isLoadingQuotaRef.current) return null;
    isLoadingQuotaRef.current = true;
    setIsLoadingQuota(true);
    try {
      const [{ accessToken }, clientDeviceId] = await Promise.all([
        getValidClientSession(),
        getClientDeviceId(),
      ]);
      const q = await getShareImportQuotaAction(accessToken, clientDeviceId);
      setQuota(q);
      return q;
    } catch {
      return null;
    } finally {
      isLoadingQuotaRef.current = false;
      setIsLoadingQuota(false);
    }
  }, []);

  useEffect(() => {
    const activeDeck = latestDeckRef.current;
    if (!isOpen || !deckId || !activeDeck) {
      setShareId(null);
      setIsPublic(false);
      setCopied(false);
      setErrorMsg(null);
      setRevokedNotice(false);
      setShowRevokeHelp(false);
      return;
    }

    setIsPublic(Boolean(activeDeck.is_public && activeDeck.share_id));
    setShareId(activeDeck.share_id || null);
    setErrorMsg(null);
    setRevokedNotice(false);
    setShowRevokeHelp(false);
    if (Capacitor.isNativePlatform() || detectPlatform().isNativeApp) {
      preloadRewardedAd().catch(() => {});
    }
    syncDeckShareState();
    loadQuota();
  }, [isOpen, deckId, loadQuota, syncDeckShareState]);

  if (!isOpen || !deck) return null;

  const shareUrl = isPublic && shareId ? `${origin}/shared/${shareId}` : '';

  const handleActivateShare = async () => {
    if (isActivating || isRevoking) return;
    setIsActivating(true);
    setErrorMsg(null);
    setRevokedNotice(false);

    try {
      const res = await activateShareDeck(deck.id);
      if (res.success && res.shareId) {
        setShareId(res.shareId);
        setIsPublic(true);
        await loadQuota();
        return;
      }

      if (res.error === 'AD_REQUIRED' || res.error === 'FREE_MONTHLY_LIMIT_REACHED' || res.error === 'PRO_MONTHLY_LIMIT_REACHED' || res.error === 'DEVICE_LIMIT_REACHED') {
        await loadQuota();
        return;
      }

      setErrorMsg(
        res.message ||
          (res.error === 'MIGRATION_REQUIRED'
            ? t('share_modal.migration_required', 'Aplica primero la migración SQL de compartir/importar en Supabase.')
            : t('share_modal.activate_error', 'No se pudo activar el enlace compartido.'))
      );
    } finally {
      setIsActivating(false);
    }
  };

  const handleRevokeShare = async () => {
    if (isRevoking || isActivating) return;
    setIsRevoking(true);
    setErrorMsg(null);
    try {
      const res = await revokeShareDeck(deck.id);
      if (res.success) {
        setIsPublic(false);
        setCopied(false);
        setShowRevokeHelp(false);
        setRevokedNotice(true);
      } else {
        setErrorMsg(res.message || t('share_modal.revoke_error', 'No se pudo desactivar el enlace público.'));
      }
    } finally {
      setIsRevoking(false);
    }
  };

  const handleCopy = async () => {
    if (!shareUrl) return;
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      setTimeout(() => setCopied(false), 2500);
    } catch (err) {
      console.error('Error copiando al portapapeles:', err);
    }
  };

  const isProOrAdmin = Boolean(quota?.isPro || quota?.isAdmin);
  const canActivateDirectly =
    Boolean(quota?.success) &&
    (quota?.isAdmin ||
      (isProOrAdmin && (quota?.sharesCount ?? 0) < (quota?.shareLimit ?? 10)) ||
      (!isProOrAdmin &&
        (quota?.shareCredits ?? 0) > 0 &&
        (quota?.sharesCount ?? 0) < (quota?.shareLimit ?? 3) &&
        !quota?.deviceShareLimitReached));

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pt-[calc(env(safe-area-inset-top,0px)+1rem)] pb-[calc(env(safe-area-inset-bottom,0px)+1rem)] pl-[calc(env(safe-area-inset-left,0px)+1rem)] pr-[calc(env(safe-area-inset-right,0px)+1rem)] bg-black/60 dark:bg-black/80 backdrop-blur-sm animate-in fade-in">
      <div className="w-full max-w-md rounded-2xl border border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-900 p-5 sm:p-6 shadow-2xl space-y-4 relative max-h-[92dvh] overflow-y-auto">
        {/* Header */}
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-indigo-500/15 border border-indigo-500/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400 text-lg shadow-sm">
              🔗
            </div>
            <div>
              <h3 className="text-base font-bold text-neutral-900 dark:text-white tracking-tight">
                {t('share_modal.title')}
              </h3>
              <p className="text-xs text-neutral-500 dark:text-neutral-400">
                {t('share_modal.subtitle')}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-neutral-400 hover:text-neutral-900 dark:hover:text-white p-1 rounded-lg hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Deck Card Summary */}
        <div className="p-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800/80 flex items-center gap-3">
          <span
            className="w-3.5 h-3.5 rounded-full shrink-0 shadow-sm"
            style={{ backgroundColor: deck.color || '#6366f1' }}
          />
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-neutral-900 dark:text-white truncate">
              {deck.title}
            </p>
            <p className="text-xs text-neutral-500 dark:text-neutral-400 truncate">
              {deck.description || t('share_modal.no_desc')}
            </p>
          </div>
          <span
            className={`shrink-0 text-[11px] font-mono px-2 py-0.5 rounded-full border ${
              isPublic
                ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                : 'bg-neutral-200/70 dark:bg-neutral-800 text-neutral-600 dark:text-neutral-400 border-neutral-300 dark:border-neutral-700'
            }`}
          >
            {isPublic ? t('share_modal.public_badge') : t('share_modal.private_badge', 'Privado')}
          </span>
        </div>

        {/* Quota Summary Strip */}
        {quota?.success && !quota.isAdmin && (
          <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-neutral-100/80 dark:bg-neutral-950/70 border border-neutral-200 dark:border-neutral-800 text-[11px] text-neutral-600 dark:text-neutral-300">
            <span>
              {quota.isPro
                ? t('share_modal.quota_pro_label', 'Cuota PRO de compartidos (sin vídeo)')
                : t('share_modal.quota_free_label', 'Cuota Free de compartidos (con vídeo)')}
            </span>
            <span className="font-mono font-bold text-neutral-900 dark:text-white">
              {quota.sharesCount} / {quota.shareLimit}
            </span>
          </div>
        )}

        {errorMsg && (
          <div className="p-3 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-700 dark:text-rose-300 text-xs flex items-start gap-2">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>{errorMsg}</span>
          </div>
        )}

        {revokedNotice && !isPublic && (
          <div className="p-3 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs leading-relaxed">
            {t(
              'share_modal.revoked_notice',
              'Enlace desactivado. Quien intente abrirlo verá que no está disponible hasta que vuelvas a activarlo.'
            )}
          </div>
        )}

        {isPublic && shareUrl ? (
          <>
            {/* Share Link Area */}
            <div className="space-y-2">
              <label className="block text-xs font-semibold uppercase tracking-wider text-neutral-700 dark:text-neutral-300">
                {t('share_modal.link_label')}
              </label>
              <div className="flex items-center gap-2">
                <div className="relative flex-1">
                  <input
                    type="text"
                    readOnly
                    value={shareUrl}
                    className="w-full text-xs font-mono px-3.5 py-2.5 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-neutral-300 dark:border-neutral-800 text-neutral-900 dark:text-neutral-300 focus:outline-none focus:border-indigo-500 transition select-all pr-8"
                  />
                </div>
                <button
                  type="button"
                  onClick={handleCopy}
                  className={`px-4 py-2.5 rounded-xl text-xs font-semibold transition-all duration-150 flex items-center gap-1.5 shrink-0 shadow-md active:scale-95 cursor-pointer ${
                    copied
                      ? 'bg-emerald-600 text-white shadow-emerald-600/25'
                      : 'bg-indigo-600 hover:bg-indigo-500 text-white shadow-indigo-600/25'
                  }`}
                >
                  {copied ? (
                    <>
                      <Check className="w-4 h-4" />
                      <span>{t('share_modal.copied')}</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-4 h-4" />
                      <span>{t('share_modal.copy')}</span>
                    </>
                  )}
                </button>
              </div>
            </div>

            {/* Informative Note */}
            <div className="p-3 rounded-xl bg-indigo-50 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-500/20 text-[11px] text-indigo-900 dark:text-indigo-200/90 leading-relaxed flex items-start gap-2">
              <span className="text-base shrink-0">💡</span>
              <div>{t('share_modal.note')}</div>
            </div>

            {/* Revoke Public Link + Contextual Help Toggle */}
            <div className="space-y-2">
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isRevoking}
                  onClick={handleRevokeShare}
                  className="flex-1 min-w-0 py-2 px-3 rounded-xl border border-rose-500/30 bg-rose-500/5 hover:bg-rose-500/15 text-rose-700 dark:text-rose-300 text-xs font-semibold flex items-center justify-center gap-1.5 transition cursor-pointer disabled:opacity-50"
                >
                  {isRevoking ? <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" /> : <ShieldOff className="w-3.5 h-3.5 shrink-0" />}
                  <span className="truncate">{t('share_modal.revoke_link_btn', 'Desactivar enlace público')}</span>
                </button>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setShowRevokeHelp((prev) => !prev);
                  }}
                  aria-expanded={showRevokeHelp}
                  aria-controls="revoke-link-help-panel"
                  aria-label={t('share_modal.revoke_help_aria', '¿Qué hace desactivar el enlace público?')}
                  title={t('share_modal.revoke_help_aria', '¿Qué hace desactivar el enlace público?')}
                  className={`shrink-0 w-9 h-9 rounded-xl border flex items-center justify-center transition cursor-pointer ${
                    showRevokeHelp
                      ? 'border-indigo-500/40 bg-indigo-500/10 text-indigo-600 dark:text-indigo-400'
                      : 'border-neutral-200 dark:border-neutral-800 bg-neutral-50 dark:bg-neutral-950 text-neutral-500 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white hover:bg-neutral-100 dark:hover:bg-neutral-800'
                  }`}
                >
                  <HelpCircle className="w-4 h-4" />
                </button>
              </div>

              {showRevokeHelp && (
                <div
                  id="revoke-link-help-panel"
                  className="p-3 rounded-xl bg-neutral-50 dark:bg-neutral-950/90 border border-neutral-200 dark:border-neutral-800 text-[11px] text-neutral-700 dark:text-neutral-300 space-y-1.5 leading-snug animate-in fade-in duration-150"
                >
                  <p className="font-semibold text-neutral-900 dark:text-white">
                    {t('share_modal.revoke_help_title', '¿Qué ocurre al desactivar el enlace?')}
                  </p>
                  <ul className="space-y-1 list-disc pl-4">
                    <li>
                      {t(
                        'share_modal.revoke_help_point_1',
                        'El enlace deja de funcionar al momento y el mazo vuelve a estado Privado.'
                      )}
                    </li>
                    <li>
                      {t(
                        'share_modal.revoke_help_point_2',
                        'Tu mazo, tus tarjetas y tu progreso no se borran (y quien ya lo importó conserva su copia).'
                      )}
                    </li>
                    <li>
                      {t(
                        'share_modal.revoke_help_point_3',
                        'Desactivarlo no devuelve el cupo gastado este mes; volver a activarlo contará como una nueva compartición.'
                      )}
                    </li>
                  </ul>
                </div>
              )}
            </div>
          </>
        ) : isLoadingQuota && !quota ? (
          <div className="py-6 flex items-center justify-center gap-2 text-xs text-neutral-500 dark:text-neutral-400">
            <Loader2 className="w-4 h-4 animate-spin text-indigo-500" />
            <span>{isEn ? 'Checking sharing quota...' : 'Comprobando cuota de compartición...'}</span>
          </div>
        ) : canActivateDirectly ? (
          <div className="space-y-3">
            <p className="text-xs text-neutral-600 dark:text-neutral-300 leading-relaxed">
              {t(
                'share_modal.activate_desc',
                'Activa el enlace público para que otras personas puedan ver una muestra e importar una copia virgen de este mazo en su cuenta.'
              )}
            </p>
            <button
              type="button"
              disabled={isActivating}
              onClick={handleActivateShare}
              className="w-full py-3 px-4 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs sm:text-sm font-bold flex items-center justify-center gap-2 shadow-md shadow-indigo-600/25 transition active:scale-[0.99] cursor-pointer disabled:opacity-60"
            >
              {isActivating ? <Loader2 className="w-4 h-4 animate-spin" /> : <Link2 className="w-4 h-4" />}
              <span>{t('share_modal.activate_link_btn', 'Activar enlace público')}</span>
            </button>
          </div>
        ) : (
          <ShareImportGateCard
            action="share"
            quota={quota}
            userId={user?.id}
            userEmail={user?.email}
            onQuotaUpdated={(q) => setQuota(q)}
            onRetryQuota={loadQuota}
            onAlreadyCompletedCheck={async () => {
              const alreadyPublic = await syncDeckShareState();
              if (alreadyPublic) {
                await loadQuota();
              }
              return alreadyPublic;
            }}
            onAuthRequired={() => {
              onClose();
              router.push('/login');
            }}
            onUnlocked={handleActivateShare}
            onError={(msg) => setErrorMsg(msg)}
          />
        )}

        {/* Footer Actions */}
        <div className="pt-2 flex items-center justify-between gap-3 border-t border-neutral-200 dark:border-neutral-800">
          {shareUrl ? (
            platform.isNativeIOS ? (
              <button
                type="button"
                onClick={() => window.open(shareUrl, '_system')}
                className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 font-medium inline-flex items-center gap-1 transition hover:underline cursor-pointer"
              >
                <span>{t('share_modal.view_public_page')}</span>
                <span>↗</span>
              </button>
            ) : (
              <a
                href={shareUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs text-indigo-600 dark:text-indigo-400 hover:text-indigo-700 dark:hover:text-indigo-300 font-medium inline-flex items-center gap-1 transition hover:underline"
              >
                <span>{t('share_modal.view_public_page')}</span>
                <span>↗</span>
              </a>
            )
          ) : (
            <span />
          )}

          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-neutral-600 dark:text-neutral-300 hover:text-neutral-950 dark:hover:text-white rounded-xl hover:bg-neutral-100 dark:hover:bg-neutral-800 transition cursor-pointer"
          >
            {t('share_modal.done')}
          </button>
        </div>
      </div>
    </div>
  );
}
