import type { Metadata } from 'next';
import { RootEntry } from '@/components/home/RootEntry';

export const metadata: Metadata = {
  alternates: { canonical: 'https://www.flashmente.com/' },
};

// Datos estructurados para buscadores. Sin precios ni valoraciones: solo qué es Flashmente y dónde descargarla.
const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'SoftwareApplication',
  name: 'Flashmente',
  operatingSystem: 'Android, iOS, Web',
  applicationCategory: 'EducationalApplication',
  url: 'https://www.flashmente.com/',
  description:
    'Aplicación de estudio con IA que convierte PDF, Word, fotos, enlaces y apuntes en flashcards, tests y simulacros fieles al temario, con repetición espaciada FSRS.',
  inLanguage: 'es',
  sameAs: [
    'https://play.google.com/store/apps/details?id=com.flashmente.app',
    'https://apps.apple.com/es/app/flashmente/id6831512051',
  ],
};

export default function RootEntryPage() {
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }}
      />
      <RootEntry />
    </>
  );
}
