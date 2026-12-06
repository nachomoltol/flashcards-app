'use client';

import React, { useState, useEffect } from 'react';
import { useAuthStore, useCardStore, useProModalStore, useLanguageStore } from '@/stores';
import { supabase } from '@/lib/supabase';
import { generateCardsFromUrlAction } from '@/app/actions/generateCards';
import { checkUserGenerationQuota } from '@/lib/quotaGuard';
import type { CardFormat, GeneratedCard } from '@/types/cards';
import { FormattedCardView } from './FormattedCardView';
import { usePlatform } from '@/lib/platform';
import { getClientDeviceId } from '@/lib/deviceId';
import { getValidClientSession } from '@/lib/supabase/clientSession';

interface UrlCardGeneratorProps {
  deckId: string;
  onSuccess?: (cardsCount: number) => void;
  onCancel?: () => void;
  initialMeticulousPhase?: boolean;
  onMeticulousChange?: (val: boolean) => void;
}

function formatVideoClock(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const sec = Math.floor(totalSeconds % 60);
  const mm = String(m).padStart(h > 0 ? 2 : 1, '0');
  return h > 0 ? `${h}:${mm}:${String(sec).padStart(2, '0')}` : `${mm}:${String(sec).padStart(2, '0')}`;
}

export function UrlCardGenerator({
  deckId,
  onSuccess,
  onCancel,
  initialMeticulousPhase,
  onMeticulousChange,
}: UrlCardGeneratorProps) {
  const { user } = useAuthStore();
  const { cards, createCardsBatch } = useCardStore();
  const { openProModal } = useProModalStore();
  const { language, t } = useLanguageStore();
  const platform = usePlatform();

  const [url, setUrl] = useState('');
  const [cardFormat, setCardFormat] = useState<CardFormat>('multiple_choice');
  const [cardCount, setCardCount] = useState<number>(10);
  const [customPrompt, setCustomPrompt] = useState('');

  // Status flow: idle -> analyzing -> saving -> success | error
  const [status, setStatus] = useState<'idle' | 'analyzing' | 'saving' | 'success' | 'error'>('idle');
  const [statusStep, setStatusStep] = useState<string>('');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [successCount, setSuccessCount] = useState<number>(0);
  const [coreExhausted, setCoreExhausted] = useState<boolean>(false);
  // Vídeos de YouTube por tramos: por dónde va el vídeo (como el cursor de páginas de un PDF)
  const [videoProgress, setVideoProgress] = useState<{ url: string; next: number | null; duration: number } | null>(null);
  const [isMeticulousPhase, setIsMeticulousPhase] = useState<boolean>(
    () => Boolean(initialMeticulousPhase)
  );
  const [generatedCardsPreview, setGeneratedCardsPreview] = useState<GeneratedCard[]>([]);
  const [materialExhaustedNotice, setMaterialExhaustedNotice] = useState<{ generated: number; requested: number } | null>(null);

  // Sincronizar fase minuciosa si viene activo por prop
  useEffect(() => {
    if (initialMeticulousPhase) {
      setIsMeticulousPhase(true);
    }
  }, [initialMeticulousPhase]);

  // Estatus de suscripción PRO / VIP del usuario
  const [isPro, setIsPro] = useState(false);

  useEffect(() => {
    if (!user?.id) return;
    const uid: string = user.id;
    async function checkTier() {
      try {
        const { data } = await supabase
          .from('api_limits')
          .select('tier')
          .eq('user_id', uid)
          .maybeSingle();

        if (data && (data.tier === 'pro' || data.tier === 'vip')) {
          setIsPro(true);
        }
      } catch (err) {
        console.warn('Error al verificar estatus PRO:', err);
      }
    }
    checkTier();
  }, [user?.id]);

  // Detectar dinámicamente si es YouTube o URL web
  const trimmedUrl = url.trim().toLowerCase();
  const isYouTube = trimmedUrl.includes('youtube.com') || trimmedUrl.includes('youtu.be');
  const isWebUrl = trimmedUrl.startsWith('http://') || trimmedUrl.startsWith('https://') || trimmedUrl.includes('.');

  const handlePaste = async () => {
    try {
      const text = await navigator.clipboard.readText();
      if (text) {
        setUrl(text.trim());
        setErrorMessage(null);
      }
    } catch {
      // Ignorar fallo de permisos del portapapeles
    }
  };

  const handleGenerate = async (e?: React.FormEvent) => {
    e?.preventDefault?.();
    if (!url.trim()) {
      setErrorMessage(t('url_generator.notice_title', 'Aviso al procesar enlace:'));
      return;
    }

    if (!user) {
      setErrorMessage(language === 'en' ? 'You must be logged in to save cards to your deck.' : 'Debes iniciar sesión para guardar tarjetas en tu mazo.');
      return;
    }

    if (isYouTube && !isPro) {
      if (platform.isNativeIOS) {
        setErrorMessage(
          language === 'en'
            ? 'YouTube video processing is available for synchronized accounts on Flashmente Web.'
            : 'El procesamiento de vídeos de YouTube está disponible para cuentas sincronizadas en la versión web de Flashmente.'
        );
      } else {
        setErrorMessage(
          language === 'en'
            ? 'Generating flashcards from YouTube videos is exclusive to PRO members. Upgrade to PRO to unlock video learning.'
            : 'La generación de tarjetas a partir de vídeos de YouTube es exclusiva para miembros PRO. Actualiza tu cuenta para procesar vídeos.'
        );
        openProModal(false, 'youtube');
      }
      return;
    }

    try {
      // Zero Latency Guard: comprobar preventivamente cuota de generación antes de analizar el enlace
      const quota = await checkUserGenerationQuota(user?.id);
      if (!quota.canGenerate) {
        openProModal(true, null, () => {
          handleGenerate();
        });
        return;
      }

      setErrorMessage(null);
      setStatus('analyzing');
      setStatusStep(language === 'en' ? 'Analyzing web link and extracting content with Gemini...' : 'Analizando enlace web y extrayendo contenido con Gemini...');

      // Consultar historial de tarjetas existentes para Memoria Anti-Duplicados
      const existingCardsInDeck = cards.map((c) => c.front);
      const clientDeviceId = await getClientDeviceId();
      const { accessToken } = await getValidClientSession();

      // Llamar al Server Action con el idioma activo y deviceId
      const result = await generateCardsFromUrlAction({
        url: url.trim(),
        deckId,
        cardFormat,
        cardCount,
        customPrompt: customPrompt.trim() ? customPrompt.trim() : undefined,
        existingQuestions: existingCardsInDeck,
        language,
        coreExhaustedPrevious: coreExhausted || isMeticulousPhase,
        deviceId: clientDeviceId,
        accessToken,
        videoStartSeconds:
          videoProgress && videoProgress.url === url.trim() && videoProgress.next !== null
            ? videoProgress.next
            : undefined,
      });

      if (typeof result.videoDurationSeconds === 'number') {
        setVideoProgress({
          url: url.trim(),
          next: result.nextVideoStartSeconds ?? null,
          duration: result.videoDurationSeconds,
        });
      } else {
        setVideoProgress(null);
      }
      const isVideoBySegments = typeof result.videoDurationSeconds === 'number';
      const videoFinished = isVideoBySegments && (result.nextVideoStartSeconds ?? null) === null;

      if (!result.success || !result.cards) {
        if (
          result.error === 'LIMIT_REACHED' ||
          result.error === 'AD_REQUIRED' ||
          result.error === 'DEVICE_LIMIT_REACHED'
        ) {
          setStatus('idle');
          openProModal(true, null, () => handleGenerate());
          return;
        }

        // Si todo lo generado ya estaba en el mazo, la siguiente tanda irá a buscar conceptos más finos
        if (result.core_exhausted) {
          setCoreExhausted(true);
          setIsMeticulousPhase(true);
          if (onMeticulousChange) {
            onMeticulousChange(true);
          }
        }
        setStatus('error');
        setErrorMessage(result.error || (language === 'en' ? 'Could not generate cards from this link.' : 'No se pudieron generar tarjetas a partir de este enlace.'));
        return;
      }

      setCoreExhausted(Boolean(result.core_exhausted));
      setGeneratedCardsPreview(result.cards);

      // Guardar en lote en Supabase mediante Zustand
      setStatus('saving');
      setStatusStep(language === 'en' ? `Saving ${result.cards.length} cards to Supabase...` : `Guardando ${result.cards.length} tarjetas en Supabase...`);

      const cardsPayload = result.cards.map((card) => ({
        front: card.front,
        back: card.cardFormat === 'cloze' && !card.back ? card.front : card.back,
        cardType: card.cardFormat === 'cloze' ? 'cloze' : 'basic',
        cardFormat: card.cardFormat,
      }));
      const saved = await createCardsBatch(deckId, cardsPayload);
      const savedCount = saved.length;

      // FASE 2: Notificación si el contenido no tenía suficientes conceptos únicos
      if (result.cards.length < cardCount && (!isVideoBySegments || videoFinished)) {
        setMaterialExhaustedNotice({
          generated: result.cards.length,
          requested: cardCount,
        });
      } else {
        setMaterialExhaustedNotice(null);
      }

      // Rigor en advertencias: Solo cuando la lista troncal se vacíe matemáticamente o el material se agote
      const isExhausted = isVideoBySegments
        ? videoFinished
        : Boolean(result.core_exhausted) ||
          (result.cards.length < cardCount && result.cards.length > 0);

      if (isExhausted) {
        setIsMeticulousPhase(true);
        if (onMeticulousChange) {
          onMeticulousChange(true);
        }
      }
      setCoreExhausted(isExhausted);
      setSuccessCount(savedCount);
      setStatus('success');

      // createCardsBatch ya actualizó tarjetas y contadores del mazo en memoria; solo notificar callback
      if (onSuccess) {
        onSuccess(savedCount);
      }
    } catch (err: unknown) {
      console.error('Error generating cards from url:', err);
      setStatus('error');
      setErrorMessage(err instanceof Error ? err.message : (language === 'en' ? 'Unexpected error processing link.' : 'Error inesperado al procesar el enlace.'));
    }
  };

  const handleReset = () => {
    // Se conserva el enlace para poder seguir generando de la misma fuente (se borra con la X del campo)
    setCustomPrompt('');
    setStatus('idle');
    setErrorMessage(null);
    setSuccessCount(0);
    setGeneratedCardsPreview([]);
    // Conservar isMeticulousPhase fijo una vez alcanzada la fase minuciosa o material agotado
  };

  const isBusy = status === 'analyzing' || status === 'saving';

  return (
    <div className="w-full space-y-5">
      {/* Error Banner Amigable */}
      {errorMessage && (
        <div className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs sm:text-sm flex flex-col sm:flex-row items-start justify-between gap-3 animate-in fade-in">
          <div className="flex items-start gap-2.5">
            <svg className="w-5 h-5 text-rose-400 shrink-0 mt-0.5" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
            </svg>
            <div className="leading-relaxed">
              <strong className="font-semibold block text-rose-200 mb-0.5">{t('url_generator.notice_title', 'Aviso al procesar enlace:')}</strong>
              {errorMessage}
            </div>
          </div>
          {cardCount > 10 && (
            <button
              type="button"
              onClick={() => {
                setCardCount(10);
                setErrorMessage(null);
              }}
              className="shrink-0 text-xs font-semibold px-3 py-1.5 rounded-lg bg-rose-500/20 hover:bg-rose-500/30 text-rose-200 transition border border-rose-500/30"
            >
              {t('url_generator.try_with_10', 'Probar con 10 tarjetas')}
            </button>
          )}
        </div>
      )}

      {/* Éxito: Vista Previa y Confirmación */}
      {status === 'success' ? (
        <div className="space-y-4 animate-in fade-in">
          <div className="p-4 rounded-2xl bg-emerald-500/10 border border-emerald-500/20 text-emerald-300 flex items-center justify-between gap-3">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-emerald-500/20 flex items-center justify-center shrink-0">
                <svg className="w-6 h-6 text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
                </svg>
              </div>
              <div>
                <h4 className="text-sm font-semibold text-neutral-900 dark:text-white">
                  {t('url_generator.success_title', '¡{count} tarjetas creadas y guardadas con éxito!').replace('{count}', String(successCount))}
                </h4>
                <p className="text-xs text-neutral-600 dark:text-neutral-400 mt-0.5">
                  {t('url_generator.success_desc', 'Las tarjetas han sido agregadas a tu mazo y están listas para estudiar con FSRS.')}
                </p>
              </div>
            </div>

            <button
              onClick={handleReset}
              className="text-xs font-medium px-3 py-1.5 rounded-lg bg-neutral-100 hover:bg-neutral-200 text-neutral-700 hover:text-neutral-900 dark:bg-neutral-900 dark:border-neutral-800 dark:text-neutral-300 dark:hover:text-white dark:hover:bg-neutral-800 transition border border-neutral-200"
            >
              {t('url_generator.generate_another_batch', 'Generar otro lote')}
            </button>
          </div>

          {videoProgress && videoProgress.url === url.trim() && videoProgress.next === null ? (
            <button
              type="button"
              onClick={onCancel}
              className="w-full py-3 rounded-xl text-sm font-bold bg-emerald-600 hover:bg-emerald-500 text-white transition shadow-lg shadow-emerald-950/20"
            >
              {t('url_generator.video_finished', 'Has llegado al final del vídeo · Finalizar')}
            </button>
          ) : (
            <button
              type="button"
              onClick={() => {
                setGeneratedCardsPreview([]);
                void handleGenerate();
              }}
              className="w-full py-3 rounded-xl text-sm font-bold bg-indigo-600 hover:bg-indigo-500 text-white transition shadow-lg shadow-indigo-950/20"
            >
              {videoProgress && videoProgress.url === url.trim() && videoProgress.next !== null
                ? t('url_generator.continue_video_from', 'Seguir con el vídeo desde el minuto {from} (dura {total})')
                    .replace('{from}', formatVideoClock(videoProgress.next))
                    .replace('{total}', formatVideoClock(videoProgress.duration))
                : t('url_generator.continue_same_link', 'Seguir generando de este enlace')}
            </button>
          )}

          {/* FASE 2: Notificación de Límite de Material Agotado */}
          {materialExhaustedNotice && (
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/40 text-amber-800 dark:text-amber-200 text-xs sm:text-sm flex items-start gap-3 shadow-lg shadow-amber-950/20 animate-in fade-in">
              <span className="text-xl shrink-0 mt-0.5">⚠️</span>
              <p className="text-neutral-700 dark:text-neutral-300 text-xs leading-relaxed font-medium">
                {t(
                  'deck_detail.material_exhausted',
                  'Material agotado: Se han generado {count} tarjetas. El texto no contenía más conceptos únicos para alcanzar las {requested} solicitadas.'
                )
                  .replace('{count}', String(materialExhaustedNotice.generated))
                  .replace('{requested}', String(materialExhaustedNotice.requested))}
              </p>
            </div>
          )}

          {/* Banner de Temas Troncales Agotados / Radar de Profundidad */}
          {(isMeticulousPhase || coreExhausted) && (
            <div className="p-4 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs sm:text-sm flex items-start gap-3 shadow-lg shadow-amber-950/20">
              <span className="text-xl shrink-0 mt-0.5">🎯</span>
              <div className="space-y-1">
                <h5 className="font-semibold text-amber-700 dark:text-amber-300">
                  {t('url_generator.core_covered_title', 'Conceptos troncales principales cubiertos')}
                </h5>
                <p className="text-neutral-700 dark:text-neutral-300 text-xs leading-relaxed">
                  {t('url_generator.core_covered_desc', 'Gemini ha cubierto las ideas y conceptos esenciales de este enlace. Si solicitas otro lote, la IA profundizará en detalles secundarios, matices avanzados y casos específicos.')}
                </p>
              </div>
            </div>
          )}

          {/* Preview de Tarjetas Generadas */}
          {generatedCardsPreview.length > 0 && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h5 className="text-xs font-semibold uppercase tracking-wider text-neutral-600 dark:text-neutral-400">
                  {t('url_generator.preview_title', 'Vista previa de tarjetas generadas ({count})').replace('{count}', String(generatedCardsPreview.length))}
                </h5>
                <span className="text-[11px] text-neutral-500">
                  {cardFormat === 'basic' && `${t('url_generator.format_pedagogical', 'Formato')}: ${t('url_generator.format_basic', 'Básica')}`}
                  {cardFormat === 'cloze' && `${t('url_generator.format_pedagogical', 'Formato')}: ${t('url_generator.format_cloze', 'Huecos (Cloze)')}`}
                  {cardFormat === 'multiple_choice' && `${t('url_generator.format_pedagogical', 'Formato')}: ${t('url_generator.format_mc', 'Opción Múltiple (Test)')}`}
                </span>
              </div>
              <div className="max-h-72 overflow-y-auto space-y-2.5 pr-1 custom-scrollbar">
                {generatedCardsPreview.map((card, idx) => (
                  <div
                    key={`url-card-${card.generation_index || idx}`}
                    className="p-3.5 rounded-xl bg-neutral-50 dark:bg-neutral-900/90 border border-neutral-200 dark:border-neutral-800 text-xs shadow-sm"
                  >
                    <FormattedCardView
                      cardId={`url-preview-${card.generation_index || idx}`}
                      front={card.front}
                      back={card.back}
                      cardFormat={card.cardFormat}
                      isRevealed={true}
                      interactive={false}
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="pt-2 flex flex-wrap justify-end gap-3">
            <button
              type="button"
              onClick={onCancel}
              className="px-4 py-2 rounded-xl text-xs font-semibold bg-neutral-100 hover:bg-neutral-200 text-neutral-800 dark:bg-neutral-900 dark:hover:bg-neutral-800 dark:text-white transition border border-neutral-200 dark:border-neutral-800"
            >
              {t('common.close', 'Cerrar')}
            </button>
          </div>
        </div>
      ) : (
        /* Formulario de Entrada de Enlace y Parámetros */
        <form onSubmit={handleGenerate} className="space-y-5">
          {/* Input de URL */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 flex items-center gap-1.5">
                <svg className="w-4 h-4 text-rose-500 dark:text-rose-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13.828 10.172a4 4 0 00-5.656 0l-4 4a4 4 0 105.656 5.656l1.102-1.101m-.758-4.899a4 4 0 005.656 0l4-4a4 4 0 00-5.656-5.656l-1.1 1.1" />
                </svg>
                <span>{t('url_generator.url_label', 'Enlace Web o Vídeo de YouTube')}</span>
              </label>

              <button
                type="button"
                onClick={handlePaste}
                disabled={isBusy}
                className="text-[11px] text-neutral-600 dark:text-neutral-400 hover:text-neutral-900 dark:hover:text-white transition flex items-center gap-1 bg-neutral-100 dark:bg-neutral-900 hover:bg-neutral-200 dark:hover:bg-neutral-800 px-2 py-0.5 rounded-md border border-neutral-200 dark:border-neutral-800 disabled:opacity-50"
              >
                <svg className="w-3.5 h-3.5 text-neutral-500 dark:text-neutral-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5H7a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2V7a2 2 0 00-2-2h-2M9 5a2 2 0 002 2h2a2 2 0 002-2M9 5a2 2 0 012-2h2a2 2 0 012 2" />
                </svg>
                <span>{t('url_generator.paste_clipboard', 'Pegar del portapapeles')}</span>
              </button>
            </div>

            <div className="relative">
              <div className="absolute inset-y-0 left-0 pl-3.5 flex items-center pointer-events-none text-neutral-400 dark:text-neutral-500">
                {isYouTube ? (
                  <span className="text-rose-500 font-bold text-sm">▶</span>
                ) : (
                  <svg className="w-4 h-4 text-neutral-400 dark:text-neutral-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
                  </svg>
                )}
              </div>

              <input
                type="url"
                required
                disabled={isBusy}
                value={url}
                onChange={(e) => {
                  setUrl(e.target.value);
                  setErrorMessage(null);
                }}
                placeholder={t('url_generator.url_placeholder', 'https://www.youtube.com/watch?v=... o https://es.wikipedia.org/...')}
                className="w-full text-xs sm:text-sm pl-10 pr-9 py-3 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-neutral-900 dark:text-white placeholder-neutral-400 dark:placeholder-neutral-500 focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-500 transition disabled:opacity-50"
              />

              {url && !isBusy && (
                <button
                  type="button"
                  onClick={() => setUrl('')}
                  className="absolute inset-y-0 right-0 pr-3 flex items-center text-neutral-400 hover:text-neutral-700 dark:text-neutral-500 dark:hover:text-white transition"
                >
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                  </svg>
                </button>
              )}
            </div>

            {/* Badges de detección dinámica */}
            {isYouTube && (
              <div className="p-2.5 rounded-xl bg-rose-500/10 border border-rose-500/25 text-rose-700 dark:text-rose-300 text-[11px] flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-bold text-rose-600 dark:text-rose-400 text-xs">▶ YouTube</span>
                  <span>{t('url_generator.youtube_detected', 'Vídeo detectado: Gemini analizará el contenido del vídeo directamente en la nube de Google para generar las tarjetas.')}</span>
                </div>
                {!isPro && !platform.isNativeIOS && (
                  <button
                    type="button"
                    onClick={() => openProModal(false, 'youtube')}
                    className="px-2 py-0.5 text-[10px] font-bold rounded-full bg-gradient-to-r from-amber-500 to-orange-500 text-white shrink-0 shadow-xs cursor-pointer hover:opacity-90 active:scale-95 transition"
                  >
                    👑 PRO
                  </button>
                )}
              </div>
            )}

            {!isYouTube && isWebUrl && (
              <div className="p-2 rounded-lg bg-sky-500/10 border border-sky-500/25 text-sky-700 dark:text-sky-300 text-[11px] flex items-center gap-2">
                <span className="font-bold text-sky-600 dark:text-sky-400 text-xs">🌐 {t('deck_detail.tab_url', 'Enlace Web')}</span>
                <span>{t('url_generator.web_detected', 'Página detectada: se extraerá el artículo o texto principal para generar el material de estudio.')}</span>
              </div>
            )}
          </div>

          {/* Formato de Tarjetas */}
          <div className="space-y-2">
            <label className="text-xs font-semibold text-neutral-700 dark:text-neutral-300">
              {t('url_generator.format_pedagogical', 'Formato Pedagógico')}
            </label>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                disabled={isBusy}
                onClick={() => setCardFormat('basic')}
                className={`p-3 rounded-xl text-left border transition-all ${
                  cardFormat === 'basic'
                    ? 'border-rose-500 bg-rose-50 dark:bg-rose-600/10 text-neutral-900 dark:text-white shadow-sm'
                    : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:border-neutral-300 dark:hover:border-neutral-700 text-neutral-700 dark:text-neutral-300'
                }`}
              >
                <div className="font-semibold text-xs flex items-center justify-between">
                  <span>{t('url_generator.format_basic', 'Básicas')}</span>
                  {cardFormat === 'basic' && <span className="text-rose-500 dark:text-rose-400 text-xs">●</span>}
                </div>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 leading-snug">
                  {t('url_generator.format_basic_desc', 'Pregunta directa y respuesta concisa')}
                </p>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => setCardFormat('cloze')}
                className={`p-3 rounded-xl text-left border transition-all ${
                  cardFormat === 'cloze'
                    ? 'border-emerald-500 bg-emerald-50 dark:bg-emerald-600/10 text-neutral-900 dark:text-white shadow-sm'
                    : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:border-neutral-300 dark:hover:border-neutral-700 text-neutral-700 dark:text-neutral-300'
                }`}
              >
                <div className="font-semibold text-xs flex items-center justify-between">
                  <span>{t('url_generator.format_cloze', 'Huecos (Cloze)')}</span>
                  {cardFormat === 'cloze' && <span className="text-emerald-500 dark:text-emerald-400 text-xs">●</span>}
                </div>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 leading-snug">
                  {t('url_generator.format_cloze_desc', 'Completar conceptos clave entre corchetes')}
                </p>
              </button>

              <button
                type="button"
                disabled={isBusy}
                onClick={() => setCardFormat('multiple_choice')}
                className={`p-3 rounded-xl text-left border transition-all ${
                  cardFormat === 'multiple_choice'
                    ? 'border-indigo-500 bg-indigo-50 dark:bg-indigo-600/10 text-neutral-900 dark:text-white shadow-sm'
                    : 'border-neutral-200 dark:border-neutral-800 bg-white dark:bg-neutral-950 hover:border-neutral-300 dark:hover:border-neutral-700 text-neutral-700 dark:text-neutral-300'
                }`}
              >
                <div className="font-semibold text-xs flex items-center justify-between">
                  <span>{t('url_generator.format_mc', 'Opción Múltiple')}</span>
                  {cardFormat === 'multiple_choice' && <span className="text-indigo-500 dark:text-indigo-400 text-xs">●</span>}
                </div>
                <p className="text-[11px] text-neutral-500 dark:text-neutral-400 mt-1 leading-snug">
                  {t('url_generator.format_mc_desc', 'Pregunta test con 4 alternativas y solución')}
                </p>
              </button>
            </div>
          </div>

          {/* Cantidad de Tarjetas e Instrucción de Enfoque */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="space-y-1.5">
              <label className="text-xs font-semibold text-neutral-700 dark:text-neutral-300 flex items-center justify-between">
                <span>{t('url_generator.count_batch_label', 'Cantidad por Lote (Máx. 30)')}</span>
                <span className="text-neutral-500 text-[11px] font-normal">{t('url_generator.count_recommended', 'Recomendado: 10')}</span>
              </label>
              <div className="flex items-center gap-2">
                <input
                  type="number"
                  min={1}
                  max={30}
                  disabled={isBusy}
                  value={cardCount}
                  onChange={(e) => {
                    const rawVal = e.target.value;
                    if (rawVal === '') {
                      setCardCount(1);
                      return;
                    }
                    const val = parseInt(rawVal, 10);
                    if (!isNaN(val)) {
                      setCardCount(Math.min(30, Math.max(1, val)));
                    }
                  }}
                  className="w-24 text-xs font-semibold px-3 py-2.5 rounded-xl bg-white dark:bg-neutral-950 border border-neutral-200 dark:border-neutral-800 text-neutral-900 dark:text-white focus:outline-none focus:border-rose-500 focus:ring-1 focus:ring-rose-500 transition disabled:opacity-50"
                />
                <div className="flex items-center gap-1">
                  {[5, 10, 15, 20].map((num) => (
                    <button
                      key={num}
                      type="button"
                      disabled={isBusy}
                      onClick={() => setCardCount(num)}
                      className={`text-xs px-2.5 py-2 rounded-lg font-mono transition border ${
                        cardCount === num
                          ? 'bg-rose-500/20 border-rose-500/50 text-rose-600 dark:text-rose-300'
                          : 'bg-neutral-100 hover:bg-neutral-200 text-neutral-700 hover:text-neutral-900 dark:bg-neutral-900 dark:border-neutral-800 dark:text-neutral-400 dark:hover:text-white'
                      }`}
                    >
                      {num}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Focus Instruction - High visibility callout box */}
            <div className="relative p-3.5 rounded-2xl bg-gradient-to-r from-purple-500/10 via-violet-500/5 to-indigo-500/10 dark:from-purple-950/40 dark:via-violet-950/30 dark:to-indigo-950/40 border border-purple-300 dark:border-purple-500/40 ring-2 ring-purple-500/50 shadow-[0_0_20px_rgba(168,85,247,0.25)] transition-all space-y-1.5">
              <div className="flex items-center justify-between">
                <label className="text-xs font-bold text-purple-950 dark:text-purple-200 flex items-center gap-1.5">
                  {t('url_generator.focus_label', '🎯 Enfoque de las preguntas (Opcional)')}
                </label>
                <span className="text-purple-700/90 dark:text-purple-300/80 text-[10px] font-semibold">
                  {t('url_generator.focus_sub', '(ej. Fórmulas, min 5 al 12)')}
                </span>
              </div>
              <textarea
                rows={2}
                disabled={isBusy}
                value={customPrompt}
                onChange={(e) => setCustomPrompt(e.target.value)}
                placeholder={t('url_generator.focus_placeholder', 'Ej. Centrarse en la conclusión, fórmulas o minuto 5 al 12')}
                className="w-full text-xs px-3.5 py-2.5 rounded-xl bg-white dark:bg-neutral-900 border border-purple-200 dark:border-purple-600/50 text-neutral-900 dark:text-white placeholder-neutral-400 dark:placeholder-neutral-500 focus:outline-none focus:ring-2 focus:ring-purple-500 focus:border-purple-500 ring-1 ring-purple-400/40 dark:ring-purple-500/40 shadow-inner transition disabled:opacity-50 resize-none"
              />
            </div>
          </div>

          {/* Banner Persistente de Fase Minuciosa si ya está activa */}
          {isMeticulousPhase && (
            <div className="p-3.5 rounded-2xl bg-amber-500/10 border border-amber-500/30 text-amber-800 dark:text-amber-200 text-xs sm:text-sm flex items-start gap-3 shadow-sm">
              <span className="text-xl shrink-0 mt-0.5">🎯</span>
              <div className="space-y-0.5">
                <h5 className="font-semibold text-amber-700 dark:text-amber-300">
                  {t('url_generator.core_covered_title', 'Conceptos troncales principales cubiertos')}
                </h5>
                <p className="text-neutral-700 dark:text-neutral-300 text-xs leading-relaxed">
                  {t('url_generator.core_covered_desc', 'Gemini ha cubierto las ideas y conceptos esenciales de este enlace. Si solicitas otro lote, la IA profundizará en detalles secundarios, matices avanzados y casos específicos.')}
                </p>
              </div>
            </div>
          )}

          {/* Estado de carga / Progreso */}
          {isBusy && (
            <div className="p-4 rounded-xl bg-neutral-50 dark:bg-neutral-950 border border-rose-500/30 space-y-2.5 animate-pulse">
              <div className="flex items-center gap-3">
                <div className="w-5 h-5 border-2 border-rose-500 border-t-transparent rounded-full animate-spin shrink-0" />
                <span className="text-xs font-medium text-rose-600 dark:text-rose-300">
                  {statusStep}
                </span>
              </div>
              <div className="w-full h-1.5 rounded-full bg-neutral-200 dark:bg-neutral-900 overflow-hidden">
                <div className="h-full bg-gradient-to-r from-rose-500 to-indigo-500 w-2/3 rounded-full animate-pulse" />
              </div>
            </div>
          )}

          {/* Botones de acción */}
          <div className="pt-2 flex items-center justify-end gap-3">
            {onCancel && (
              <button
                type="button"
                onClick={onCancel}
                disabled={isBusy}
                className="px-4 py-2.5 rounded-xl text-xs font-semibold bg-neutral-100 hover:bg-neutral-200 text-neutral-700 hover:text-neutral-900 dark:bg-neutral-900 dark:hover:bg-neutral-800 dark:text-neutral-300 dark:hover:text-white transition border border-neutral-200 dark:border-neutral-800 disabled:opacity-50"
              >
                {t('common.cancel', 'Cancelar')}
              </button>
            )}

            <button
              type="submit"
              disabled={isBusy || !url.trim()}
              className={`px-6 py-2.5 rounded-xl text-xs font-semibold ${
                isMeticulousPhase
                  ? 'bg-gradient-to-r from-amber-600 via-rose-500 to-indigo-600 hover:from-amber-500 hover:to-indigo-500 shadow-amber-950/30'
                  : 'bg-gradient-to-r from-rose-600 via-rose-500 to-indigo-600 hover:from-rose-500 hover:to-indigo-500 shadow-rose-950/40'
              } text-white transition shadow-lg disabled:opacity-50 flex items-center gap-2`}
            >
              {isBusy ? (
                <>
                  <div className="w-3.5 h-3.5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                  <span>{t('url_generator.processing_btn', 'Procesando...')}</span>
                </>
              ) : (
                <>
                  <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 10V3L4 14h7v7l9-11h-7z" />
                  </svg>
                  <span>
                    {isMeticulousPhase
                      ? t('url_generator.generate_meticulous_btn', 'Generar tarjetas detalladas desde enlace (hasta {count})').replace('{count}', String(cardCount))
                      : t('url_generator.generate_btn', 'Generar hasta {count} tarjetas desde enlace').replace('{count}', String(cardCount))}
                  </span>
                </>
              )}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
