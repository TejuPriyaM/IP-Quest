'use client';

import { useEffect, useRef, useState } from 'react';
import { createQuizJWT } from '@/lib/auth';
import { notifyDashboardDataChanged } from '@/lib/dashboard-events';

type AssessmentSummary = {
  lessonId: string;
  lessonTitle: string;
  questionCount: number;
};

type AssessmentQuestion = {
  id: string;
  question: string;
  options: string[];
  difficulty: string;
};

type AssessmentResult = {
  score: number;
  totalQuestions: number;
  percentage: number;
  review: Array<{
    questionId: string;
    isCorrect: boolean;
    correctAnswer: string;
    explanation: string;
  }>;
};

async function requestAssessment<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  const jwt = await createQuizJWT();
  const response = await fetch(url, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: `Bearer ${jwt}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const payload: unknown = await response.json().catch(() => null);
  if (!response.ok) {
    const message = typeof payload === 'object' && payload !== null && 'error' in payload && typeof payload.error === 'string'
      ? payload.error
      : 'Unable to load lesson assessment data.';
    throw new Error(message);
  }
  return payload as T;
}

export default function LessonQuizAssessment({ topic }: { topic: { id: string; title: string } }) {
  const [assessments, setAssessments] = useState<AssessmentSummary[]>([]);
  const [selectedLessonId, setSelectedLessonId] = useState('');
  const [questions, setQuestions] = useState<AssessmentQuestion[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [result, setResult] = useState<AssessmentResult | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const completionId = useRef('');

  useEffect(() => {
    let active = true;
    setIsLoading(true);
    setError('');
    void requestAssessment<{ assessments: AssessmentSummary[] }>(`/api/lesson-assessments?topicId=${encodeURIComponent(topic.id)}`)
      .then(({ assessments: available }) => {
        if (!active) return;
        setAssessments(available);
        setSelectedLessonId(available[0]?.lessonId ?? '');
      })
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load lesson assessments.');
      })
      .finally(() => {
        if (active) setIsLoading(false);
      });
    return () => {
      active = false;
    };
  }, [topic.id]);

  useEffect(() => {
    let active = true;
    setQuestions([]);
    setAnswers({});
    setResult(null);
    completionId.current = '';
    if (!selectedLessonId) return () => { active = false; };

    void requestAssessment<{ questions: AssessmentQuestion[] }>(
      `/api/lesson-assessments?topicId=${encodeURIComponent(topic.id)}&lessonId=${encodeURIComponent(selectedLessonId)}`,
    )
      .then(({ questions: available }) => {
        if (!active) return;
        setQuestions(available);
        completionId.current = crypto.randomUUID();
      })
      .catch((loadError) => {
        if (active) setError(loadError instanceof Error ? loadError.message : 'Unable to load this lesson assessment.');
      });
    return () => {
      active = false;
    };
  }, [selectedLessonId, topic.id]);

  async function submitAssessment() {
    if (isSubmitting || !selectedLessonId || questions.length === 0) return;
    if (questions.some((question) => !answers[question.id])) {
      setError('Answer every question before finishing the assessment.');
      return;
    }

    setIsSubmitting(true);
    setError('');
    try {
      const saved = await requestAssessment<AssessmentResult>('/api/lesson-assessments', {
        topicId: topic.id,
        lessonId: selectedLessonId,
        completionId: completionId.current,
        answers: questions.map((question) => ({
          questionId: question.id,
          selectedOption: answers[question.id],
        })),
      });
      setResult(saved);
      notifyDashboardDataChanged();
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : 'Unable to save this assessment result.');
    } finally {
      setIsSubmitting(false);
    }
  }

  if (isLoading) {
    return <p className="glass-card p-6 text-sm text-slate-600" role="status">Loading scored lesson assessments...</p>;
  }

  return (
    <section className="glass-card p-5 sm:p-7" aria-labelledby="scored-assessment-heading">
      <p className="text-xs font-semibold uppercase tracking-[0.16em] text-brand-600">{topic.title}</p>
      <h2 id="scored-assessment-heading" className="mt-2 text-2xl font-bold text-slate-900">Scored lesson assessments</h2>
      {error && <p className="mt-4 rounded-xl border border-rose-200 bg-rose-50 p-4 text-sm text-rose-800" role="alert">{error}</p>}
      {assessments.length === 0 ? (
        <p className="mt-4 text-sm text-slate-600">No scored lesson assessments are published for this topic yet.</p>
      ) : (
        <>
          <label htmlFor="lesson-assessment-select" className="mt-5 block text-sm font-semibold text-slate-700">Choose a lesson</label>
          <select
            id="lesson-assessment-select"
            value={selectedLessonId}
            onChange={(event) => {
              setSelectedLessonId(event.target.value);
              setError('');
            }}
            className="mt-2 min-h-11 w-full rounded-xl border border-slate-300 bg-white px-3 text-slate-900"
          >
            {assessments.map((assessment) => (
              <option key={assessment.lessonId} value={assessment.lessonId}>
                {assessment.lessonTitle} ({assessment.questionCount} questions)
              </option>
            ))}
          </select>

          {result ? (
            <div className="mt-5 rounded-2xl border border-brand-100 bg-brand-50/60 p-5" role="status">
              <p className="text-3xl font-bold text-brand-800">{result.percentage}%</p>
              <p className="mt-1 text-sm text-slate-700">{result.score} of {result.totalQuestions} correct. Your score was saved.</p>
              <ul className="mt-4 space-y-3">
                {result.review.map((item, index) => (
                  <li key={item.questionId} className="text-sm text-slate-700">
                    <span className="font-semibold">Question {index + 1}: {item.isCorrect ? 'Correct' : `Correct answer: ${item.correctAnswer}`}</span>
                    {item.explanation && <p className="mt-1">{item.explanation}</p>}
                  </li>
                ))}
              </ul>
              <button
                type="button"
                className="btn-secondary mt-5"
                onClick={() => {
                  completionId.current = crypto.randomUUID();
                  setAnswers({});
                  setResult(null);
                  setError('');
                }}
              >
                Try again
              </button>
            </div>
          ) : questions.length > 0 ? (
            <div className="mt-5 space-y-5">
              {questions.map((question, index) => (
                <fieldset key={question.id} className="rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-5">
                  <legend className="px-1 text-sm font-semibold text-slate-900">{index + 1}. {question.question}</legend>
                  <p className="mt-1 text-xs text-slate-500">{question.difficulty}</p>
                  <div className="mt-3 grid gap-2">
                    {question.options.map((option) => (
                      <label key={option} className="flex cursor-pointer items-start gap-3 rounded-xl border border-slate-200 bg-white p-3 text-sm text-slate-700">
                        <input
                          type="radio"
                          name={question.id}
                          value={option}
                          checked={answers[question.id] === option}
                          onChange={() => setAnswers((current) => ({ ...current, [question.id]: option }))}
                          className="mt-0.5"
                        />
                        <span>{option}</span>
                      </label>
                    ))}
                  </div>
                </fieldset>
              ))}
              <button type="button" onClick={() => void submitAssessment()} disabled={isSubmitting} className="btn-primary disabled:opacity-50">
                {isSubmitting ? 'Saving result...' : 'Finish assessment'}
              </button>
            </div>
          ) : (
            <p className="mt-5 text-sm text-slate-600" role="status">Loading assessment questions...</p>
          )}
        </>
      )}
    </section>
  );
}
