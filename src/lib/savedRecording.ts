import { Capacitor } from '@capacitor/core';

/**
 * Copia de seguridad de la última grabación de clase, guardada SOLO en el propio dispositivo
 * (IndexedDB del navegador). Nunca se sube a ningún servidor desde aquí.
 *
 * Sirve para no perder una clase entera si falla la generación o se cierra la ventana.
 * Se borra al generarse bien las tarjetas, cuando el usuario la borra, o pasadas 48 horas.
 */

export interface SavedRecording {
  file: File;
  durationSeconds: number;
  savedAt: number;
}

const DB_NAME = 'flashmente-recordings';
const STORE = 'recordings';
const KEY = 'last';
const MAX_AGE_MS = 48 * 60 * 60 * 1000;

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === 'undefined') {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => {
        req.result.createObjectStore(STORE);
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function run<T>(mode: IDBTransactionMode, op: (store: IDBObjectStore) => IDBRequest): Promise<T | null> {
  return openDb().then(
    (db) =>
      new Promise<T | null>((resolve) => {
        if (!db) {
          resolve(null);
          return;
        }
        try {
          const tx = db.transaction(STORE, mode);
          const req = op(tx.objectStore(STORE));
          tx.oncomplete = () => {
            db.close();
            resolve((req.result as T) ?? null);
          };
          tx.onerror = () => {
            db.close();
            resolve(null);
          };
          tx.onabort = () => {
            db.close();
            resolve(null);
          };
        } catch {
          db.close();
          resolve(null);
        }
      })
  );
}

export async function saveLastRecording(file: File, durationSeconds: number): Promise<void> {
  const record = { blob: file, name: file.name, type: file.type, durationSeconds, savedAt: Date.now() };
  await run('readwrite', (store) => store.put(record, KEY));
}

export async function loadLastRecording(): Promise<SavedRecording | null> {
  const record = await run<{
    blob: Blob;
    name: string;
    type: string;
    durationSeconds: number;
    savedAt: number;
  }>('readonly', (store) => store.get(KEY));
  if (!record || !record.blob) return null;
  if (Date.now() - record.savedAt > MAX_AGE_MS) {
    await clearLastRecording();
    return null;
  }
  return {
    file: new File([record.blob], record.name, { type: record.type }),
    durationSeconds: record.durationSeconds,
    savedAt: record.savedAt,
  };
}

export async function clearLastRecording(): Promise<void> {
  await run('readwrite', (store) => store.delete(KEY));
}

/**
 * Entrega la grabación al usuario para que la guarde fuera de la app:
 * 1) hoja de compartir del móvil (Guardar en Archivos, Drive, WhatsApp...) si el navegador la admite con archivos;
 * 2) si no, descarga normal del navegador.
 * Devuelve 'cancelled' si el usuario cierra la hoja de compartir.
 */
export async function exportRecording(file: File): Promise<'shared' | 'downloaded' | 'cancelled' | 'failed'> {
  try {
    const nav = navigator as Navigator & {
      canShare?: (data: { files: File[] }) => boolean;
      share?: (data: { files: File[]; title?: string }) => Promise<void>;
    };
    if (nav.share && nav.canShare && nav.canShare({ files: [file] })) {
      try {
        await nav.share({ files: [file], title: file.name });
        return 'shared';
      } catch (err) {
        if (err instanceof DOMException && err.name === 'AbortError') return 'cancelled';
        // si falla la hoja de compartir, se intenta la descarga
      }
    }
    // App nativa: el WebView no permite descargas por enlace. Se escribe el archivo en la caché de la app
    // y se abre la hoja de compartir de Android (Guardar en Archivos / Drive / WhatsApp...).
    if (Capacitor.isNativePlatform()) {
      try {
        const [{ Filesystem, Directory }, { Share }] = await Promise.all([
          import('@capacitor/filesystem'),
          import('@capacitor/share'),
        ]);
        const dataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(file);
        });
        const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
        const written = await Filesystem.writeFile({
          path: file.name,
          data: base64,
          directory: Directory.Cache,
        });
        await Share.share({ title: file.name, files: [written.uri], dialogTitle: file.name });
        return 'shared';
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        if (/cancel/i.test(message)) return 'cancelled';
        return 'failed';
      }
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = file.name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 60_000);
    return 'downloaded';
  } catch {
    return 'failed';
  }
}
