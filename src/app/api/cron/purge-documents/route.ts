import { NextRequest, NextResponse } from 'next/server';
import { purgeExpiredDocumentsAction } from '@/app/actions/storageCleanup';

// Borrado automático de seguridad: elimina del almacenamiento los documentos y
// grabaciones con más de 2 horas, aunque nadie abra la pantalla de subida.
// Vercel lo llama a diario (ver vercel.json). Si existe CRON_SECRET, se exige.
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (secret && req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'No autorizado' }, { status: 401 });
  }

  const result = await purgeExpiredDocumentsAction(2);
  if (!result.success) {
    return NextResponse.json({ success: false, error: result.error }, { status: 500 });
  }
  return NextResponse.json({ success: true, purged: result.purgedCount });
}
