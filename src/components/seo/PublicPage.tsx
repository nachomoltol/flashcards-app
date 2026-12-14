import Link from 'next/link';
import type { ReactNode } from 'react';

const PLAY_URL = 'https://play.google.com/store/apps/details?id=com.flashmente.app';
const APP_STORE_URL = 'https://apps.apple.com/es/app/flashmente/id6831512051';

const PAGES = [
  { href: '/convertir-pdf-en-flashcards', label: 'Convertir PDF en flashcards' },
  { href: '/test-desde-pdf', label: 'Hacer test desde PDF' },
  { href: '/oposiciones', label: 'Estudiar oposiciones con tu temario' },
  { href: '/modo-docente', label: 'Modo Docente para profesores' },
];

/** Plantilla de las páginas públicas por caso de uso (solo navegador; nunca dentro de las apps). */
export function PublicPage({
  h1,
  children,
  cta,
  current,
}: {
  h1: string;
  children: ReactNode;
  cta: string;
  current: string;
}) {
  return (
    <div className="min-h-screen bg-white text-neutral-800 dark:bg-neutral-950 dark:text-neutral-200">
      <header className="border-b border-neutral-200 dark:border-neutral-800">
        <div className="max-w-3xl mx-auto px-5 py-4 flex items-center justify-between gap-4">
          <Link href="/" className="flex items-center gap-2 font-bold text-neutral-900 dark:text-white">
            <img src="/icons/icon-192x192.png" alt="" width={32} height={32} className="rounded-lg" />
            <span>Flashmente</span>
          </Link>
          <Link
            href="/login"
            className="text-sm font-medium text-violet-700 dark:text-violet-300 hover:underline"
          >
            Ya tengo cuenta, entrar
          </Link>
        </div>
      </header>

      <main className="max-w-3xl mx-auto px-5 py-10 sm:py-14">
        <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-neutral-900 dark:text-white leading-tight">
          {h1}
        </h1>
        <div className="mt-6 space-y-5 text-base sm:text-lg leading-relaxed">{children}</div>

        <section className="mt-10 rounded-2xl border border-violet-200 dark:border-violet-900/60 bg-violet-50 dark:bg-violet-950/30 p-6">
          <p className="text-base sm:text-lg font-medium text-neutral-900 dark:text-white">{cta}</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link
              href="/signup"
              className="px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-semibold text-sm"
            >
              Crear mi cuenta gratis
            </Link>
            <a
              href={PLAY_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="px-5 py-2.5 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-sm hover:bg-neutral-100 dark:hover:bg-neutral-900"
            >
              Descargar en Google Play
            </a>
            <a
              href={APP_STORE_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="px-5 py-2.5 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-sm hover:bg-neutral-100 dark:hover:bg-neutral-900"
            >
              Descargar en App Store
            </a>
          </div>
        </section>
      </main>

      <footer className="border-t border-neutral-200 dark:border-neutral-800">
        <nav className="max-w-3xl mx-auto px-5 py-6 flex flex-wrap gap-x-5 gap-y-2 text-sm">
          {PAGES.filter((p) => p.href !== current).map((p) => (
            <Link key={p.href} href={p.href} className="text-violet-700 dark:text-violet-300 hover:underline">
              {p.label}
            </Link>
          ))}
          <Link href="/privacidad" className="text-neutral-500 hover:underline">
            Privacidad
          </Link>
        </nav>
      </footer>
    </div>
  );
}
