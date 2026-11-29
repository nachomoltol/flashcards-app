'use server';

import { isTestDevice } from '@/lib/config/whitelist';
import { createServerDbClient, resolveServerAuthContext } from '@/lib/supabase/serverAuth';
import type { CardFormat } from '@/types/database';

export interface SharedDeckPreviewCard {
  id: string;
  front: string;
  back: string;
  card_format: CardFormat;
  card_type?: string;
}

export interface SharedDeckPreviewData {
  id: string;
  title: string;
  description: string | null;
  color: string | null;
  is_public: boolean;
  share_id: string;
  created_at: string;
  cardsCount: number;
  previewCards: SharedDeckPreviewCard[];
}

export interface GetSharedDeckPreviewResult {
  found: boolean;
  deck?: SharedDeckPreviewData;
  error?: string;
}

export interface ShareImportQuotaStatus {
  success: boolean;
  tier: 'free' | 'pro' | 'vip' | 'admin';
  isPro: boolean;
  isAdmin: boolean;
  shareLimit: number;
  importLimit: number;
  sharesCount: number;
  shareCredits: number;
  importsCount: number;
  importCredits: number;
  remainingShares: number;
  remainingImports: number;
  deviceShareLimitReached: boolean;
  deviceImportLimitReached: boolean;
  error?: string;
}

export interface ActivateDeckShareResult {
  success: boolean;
  shareId?: string;
  isPublic?: boolean;
  alreadyPublic?: boolean;
  sharesCount?: number;
  shareLimit?: number;
  error?: string;
  message?: string;
}

export interface RevokeDeckShareResult {
  success: boolean;
  isPublic?: boolean;
  error?: string;
  message?: string;
}

export interface ClaimShareImportAdCreditResult {
  success: boolean;
  credits?: number;
  count?: number;
  isPro?: boolean;
  error?: string;
  message?: string;
}

/**
 * Obtiene la vista previa segura de un mazo compartido mediante `share_id` exacto.
 * Devuelve únicamente metadatos públicos, conteo total y como máximo 3 tarjetas de muestra
 * (nunca expone el listado completo de tarjetas en la respuesta de red).
 */
export async function getSharedDeckPreviewAction(
  shareId: string
): Promise<GetSharedDeckPreviewResult> {
  const cleanShareId = shareId?.trim();
  if (!cleanShareId) {
    return { found: false };
  }

  try {
    const db = createServerDbClient();
    const { data: rpcData, error: rpcErr } = await db.rpc('get_shared_deck_preview', {
      p_share_id: cleanShareId,
    });

    if (!rpcErr && rpcData && typeof rpcData === 'object') {
      const parsed = rpcData as {
        found?: boolean;
        deck?: {
          id: string;
          title: string;
          description: string | null;
          color: string | null;
          is_public: boolean;
          share_id: string;
          created_at: string;
        };
        cards_count?: number;
        preview_cards?: SharedDeckPreviewCard[];
      };

      if (!parsed.found || !parsed.deck) {
        return { found: false };
      }

      return {
        found: true,
        deck: {
          ...parsed.deck,
          cardsCount: typeof parsed.cards_count === 'number' ? parsed.cards_count : 0,
          previewCards: Array.isArray(parsed.preview_cards) ? parsed.preview_cards.slice(0, 3) : [],
        },
      };
    }

    // Fallback acotado (p. ej. antes de aplicar la migración): máximo 3 tarjetas y conteo
    const { data: deckRow, error: deckErr } = await db
      .from('decks')
      .select('id, title, description, color, is_public, share_id, created_at')
      .eq('share_id', cleanShareId)
      .eq('is_public', true)
      .maybeSingle();

    if (deckErr || !deckRow) {
      return { found: false };
    }

    const [{ count }, { data: sampleCards }] = await Promise.all([
      db.from('cards').select('id', { count: 'exact', head: true }).eq('deck_id', deckRow.id),
      db
        .from('cards')
        .select('id, front, back, card_format, card_type')
        .eq('deck_id', deckRow.id)
        .order('created_at', { ascending: true })
        .limit(3),
    ]);

    return {
      found: true,
      deck: {
        id: deckRow.id,
        title: deckRow.title,
        description: deckRow.description,
        color: deckRow.color,
        is_public: deckRow.is_public,
        share_id: deckRow.share_id || cleanShareId,
        created_at: deckRow.created_at,
        cardsCount: typeof count === 'number' ? count : 0,
        previewCards: ((sampleCards || []) as SharedDeckPreviewCard[]).slice(0, 3),
      },
    };
  } catch (err) {
    console.error('[getSharedDeckPreviewAction] Error:', err);
    return { found: false, error: 'UNEXPECTED_ERROR' };
  }
}

/**
 * Consulta la cuota mensual independiente de Compartir e Importar para el usuario autenticado.
 * Free: 3/mes (con vídeo). PRO/VIP: 10/mes (sin vídeo). Nunca consume la cuota de 20 generaciones.
 */
export async function getShareImportQuotaAction(
  accessToken?: string,
  deviceId?: string
): Promise<ShareImportQuotaStatus> {
  const fallback: ShareImportQuotaStatus = {
    success: false,
    tier: 'free',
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
  };

  try {
    const auth = await resolveServerAuthContext(accessToken);
    if (!auth.userId) {
      return { ...fallback, error: 'AUTH_REQUIRED' };
    }

    const cleanDeviceId = deviceId?.trim() || null;
    const { data, error } = await auth.db.rpc('get_share_import_quota', {
      p_user_id: auth.userId,
      p_device_id: cleanDeviceId,
      p_is_admin_email: auth.isAdmin,
      p_is_test_device: isTestDevice(cleanDeviceId),
    });

    if (error || !data || typeof data !== 'object') {
      console.error('[getShareImportQuotaAction] Error RPC:', error);
      return {
        ...fallback,
        error: error?.code === 'PGRST202' ? 'MIGRATION_REQUIRED' : 'DATABASE_ERROR',
      };
    }

    const res = data as {
      success?: boolean;
      error?: string;
      tier?: 'free' | 'pro' | 'vip' | 'admin';
      is_pro?: boolean;
      is_admin?: boolean;
      share_limit?: number;
      import_limit?: number;
      shares_count?: number;
      share_credits?: number;
      imports_count?: number;
      import_credits?: number;
      remaining_shares?: number;
      remaining_imports?: number;
      device_share_limit_reached?: boolean;
      device_import_limit_reached?: boolean;
    };

    if (!res.success) {
      return { ...fallback, error: res.error || 'QUOTA_ERROR' };
    }

    return {
      success: true,
      tier: res.tier || 'free',
      isPro: Boolean(res.is_pro),
      isAdmin: Boolean(res.is_admin),
      shareLimit: res.share_limit ?? 3,
      importLimit: res.import_limit ?? 3,
      sharesCount: res.shares_count ?? 0,
      shareCredits: res.share_credits ?? 0,
      importsCount: res.imports_count ?? 0,
      importCredits: res.import_credits ?? 0,
      remainingShares: res.remaining_shares ?? 0,
      remainingImports: res.remaining_imports ?? 0,
      deviceShareLimitReached: Boolean(res.device_share_limit_reached),
      deviceImportLimitReached: Boolean(res.device_import_limit_reached),
    };
  } catch (err) {
    console.error('[getShareImportQuotaAction] Error inesperado:', err);
    return { ...fallback, error: 'UNEXPECTED_ERROR' };
  }
}

/**
 * Acredita +1 crédito por vídeo bonificado AdMob para Compartir ('share') o Importar ('import')
 * en la app móvil nativa (Free, tope 3/mes por cuenta y dispositivo).
 */
export async function claimShareImportAdCreditAction(
  action: 'share' | 'import',
  accessToken?: string,
  platformProof?: { isNative?: boolean; platform?: string },
  deviceId?: string
): Promise<ClaimShareImportAdCreditResult> {
  if (action !== 'share' && action !== 'import') {
    return { success: false, error: 'INVALID_ACTION' };
  }

  try {
    const auth = await resolveServerAuthContext(accessToken);
    if (!auth.userId) {
      return { success: false, error: 'AUTH_REQUIRED' };
    }

    if (!platformProof?.isNative) {
      return {
        success: false,
        error: 'NATIVE_REQUIRED',
        message: 'Los anuncios bonificados solo están disponibles dentro de la app móvil nativa (Android / iOS).',
      };
    }

    const cleanDeviceId = deviceId?.trim() || null;
    const { data, error } = await auth.db.rpc('claim_share_import_ad_credit', {
      p_user_id: auth.userId,
      p_action: action,
      p_device_id: cleanDeviceId,
      p_is_admin_email: auth.isAdmin,
      p_is_test_device: isTestDevice(cleanDeviceId),
    });

    if (error || !data || typeof data !== 'object') {
      console.error('[claimShareImportAdCreditAction] Error RPC:', error);
      return {
        success: false,
        error: error?.code === 'PGRST202' ? 'MIGRATION_REQUIRED' : 'DATABASE_ERROR',
      };
    }

    const res = data as {
      success?: boolean;
      error?: string;
      message?: string;
      credits?: number;
      count?: number;
      is_pro?: boolean;
    };

    if (!res.success) {
      return {
        success: false,
        error: res.error || 'CLAIM_FAILED',
        message: res.message,
      };
    }

    return {
      success: true,
      credits: res.credits ?? 1,
      count: res.count ?? 0,
      isPro: Boolean(res.is_pro),
    };
  } catch (err) {
    console.error('[claimShareImportAdCreditAction] Error inesperado:', err);
    return { success: false, error: 'UNEXPECTED_ERROR' };
  }
}

/**
 * Activa el enlace compartido público de un mazo respetando las cuotas mensuales (3/mes Free + vídeo, 10/mes PRO).
 */
export async function activateDeckShareAction(
  deckId: string,
  accessToken?: string,
  deviceId?: string
): Promise<ActivateDeckShareResult> {
  const cleanDeckId = deckId?.trim();
  if (!cleanDeckId) {
    return { success: false, error: 'INVALID_DECK' };
  }

  try {
    const auth = await resolveServerAuthContext(accessToken);
    if (!auth.userId) {
      return { success: false, error: 'AUTH_REQUIRED' };
    }

    const cleanDeviceId = deviceId?.trim() || null;
    const { data, error } = await auth.db.rpc('activate_deck_share', {
      p_deck_id: cleanDeckId,
      p_user_id: auth.userId,
      p_device_id: cleanDeviceId,
      p_is_admin_email: auth.isAdmin,
      p_is_test_device: isTestDevice(cleanDeviceId),
    });

    if (error || !data || typeof data !== 'object') {
      console.error('[activateDeckShareAction] Error RPC:', error);
      return {
        success: false,
        error: error?.code === 'PGRST202' ? 'MIGRATION_REQUIRED' : 'DATABASE_ERROR',
      };
    }

    const res = data as {
      success?: boolean;
      error?: string;
      message?: string;
      share_id?: string;
      is_public?: boolean;
      already_public?: boolean;
      shares_count?: number;
      share_limit?: number;
    };

    if (!res.success || !res.share_id) {
      return {
        success: false,
        error: res.error || 'SHARE_FAILED',
        message: res.message,
        sharesCount: res.shares_count,
        shareLimit: res.share_limit,
      };
    }

    return {
      success: true,
      shareId: res.share_id,
      isPublic: Boolean(res.is_public),
      alreadyPublic: Boolean(res.already_public),
      sharesCount: res.shares_count,
      shareLimit: res.share_limit,
    };
  } catch (err) {
    console.error('[activateDeckShareAction] Error inesperado:', err);
    return { success: false, error: 'UNEXPECTED_ERROR' };
  }
}

/**
 * Revoca / desactiva el enlace público de un mazo (`is_public = false`) sin consumir cuota.
 */
export async function revokeDeckShareAction(
  deckId: string,
  accessToken?: string
): Promise<RevokeDeckShareResult> {
  const cleanDeckId = deckId?.trim();
  if (!cleanDeckId) {
    return { success: false, error: 'INVALID_DECK' };
  }

  try {
    const auth = await resolveServerAuthContext(accessToken);
    if (!auth.userId) {
      return { success: false, error: 'AUTH_REQUIRED' };
    }

    const { data, error } = await auth.db.rpc('revoke_deck_share', {
      p_deck_id: cleanDeckId,
      p_user_id: auth.userId,
    });

    if (!error && data && typeof data === 'object') {
      const res = data as { success?: boolean; is_public?: boolean; error?: string };
      if (!res.success) {
        return { success: false, error: res.error || 'REVOKE_FAILED' };
      }
      return { success: true, isPublic: Boolean(res.is_public) };
    }

    // Fallback seguro verificando propiedad exacta del usuario autenticado
    if (error?.code === 'PGRST202') {
      const { error: updateErr } = await auth.db
        .from('decks')
        .update({ is_public: false, updated_at: new Date().toISOString() })
        .eq('id', cleanDeckId)
        .eq('user_id', auth.userId);

      if (updateErr) {
        return { success: false, error: 'REVOKE_FAILED' };
      }
      return { success: true, isPublic: false };
    }

    return { success: false, error: 'REVOKE_FAILED' };
  } catch (err) {
    console.error('[revokeDeckShareAction] Error inesperado:', err);
    return { success: false, error: 'UNEXPECTED_ERROR' };
  }
}
