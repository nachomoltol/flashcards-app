import type { CardFormat } from './database';

export type { CardFormat };

export interface GeneratedCard {
  id?: string;
  generation_index?: number;
  relevance_tier?: 'A_core' | 'B_exam_detail' | 'C_trivial_filler' | string;
  front: string;
  back: string;
  cardFormat: CardFormat;
  cardType?: string;
  options?: string[];
  question?: string;
  justification?: string;
  correct_option_index?: number;
}

export interface GenerateCardsResult {
  success: boolean;
  cards?: GeneratedCard[];
  core_exhausted?: boolean;
  isRefunded?: boolean;
  error?: string;
  nextCursorPage?: number;
  startCursorPage?: number;
  rangeCompleted?: boolean;
  message?: string;
  /**
   * Motivo de una parada anticipada: 'time_budget' (se entregó lo que había para no superar
   * el tiempo máximo) o 'page_failed' (la IA no pudo leer una página tras reintentar).
   * En ambos casos nextCursorPage apunta a la primera página NO procesada.
   */
  stopReason?: 'time_budget' | 'page_failed';
  /** Vídeos de YouTube por tramos: segundo donde empieza el siguiente lote (null = vídeo terminado). */
  nextVideoStartSeconds?: number | null;
  videoDurationSeconds?: number;
  /** Fotos de apuntes: foto (desde 0) donde sigue el siguiente lote, o null si se han visto todas */
  nextPhotoIndex?: number | null;
  /** Fotos: tarjetas de la foto nextPhotoIndex ya entregadas (se cortó al llegar al tope) */
  nextPhotoCardSkip?: number;
  totalPhotos?: number;
}

export type DocenteFormat =
  | 'mixed_test'
  | 'multiple_choice'
  | 'true_false'
  | 'cloze'
  | 'basic'
  | 'open_cases';
export type TargetAudience = '9-11_years' | '12-14_years' | '15-17_years' | 'university_plus' | 'auto';

export interface MultimodalDocumentInput {
  deckId?: string;
  userId?: string;
  accessToken?: string;
  storagePath: string;
  signedUrl?: string;
  mimeType: string;
  fileName?: string;
  customPrompt?: string;
  focusInstruction?: string;
  cardFormat?: CardFormat;
  cardCount?: number;
  existingQuestions?: string[];
  pageStart?: number;
  pageEnd?: number;
  pageRange?: string;
  cursorPage?: number;
  /** Audio/vídeo subido: segundo desde el que sigue este lote (recorrido por tramos) */
  mediaStartSeconds?: number;
  /** Audio/vídeo subido: duración leída en el navegador (segundos) */
  mediaDurationSeconds?: number;
  language?: string;
  coreExhaustedPrevious?: boolean;
  isExhaustiveMode?: boolean;
  isPracticalMode?: boolean;
  pedagogicalMode?: 'academic' | 'didactic';
  docenteFormat?: DocenteFormat;
  targetAudience?: TargetAudience;
  deviceId?: string;
}

export interface UrlCardInput {
  url: string;
  deckId?: string;
  userId?: string;
  accessToken?: string;
  customPrompt?: string;
  focusInstruction?: string;
  cardFormat?: CardFormat;
  cardCount?: number;
  existingQuestions?: string[];
  language?: string;
  coreExhaustedPrevious?: boolean;
  isPracticalMode?: boolean;
  pedagogicalMode?: 'academic' | 'didactic';
  docenteFormat?: DocenteFormat;
  targetAudience?: TargetAudience;
  deviceId?: string;
  /** Vídeos de YouTube: segundo desde el que sigue este lote. */
  videoStartSeconds?: number;
}

export interface NoteImageInput {
  order: number;
  mimeType: 'image/jpeg' | 'image/webp' | 'image/png';
  base64Data: string;
}

export interface HandwrittenNotesInput {
  deckId: string;
  userId?: string;
  accessToken?: string;
  deviceId?: string;
  images: NoteImageInput[];
  cardFormat?: CardFormat;
  cardCount?: number;
  customPrompt?: string;
  focusInstruction?: string;
  language?: string;
  isPracticalMode?: boolean;
  pedagogicalMode?: 'academic' | 'didactic';
  docenteFormat?: DocenteFormat;
  targetAudience?: TargetAudience;
  /** Foto (empezando en 0) desde la que sigue este lote */
  photoStartIndex?: number;
  /** Cubrir todo el texto: una tarjeta por cada dato de cada foto (se para en la cantidad pedida) */
  exhaustive?: boolean;
  /** Tarjetas de la primera foto que ya se entregaron en la generación anterior */
  photoCardSkip?: number;
}


