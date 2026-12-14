import type { Metadata } from 'next';
import { PublicPage } from '@/components/seo/PublicPage';
import { redirectIfInsideApp } from '@/lib/seo/appGuard';

export const metadata: Metadata = {
  title: { absolute: "Estudiar oposiciones con IA: flashcards y simulacros de tu temario | Flashmente" },
  description: "Convierte el temario de tu oposición en flashcards con repetición espaciada y simulacros con nota y penalización por fallo. Gratis para empezar, con anuncios.",
  alternates: { canonical: '/oposiciones' },
  openGraph: {
    type: 'website',
    siteName: 'Flashmente',
    locale: 'es_ES',
    url: '/oposiciones',
    title: "Estudiar oposiciones con IA: flashcards y simulacros de tu temario | Flashmente",
    description: "Convierte el temario de tu oposición en flashcards con repetición espaciada y simulacros con nota y penalización por fallo. Gratis para empezar, con anuncios.",
    images: ['/og-flashmente.jpg'],
  },
  twitter: {
    card: 'summary_large_image',
    title: "Estudiar oposiciones con IA: flashcards y simulacros de tu temario | Flashmente",
    description: "Convierte el temario de tu oposición en flashcards con repetición espaciada y simulacros con nota y penalización por fallo. Gratis para empezar, con anuncios.",
    images: ['/og-flashmente.jpg'],
  },
};

// Página pública para buscadores: solo en navegador, nunca dentro de las apps.
export default async function Page() {
  await redirectIfInsideApp();
  return (
    <PublicPage
      current="/oposiciones"
      h1="Oposiciones: tu temario convertido en flashcards y simulacros"
      cta="Crea tu cuenta gratis en Flashmente, o descárgala en Google Play y en la App Store, y convierte tu primer tema hoy. Ve al grano."
    >
      <p>
        Preparar una oposición es una maratón con temario de cientos de páginas, y la diferencia entre llegar y quedarse por el camino suele estar en cómo repasas, no en cuántas horas miras el PDF. Subrayar no es memorizar, y hacer tarjetas a mano de todo el temario es un trabajo a tiempo completo que compite con el estudio de verdad.
      </p>
      <p>
        Flashmente convierte tu temario oficial (en PDF, Word o fotos de tus apuntes) en flashcards y preguntas tipo test fieles a ese documento, tema a tema y por tandas, sin repetir tarjetas. La repetición espaciada FSRS programa tus repasos para que cada dato vuelva justo antes de que lo olvides: así se construye la memoria a largo plazo que necesita un examen a meses vista.
      </p>
      <p>
        Y cuando toca entrenar el formato, los simulacros reproducen las reglas de tu examen: temporizador, penalización por fallo y nota sobre 10. Sabrás qué temas dominas y cuáles te están costando la plaza, con datos y no con sensaciones. Si fallas una tarjeta, el Tutor Socrático te guía con preguntas para entender por qué, y el Atlas Visual te ayuda a memorizar esquemas y diagramas tapando sus partes.
      </p>
      <p>
        Sin humo: Flashmente no te promete la plaza, porque eso depende de ti y de tu constancia. Lo que sí hace es quitarte el trabajo mecánico para que cada hora de estudio cuente.
      </p>
    </PublicPage>
  );
}
