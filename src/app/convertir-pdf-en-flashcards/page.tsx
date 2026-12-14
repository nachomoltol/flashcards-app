import type { Metadata } from 'next';
import { PublicPage } from '@/components/seo/PublicPage';
import { redirectIfInsideApp } from '@/lib/seo/appGuard';

export const metadata: Metadata = {
  title: { absolute: "Convertir PDF en flashcards con IA | Flashmente" },
  description: "Sube tu PDF o apuntes y Flashmente crea flashcards fieles a tu temario, con repetición espaciada para memorizar sin hacer tarjetas a mano. Gratis para empezar.",
  alternates: { canonical: '/convertir-pdf-en-flashcards' },
  openGraph: {
    type: 'website',
    siteName: 'Flashmente',
    locale: 'es_ES',
    url: '/convertir-pdf-en-flashcards',
    title: "Convertir PDF en flashcards con IA | Flashmente",
    description: "Sube tu PDF o apuntes y Flashmente crea flashcards fieles a tu temario, con repetición espaciada para memorizar sin hacer tarjetas a mano. Gratis para empezar.",
    images: ['/og-flashmente.jpg'],
  },
  twitter: {
    card: 'summary_large_image',
    title: "Convertir PDF en flashcards con IA | Flashmente",
    description: "Sube tu PDF o apuntes y Flashmente crea flashcards fieles a tu temario, con repetición espaciada para memorizar sin hacer tarjetas a mano. Gratis para empezar.",
    images: ['/og-flashmente.jpg'],
  },
};

// Página pública para buscadores: solo en navegador, nunca dentro de las apps.
export default async function Page() {
  await redirectIfInsideApp();
  return (
    <PublicPage
      current="/convertir-pdf-en-flashcards"
      h1="Convertir tu PDF en flashcards, sin escribir ni una tarjeta"
      cta="Crea tu cuenta gratis en Flashmente, o descárgala en Google Play y en la App Store, y convierte tu primer PDF hoy. Ve al grano."
    >
      <p>
        Seamos sinceros: el temario en PDF no se estudia solo, y copiar definiciones en tarjetas a mano te come la tarde antes de haber aprendido nada. Flashmente le da la vuelta: subes tu PDF (o tu Word, tus fotos de apuntes o un enlace) y la IA genera las flashcards directamente desde tu documento, fieles a tu temario.
      </p>
      <p>
        Si el PDF es largo, Flashmente trabaja por tandas y recuerda por qué página iba, sin repetir tarjetas, para que puedas ir tema a tema a tu ritmo. Y generar tarjetas es solo la mitad del trabajo: la otra mitad es no olvidarlas, y ahí manda la repetición espaciada FSRS, que te enseña cada tarjeta justo cuando estás a punto de olvidarla.
      </p>
      <p>
        Empieza gratis, con anuncios, y comprueba con tu propio temario si el método te funciona. Y si el examen se te echa encima, el Modo Pánico te hace un repaso intensivo de tus puntos débiles.
      </p>
    </PublicPage>
  );
}
