/** One test case for a coding question: `solution(input)` must return `output` (compared as String(result), trimmed). */
export interface CodingTestCase {
  input: string;
  output: string;
  explanation?: string;
}

export interface Question {
  question: string;
  options: string[];
  correctAnswer: string; // for descriptive types, holds the full model answer
  explanation: string; // for descriptive types, holds the marking rubric
  type?: 'mcq' | 'short_answer' | 'long_answer' | 'coding'; // defaults to 'mcq' when absent
  maxMarks?: number; // defaults to 1 for mcq
  _id?: number | null; // DB question ID for analytics tracking
  /** "pyq" only when the question came from a past-paper source; anything else is AI practice. */
  sourceType?: string;
  // Coding questions (company papers from /company-assessment/start) only:
  // the question's own visible sample cases, plus its hidden cases sealed in
  // an opaque token. Both go to /company-assessment/run-code.
  testCases?: CodingTestCase[];
  hiddenTestToken?: string | null;
  hiddenTestCount?: number;
  testCasesVerified?: boolean;
  constraints?: string | null;
  solutionContract?: string;
  starterCode?: Record<string, string>;
}

export interface AssessmentBlueprint {
  exam: string;
  language?: string;
  questions: number;
  durationMinutes: number;
  difficulty: { easy: number; medium: number; hard: number };
  distribution: Record<string, number>;
  // Per-section question format, keyed by the same names as `distribution`.
  // Board exams (CBSE/ICSE/State Board) mix mcq/short_answer/long_answer
  // sections instead of being pure MCQ; a missing entry defaults to 'mcq'.
  sectionTypes?: Record<string, 'mcq' | 'short_answer' | 'long_answer'>;
  // The real, backend-resolved marking scheme (examBlueprintService.js —
  // hardcoded for well-known exams, LLM-generated with real-pattern
  // grounding for anything else). When present, FullExamSimulator uses this
  // instead of guessing from the exam name string, which only recognized a
  // handful of hardcoded name substrings and silently defaulted everything
  // else (any board exam, Banking, CA, ...) to a fixed +2/-0.
  markingScheme?: { correct: number; incorrect: number };
}

export class AssessmentQuestionRepository {
  private questions: Map<number, Question> = new Map();
  private sessionId: string;
  // Set once the exam is submitted: the saved draft is gone and must not be
  // re-created by a late write, but the questions stay in memory for the report.
  private discarded = false;

  constructor(sessionId: string) {
    this.sessionId = sessionId;
    this.loadFromCache();
  }

  saveQuestion(index: number, question: Question): void {
    this.questions.set(index, question);
    this.persistToCache();
  }

  getQuestion(index: number): Question | undefined {
    return this.questions.get(index);
  }

  hasQuestion(index: number): boolean {
    return this.questions.has(index);
  }

  getGeneratedCount(): number {
    return this.questions.size;
  }

  getAllQuestionTexts(): string[] {
    return Array.from(this.questions.values()).map(q => q.question);
  }

  updateQuestion(index: number, question: Question): void {
    if (this.questions.has(index)) {
      this.questions.set(index, question);
      this.persistToCache();
    }
  }

  deleteQuestion(index: number): void {
    this.questions.delete(index);
    this.persistToCache();
  }
  
  clear(): void {
    this.questions.clear();
    localStorage.removeItem(`assessment_questions_${this.sessionId}`);
  }

  /** Deletes the saved draft but keeps the questions in memory (the results screen still reads them). */
  discardSavedDraft(): void {
    this.discarded = true;
    try {
      localStorage.removeItem(`assessment_questions_${this.sessionId}`);
    } catch {
      // no storage (e.g. private mode) — nothing to delete
    }
  }

  private persistToCache() {
    if (this.discarded) return;
    try {
      const serialized = JSON.stringify(Array.from(this.questions.entries()));
      localStorage.setItem(`assessment_questions_${this.sessionId}`, serialized);
    } catch (error) {
      console.warn("Failed to persist questions to cache", error);
    }
  }

  private loadFromCache() {
    try {
      const stored = localStorage.getItem(`assessment_questions_${this.sessionId}`);
      if (stored) {
        const parsed = JSON.parse(stored);
        this.questions = new Map(parsed);
      }
    } catch (error) {
      console.warn("Failed to load questions from cache", error);
    }
  }
}
