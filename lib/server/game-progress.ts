import 'server-only';

import { Client, Query, TablesDB, type Models } from 'node-appwrite';
import { appwriteConfig } from '@/lib/appwrite';
import { getLearnModuleBySlug } from '@/lib/learn';
import { LevelQuizError, verifyQuizStudent } from '@/lib/server/level-quiz';
import { createActivityRowId, createScoredActivity, StudentActivityError } from '@/lib/server/student-activity';

const topicsTableId = 'topics';
const supportedGameIds = new Set([
  'drop_catcher',
  'memory_flip',
  'locker',
  'quick',
  'matcher',
  'lightning',
  'detective',
  '3d',
  '2d',
  'patent-lab',
  'secret-vault',
  'brand-city',
  'great-ip-mystery',
  'originality-academy',
  'creator-studio',
]);

type TopicRow = Models.Row & {
  title?: string;
  slug?: string;
  is_published?: boolean;
};

type GameAttemptRow = Models.Row & {
  user_id: string;
  topic_id: string;
  score: number;
  total_questions: number;
  completed_at: string;
  status: string;
  responses?: string;
};

export class GameProgressError extends Error {
  statusCode: 400 | 401 | 403 | 404 | 500;

  constructor(message: string, statusCode: GameProgressError['statusCode']) {
    super(message);
    this.name = 'GameProgressError';
    this.statusCode = statusCode;
  }
}

function getErrorCode(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

function getDatabase() {
  const apiKey = process.env.APPWRITE_QUIZ_API_KEY?.trim();
  if (!appwriteConfig.endpoint || !appwriteConfig.projectId || !appwriteConfig.databaseId || !apiKey) {
    throw new GameProgressError('Game progress is not configured.', 500);
  }
  return {
    databaseId: appwriteConfig.databaseId,
    tables: new TablesDB(new Client().setEndpoint(appwriteConfig.endpoint).setProject(appwriteConfig.projectId).setKey(apiKey)),
  };
}

async function getTopic(topicKey: string) {
  const learnModule = getLearnModuleBySlug(topicKey);
  if (!learnModule) throw new GameProgressError('Choose a valid learning topic for this game.', 400);
  const { databaseId, tables } = getDatabase();
  let rows: TopicRow[];
  try {
    rows = (await tables.listRows<TopicRow>({
      databaseId,
      tableId: topicsTableId,
      queries: [Query.equal('is_published', true), Query.limit(100)],
    })).rows;
  } catch {
    throw new GameProgressError('Unable to verify the game learning topic.', 500);
  }
  const topic = rows.find((row) =>
    row.is_published === true &&
    getLearnModuleBySlug(row.slug ?? row.title ?? '')?.key === learnModule.key,
  );
  if (!topic) throw new GameProgressError('This learning topic is not available.', 404);
  return { learnModule, topic };
}

export async function saveGameCompletion({
  jwt,
  completionId,
  gameId,
  topicKey,
  score,
}: {
  jwt: string;
  completionId: string;
  gameId: string;
  topicKey: string;
  score: number;
}) {
  if (!completionId.trim() || completionId.length > 128) {
    throw new GameProgressError('A valid game completion ID is required.', 400);
  }
  if (!supportedGameIds.has(gameId)) {
    throw new GameProgressError('Choose a valid game.', 400);
  }
  if (!Number.isInteger(score) || score < 0 || score > 1000) {
    throw new GameProgressError('The completed game score is invalid.', 400);
  }

  let user: Models.User<Models.Preferences>;
  try {
    user = await verifyQuizStudent(jwt);
  } catch (error) {
    if (error instanceof LevelQuizError && (error.statusCode === 401 || error.statusCode === 403)) {
      throw new GameProgressError(error.message, error.statusCode);
    }
    throw new GameProgressError('Unable to verify student access.', 500);
  }

  const { databaseId, tables } = getDatabase();
  const { learnModule, topic } = await getTopic(topicKey);
  const completedAt = new Date().toISOString();
  try {
    const { attempt } = await createScoredActivity<GameAttemptRow>({
      tables,
      databaseId,
      userId: user.$id,
      topicId: topic.$id,
      rowId: createActivityRowId(user.$id, `game:${completionId}:${gameId}:${learnModule.slug}`),
      data: {
        user_id: user.$id,
        topic_id: topic.$id,
        score,
        total_questions: 0,
        completed_at: completedAt,
        status: 'completed',
        responses: JSON.stringify({
          version: 1,
          kind: 'game',
          gameId,
          topicKey: learnModule.slug,
          xpAwarded: score,
        }),
      },
      score,
      totalQuestions: 0,
      completedAt,
      trackTopicProgress: false,
    });
    return {
      attemptId: attempt.$id,
      gameId,
      topicId: topic.$id,
      score: attempt.score,
      completedAt: attempt.completed_at,
    };
  } catch (error) {
    if (error instanceof StudentActivityError) throw new GameProgressError(error.message, 500);
    if (getErrorCode(error) === 401 || getErrorCode(error) === 403) {
      throw new GameProgressError('The game result could not be saved with the current Appwrite permissions.', 500);
    }
    throw new GameProgressError('Unable to save the completed game result.', 500);
  }
}
