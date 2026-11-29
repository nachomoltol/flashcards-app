import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';
import { isAdminEmail } from '@/lib/config/whitelist';
import type { Database } from '@/types/database';

export interface ServerAuthContext {
  userId: string | null;
  email?: string;
  isAdmin: boolean;
  db: SupabaseClient<Database>;
}

/**
 * Crea un cliente Supabase para uso exclusivo en Server Actions / rutas de servidor.
 * Prioriza `SUPABASE_SERVICE_ROLE_KEY` cuando está configurada para ejecutar RPCs
 * protegidas tras verificar explícitamente la identidad del usuario.
 */
export function createServerDbClient(accessToken?: string): SupabaseClient<Database> {
  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    'https://placeholder.supabase.co';
  const serviceRoleKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  const anonKey =
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY || 'placeholder-anon-key';

  if (serviceRoleKey) {
    return createClient<Database>(supabaseUrl, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  if (accessToken && accessToken.trim()) {
    return createClient<Database>(supabaseUrl, anonKey, {
      global: {
        headers: {
          Authorization: `Bearer ${accessToken.trim()}`,
        },
      },
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  return supabase;
}

/**
 * Resuelve la identidad autenticada real mediante JWT (`accessToken`) o cookies de sesión.
 * Nunca confía en un `userId` enviado en bruto desde el cliente.
 */
export async function resolveServerAuthContext(
  accessToken?: string
): Promise<ServerAuthContext> {
  const cleanToken = typeof accessToken === 'string' && accessToken.trim() ? accessToken.trim() : undefined;
  let userId: string | null = null;
  let email: string | undefined;

  if (cleanToken) {
    try {
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser(cleanToken);
      if (!error && user?.id) {
        userId = user.id;
        email = user.email ?? undefined;
      }
    } catch {
      // Silencioso; probar sesión por cookie
    }
  }

  if (!userId) {
    try {
      const {
        data: { user },
        error,
      } = await supabase.auth.getUser();
      if (!error && user?.id) {
        userId = user.id;
        email = user.email ?? undefined;
      }
    } catch {
      // Silencioso
    }
  }

  const db = createServerDbClient(cleanToken);

  if (userId && !email) {
    try {
      const { data: profile } = await db
        .from('profiles')
        .select('email')
        .eq('id', userId)
        .maybeSingle();
      if (profile?.email) {
        email = profile.email;
      }
    } catch {
      // Silencioso
    }
  }

  return {
    userId,
    email,
    isAdmin: isAdminEmail(email),
    db,
  };
}
