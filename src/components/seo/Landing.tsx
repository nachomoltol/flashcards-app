import { PublicPage } from './PublicPage';

const STEPS = [
  {
    t: 'Sube tu material.',
    d: 'PDF, Word, fotos de apuntes, enlaces o texto por tema. También puede trabajar con audios y vídeos de tus clases.',
  },
  {
    t: 'Flashmente genera.',
    d: 'Flashcards, preguntas tipo test y simulacros creados desde tu documento, fieles a tu temario, sin inventarse un programa paralelo.',
  },
  {
    t: 'Repasa con cabeza.',
    d: 'La repetición espaciada te enseña cada tarjeta justo antes de que la olvides, y los simulacros te dan tu nota sobre 10 para saber dónde estás.',
  },
];

const FEATURES = [
  {
    t: 'Flashcards desde tu PDF y apuntes.',
    d: 'Cuatro tipos de tarjeta, también para escuchar, generadas por tandas y sin repetirse, aunque el temario tenga cientos de páginas.',
  },
  {
    t: 'Tests y simulacros con nota.',
    d: 'Preguntas teóricas y prácticas, con temporizador, penalización por fallo si tu examen la tiene (−1/3, −1/4 o ninguna) y calificación sobre 10 al terminar.',
  },
  {
    t: 'Repetición espaciada FSRS.',
    d: 'El algoritmo decide cuándo volver a enseñarte cada tarjeta para que se te quede con el mínimo esfuerzo. Memoria a largo plazo, no empollada de una noche.',
  },
  {
    t: 'Modo Pánico.',
    d: '¿Examen mañana? Un repaso intensivo de tus puntos débiles: las tarjetas que fallas vuelven al final de la cola hasta que las dominas todas.',
  },
  {
    t: 'Tutor Socrático y Atlas Visual.',
    d: 'Cuando fallas una tarjeta, el tutor te guía con preguntas hasta que llegas tú a la respuesta, y el Atlas Visual te ayuda a memorizar esquemas y diagramas tapando sus partes.',
  },
  {
    t: 'Modo Docente.',
    d: 'Para profesores: sube el temario en PDF y genera el examen hecho, con respuestas y explicaciones, listo para revisar, retocar dos cositas e imprimir.',
  },
];

const FAQ = [
  {
    q: '¿Cómo convierto un PDF en flashcards?',
    a: 'Sube el PDF a Flashmente y la IA genera las tarjetas a partir de tu documento, fieles a tu temario. Después solo tienes que repasarlas con repetición espaciada.',
  },
  {
    q: '¿Puedo empezar gratis?',
    a: 'Sí: puedes crear tu cuenta y empezar gratis, con anuncios, y comprobar con tu propio temario si el método te funciona.',
  },
  {
    q: '¿Las preguntas salen de mi temario o se las inventa?',
    a: 'Flashmente trabaja sobre tu documento: flashcards, tests y simulacros se generan desde tu PDF o apuntes, no desde un temario genérico de internet.',
  },
  {
    q: '¿Sirve para oposiciones y para profesores?',
    a: 'Sí. Para opositores y estudiantes, simulacros con nota sobre 10 y repaso espaciado; para docentes, el Modo Docente crea exámenes desde el temario en PDF, listos para revisar e imprimir.',
  },
  {
    q: '¿En qué dispositivos funciona?',
    a: 'En Android, en iPhone y desde el navegador en flashmente.com.',
  },
];

const faqJsonLd = {
  '@context': 'https://schema.org',
  '@type': 'FAQPage',
  mainEntity: FAQ.map((f) => ({
    '@type': 'Question',
    name: f.q,
    acceptedAnswer: { '@type': 'Answer', text: f.a },
  })),
};

/** Portada pública (solo navegador sin sesión; nunca dentro de las apps). Sin precios. */
export function Landing() {
  return (
    <PublicPage
      current="/"
      h1="Convierte tu temario en flashcards y tests, sin hacer tarjetas a mano"
      cta="Tu próximo examen no necesita más horas haciendo tarjetas: necesita mejores repasos. Crea tu cuenta gratis en Flashmente, descárgala en Google Play o en la App Store, y sube tu primer PDF hoy. Ve al grano."
    >
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(faqJsonLd) }} />
      <p className="text-lg sm:text-xl text-neutral-600 dark:text-neutral-300">
        Sube tu PDF, tus apuntes o una foto de la pizarra y Flashmente crea flashcards, tests y simulacros fieles a
        tu temario en segundos. Tú estudias; las tarjetas las hace la máquina. Ve al grano.
      </p>
      <div className="flex flex-wrap gap-3 pt-1">
        <a
          href="/signup"
          className="px-5 py-2.5 rounded-xl bg-violet-600 hover:bg-violet-500 text-white font-semibold text-sm"
        >
          Crear mi cuenta gratis
        </a>
        <a
          href="/login"
          className="px-5 py-2.5 rounded-xl border border-neutral-300 dark:border-neutral-700 font-semibold text-sm hover:bg-neutral-100 dark:hover:bg-neutral-900"
        >
          Ya tengo cuenta, entrar
        </a>
      </div>

      <h2 className="pt-6 text-2xl font-bold text-neutral-900 dark:text-white">Estudiar no es hacer tarjetas</h2>
      <p>
        Hay una trampa clásica del estudiante aplicado: pasarse la tarde haciendo tarjetas preciosas, con sus colores
        y su caligrafía, y llegar al examen habiendo estudiado sobre todo… caligrafía. Flashmente existe para saltarse
        esa parte. Le das tu material (el PDF del temario, el Word de los apuntes, fotos, un enlace) y te devuelve el
        estudio ya montado: flashcards para memorizar, tests para comprobar y simulacros para llegar entrenado a la
        hora de la verdad.
      </p>

      <h2 className="pt-6 text-2xl font-bold text-neutral-900 dark:text-white">Cómo funciona, en 3 pasos</h2>
      <ol className="space-y-3 list-decimal pl-6">
        {STEPS.map((s) => (
          <li key={s.t}>
            <strong className="text-neutral-900 dark:text-white">{s.t}</strong> {s.d}
          </li>
        ))}
      </ol>

      <h2 className="pt-6 text-2xl font-bold text-neutral-900 dark:text-white">Lo que hace Flashmente por ti</h2>
      <ul className="space-y-3 list-disc pl-6">
        {FEATURES.map((f) => (
          <li key={f.t}>
            <strong className="text-neutral-900 dark:text-white">{f.t}</strong> {f.d}
          </li>
        ))}
      </ul>

      <h2 className="pt-6 text-2xl font-bold text-neutral-900 dark:text-white">Fiel a tu temario, no a internet</h2>
      <p>
        La diferencia de Flashmente es de dónde salen las preguntas: de tu documento. Si tu profesor examina de su
        PDF, estudias de su PDF. Si tu oposición tiene un temario oficial, tus simulacros salen de ese temario. Nada de
        preguntas genéricas que suenan bien pero no caen nunca.
      </p>

      <h2 className="pt-6 text-2xl font-bold text-neutral-900 dark:text-white">Preguntas frecuentes</h2>
      <div className="space-y-4">
        {FAQ.map((f) => (
          <div key={f.q}>
            <h3 className="font-semibold text-neutral-900 dark:text-white">{f.q}</h3>
            <p className="mt-1">{f.a}</p>
          </div>
        ))}
      </div>
    </PublicPage>
  );
}
