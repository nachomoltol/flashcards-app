'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  clearLastRecording,
  loadLastRecording,
  saveLastRecording,
  type SavedRecording,
} from '@/lib/savedRecording';

/**
 * Grabadora de clase dentro de la app (web y Android).
 *
 * - Graba solo voz, en mono y a baja calidad (~32 kbps): 1 hora ≈ 14 MB, muy por debajo del límite de 50 MB.
 * - Guarda la grabación en trozos de 10 s: si el navegador corta la grabación (pantalla bloqueada,
 *   llamada entrante...), se conserva todo lo grabado hasta ese momento.
 * - Mantiene la pantalla encendida mientras graba (Wake Lock), donde el navegador lo permite.
 * - Al terminar entrega un archivo normal de audio al flujo de subida que ya existe.
 */

interface ClassRecorderProps {
  isEn: boolean;
  isPro: boolean;
  disabled?: boolean;
  onRequirePro: () => void;
  onRecorded: (file: File, durationSeconds: number) => void;
}

type RecorderStatus = 'idle' | 'requesting' | 'recording' | 'paused' | 'error';

// Formatos por orden de preferencia: M4A (AAC) es el que mejor entiende la IA y el que ya admite el almacenamiento.
const PREFERRED_TYPES: Array<{ mime: string; base: string; ext: string }> = [
  { mime: 'audio/mp4;codecs=mp4a.40.2', base: 'audio/mp4', ext: 'm4a' },
  { mime: 'audio/mp4', base: 'audio/mp4', ext: 'm4a' },
  { mime: 'audio/ogg;codecs=opus', base: 'audio/ogg', ext: 'ogg' },
  { mime: 'audio/webm;codecs=opus', base: 'audio/webm', ext: 'webm' },
  { mime: 'audio/webm', base: 'audio/webm', ext: 'webm' },
];

const TARGET_BITRATE = 32_000;
const CHUNK_MS = 10_000;
const MAX_SECONDS = 3 * 3600;
const MAX_BYTES = 45 * 1024 * 1024; // margen respecto al límite de 50 MB

type WakeLockLike = { release: () => Promise<void> };

function pickRecordingType(): { mime: string; base: string; ext: string } | null {
  if (typeof window === 'undefined' || typeof MediaRecorder === 'undefined') return null;
  for (const t of PREFERRED_TYPES) {
    try {
      if (MediaRecorder.isTypeSupported(t.mime)) return t;
    } catch {
      // algunos navegadores lanzan error con tipos desconocidos
    }
  }
  return null;
}

function formatClock(totalSeconds: number): string {
  const h = Math.floor(totalSeconds / 3600);
  const m = Math.floor((totalSeconds % 3600) / 60);
  const s = Math.floor(totalSeconds % 60);
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`;
}

function buildFileName(ext: string): string {
  const d = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  return `clase-${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}.${ext}`;
}

export function isClassRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    pickRecordingType() !== null
  );
}

export function ClassRecorder({ isEn, isPro, disabled, onRequirePro, onRecorded }: ClassRecorderProps) {
  const [status, setStatus] = useState<RecorderStatus>('idle');
  const [elapsed, setElapsed] = useState(0);
  const [bytes, setBytes] = useState(0);
  const [errorText, setErrorText] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [saved, setSaved] = useState<SavedRecording | null>(null);

  // Si quedó una grabación guardada en este dispositivo (generación fallida o ventana cerrada), se ofrece recuperarla
  useEffect(() => {
    let cancelled = false;
    void loadLastRecording().then((rec) => {
      if (!cancelled && rec) setSaved(rec);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  const recorderRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<Blob[]>([]);
  const bytesRef = useRef(0);
  const typeRef = useRef<{ mime: string; base: string; ext: string } | null>(null);
  const wakeLockRef = useRef<WakeLockLike | null>(null);
  const activeMsRef = useRef(0);
  const segmentStartRef = useRef<number | null>(null);
  const discardRef = useRef(false);
  const stopReasonRef = useRef<string | null>(null);

  const currentSeconds = useCallback(() => {
    const running = segmentStartRef.current !== null ? Date.now() - segmentStartRef.current : 0;
    return Math.floor((activeMsRef.current + running) / 1000);
  }, []);

  const requestWakeLock = useCallback(async () => {
    try {
      const nav = navigator as Navigator & { wakeLock?: { request: (type: 'screen') => Promise<WakeLockLike> } };
      if (nav.wakeLock && !wakeLockRef.current) {
        wakeLockRef.current = await nav.wakeLock.request('screen');
      }
    } catch {
      // sin wake lock: se avisa al usuario de que mantenga la pantalla encendida
    }
  }, []);

  const releaseWakeLock = useCallback(() => {
    const lock = wakeLockRef.current;
    wakeLockRef.current = null;
    if (lock) lock.release().catch(() => undefined);
  }, []);

  const stopTracks = useCallback(() => {
    streamRef.current?.getTracks().forEach((track) => track.stop());
    streamRef.current = null;
  }, []);

  const finish = useCallback(() => {
    if (segmentStartRef.current !== null) {
      activeMsRef.current += Date.now() - segmentStartRef.current;
      segmentStartRef.current = null;
    }
    stopTracks();
    releaseWakeLock();
    const durationSeconds = Math.max(1, Math.round(activeMsRef.current / 1000));
    const type = typeRef.current;
    const chunks = chunksRef.current;
    chunksRef.current = [];
    recorderRef.current = null;
    setStatus('idle');
    setElapsed(0);
    setBytes(0);
    bytesRef.current = 0;
    activeMsRef.current = 0;

    if (discardRef.current) {
      discardRef.current = false;
      return;
    }
    if (!type || chunks.length === 0) {
      setErrorText(isEn ? 'Nothing was recorded. Please try again.' : 'No se ha grabado nada. Inténtalo de nuevo.');
      return;
    }
    if (stopReasonRef.current) {
      setNotice(stopReasonRef.current);
      stopReasonRef.current = null;
    }
    const file = new File(chunks, buildFileName(type.ext), { type: type.base });
    // Copia de seguridad solo en este dispositivo, por si falla la generación
    void saveLastRecording(file, durationSeconds).then(() => {
      setSaved({ file, durationSeconds, savedAt: Date.now() });
    });
    onRecorded(file, durationSeconds);
  }, [isEn, onRecorded, releaseWakeLock, stopTracks]);

  const start = useCallback(async () => {
    setErrorText(null);
    setNotice(null);
    if (!isPro) {
      onRequirePro();
      return;
    }
    const type = pickRecordingType();
    if (!type || !navigator.mediaDevices?.getUserMedia) {
      setStatus('error');
      setErrorText(
        isEn
          ? 'This browser cannot record audio. Record the class with your phone’s voice recorder and upload the file.'
          : 'Este navegador no permite grabar. Graba la clase con la grabadora de voz del móvil y sube el archivo.'
      );
      return;
    }
    setStatus('requesting');
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;
      typeRef.current = type;
      chunksRef.current = [];
      bytesRef.current = 0;
      activeMsRef.current = 0;
      discardRef.current = false;
      stopReasonRef.current = null;

      const recorder = new MediaRecorder(stream, { mimeType: type.mime, audioBitsPerSecond: TARGET_BITRATE });
      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          chunksRef.current.push(event.data);
          bytesRef.current += event.data.size;
          setBytes(bytesRef.current);
          if (bytesRef.current >= MAX_BYTES && recorder.state !== 'inactive') {
            stopReasonRef.current = isEn
              ? 'The recording reached the maximum size and was stopped automatically.'
              : 'La grabación llegó al tamaño máximo y se ha parado sola.';
            recorder.stop();
          }
        }
      };
      recorder.onstop = () => finish();
      recorder.onerror = () => {
        stopReasonRef.current = isEn
          ? 'The recording was interrupted. What was recorded up to that point has been kept.'
          : 'La grabación se interrumpió. Se ha guardado lo grabado hasta ese momento.';
      };
      // Si el sistema corta el micrófono (llamada, otra app...), se cierra la grabación con lo que haya
      stream.getAudioTracks().forEach((track) => {
        track.onended = () => {
          if (recorder.state !== 'inactive') {
            stopReasonRef.current = isEn
              ? 'The microphone was turned off. What was recorded up to that point has been kept.'
              : 'Se cortó el micrófono. Se ha guardado lo grabado hasta ese momento.';
            recorder.stop();
          }
        };
      });

      recorderRef.current = recorder;
      recorder.start(CHUNK_MS);
      segmentStartRef.current = Date.now();
      setElapsed(0);
      setBytes(0);
      setStatus('recording');
      void requestWakeLock();
    } catch (err) {
      stopTracks();
      setStatus('error');
      const name = err instanceof DOMException ? err.name : '';
      setErrorText(
        name === 'NotAllowedError' || name === 'SecurityError'
          ? isEn
            ? 'Microphone access was denied. Allow it in your browser or phone settings and try again. In the Android app you may need to update it first.'
            : 'No se ha dado permiso al micrófono. Actívalo en los ajustes del navegador o del móvil e inténtalo de nuevo. En la app de Android puede que antes tengas que actualizarla.'
          : isEn
            ? 'The microphone could not be started. Check that no other app is using it.'
            : 'No se pudo encender el micrófono. Comprueba que ninguna otra app lo está usando.'
      );
    }
  }, [finish, isEn, isPro, onRequirePro, requestWakeLock, stopTracks]);

  const pause = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'recording') return;
    recorder.pause();
    if (segmentStartRef.current !== null) {
      activeMsRef.current += Date.now() - segmentStartRef.current;
      segmentStartRef.current = null;
    }
    setStatus('paused');
  }, []);

  const resume = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state !== 'paused') return;
    recorder.resume();
    segmentStartRef.current = Date.now();
    setStatus('recording');
    void requestWakeLock();
  }, [requestWakeLock]);

  const stop = useCallback(() => {
    const recorder = recorderRef.current;
    if (!recorder || recorder.state === 'inactive') return;
    recorder.stop();
  }, []);

  const discard = useCallback(() => {
    const ok = window.confirm(
      isEn ? 'Discard this recording? It cannot be recovered.' : '¿Descartar esta grabación? No se podrá recuperar.'
    );
    if (!ok) return;
    const recorder = recorderRef.current;
    discardRef.current = true;
    if (recorder && recorder.state !== 'inactive') {
      recorder.stop();
    } else {
      finish();
    }
  }, [finish, isEn]);

  // Reloj en pantalla y límite de duración
  useEffect(() => {
    if (status !== 'recording') return;
    const id = window.setInterval(() => {
      const secs = currentSeconds();
      setElapsed(secs);
      if (secs >= MAX_SECONDS) {
        stopReasonRef.current = isEn
          ? 'The recording reached 3 hours and was stopped automatically.'
          : 'La grabación llegó a 3 horas y se ha parado sola.';
        recorderRef.current?.stop();
      }
    }, 1000);
    return () => window.clearInterval(id);
  }, [status, currentSeconds, isEn]);

  // Al volver a la app se pide otra vez mantener la pantalla encendida (el sistema lo suelta al salir)
  useEffect(() => {
    if (status !== 'recording' && status !== 'paused') return;
    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        wakeLockRef.current = null;
        void requestWakeLock();
      }
    };
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = '';
    };
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => {
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('beforeunload', onBeforeUnload);
    };
  }, [status, requestWakeLock]);

  // Si se cierra el formulario a mitad, se apaga el micrófono
  useEffect(() => {
    return () => {
      discardRef.current = true;
      const recorder = recorderRef.current;
      if (recorder && recorder.state !== 'inactive') recorder.stop();
      streamRef.current?.getTracks().forEach((track) => track.stop());
      const lock = wakeLockRef.current;
      if (lock) lock.release().catch(() => undefined);
    };
  }, []);

  const isActive = status === 'recording' || status === 'paused';
  const sizeMb = (bytes / (1024 * 1024)).toFixed(1);

  if (!isActive) {
    return (
      <div className="space-y-1.5" onClick={(e) => e.stopPropagation()}>
        <button
          type="button"
          disabled={disabled || status === 'requesting'}
          onClick={start}
          className="w-full flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-semibold bg-rose-600 hover:bg-rose-500 text-white shadow-sm transition disabled:opacity-50 cursor-pointer"
        >
          <span aria-hidden>🎙️</span>
          <span>
            {status === 'requesting'
              ? isEn
                ? 'Starting microphone…'
                : 'Encendiendo el micrófono…'
              : isEn
                ? 'Record class'
                : 'Grabar clase'}
          </span>
          {!isPro && (
            <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-amber-500 text-white leading-none">PRO</span>
          )}
        </button>
        <p className="text-[10px] text-neutral-500 dark:text-neutral-400 text-center">
          {isEn
            ? 'Ask your teacher for permission before recording. Keep the screen on while recording.'
            : 'Pide permiso a tu profesor antes de grabar. Mantén la pantalla encendida mientras grabas.'}
        </p>
        {errorText && <p className="text-[11px] text-rose-700 dark:text-rose-300 text-center">{errorText}</p>}
        {notice && <p className="text-[11px] text-amber-800 dark:text-amber-300 text-center">{notice}</p>}
        {saved && (
          <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-500/40 bg-amber-50 dark:bg-amber-950/20 space-y-2">
            <p className="text-[11px] text-amber-900 dark:text-amber-200">
              {isEn
                ? `You have a saved recording (${formatClock(saved.durationSeconds)}, ${(saved.file.size / (1024 * 1024)).toFixed(1)} MB). It is kept only on this device and deleted once your cards are created, or after 48 hours.`
                : `Tienes una grabación guardada (${formatClock(saved.durationSeconds)}, ${(saved.file.size / (1024 * 1024)).toFixed(1)} MB). Solo está en este dispositivo y se borra cuando se crean las tarjetas o a las 48 horas.`}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                disabled={disabled}
                onClick={() => onRecorded(saved.file, saved.durationSeconds)}
                className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-amber-600 hover:bg-amber-500 text-white disabled:opacity-50 cursor-pointer"
              >
                {isEn ? 'Use this recording' : 'Usar esta grabación'}
              </button>
              <button
                type="button"
                onClick={() => {
                  void clearLastRecording();
                  setSaved(null);
                }}
                className="flex-1 py-1.5 rounded-lg text-xs font-semibold bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 cursor-pointer"
              >
                {isEn ? 'Delete it' : 'Borrarla'}
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="p-4 rounded-2xl border border-rose-300 dark:border-rose-500/40 bg-rose-50/70 dark:bg-rose-950/20 space-y-3"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span
            className={`w-3 h-3 rounded-full ${status === 'recording' ? 'bg-rose-600 animate-pulse' : 'bg-neutral-400'}`}
            aria-hidden
          />
          <span className="text-sm font-semibold text-neutral-900 dark:text-white">
            {status === 'recording' ? (isEn ? 'Recording' : 'Grabando') : isEn ? 'Paused' : 'En pausa'}
          </span>
        </div>
        <span className="font-mono text-lg font-bold text-neutral-900 dark:text-white">{formatClock(elapsed)}</span>
      </div>
      <p className="text-[11px] text-neutral-600 dark:text-neutral-400">
        {isEn
          ? `Keep Flashmente open and the screen on until the class ends. ${sizeMb} MB recorded.`
          : `Mantén Flashmente abierta y la pantalla encendida hasta que acabe la clase. Llevas ${sizeMb} MB.`}
      </p>
      <div className="flex gap-2">
        {status === 'recording' ? (
          <button
            type="button"
            onClick={pause}
            className="flex-1 py-2 rounded-xl text-sm font-semibold bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 cursor-pointer"
          >
            {isEn ? 'Pause' : 'Pausa'}
          </button>
        ) : (
          <button
            type="button"
            onClick={resume}
            className="flex-1 py-2 rounded-xl text-sm font-semibold bg-white dark:bg-neutral-800 border border-neutral-300 dark:border-neutral-700 text-neutral-800 dark:text-neutral-200 cursor-pointer"
          >
            {isEn ? 'Resume' : 'Seguir'}
          </button>
        )}
        <button
          type="button"
          onClick={stop}
          className="flex-1 py-2 rounded-xl text-sm font-semibold bg-rose-600 hover:bg-rose-500 text-white cursor-pointer"
        >
          {isEn ? 'Finish' : 'Terminar'}
        </button>
      </div>
      <button
        type="button"
        onClick={discard}
        className="w-full text-[11px] text-neutral-500 hover:text-rose-600 underline cursor-pointer"
      >
        {isEn ? 'Discard recording' : 'Descartar grabación'}
      </button>
    </div>
  );
}
