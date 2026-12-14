import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

// Navegadores internos de redes sociales: también son visores web de Android, pero son visitas
// que llegan desde una bio o un anuncio y sí deben ver la página.
const SOCIAL_IN_APP = /Instagram|FBAN|FBAV|FB_IAB|musical_ly|Bytedance|TikTok|Twitter|Pinterest|Snapchat|Line\/|WhatsApp/i;

/**
 * Las páginas públicas (SEO) nunca se muestran dentro de la app de Android.
 * La app de Android abre cualquier enlace de flashmente.com, así que si alguien con la app instalada
 * pulsa un resultado de Google, se le lleva a la pantalla normal de la app.
 * (La app de iPhone solo abre enlaces /shared/..., así que nunca llega a estas páginas.)
 * Decide la plataforma, nunca si quien pregunta es Google.
 */
export async function redirectIfInsideApp(): Promise<void> {
  let isApp = false;
  try {
    const h = await headers();
    const ua = h.get('user-agent') || '';
    const requestedWith = (h.get('x-requested-with') || '').toLowerCase();
    if (requestedWith === 'com.flashmente.app') {
      isApp = true;
    } else if (/Android/i.test(ua) && /;\s*wv\)/.test(ua) && !SOCIAL_IN_APP.test(ua)) {
      isApp = true;
    }
  } catch {
    isApp = false;
  }
  if (isApp) redirect('/');
}
