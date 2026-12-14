import type { Metadata } from 'next';
import { PublicPage } from '@/components/seo/PublicPage';
import { redirectIfInsideApp } from '@/lib/seo/appGuard';

export const metadata: Metadata = {
  title: { absolute: "Hacer test y simulacros desde tu PDF con IA | Flashmente" },
  description: "Genera preguntas tipo test y simulacros con nota sobre 10 desde tu PDF o apuntes, fieles a tu temario y con penalización por fallo. Gratis para empezar.",
  alternates: { canonical: '/test-desde-pdf' },
  openGraph: {
    type: 'website',
    siteName: 'Flashmente',
    locale: 'es_ES',
    url: '/test-desde-pdf',
    title: "Hacer test y simulacros desde tu PDF con IA | Flashmente",
    description: "Genera preguntas tipo test y simulacros con nota sobre 10 desde tu PDF o apuntes, fieles a tu temario y con penalización por fallo. Gratis para empezar.",
    images: ['/og-flashmente.jpg'],
  },
  twitter: {
    card: 'summary_large_image',
    title: "Hacer test y simulacros desde tu PDF con IA | Flashmente",
    description: "Genera preguntas tipo test y simulacros con nota sobre 10 desde tu PDF o apuntes, fieles a tu temario y con penalización por fallo. Gratis para empezar.",
    images: ['/og-flashmente.jpg'],
  },
};

// Página pública para buscadores: solo en navegador, nunca dentro de las apps.
export default async function Page() {
  await redirectIfInsideApp();
  return (
    <PublicPage
      current="/test-desde-pdf"
      h1="Tests y simulacros desde tu PDF, como el examen de verdad"
      cta="Crea tu cuenta gratis en Flashmente, o descárgala en Google Play y en la App Store, y haz tu primer simulacro desde tu PDF esta misma tarde."
    >
      <p>
        Estudiar leyendo y subrayando tiene un problema: te da la sensación de saberlo todo hasta que te ponen el examen delante. La manera de saber si lo sabes es que te pregunten, y para eso están los tests. El problema es que hacerte tú las preguntas es trampa: siempre preguntas lo que ya sabes.
      </p>
      <p>
        Flashmente genera preguntas tipo test directamente desde tu PDF o tus apuntes, fieles a tu temario, teóricas y prácticas, con sus respuestas y explicaciones. Y cuando quieras entrenar en serio, montas un simulacro completo: temporizador, penalización por fallo igual que en tu examen (−1/3, −1/4 o ninguna) y nota sobre 10 al terminar, para llegar a la hora de la verdad sabiendo exactamente dónde estás.
      </p>
      <p>
        Al terminar el simulacro puedes machacar tus fallos en el Modo Pánico hasta dominarlos, y seguir repasando el mazo con repetición espaciada. Es el círculo completo: preguntas de tu temario, nota realista y repaso de lo que peor llevas.
      </p>
    </PublicPage>
  );
}
