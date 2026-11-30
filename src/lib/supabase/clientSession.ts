'use client';

import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';

export interface ValidClientSession {
  session: Session | null;
  user: User | null;
  accessToken: string | undefined;
}

const REFRESH_MARGIN_MS = 60_000;

/**
 * Obtiene una sesión de cliente válida y un `access_token` fresco.
 * Si el token en localStorage está caducado o a menos de 60s de caducar,
 * solicita `refreshSession()` para evitar falsos `AUTH_REQUIRED` en Server Actions.
 */
export async function getValidClientSession(): Promise<ValidClientSession> {
  try {
    const { data, error } = await supabase.auth.getSession();
    let session = !error ? data.session : null;

    if (!session) {
      return { session: null, user: null, accessToken: undefined };
    }

    const expiresAtMs = typeof session.expires_at === 'number' ? session.expires_at * 1000 : null;
    const isNearExpiry = expiresAtMs !== null && expiresAtMs <= Date.now() + REFRESH_MARGIN_MS;

    if (isNearExpiry || !session.access_token) {
      const { data: refreshedData, error: refreshErr } = await supabase.auth.refreshSession();
      if (!refreshErr && refreshedData.session?.access_token) {
        session = refreshedData.session;
      } else if (expiresAtMs !== null && expiresAtMs <= Date.now()) {
        // Sesión expirada y no renovable: no enviar un JWT caducado al servidor
        return { session: null, user: null, accessToken: undefined };
      }
    }

    return {
      session,
      user: session.user ?? null,
      accessToken: session.access_token || undefined,
    };
  } catch {
    return { session: null, user: null, accessToken: undefined };
  }
}
