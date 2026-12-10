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
