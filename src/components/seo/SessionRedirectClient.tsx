'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';

/**
 * Complemento de SessionRedirect para cuando se llega a la portada SIN recargar la página
 * (tras entrar con usuario y contraseña, al pulsar el logo, al cerrar un aviso, etc.).
 * En esos casos Next.js no vuelve a ejecutar el script en línea, así que aquí se comprueba la sesión
 * con Supabase y, si la hay, se entra a los mazos. Sin sesión (visitantes y Google) no hace nada.
 */
export function SessionRedirectClient() {
  const router = useRouter();

  useEffect(() => {
    let cancelled = false;
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!cancelled && data?.session?.user) router.replace('/decks');
      })
      .catch(() => {
        // Sin sesión legible: se queda la portada pública.
      });
    return () => {
      cancelled = true;
    };
  }, [router]);

  return null;
}
