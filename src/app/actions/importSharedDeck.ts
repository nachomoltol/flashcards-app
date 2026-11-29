'use server';

import { isTestDevice } from '@/lib/config/whitelist';
import { resolveServerAuthContext } from '@/lib/supabase/serverAuth';

export interface ImportSharedDeckResult {
  success: boolean;
  newDeckId?: string;
  importsCount?: number;
  importLimit?: number;
  error?: string;
  message?: string;
}

/**
 * Server Action: importSharedDeck
 * Duplica un mazo compartido público y todas sus tarjetas asociadas para el usuario autenticado actual.
 *
 * REGLAS CRÍTICAS DE SEGURIDAD Y CUOTAS:
 * 1. Resuelve la identidad estrictamente vía JWT / sesión del servidor; nunca acepta un `userId` arbitrario del cliente.
 * 2. Ejecuta `import_shared_deck_v2` que verifica cuotas independientes (Free 3/mes + vídeo, PRO 10/mes)
 *    sin descontar de la cuota de 20 generaciones de IA.
 * 3. Todas las tarjetas se copian íntegras con estados FSRS completamente vírgenes.
 */
export async function importSharedDeck(
  shareId: string,
  accessToken?: string,
  deviceId?: string
): Promise<ImportSharedDeckResult> {
  const cleanShareId = shareId?.trim();
  if (!cleanShareId) {
    return { success: false, error: 'INVALID_SHARE_ID', message: 'Identificador de mazo compartido no válido.' };
  }

  try {
    const auth = await resolveServerAuthContext(accessToken);
    if (!auth.userId) {
      return {
        success: false,
        error: 'AUTH_REQUIRED',
      };
    }

    const cleanDeviceId = deviceId?.trim() || null;

    const { data, error } = await auth.db.rpc('import_shared_deck_v2', {
      p_share_id: cleanShareId,
      p_target_user_id: auth.userId,
      p_device_id: cleanDeviceId,
      p_is_admin_email: auth.isAdmin,
      p_is_test_device: isTestDevice(cleanDeviceId),
    });

    if (error || !data || typeof data !== 'object') {
      console.error('[importSharedDeck] Error RPC import_shared_deck_v2:', error);
      return {
        success: false,
        error: error?.code === 'PGRST202' ? 'MIGRATION_REQUIRED' : 'DATABASE_ERROR',
        message: 'No se pudo completar la importación del mazo compartido.',
      };
    }

    const res = data as {
      success?: boolean;
      error?: string;
      message?: string;
      new_deck_id?: string;
      imports_count?: number;
      import_limit?: number;
    };

    if (!res.success || !res.new_deck_id) {
      return {
        success: false,
        error: res.error || 'IMPORT_FAILED',
        message: res.message,
        importsCount: res.imports_count,
        importLimit: res.import_limit,
      };
    }

    return {
      success: true,
      newDeckId: res.new_deck_id,
      importsCount: res.imports_count,
      importLimit: res.import_limit,
    };
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Error inesperado al importar el mazo';
    console.error('Error in importSharedDeck:', err);
    return { success: false, error: 'UNEXPECTED_ERROR', message };
  }
}
