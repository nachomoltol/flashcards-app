/**
 * Etiqueta interna que el generador añade a la descripción de un mazo docente:
 * «[Modo Docente • formato • edad]» (o el formato antiguo «[Modo Docente] Formato: x • Audiencia: y»).
 * Sirve para la hoja de examen; en pantalla se muestra solo el texto que escribió el usuario.
 */
export const DOCENTE_TAG_REGEX =
  /\[\s*Modo Docente\s*(?:\]\s*Formato:\s*([a-z_]+)\s*•\s*Audiencia:\s*([0-9a-z_+-]+)|•\s*([a-z_]+)\s*•\s*([0-9a-z_+-]+)\s*\])/i;

export function parseDocenteTag(description?: string | null): {
  cleanDescription: string;
  format?: string;
  audience?: string;
} {
  const raw = description || '';
  const match = raw.match(DOCENTE_TAG_REGEX);
  if (!match) return { cleanDescription: raw.trim() };
  return {
    cleanDescription: raw.replace(match[0], '').replace(/\s{2,}/g, ' ').trim(),
    format: (match[1] || match[3] || '').toLowerCase() || undefined,
    audience: (match[2] || match[4] || '').toLowerCase() || undefined,
  };
}

/** Descripción del mazo sin la etiqueta interna del modo docente. */
export function visibleDeckDescription(description?: string | null): string {
  return parseDocenteTag(description).cleanDescription;
}
