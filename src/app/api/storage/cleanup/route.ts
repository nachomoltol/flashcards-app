import { NextRequest, NextResponse } from 'next/server';
import { deleteDocumentAction } from '@/app/actions/storageCleanup';

export async function POST(req: NextRequest) {
  try {
    let storagePath = '';
    let bodyToken = '';

    // Manejar JSON, FormData o texto plano (para soportar sendBeacon o fetch keepalive)
    const contentType = req.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const body = await req.json().catch(() => ({}));
      storagePath = body.storagePath || '';
      bodyToken = typeof body.accessToken === 'string' ? body.accessToken : '';
    } else if (contentType.includes('multipart/form-data') || contentType.includes('application/x-www-form-urlencoded')) {
      const formData = await req.formData().catch(() => null);
      storagePath = (formData?.get('storagePath') as string) || '';
      bodyToken = (formData?.get('accessToken') as string) || '';
    } else {
      const text = await req.text().catch(() => '');
      try {
        const parsed = JSON.parse(text);
        storagePath = parsed.storagePath || '';
        bodyToken = typeof parsed.accessToken === 'string' ? parsed.accessToken : '';
      } catch {
        storagePath = text.trim();
      }
    }

    if (!storagePath) {
      return NextResponse.json({ ok: false, error: 'storagePath requerido' }, { status: 400 });
    }

    // sendBeacon no permite cabeceras: el token puede venir en el cuerpo
    const bearer = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') || '')?.[1]?.trim();
    const result = await deleteDocumentAction(storagePath, bearer || bodyToken || undefined);
    return NextResponse.json(
      { ok: result.success, error: result.error },
      { status: result.error === 'UNAUTHORIZED' ? 401 : 200 }
    );
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return NextResponse.json({ ok: false, error: message }, { status: 500 });
  }
}

