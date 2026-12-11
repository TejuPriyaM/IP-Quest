import { NextResponse } from 'next/server';
import { GameProgressError, saveGameCompletion } from '@/lib/server/game-progress';

function getBearerToken(request: Request) {
  return request.headers.get('authorization')?.match(/^Bearer ([^\s]+)$/i)?.[1] ?? null;
}

export async function POST(request: Request) {
  const jwt = getBearerToken(request);
  if (!jwt) return NextResponse.json({ error: 'Authentication is required.' }, { status: 401 });

  let body: Record<string, unknown>;
  try {
    const parsed: unknown = await request.json();
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
      return NextResponse.json({ error: 'Invalid game completion.' }, { status: 400 });
    }
    body = parsed as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: 'Invalid game completion.' }, { status: 400 });
  }

  if (
    typeof body.completionId !== 'string' ||
    typeof body.gameId !== 'string' ||
    typeof body.topicKey !== 'string' ||
    typeof body.score !== 'number'
  ) {
    return NextResponse.json({ error: 'A completion ID, game, topic, and score are required.' }, { status: 400 });
  }

  try {
    return NextResponse.json(await saveGameCompletion({
      jwt,
      completionId: body.completionId,
      gameId: body.gameId,
      topicKey: body.topicKey,
      score: body.score,
    }));
  } catch (error) {
    if (error instanceof GameProgressError) {
      return NextResponse.json({ error: error.message }, { status: error.statusCode });
    }
    return NextResponse.json({ error: 'Unable to save the completed game result.' }, { status: 500 });
  }
}
