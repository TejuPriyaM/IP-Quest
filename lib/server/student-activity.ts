import 'server-only';

import { createHash } from 'node:crypto';
import { Query, type Models, type TablesDB } from 'node-appwrite';

const profilesTableId = 'profiles';
const progressTableId = 'progress';

type StudentProgressRow = Models.Row & {
  user_id?: string;
  topic_id?: string;
  completion_percentage?: number;
  best_score?: number;
  last_accessed_at?: string;
};

type StudentProfileRow = Models.Row & {
  user_id?: string;
  role?: string;
  total_points?: number;
};

type ActivityRowData<Row extends Models.Row> = Row extends Models.DefaultRow
  ? Partial<Row> & Record<string, any>
  : Partial<Row> & Omit<Row, keyof Models.Row>;

type ActivityUpdateData<Row extends Models.Row> = Row extends Models.DefaultRow
  ? Partial<Row> & Record<string, any>
  : Partial<Row> & Partial<Omit<Row, keyof Models.Row>>;

export class StudentActivityError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StudentActivityError';
  }
}

export function createActivityRowId(userId: string, activityId: string) {
  return createHash('sha256').update(`${userId}:${activityId}`).digest('hex').slice(0, 32);
}

function getErrorCode(error: unknown) {
  return typeof error === 'object' && error !== null && 'code' in error ? error.code : undefined;
}

async function ensureStudentProfile(tables: TablesDB, databaseId: string, userId: string, transactionId: string) {
  let profile: StudentProfileRow;
  try {
    profile = await tables.getRow<StudentProfileRow>({
      databaseId,
      tableId: profilesTableId,
      rowId: userId,
    });
  } catch {
    throw new StudentActivityError('Unable to verify the student points profile.');
  }

  if (profile.$id !== userId || profile.user_id !== userId || profile.role !== 'student') {
    throw new StudentActivityError('A matching student profile is required to award points.');
  }
  if (profile.total_points === undefined || profile.total_points === null) {
    try {
      await tables.updateRow<StudentProfileRow>({
        databaseId,
        tableId: profilesTableId,
        rowId: userId,
        data: { total_points: 0 },
        transactionId,
      });
    } catch {
      throw new StudentActivityError('Unable to initialize the student points profile.');
    }
    return;
  }
  if (!Number.isInteger(profile.total_points) || profile.total_points < 0) {
    throw new StudentActivityError('The student points profile contains an invalid total.');
  }
}

async function awardPoints(tables: TablesDB, databaseId: string, userId: string, points: number, transactionId: string) {
  await ensureStudentProfile(tables, databaseId, userId, transactionId);
  if (points <= 0) return;
  try {
    await tables.incrementRowColumn<StudentProfileRow>({
      databaseId,
      tableId: profilesTableId,
      rowId: userId,
      column: 'total_points',
      value: points,
      transactionId,
    });
  } catch {
    throw new StudentActivityError('Unable to update the student points total.');
  }
}

async function rollbackTransaction(tables: TablesDB, transactionId: string) {
  try {
    await tables.updateTransaction({ transactionId, rollback: true });
  } catch {
    throw new StudentActivityError('Unable to safely roll back the student activity update.');
  }
}

async function updateTopicProgress(
  tables: TablesDB,
  databaseId: string,
  userId: string,
  topicId: string,
  score: number,
  totalQuestions: number,
  completedAt: string,
) {
  const rows: StudentProgressRow[] = [];
  let cursor: string | undefined;
  try {
    while (true) {
      const response = await tables.listRows<StudentProgressRow>({
        databaseId,
        tableId: progressTableId,
        queries: [
          Query.equal('user_id', userId),
          Query.limit(100),
          ...(cursor ? [Query.cursorAfter(cursor)] : []),
        ],
      });
      rows.push(...response.rows.filter((row) => row.user_id === userId && row.topic_id === topicId));
      if (response.rows.length < 100) break;
      cursor = response.rows[response.rows.length - 1].$id;
    }
  } catch {
    throw new StudentActivityError('Unable to load the student topic progress record.');
  }

  const completionPercentage = Math.round((score / totalQuestions) * 100);
  const previous = rows[0];
  const data = {
    user_id: userId,
    topic_id: topicId,
    completion_percentage: Math.max(
      Number.isInteger(previous?.completion_percentage) ? previous.completion_percentage as number : 0,
      completionPercentage,
    ),
    best_score: Math.max(Number.isInteger(previous?.best_score) ? previous.best_score as number : 0, score),
    last_accessed_at: completedAt,
  };

  if (previous) {
    try {
      await tables.updateRow<StudentProgressRow>({
        databaseId,
        tableId: progressTableId,
        rowId: previous.$id,
        data,
      });
      return;
    } catch {
      throw new StudentActivityError('Unable to update the student topic progress record.');
    }
  }

  const rowId = createActivityRowId(userId, `progress:${topicId}`);
  try {
    await tables.createRow<StudentProgressRow>({
      databaseId,
      tableId: progressTableId,
      rowId,
      data,
    });
  } catch (error) {
    if (getErrorCode(error) !== 409) {
      throw new StudentActivityError('Unable to save the student topic progress record.');
    }
    try {
      await tables.updateRow<StudentProgressRow>({
        databaseId,
        tableId: progressTableId,
        rowId,
        data,
      });
    } catch {
      throw new StudentActivityError('Unable to update the student topic progress record.');
    }
  }
}

export async function createScoredActivity<Row extends Models.Row & {
  user_id?: string;
  topic_id?: string;
  score?: number;
  total_questions?: number;
  completed_at?: string;
}>({
  tables,
  databaseId,
  userId,
  topicId,
  rowId,
  data,
  score,
  totalQuestions,
  completedAt,
  trackTopicProgress = true,
}: {
  tables: TablesDB;
  databaseId: string;
  userId: string;
  topicId: string;
  rowId: string;
  data: ActivityRowData<Row>;
  score: number;
  totalQuestions: number;
  completedAt: string;
  trackTopicProgress?: boolean;
}) {
  let transactionId: string;
  try {
    transactionId = (await tables.createTransaction({ ttl: 60 })).$id;
  } catch {
    throw new StudentActivityError('Unable to start a saved student activity update.');
  }

  let attempt: Row;
  try {
    attempt = await tables.createRow<Row>({
      databaseId,
      tableId: 'quiz_attempts',
      rowId,
      data,
      transactionId,
    });
    await awardPoints(tables, databaseId, userId, score, transactionId);
    await tables.updateTransaction({ transactionId, commit: true });
  } catch (error) {
    await rollbackTransaction(tables, transactionId);
    if (getErrorCode(error) === 409) {
      try {
        const existing = await tables.getRow<Row>({
          databaseId,
          tableId: 'quiz_attempts',
          rowId,
        });
        if (existing.user_id !== userId || existing.topic_id !== topicId) {
          throw new StudentActivityError('This saved activity does not belong to the signed-in student.');
        }
        const savedScore = Number.isInteger(existing.score) ? existing.score as number : score;
        const savedTotalQuestions = Number.isInteger(existing.total_questions) && (existing.total_questions as number) > 0
          ? existing.total_questions as number
          : totalQuestions;
        const savedCompletedAt = typeof existing.completed_at === 'string' ? existing.completed_at : completedAt;
        if (trackTopicProgress && savedTotalQuestions > 0) {
          await updateTopicProgress(tables, databaseId, userId, topicId, savedScore, savedTotalQuestions, savedCompletedAt);
        }
        return { attempt: existing, created: false };
      } catch (lookupError) {
        if (lookupError instanceof StudentActivityError) throw lookupError;
        throw new StudentActivityError('Unable to verify the previously saved student activity.');
      }
    }
    if (error instanceof StudentActivityError) throw error;
    throw new StudentActivityError('Unable to save the completed student activity.');
  }

  if (trackTopicProgress) {
    await updateTopicProgress(tables, databaseId, userId, topicId, score, totalQuestions, completedAt);
  }
  return { attempt, created: true };
}

export async function updateScoredActivity<Row extends Models.Row & {
  user_id?: string;
  topic_id?: string;
  status?: string | null;
  score?: number;
  total_questions?: number;
  completed_at?: string;
}>({
  tables,
  databaseId,
  userId,
  topicId,
  rowId,
  data,
  score,
  totalQuestions,
  completedAt,
}: {
  tables: TablesDB;
  databaseId: string;
  userId: string;
  topicId: string;
  rowId: string;
  data: ActivityUpdateData<Row>;
  score: number;
  totalQuestions: number;
  completedAt: string;
}) {
  let transactionId: string;
  try {
    transactionId = (await tables.createTransaction({ ttl: 60 })).$id;
  } catch {
    throw new StudentActivityError('Unable to start a saved student activity update.');
  }

  let current: Row;
  try {
    current = await tables.getRow<Row>({
      databaseId,
      tableId: 'quiz_attempts',
      rowId,
      transactionId,
    });
  } catch {
    await rollbackTransaction(tables, transactionId);
    throw new StudentActivityError('Unable to verify the saved student activity before updating it.');
  }
  if (current.user_id !== userId || current.topic_id !== topicId) {
    await rollbackTransaction(tables, transactionId);
    throw new StudentActivityError('This saved activity does not belong to the signed-in student.');
  }
  if (current.status === 'completed') {
    if (current.score !== score || current.total_questions !== totalQuestions) {
      await rollbackTransaction(tables, transactionId);
      throw new StudentActivityError('This saved activity was already completed with a different result.');
    }
    await rollbackTransaction(tables, transactionId);
    await updateTopicProgress(
      tables,
      databaseId,
      userId,
      topicId,
      score,
      totalQuestions,
      current.completed_at ?? completedAt,
    );
    return current;
  }
  if (current.status !== 'in_progress') {
    await rollbackTransaction(tables, transactionId);
    throw new StudentActivityError('This saved activity is not accepting completion.');
  }

  let attempt: Row;
  try {
    attempt = await tables.updateRow<Row>({
      databaseId,
      tableId: 'quiz_attempts',
      rowId,
      data,
      transactionId,
    });
    await awardPoints(tables, databaseId, userId, score, transactionId);
    await tables.updateTransaction({ transactionId, commit: true });
  } catch (error) {
    await rollbackTransaction(tables, transactionId);
    if (error instanceof StudentActivityError) throw error;
    throw new StudentActivityError('Unable to save the completed student activity.');
  }

  await updateTopicProgress(tables, databaseId, userId, topicId, score, totalQuestions, completedAt);
  return attempt;
}
