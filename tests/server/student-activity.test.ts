import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Models, TablesDB } from 'node-appwrite';
import { createScoredActivity, updateScoredActivity } from '@/lib/server/student-activity';

vi.mock('server-only', () => ({}));

type TestAttempt = Models.Row & {
  user_id: string;
  topic_id: string;
  score: number;
  total_questions: number;
  completed_at: string;
};

const userId = 'student-1';
const topicId = 'topic-patent';
const activityId = 'activity-1';
const completedAt = '2026-11-14T09:00:00.000Z';

function createTables() {
  return {
    createTransaction: vi.fn().mockResolvedValue({ $id: 'transaction-1' }),
    updateTransaction: vi.fn().mockResolvedValue({}),
    getRow: vi.fn(),
    createRow: vi.fn(),
    updateRow: vi.fn(),
    incrementRowColumn: vi.fn().mockResolvedValue({}),
    listRows: vi.fn().mockResolvedValue({ rows: [] }),
  } as unknown as TablesDB;
}

function mockedTables(tables: TablesDB) {
  return tables as unknown as {
    getRow: ReturnType<typeof vi.fn>;
    createRow: ReturnType<typeof vi.fn>;
    updateRow: ReturnType<typeof vi.fn>;
    incrementRowColumn: ReturnType<typeof vi.fn>;
    updateTransaction: ReturnType<typeof vi.fn>;
  };
}

function attemptData() {
  return {
    user_id: userId,
    topic_id: topicId,
    score: 4,
    total_questions: 5,
    completed_at: completedAt,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('saved student activities', () => {
  it('commits a score, the XP increment, and the topic progress under one student ID', async () => {
    const tables = createTables();
    const mocks = mockedTables(tables);
    mocks.getRow.mockResolvedValue({
      $id: userId,
      user_id: userId,
      role: 'student',
      total_points: 10,
    });
    mocks.createRow.mockImplementation(async ({ tableId, rowId, data }: {
      tableId: string;
      rowId: string;
      data: Record<string, unknown>;
    }) => ({ ...data, $id: rowId, $tableId: tableId }));

    const saved = await createScoredActivity<TestAttempt>({
      tables,
      databaseId: 'database',
      userId,
      topicId,
      rowId: activityId,
      data: attemptData(),
      score: 4,
      totalQuestions: 5,
      completedAt,
    });

    expect(saved).toMatchObject({ created: true, attempt: { $id: activityId, user_id: userId } });
    expect(mocks.createRow).toHaveBeenNthCalledWith(1, expect.objectContaining({
      tableId: 'quiz_attempts',
      rowId: activityId,
      transactionId: 'transaction-1',
    }));
    expect(mocks.incrementRowColumn).toHaveBeenCalledWith(expect.objectContaining({
      tableId: 'profiles',
      rowId: userId,
      column: 'total_points',
      value: 4,
      transactionId: 'transaction-1',
    }));
    expect(mocks.updateTransaction).toHaveBeenCalledWith({ transactionId: 'transaction-1', commit: true });
    expect(mocks.createRow).toHaveBeenNthCalledWith(2, expect.objectContaining({
      tableId: 'progress',
      data: expect.objectContaining({
        user_id: userId,
        topic_id: topicId,
        completion_percentage: 80,
        best_score: 4,
        last_accessed_at: completedAt,
      }),
    }));
  });

  it('does not award XP again when an idempotent activity row already exists', async () => {
    const tables = createTables();
    const mocks = mockedTables(tables);
    mocks.createRow.mockRejectedValueOnce({ code: 409 }).mockResolvedValueOnce({ $id: 'progress-row' });
    mocks.getRow.mockResolvedValue({
      $id: activityId,
      user_id: userId,
      topic_id: topicId,
      score: 4,
      total_questions: 5,
      completed_at: completedAt,
    });

    const saved = await createScoredActivity<TestAttempt>({
      tables,
      databaseId: 'database',
      userId,
      topicId,
      rowId: activityId,
      data: attemptData(),
      score: 4,
      totalQuestions: 5,
      completedAt,
    });

    expect(saved).toMatchObject({ created: false, attempt: { $id: activityId } });
    expect(mocks.updateTransaction).toHaveBeenCalledWith({ transactionId: 'transaction-1', rollback: true });
    expect(mocks.incrementRowColumn).not.toHaveBeenCalled();
    expect(mocks.createRow).toHaveBeenCalledTimes(2);
  });

  it('does not award XP again when a completed level is retried and repairs topic progress', async () => {
    const tables = createTables();
    const mocks = mockedTables(tables);
    mocks.getRow.mockResolvedValue({
      $id: activityId,
      user_id: userId,
      topic_id: topicId,
      score: 4,
      total_questions: 5,
      completed_at: completedAt,
      status: 'completed',
    });
    mocks.createRow.mockResolvedValue({ $id: 'progress-row' });

    const attempt = await updateScoredActivity<TestAttempt & { status: string }>({
      tables,
      databaseId: 'database',
      userId,
      topicId,
      rowId: activityId,
      data: { score: 4, total_questions: 5, completed_at: completedAt, status: 'completed' },
      score: 4,
      totalQuestions: 5,
      completedAt,
    });

    expect(attempt).toMatchObject({ $id: activityId, status: 'completed' });
    expect(mocks.updateTransaction).toHaveBeenCalledWith({ transactionId: 'transaction-1', rollback: true });
    expect(mocks.incrementRowColumn).not.toHaveBeenCalled();
    expect(mocks.updateRow).not.toHaveBeenCalled();
    expect(mocks.createRow).toHaveBeenCalledWith(expect.objectContaining({
      tableId: 'progress',
      data: expect.objectContaining({ user_id: userId, topic_id: topicId, completion_percentage: 80 }),
    }));
  });
});
