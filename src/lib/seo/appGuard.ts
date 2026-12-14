import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

// Navegadores internos de redes sociales en Android: también son visores web, pero son visitas
// que llegan desde una bio o un anuncio y sí deben ver la página.
const SOCIAL_IN_APP = /Instagram|FBAN|FBAV|FB_IAB|musical_ly|Bytedance|TikTok|Twitter|Pinterest|Snapchat|Line\/|WhatsApp/i;

/**
 * ¿La petición viene de dentro de una de las apps (Android o iPhone/iPad)?
 * - Android: cabecera X-Requested-With con el id de la app, o visor web («; wv)») que no sea de una red social.
 * - iPhone/iPad: el visor de la app (WKWebView) no lleva «Safari/» en su identificación; Safari, Chrome y
 *   Firefox de iPhone sí (comprobado el 14/12/2026 con la app real de la App Store).
 * Ante cualquier duda o error se responde «sí» (se muestra la app de siempre), nunca al revés.
 * Decide la plataforma, nunca si quien pregunta es Google: el contenido es el mismo para todos.
 */
export async function isInsideApp(): Promise<boolean> {
  try {
    const h = await headers();
    const ua = h.get('user-agent') || '';
    const requestedWith = (h.get('x-requested-with') || '').toLowerCase();
    if (!ua) return true;
    if (requestedWith === 'com.flashmente.app') return true;
    if (/Android/i.test(ua) && /;\s*wv\)/.test(ua) && !SOCIAL_IN_APP.test(ua)) return true;
    if (/AppleWebKit/i.test(ua) && /iPhone|iPad|iPod|Macintosh/i.test(ua) && !/Safari\//.test(ua)) return true;
    return false;
  } catch {
    return true;
  }
}

/** Las páginas públicas (SEO) nunca se muestran dentro de las apps: se va a la pantalla normal de la app. */
export async function redirectIfInsideApp(): Promise<void> {
  if (await isInsideApp()) redirect('/');
}
