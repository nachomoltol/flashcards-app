'use client';
/* eslint-disable @next/next/no-img-element */

import { use, useEffect, useState, useCallback, useRef } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Capacitor } from '@capacitor/core';
import { supabase } from '@/lib/supabase';
import { getValidClientSession } from '@/lib/supabase/clientSession';
import { getClientDeviceId } from '@/lib/deviceId';
import { detectPlatform } from '@/lib/platform';
import { preloadRewardedAd } from '@/lib/admob';
import { useAuthStore, useDeckStore, useLanguageStore } from '@/stores';
import { importSharedDeck } from '@/app/actions/importSharedDeck';
import {
  getSharedDeckPreviewAction,
  getShareImportQuotaAction,
  type SharedDeckPreviewData,
  type ShareImportQuotaStatus,
} from '@/app/actions/sharedDeck';
import { ShareImportGateCard } from '@/components/decks/ShareImportGateCard';
import { FormattedCardView } from '@/components/cards/FormattedCardView';
import { AlertCircle, AlertTriangle, X } from 'lucide-react';

interface SharedDeckPageProps {
  params: Promise<{ shareId: string }>;
}

export default function SharedDeckPage({ params }: SharedDeckPageProps) {
  const { shareId } = use(params);
  const router = useRouter();
  const { user, isLoading: isAuthLoading, initialize: initAuth, setSession } = useAuthStore();
  const { t } = useLanguageStore();

  const [deck, setDeck] = useState<SharedDeckPreviewData | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isImporting, setIsImporting] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [quota, setQuota] = useState<ShareImportQuotaStatus | null>(null);
  const [showImportGate, setShowImportGate] = useState(false);
  const autoImportTriggeredRef = useRef(false);

  useEffect(() => {
    initAuth();
    if (typeof window !== 'undefined' && (Capacitor.isNativePlatform() || detectPlatform().isNativeApp)) {
      preloadRewardedAd().catch(() => {});
    }
  }, [initAuth]);

  useEffect(() => {
    if (!showImportGate) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setShowImportGate(false);
    };
    document.addEventListener('keydown', onKey);
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = 'unset';
    };
  }, [showImportGate]);

  const redirectToLogin = useCallback(() => {
    setShowImportGate(false);
    if (typeof window !== 'undefined') {
      try {
        sessionStorage.setItem('pending_import_share_id', shareId);
      } catch {
        // Ignorar si sessionStorage no está disponible
      }
    }
    router.push('/login?next=' + encodeURIComponent('/shared/' + shareId + '?autoImport=1'));
  }, [router, shareId]);

  const loadQuota = useCallback(async () => {
    if (!user?.id) {
      setQuota(null);
      return null;
    }
    try {
      const [{ accessToken, session }, clientDeviceId] = await Promise.all([
        getValidClientSession(),
        getClientDeviceId(),
      ]);

      if (!accessToken || !session) {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch {}
        setSession(null);
        setQuota(null);
        return {
          success: false,
          tier: 'free' as const,
          isPro: false,
          isAdmin: false,
          shareLimit: 3,
          importLimit: 3,
          sharesCount: 0,
          shareCredits: 0,
          importsCount: 0,
          importCredits: 0,
          remainingShares: 3,
          remainingImports: 3,
          deviceShareLimitReached: false,
          deviceImportLimitReached: false,
          error: 'AUTH_REQUIRED',
        };
      }

      const q = await getShareImportQuotaAction(accessToken, clientDeviceId);
      if (!q.success && q.error === 'AUTH_REQUIRED') {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch {}
        setSession(null);
        setQuota(null);
        return q;
      }

      setQuota(q);
      return q;
    } catch {
      return null;
    }
  }, [user?.id, setSession]);

  useEffect(() => {
    loadQuota();
  }, [loadQuota]);

  useEffect(() => {
    let cancelled = false;
    const fetchSharedDeck = async () => {
      setIsLoading(true);
      setNotFound(false);
      try {
        const res = await getSharedDeckPreviewAction(shareId);
        if (cancelled) return;
        if (!res.found || !res.deck) {
          setNotFound(true);
        } else {
          setDeck(res.deck);
        }
      } catch (err) {
        console.error('Error al cargar el mazo compartido:', err);
        if (!cancelled) setNotFound(true);
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    };

    fetchSharedDeck();
    return () => {
      cancelled = true;
    };
  }, [shareId]);

  const handleImport = useCallback(async (skipPreflightGate = false) => {
    if (!deck || isImporting) return;

    const { accessToken: validToken, user: validUser, session: validSession } = await getValidClientSession();
    if (!validUser?.id || !validToken) {
      if (user?.id) {
        try {
          await supabase.auth.signOut({ scope: 'local' });
        } catch {}
        setSession(null);
      }
      setQuota(null);
      redirectToLogin();
      return;
    }

    if (!user?.id && validSession) {
      setSession(validSession);
    }

    // Zero Latency Guard: verificar cuota antes de importar, pero NUNCA abrir el modal por AUTH_REQUIRED
    if (!skipPreflightGate) {
      let effectiveQuota = quota;
      if (!effectiveQuota || !effectiveQuota.success) {
        effectiveQuota = await loadQuota();
      }

      if (effectiveQuota && !effectiveQuota.success) {
        if (effectiveQuota.error === 'AUTH_REQUIRED') {
          redirectToLogin();
          return;
        }
        setShowImportGate(true);
        return;
      }

      if (effectiveQuota && effectiveQuota.success && !effectiveQuota.isAdmin) {
        const needsAdOrLimit =
          (!effectiveQuota.isPro &&
            ((effectiveQuota.importCredits ?? 0) <= 0 ||
              effectiveQuota.importsCount >= effectiveQuota.importLimit ||
              effectiveQuota.deviceImportLimitReached)) ||
          (effectiveQuota.isPro && effectiveQuota.importsCount >= effectiveQuota.importLimit);
        if (needsAdOrLimit) {
          setShowImportGate(true);
          return;
        }
      }
    }

    setIsImporting(true);
    setImportError(null);

    try {
      const clientDeviceId = await getClientDeviceId();
      const result = await importSharedDeck(shareId, validToken, clientDeviceId);

      if (!result.success || !result.newDeckId) {
        if (result.error === 'AUTH_REQUIRED') {
          try {
            await supabase.auth.signOut({ scope: 'local' });
          } catch {}
          setSession(null);
          setQuota(null);
          setIsImporting(false);
          redirectToLogin();
          return;
        }

        if (
          result.error === 'AD_REQUIRED' ||
          result.error === 'FREE_MONTHLY_LIMIT_REACHED' ||
          result.error === 'PRO_MONTHLY_LIMIT_REACHED' ||
          result.error === 'DEVICE_LIMIT_REACHED'
        ) {
          await loadQuota();
          setShowImportGate(true);
          setIsImporting(false);
          return;
        }

        setImportError(
          result.message ||
            (result.error === 'NOT_FOUND'
              ? t('shared_page.not_found_desc', 'Este mazo ya no está disponible o su enlace fue desactivado.')
              : t('shared_page.import_error', 'No se pudo importar el mazo. Inténtalo de nuevo.'))
        );
        setIsImporting(false);
        return;
      }

      // Invalidar caché local de mazos para que al volver a Inicio aparezca el mazo recién importado
      useDeckStore.getState().invalidateDecksCache();
      // Redirigir al usuario al nuevo mazo importado
      router.push(`/decks/${result.newDeckId}`);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Error inesperado durante la importación';
      setImportError(msg);
      setIsImporting(false);
    }
  }, [deck, isImporting, user?.id, shareId, router, quota, loadQuota, redirectToLogin, setSession, t]);

  // Auto-importación al regresar autenticado tras login/signup
  useEffect(() => {
    if (isAuthLoading || !deck || !user?.id || isImporting || autoImportTriggeredRef.current) return;
    if (typeof window === 'undefined') return;

    const searchParams = new URLSearchParams(window.location.search);
    const hasAutoImportParam = searchParams.get('autoImport') === '1';
    let hasPendingStorage = false;

    try {
      hasPendingStorage = sessionStorage.getItem('pending_import_share_id') === shareId;
    } catch {
      // Ignorar errores de sessionStorage
    }

    if (hasAutoImportParam || hasPendingStorage) {
      autoImportTriggeredRef.current = true;
      try {
        sessionStorage.removeItem('pending_import_share_id');
      } catch {}
      handleImport();
    }
  }, [isAuthLoading, deck, user?.id, isImporting, shareId, handleImport]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col justify-center items-center p-6">
        <div className="w-full max-w-2xl space-y-6 animate-pulse">
          <div className="h-10 w-48 bg-neutral-900 rounded-xl mx-auto" />
          <div className="p-8 rounded-3xl bg-neutral-900/60 border border-neutral-800 space-y-4">
            <div className="h-6 w-3/4 bg-neutral-800 rounded-lg mx-auto" />
            <div className="h-4 w-1/2 bg-neutral-800/60 rounded mx-auto" />
            <div className="h-12 w-56 bg-neutral-800 rounded-xl mx-auto mt-6" />
          </div>
          <div className="space-y-3">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-24 bg-neutral-900/50 rounded-2xl border border-neutral-800/60" />
            ))}
          </div>
        </div>
      </div>
    );
  }

  if (notFound || !deck) {
    return (
      <div className="min-h-screen bg-neutral-950 text-neutral-100 flex flex-col items-center justify-center p-6">
        <div className="max-w-md w-full text-center p-8 rounded-3xl bg-neutral-900/80 border border-neutral-800 shadow-2xl space-y-5">
          <div className="w-16 h-16 rounded-2xl bg-rose-500/15 border border-rose-500/30 text-rose-400 flex items-center justify-center text-2xl mx-auto">
            🔒
          </div>
          <div className="space-y-2">
            <h1 className="text-xl font-bold text-white tracking-tight">
              {t('shared_page.not_found_title', 'Mazo no disponible')}
            </h1>
            <p className="text-xs text-neutral-400 leading-relaxed">
              {t(
                'shared_page.not_found_desc',
                'El mazo que intentas ver no existe, su enlace ha sido desactivado o su propietario cerró el acceso público.'
              )}
            </p>
          </div>
          <Link
            href="/decks"
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-neutral-800 hover:bg-neutral-700 text-white text-xs font-semibold transition active:scale-95"
          >
            <span>{t('shared_page.go_to_decks', 'Ir a Mis Mazos')}</span>
            <span>→</span>
          </Link>
        </div>
      </div>
    );
  }

  const cardsCount = deck.cardsCount || 0;
  const previewCards = (deck.previewCards || []).slice(0, 3);
  const remainingCardsCount = Math.max(0, cardsCount - previewCards.length);
  const accentColor = deck.color || '#6366f1';

  return (
    <div className="min-h-screen bg-neutral-950 text-neutral-100 selection:bg-indigo-500 selection:text-white">
      {/* Top Navbar */}
      <header className="border-b border-neutral-800/80 bg-neutral-950/70 backdrop-blur-md sticky top-0 z-40">
        <div className="max-w-4xl mx-auto px-4 h-16 flex items-center justify-between">
          <Link href="/decks" className="flex items-center gap-2.5 group">
            <img
              src="/icons/android-chrome-192x192.png"
              alt="Flashmente"
              className="w-8 h-8 rounded-lg object-contain shadow-md group-hover:scale-105 transition-transform"
            />
            <span className="font-bold text-sm tracking-tight text-white group-hover:text-amber-300 transition-colors">
              Flashmente
            </span>
          </Link>

          <Link
            href="/decks"
            className="text-xs font-medium text-neutral-400 hover:text-white px-3 py-1.5 rounded-xl hover:bg-neutral-900 transition flex items-center gap-1.5"
          >
            <span>{t('shared_page.my_decks', 'Mis Mazos')}</span>
            <span>→</span>
          </Link>
        </div>
      </header>

      {/* Main Content Container */}
      <main className="max-w-3xl mx-auto px-4 py-10 space-y-8 animate-in fade-in duration-300">
        {/* Error Banner */}
        {importError && (
          <div className="p-4 rounded-2xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs flex items-start gap-3 shadow-lg">
            <AlertCircle className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" />
            <div className="leading-relaxed">
              <strong className="font-semibold block text-rose-200">
                {t('shared_page.import_error_title', 'Error al importar:')}
              </strong>
              {importError}
            </div>
          </div>
        )}

        {/* Hero Card */}
        <div className="relative rounded-3xl border border-neutral-800 bg-gradient-to-b from-neutral-900/90 to-neutral-950 p-6 sm:p-8 shadow-2xl space-y-6 text-center overflow-hidden">
          {/* Subtle Ambient Glow */}
          <div
            className="absolute -top-20 left-1/2 -translate-x-1/2 w-64 h-64 rounded-full opacity-20 blur-3xl pointer-events-none"
            style={{ backgroundColor: accentColor }}
          />

          {/* Badge */}
          <div className="flex items-center justify-center gap-2">
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-medium bg-emerald-500/10 text-emerald-400 border border-emerald-500/25">
              <span>🔗</span>
              <span>{t('shared_page.public_badge', 'Mazo Compartido Público')}</span>
            </span>
          </div>

          {/* Title & Description */}
          <div className="space-y-2.5 max-w-xl mx-auto">
            <div className="flex items-center justify-center gap-2.5">
              <span
                className="w-3.5 h-3.5 rounded-full shrink-0 shadow-md"
                style={{ backgroundColor: accentColor }}
              />
              <h1 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
                {deck.title}
              </h1>
            </div>
            <p className="text-xs sm:text-sm text-neutral-400 leading-relaxed">
              {deck.description || t('shared_page.default_desc', 'Mazo de estudio con tarjetas de repetición espaciada.')}
            </p>
          </div>

          {/* Stats Badges */}
          <div className="flex items-center justify-center gap-3 flex-wrap pt-1">
            <div className="px-4 py-2 rounded-xl bg-neutral-950/80 border border-neutral-800 text-xs font-medium text-neutral-300 flex items-center gap-2">
              <span className="text-indigo-400 font-bold font-mono text-sm">{cardsCount}</span>
              <span>
                {cardsCount === 1
                  ? t('shared_page.card_available', 'tarjeta disponible')
                  : t('shared_page.cards_available', 'tarjetas disponibles')}
              </span>
            </div>
            <div className="px-4 py-2 rounded-xl bg-neutral-950/80 border border-neutral-800 text-xs font-medium text-neutral-300 flex items-center gap-2">
              <span>🌱</span>
              <span>{t('shared_page.virgin_fsrs', 'FSRS virgen (estudio desde cero)')}</span>
            </div>
          </div>

          {/* Quota Summary if logged in */}
          {user && quota?.success && !quota.isAdmin && (
            <div className="max-w-md mx-auto flex items-center justify-between px-3.5 py-2 rounded-xl bg-neutral-950/80 border border-neutral-800 text-[11px] text-neutral-300">
              <span>
                {quota.isPro
                  ? t('shared_page.import_quota_pro', 'Importaciones PRO este mes (sin vídeo)')
                  : t('shared_page.import_quota_free', 'Importaciones Free este mes (1 vídeo c/u)')}
              </span>
              <span className="font-mono font-bold text-white">
                {quota.importsCount} / {quota.importLimit}
              </span>
            </div>
          )}

          {/* Main Action Button: Importar a mis Mazos */}
          <div className="pt-2 max-w-md mx-auto space-y-4">
            <button
              type="button"
              disabled={isImporting}
              onClick={() => handleImport()}
              className="w-full inline-flex items-center justify-center gap-2.5 px-6 py-4 rounded-2xl font-bold text-sm sm:text-base text-white bg-gradient-to-r from-indigo-600 via-indigo-500 to-violet-600 hover:from-indigo-500 hover:to-violet-500 shadow-xl shadow-indigo-600/30 transition-all duration-200 active:scale-95 disabled:opacity-50 cursor-pointer"
            >
              {isImporting ? (
                <>
                  <div className="w-5 h-5 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                  <span>{t('shared_page.importing_btn', 'Importando y configurando tarjetas vírgenes...')}</span>
                </>
              ) : (
                <>
                  <span className="text-lg">📥</span>
                  <span>{t('shared_page.import_btn', 'Importar a mis Mazos')}</span>
                </>
              )}
            </button>

            {!user && (
              <p className="text-xs font-medium text-indigo-300">
                {t('shared_page.login_hint', 'Inicia sesión o crea tu cuenta gratis para guardarlo en tu colección')}
              </p>
            )}
            <p className="text-[11px] text-neutral-500">
              {t(
                'shared_page.import_hint',
                'Al importar, se creará una copia completa en tu colección. Tus repasos comenzarán desde cero.'
              )}
            </p>
          </div>
        </div>

        {/* Preview Section */}
        <section className="space-y-4">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-bold text-white tracking-wide uppercase flex items-center gap-2">
              <span>👁️</span>
              <span>
                {t('shared_page.preview_title', 'Vista previa ({shown} de {total} tarjetas)')
                  .replace('{shown}', String(Math.min(3, cardsCount)))
                  .replace('{total}', String(cardsCount))}
              </span>
            </h2>
            <span className="text-xs text-neutral-500 font-mono">
              {t('shared_page.preview_sub', 'Primeras 3 preguntas')}
            </span>
          </div>

          {previewCards.length === 0 ? (
            <div className="p-8 text-center rounded-2xl border border-neutral-800 bg-neutral-900/40 text-neutral-400 text-xs">
              {t('shared_page.no_cards', 'Este mazo no tiene tarjetas todavía.')}
            </div>
          ) : (
            <div className="space-y-3.5">
              {previewCards.map((card, idx) => (
                <div
                  key={card.id || idx}
                  className="rounded-2xl border border-neutral-800 bg-neutral-900/60 p-4 sm:p-5 shadow-sm space-y-2 hover:border-neutral-700/80 transition"
                >
                  <div className="flex items-center justify-between text-[11px] text-neutral-400 font-mono pb-2 border-b border-neutral-800/60">
                    <span className="font-semibold text-indigo-400">
                      {t('shared_page.card_number', 'Tarjeta #{num}').replace('{num}', String(idx + 1))}
                    </span>
                    <span className="px-2 py-0.5 rounded bg-neutral-800 text-neutral-300 text-[10px] uppercase">
                      {card.card_format || 'básica'}
                    </span>
                  </div>

                  <FormattedCardView
                    cardId={card.id}
                    front={card.front}
                    back={card.back}
                    cardFormat={card.card_format || 'basic'}
                    isRevealed={true}
                    interactive={false}
                  />
                </div>
              ))}

              {remainingCardsCount > 0 && (
                <div className="p-4 rounded-2xl border border-dashed border-neutral-800 bg-neutral-950/50 text-center space-y-1">
                  <p className="text-xs font-semibold text-neutral-300">
                    +{remainingCardsCount}{' '}
                    {remainingCardsCount === 1
                      ? t('shared_page.more_card_singular', 'tarjeta adicional más')
                      : t('shared_page.more_card_plural', 'tarjetas adicionales más')}
                  </p>
                  <p className="text-[11px] text-neutral-500">
                    {t(
                      'shared_page.all_included_hint',
                      'Todas las tarjetas del mazo se incluirán automáticamente cuando hagas clic en "Importar a mis Mazos".'
                    )}
                  </p>
                </div>
              )}
            </div>
          )}
        </section>
      </main>

      {/* Modal centrado de desbloqueo/cuota al importar (alineado con ProModal en móvil) */}
      {showImportGate && user && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 pt-[calc(env(safe-area-inset-top,0px)+0.75rem)] pb-[calc(env(safe-area-inset-bottom,0px)+0.75rem)] pl-[calc(env(safe-area-inset-left,0px)+0.75rem)] pr-[calc(env(safe-area-inset-right,0px)+0.75rem)] bg-black/85 backdrop-blur-md animate-in fade-in duration-200"
          role="dialog"
          aria-modal="true"
          aria-labelledby="shared-import-gate-title"
        >
          <div
            className="fixed inset-0 -z-10"
            onClick={() => setShowImportGate(false)}
            aria-hidden="true"
          />
          <div className="relative w-full max-w-lg max-h-[min(94dvh,94vh)] overflow-y-auto bg-white dark:bg-neutral-900/95 border border-purple-500/30 rounded-3xl shadow-2xl p-4 sm:p-6 text-neutral-900 dark:text-neutral-100 space-y-4 animate-in zoom-in-95 duration-200">
            <button
              type="button"
              onClick={() => setShowImportGate(false)}
              aria-label={t('common.close', 'Cerrar')}
              className="absolute top-3.5 right-3.5 p-2 rounded-xl text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-white bg-zinc-100 dark:bg-zinc-800/70 hover:bg-zinc-200 dark:hover:bg-zinc-800 border border-zinc-200 dark:border-zinc-700/60 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>

            <div className="space-y-1 pr-8 text-left">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-amber-100 dark:bg-amber-500/25 border border-amber-300 dark:border-amber-500/40 text-amber-900 dark:text-amber-200 text-[10px] sm:text-xs font-extrabold uppercase tracking-wider">
                <AlertTriangle className="w-3.5 h-3.5 text-amber-700 dark:text-amber-300 shrink-0" />
                <span>{t('shared_page.gate_modal_pill', 'Importar Mazo Compartido')}</span>
              </div>
              <h2
                id="shared-import-gate-title"
                className="text-base sm:text-lg font-extrabold tracking-tight text-zinc-900 dark:text-white leading-tight"
              >
                {t('shared_page.gate_modal_title', '¿Cómo prefieres continuar?')}
              </h2>
            </div>

            <ShareImportGateCard
              action="import"
              quota={quota}
              userId={user.id}
              userEmail={user.email}
              shareCode={shareId}
              onQuotaUpdated={(q) => setQuota(q)}
              onRetryQuota={loadQuota}
              onAuthRequired={redirectToLogin}
              onUnlocked={async () => {
                setShowImportGate(false);
                await handleImport(true);
              }}
              onError={(msg) => setImportError(msg)}
            />
          </div>
        </div>
      )}
    </div>
  );
}
