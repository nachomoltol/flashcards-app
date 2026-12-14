import type { Metadata } from 'next';
import { PublicPage } from '@/components/seo/PublicPage';
import { redirectIfInsideApp } from '@/lib/seo/appGuard';

export const metadata: Metadata = {
  title: { absolute: "Crear exámenes desde tu temario en PDF | Modo Docente de Flashmente" },
  description: "Sube tu temario en PDF y el Modo Docente de Flashmente genera el examen con respuestas y explicaciones, listo para revisar e imprimir. Gratis para empezar.",
  alternates: { canonical: '/modo-docente' },
  openGraph: {
    type: 'website',
    siteName: 'Flashmente',
    locale: 'es_ES',
    url: '/modo-docente',
    title: "Crear exámenes desde tu temario en PDF | Modo Docente de Flashmente",
    description: "Sube tu temario en PDF y el Modo Docente de Flashmente genera el examen con respuestas y explicaciones, listo para revisar e imprimir. Gratis para empezar.",
    images: ['/og-flashmente.jpg'],
  },
  twitter: {
    card: 'summary_large_image',
    title: "Crear exámenes desde tu temario en PDF | Modo Docente de Flashmente",
    description: "Sube tu temario en PDF y el Modo Docente de Flashmente genera el examen con respuestas y explicaciones, listo para revisar e imprimir. Gratis para empezar.",
    images: ['/og-flashmente.jpg'],
  },
};

// Página pública para buscadores: solo en navegador, nunca dentro de las apps.
export default async function Page() {
  await redirectIfInsideApp();
  return (
    <PublicPage
      current="/modo-docente"
      h1="Profe, tu domingo no nació para montar exámenes en Word"
      cta="Entra en flashmente.com o descarga Flashmente en Google Play y la App Store, sube tu temario y recupera tu domingo."
    >
      <p>
        Conoces el ritual: domingo por la tarde, el temario en una ventana, un documento en blanco en la otra, y tú inventando veinte preguntas que suenen a examen, con sus respuestas, sus distractores creíbles y su clave de corrección. Dos horas después tienes un examen… y el domingo, perdido.
      </p>
      <p>
        El Modo Docente de Flashmente le da la vuelta al ritual. Subes tu temario en PDF y Flashmente genera el examen hecho: preguntas fieles a tu documento, con respuestas y explicaciones, en varios formatos y listo para exportar en PDF con su solucionario. Tú solo revisas, retocas dos cositas a tu gusto y a imprimir. La tarde, para ti.
      </p>
      <p>
        Como las preguntas nacen de tu material, examinas de lo que has dado en clase, no de un banco genérico que no se parece a tus apuntes. Y si quieres variar entre grupos o convocatorias, generas otra versión en un momento en vez de reescribir el examen entero a mano.
      </p>
    </PublicPage>
  );
}
