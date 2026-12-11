# Appwrite Database Schema

## Database

Name: IP Quest Database

ID: TO_BE_CONFIGURED

## Table: profiles

Purpose: Store application-specific user profile data.

Fields:
- user_id: Varchar
- display_name: Varchar
- role: Varchar
- grade_level: Integer
- total_points: Integer
- created_at: Datetime

New profiles initialize `total_points` to zero. Server-scored quiz and lesson-assessment results add one point per correct answer; completed games add the XP awarded by the existing game completion handler. These profile updates are committed with the corresponding `quiz_attempts` write to avoid awarding twice on a retried completion.

## Table: password_recovery

Purpose: Store short-lived password recovery challenges and atomic rate/one-time-use claims. This table is server-only; disable table-level client permissions and create all rows with empty permissions.

Fields (all columns except `record_type` and `created_at` must be optional):
- record_type: Varchar (32)
- user_id: Varchar (36, optional)
- request_id: Varchar (36, optional)
- code_hash: Varchar (64, optional; HMAC only, never the plaintext code)
- reset_hash: Varchar (64, optional; HMAC only, never the plaintext reset token)
- expires_at: Datetime (optional)
- created_at: Datetime

Create an index on `created_at` so the server can prune recovery records older than 24 hours. Use the table ID `password_recovery`. Recovery uses deterministic opaque row IDs and does not store email addresses; no public permissions should be granted.

## Table: topics

Purpose: Store learning topics.

Fields:
- title: Varchar
- slug: Varchar
- description: Text
- icon: Varchar
- difficulty: Varchar
- is_published: Boolean

## Table: lessons

Purpose: Store educational lessons.

Fields:
- topic_id: Varchar
- title: Varchar
- content: Text
- estimated_minutes: Integer
- order_index: Integer
- is_published: Boolean

## Table: questions

Purpose: Store quiz questions.

Fields:
- topic_id: Varchar
- lesson_id: Varchar (optional for Learn Level questions; required for lesson assessment questions, references lessons.$id)
- question_text: Text
- options: JSON
- correct_option: Varchar
- explanation: Text
- difficulty: Varchar
- is_published: Boolean

## Table: quiz_attempts

Purpose: Store completed quiz attempts.

Fields:
- user_id: Varchar
- topic_id: Varchar
- level: Integer (optional; set for Level Quiz attempts)
- score: Integer
- total_questions: Integer
- completed_at: Datetime
- status: Varchar (optional; Level Quiz attempt status)
- passed: Boolean (optional; Level Quiz result)
- responses: Text (optional; saved Level Quiz answers and randomized presentation)

This existing table also stores game completions (`status: completed`, `total_questions: 0`, and `responses` JSON with `version: 1`, `kind: game`, `gameId`, and normalized `topicKey`). The `score` column stores the XP reward the existing game completion handler awarded. Student quiz, level, teacher quiz, and scored lesson-assessment rows are recorded here with the authenticated student's `user_id`. Lesson-assessment IDs are stored in the `responses` metadata because `quiz_attempts` has no `lesson_id` column.

## Table: progress

Purpose: Store topic-specific learning progress.

Fields:
- user_id: Varchar
- topic_id: Varchar
- completion_percentage: Integer
- best_score: Integer
- last_accessed_at: Datetime

Scored quiz and lesson-assessment submissions upsert a student/topic row here. `completion_percentage` is the highest saved activity percentage for that topic, `best_score` is the best raw correct-answer count, and `last_accessed_at` records the latest scored activity. A topic counts as completed at 100%.

## Table: achievements

Purpose: Store the published achievement goal catalog read by the student dashboard.

Fields:
- name: Varchar
- description: Text
- icon: Varchar
- xp_reward: Integer
- requirement_type: Varchar
- requirement_value: Integer
- is_active: Boolean

This catalog is not a record of which student earned an achievement. The current schema has no student-to-achievement relation.

## Student dashboard data coverage

- The dashboard uses the authenticated Appwrite account ID to read its `profiles`, `progress`, and `quiz_attempts` records. Quiz attempt scores include topic quizzes, levels, teacher quizzes, scored lesson assessments, and game completion rewards.
- `progress` stores topic-level aggregate values; it does not identify completed lessons. Lesson reading completion is not currently stored.
- Scored lesson assessments use published lesson-linked multiple-choice questions. The separate written assessment workflow stores student responses but does not calculate a score.
- Browser-local game state remains available to the game bundle, while completed game rewards are additionally saved as student-linked `quiz_attempts` rows.
- No student-earned-achievement records are available from the current schema. The dashboard must not infer earned awards from the active achievement goal catalog.