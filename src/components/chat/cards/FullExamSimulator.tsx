import React, { useState, useEffect, useMemo, useRef } from 'react';
import { createPortal } from 'react-dom';
import {
  CheckCircle2, ChevronRight, ChevronLeft, ChevronDown, Trash2, Clock, MoreVertical,
  Flag, AlertCircle, BookOpen, Calculator, FileText,
  Info, Pause, Play, Maximize2, Menu, Loader2, Award, Sparkles, TrendingUp
} from 'lucide-react';
import { CircularProgressbar, buildStyles } from 'react-circular-progressbar';
import 'react-circular-progressbar/dist/styles.css';
import BrainLogo from "../../BrainLogo";
import Markdown from "@/components/common/Markdown";
import { AssessmentBlueprint, Question } from '../../../services/assessment/AssessmentQuestionRepository';
import { AssessmentRuntimeAdapter } from '../../../services/assessment/AssessmentRuntimeAdapter';
import { QuestionStatus as GenStatus } from '../../../services/assessment/AssessmentGenerationQueue';
import { CodeRunSnapshot, CodingGrade, gradeCodingAnswers, snapshotFromRunResult } from '../../../services/assessment/codingGrade';
import { isMcqCorrect, resolveCorrectOption } from '../../../services/assessment/answerCheck';
import axiosInstance from '@/lib/axios';

export interface FullExamSimulatorProps {
  blueprint: AssessmentBlueprint;
  onClose: () => void;
}

type QuestionStatus = 'answered' | 'review' | 'not_visited' | 'not_attempted';

// Newer exam-question generations are prompted to wrap code/pseudo-code in
// fenced Markdown code blocks and math in LaTeX (see assessmentController.js /
// examPaperEngine.js), which QuestionMarkdown below renders properly. Older
// already-cached questions predate that prompt and have no fence markers —
// this heuristic auto-wraps text that clearly looks like code/pseudo-code so
// it still gets a monospace, indentation-preserving block instead of being
// flattened into an ordinary paragraph.
const looksLikeCode = (text: string): boolean => {
  const lines = text.split("\n").filter((l) => l.trim().length > 0);
  if (lines.length < 3) return false;
  const indentedLines = lines.filter((l) => /^\s{2,}/.test(l)).length;
  const codeSignal = /\b(FUNCTION|END FUNCTION|BEGIN|RETURN|CALL\s|for\s*\(|while\s*\(|if\s*\(.*\)\s*(then|{)|class\s|def\s|int\s+\w+|void\s+\w+|public\s+|private\s+|#include|import\s)/i;
  return indentedLines / lines.length > 0.3 || codeSignal.test(text);
};

const toQuestionMarkdown = (text?: string): string => {
  const raw = text || "";
  if (!raw || raw.includes("```")) return raw; // empty, or already fenced by the model
  return looksLikeCode(raw) ? "```text\n" + raw + "\n```" : raw;
};

/** Renders question/option/explanation text through the shared Markdown
 * renderer (code blocks, LaTeX, tables) instead of a plain whitespace-pre-wrap
 * paragraph, so exam content reads the same as the rest of the app. */
const QuestionMarkdown: React.FC<{ text?: string; className?: string; raw?: boolean }> = ({ text, className, raw }) => (
  <div className={className}>
    {/* `raw`: text is already Markdown (e.g. company coding problems) — skip the
        looks-like-code auto-wrap, which misfires on any statement saying "return". */}
    <Markdown text={raw ? text || "" : toQuestionMarkdown(text)} />
  </div>
);

/** What to tell the student about where a question came from, in a past-paper test. */
const SourceLabel: React.FC<{ question?: Question | null; blueprint: AssessmentBlueprint }> = ({ question, blueprint }) => {
  const bp = blueprint as AssessmentBlueprint & { sourceType?: string; year?: number };
  if (bp.sourceType !== 'pyq' || !question) return null;
  const real = question.sourceType === 'pyq';
  return (
    <span
      data-testid="question-source"
      title={real ? 'Collected from public past-paper pages.' : `No past-paper question was found for this one, so it is an AI practice question in the ${bp.exam} style.`}
      className={`px-2 py-1 text-[11px] font-bold rounded-[5px] border ${real ? 'bg-blue-50 text-blue-700 border-blue-100' : 'bg-amber-50 text-amber-800 border-amber-200'}`}
    >
      {real ? `Past paper source (${bp.year})` : 'AI practice question'}
    </span>
  );
};

const FullExamSimulator: React.FC<FullExamSimulatorProps> = ({ blueprint, onClose }) => {
  const [isPaletteOpen, setIsPaletteOpen] = useState(true);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [activeQuestionIdx, setActiveQuestionIdx] = useState(0);
  const [mounted, setMounted] = useState(false);
  const [isInitialLoading, setIsInitialLoading] = useState(true);
  const [loadingStepIdx, setLoadingStepIdx] = useState(0);

  useEffect(() => {
    setMounted(true);
  }, []);

  const loadingMessages = useMemo(() => [
    `Initializing ${blueprint.exam || 'Practice Exam'} blueprint...`,
    "Scraping & assembling authentic exam paper questions...",
    "Calibrating difficulty levels & negative marking scheme...",
    "Synthesizing structured question paper..."
  ], [blueprint.exam]);

  // Animate loading step message every 1.2s
  useEffect(() => {
    if (!isInitialLoading) return;
    const interval = setInterval(() => {
      setLoadingStepIdx(prev => (prev + 1) % loadingMessages.length);
    }, 1200);
    return () => clearInterval(interval);
  }, [isInitialLoading, loadingMessages.length]);

  // Create or retrieve adapter
  const adapterRef = useRef<AssessmentRuntimeAdapter | null>(null);
  const [renderTrigger, forceRender] = useState(0);

  const [currentQuestion, setCurrentQuestion] = useState<Question | null>(null);
  const [qStatus, setQStatus] = useState<GenStatus>('PENDING');

  useEffect(() => {
    if (!adapterRef.current) {
      // Stable per-exam-config draft key (no Date.now()) so a refresh/crash
      // mid-exam can actually find and resume this session — the previous
      // timestamp-based id changed every mount, so the adapter's resume path
      // could never find a match and the "autosaved every 10 seconds" footer
      // claim below was false; nothing was ever actually recoverable.
      const cleanExamSlug = (blueprint.exam || 'practice_exam').replace(/[^a-zA-Z0-9]/g, '_').toLowerCase();
      // Everything that changes which questions you get is part of the key.
      // With only exam + count, starting a different subject/source/year with
      // the same count resumed the old draft: the same questions again.
      const bp = blueprint as any;
      const configSlug = [bp.sourceType, bp.targetTopic, bp.year, bp.mode, bp.language, Object.keys(bp.distribution || {}).join("+")]
        .filter(Boolean).join('_').replace(/[^a-zA-Z0-9_+]/g, '_').toLowerCase();
      const sessionId = `exam_draft_${cleanExamSlug}_${blueprint.questions}${configSlug ? `_${configSlug}` : ''}`;
      const newAdapter = new AssessmentRuntimeAdapter(blueprint, sessionId, (idx, status) => {
        // When status updates, re-render if it's the current question
        forceRender(prev => prev + 1);
      });
      adapterRef.current = newAdapter;

      if (newAdapter.resumed) {
        const resumedAnswers: Record<number, string> = {};
        newAdapter.getAllAnswers().forEach((val, key) => { resumedAnswers[key] = val; });
        const reviewSet = new Set(newAdapter.getReviewIndices());
        const resumedStatuses: Record<number, QuestionStatus> = {};
        const resumedIndex = newAdapter.getCurrentIndex();
        for (let i = 0; i < blueprint.questions; i++) {
          if (reviewSet.has(i)) resumedStatuses[i] = 'review';
          else if (resumedAnswers[i]) resumedStatuses[i] = 'answered';
          else if (i <= resumedIndex) resumedStatuses[i] = 'not_attempted';
          else resumedStatuses[i] = 'not_visited';
        }
        setAnswers(resumedAnswers);
        setStatuses(resumedStatuses);
        setActiveQuestionIdx(resumedIndex);
        setTimeLeft(Math.max(0, (blueprint.durationMinutes || 120) * 60 - newAdapter.getElapsedSeconds()));
      }
    }
  }, [blueprint]);

  const adapter = adapterRef.current;

  // Auto-hide initial loading screen as soon as Question 0 is loaded / READY
  useEffect(() => {
    if (currentQuestion && qStatus === 'READY') {
      const timer = setTimeout(() => {
        setIsInitialLoading(false);
      }, 300);
      return () => clearTimeout(timer);
    }
  }, [currentQuestion, qStatus]);

  // Keep active question index in sync
  useEffect(() => {
    if (adapter) {
      adapter.setCurrentIndex(activeQuestionIdx);
      setQStatus(adapter.getStatus(activeQuestionIdx));
      adapter.getQuestion(activeQuestionIdx).then(q => {
        setCurrentQuestion(q);
        setCodeResult(null);
        if (answers[activeQuestionIdx]) {
          setCodeText(answers[activeQuestionIdx]);
        } else if (q?.starterCode?.javascript) {
          setCodeText(q.starterCode.javascript);
        } else {
          setCodeText(`function solution(input) {\n  // Write your solution for Problem ${activeQuestionIdx + 1} here\n  return input;\n}`);
        }
      });
    }
  }, [activeQuestionIdx, adapter, renderTrigger]);

  const [answers, setAnswers] = useState<Record<number, string>>({});
  const answersRef = useRef(answers);
  const [statuses, setStatuses] = useState<Record<number, QuestionStatus>>(() => {
    const initial: Record<number, QuestionStatus> = {};
    for (let i = 0; i < blueprint.questions; i++) {
      initial[i] = 'not_visited';
    }
    initial[0] = 'not_attempted';
    return initial;
  });
  const statusesRef = useRef(statuses);

  useEffect(() => {
    answersRef.current = answers;
    statusesRef.current = statuses;
  }, [answers, statuses]);

  const markingScheme = useMemo(() => {
    // Prefer the real, backend-resolved scheme (examBlueprintService.js)
    // whenever the blueprint carries one — it's accurate for the 5
    // hardcoded exams and realistically LLM-generated for everything else
    // (any board exam, Banking, CA, CAT, GATE, ...), unlike the name-guess
    // heuristic below which only recognizes a few hardcoded substrings.
    // Backend convention stores `incorrect` as <= 0 (a penalty); the rest of
    // this component subtracts it as a positive magnitude.
    if (blueprint.markingScheme) {
      return {
        correct: blueprint.markingScheme.correct,
        incorrect: Math.abs(blueprint.markingScheme.incorrect),
      };
    }
    const examLower = (blueprint.exam || "").toLowerCase();
    if (examLower.includes("jee") || examLower.includes("neet")) {
      return { correct: 4.0, incorrect: 1.0 };
    }
    if (examLower.includes("upsc")) {
      return { correct: 2.0, incorrect: 0.66 };
    }
    if (examLower.includes("ssc")) {
      return { correct: 2.0, incorrect: 0.5 };
    }
    return { correct: 2.0, incorrect: 0.0 };
  }, [blueprint.exam, blueprint.markingScheme]);

  const [timeLeft, setTimeLeft] = useState((blueprint.durationMinutes || 120) * 60);
  const [isPaused, setIsPaused] = useState(false);
  const [isSubmitted, setIsSubmitted] = useState(false);
  const [language, setLanguage] = useState<'Eng' | 'Hi'>('Eng');
  const [codeLanguage, setCodeLanguage] = useState<'javascript' | 'python' | 'cpp' | 'java'>('javascript');
  const [codeText, setCodeText] = useState<string>(`function solution(input) {\n  // Write your algorithm solution here\n  return input;\n}`);
  const [codeRunning, setCodeRunning] = useState(false);
  const [codeResult, setCodeResult] = useState<any>(null);

  const isCodingQuestion = useMemo(() => {
    // Questions carry an explicit type (company papers map every section;
    // generated questions default to 'mcq'). Only untyped questions from old
    // cached sessions fall back to guessing from the exam name, which used
    // to put e.g. the MCQ section of "Amazon SDE OA" into the code editor.
    if (currentQuestion?.type) return currentQuestion.type === 'coding';
    const examLower = (blueprint.exam || "").toLowerCase();
    const qText = (currentQuestion?.question || "").toLowerCase();
    return (
      examLower.includes("google") ||
      examLower.includes("hackwithinfy") ||
      examLower.includes("coding") ||
      examLower.includes("oa") ||
      qText.includes("write a function") ||
      qText.includes("write an efficient algorithm") ||
      qText.includes("function solution")
    );
  }, [blueprint.exam, currentQuestion]);

  const isDescriptiveQuestion = useMemo(() => {
    // Prefer the real backend-provided type — board exams (CBSE/ICSE/State
    // Board) mix mcq/short_answer/long_answer sections within the same
    // paper, so this must be a genuine per-question field, not a guess from
    // the exam name or question wording.
    if (currentQuestion?.type === 'short_answer' || currentQuestion?.type === 'long_answer') return true;
    if (currentQuestion?.type === 'mcq') return false;

    // Fallback heuristic for older/other flows that don't send a `type` field.
    const examLower = (blueprint.exam || "").toLowerCase();
    const qText = (currentQuestion?.question || "").toLowerCase();

    // JEE, NEET, GATE, SSC, Banking & Prelims are ALWAYS MCQs!
    if (
      examLower.includes("jee") ||
      examLower.includes("neet") ||
      examLower.includes("gate") ||
      examLower.includes("ssc") ||
      examLower.includes("banking") ||
      examLower.includes("prelims") ||
      examLower.includes("nqt")
    ) {
      return false;
    }

    return (
      examLower.includes("upsc mains") ||
      examLower.includes("essay writing") ||
      examLower.includes("descriptive test") ||
      examLower.includes("state psc mains") ||
      qText.includes("write an essay") ||
      qText.includes("critically analyze") ||
      qText.includes("discuss the impact")
    );
  }, [blueprint.exam, currentQuestion]);

  useEffect(() => {
    if (isCodingQuestion || isDescriptiveQuestion) {
      setIsPaletteOpen(false);
    }
  }, [isCodingQuestion, isDescriptiveQuestion]);

  // Results of a run belong to the question it was started on; ignore them if
  // the user has moved to another question by the time they arrive.
  const activeQuestionIdxRef = useRef(activeQuestionIdx);
  activeQuestionIdxRef.current = activeQuestionIdx;
  const lastRunsRef = useRef<Record<number, CodeRunSnapshot>>({});

  const handleRunCode = async () => {
    const runIdx = activeQuestionIdx;
    // Run against this question's own test cases: its visible examples plus
    // its hidden cases, which only travel as a sealed token the server opens.
    const testCases = (currentQuestion?.testCases || []).map(({ input, output }) => ({ input, output }));
    const hiddenTestToken = currentQuestion?.hiddenTestToken || undefined;
    if (testCases.length === 0 && !hiddenTestToken) {
      setCodeResult({ noTestCases: true });
      return;
    }
    const runCode = codeText;
    const runLanguage = codeLanguage;
    try {
      setCodeRunning(true);
      setCodeResult(null);
      const response = await axiosInstance.post('/company-assessment/run-code', {
        code: runCode,
        language: runLanguage,
        testCases,
        ...(hiddenTestToken ? { hiddenTestToken } : {}),
      });
      const data = response.data?.data || response.data;
      // Remembered per question: at submit, an unchanged answer is scored
      // from this run instead of being run again.
      lastRunsRef.current[runIdx] = snapshotFromRunResult(runCode, runLanguage, data);
      if (activeQuestionIdxRef.current !== runIdx) return;
      setCodeResult(data);
    } catch (err: any) {
      if (activeQuestionIdxRef.current !== runIdx) return;
      setCodeResult({
        success: false,
        error: err?.response?.data?.error || err?.response?.data?.message || err.message,
      });
    } finally {
      setCodeRunning(false);
    }
  };

  useEffect(() => {
    if (isPaused || isSubmitted || timeLeft <= 0) return;
    const timer = setInterval(() => {
      setTimeLeft(t => {
        const next = t - 1;
        // Persists elapsed time into the adapter's autosaved draft (throttled
        // to every 10s internally) so a resumed session restores roughly the
        // right time remaining instead of always resetting to the full
        // duration.
        adapter?.updateTimer((blueprint.durationMinutes || 120) * 60 - next);
        return next;
      });
    }, 1000);
    return () => clearInterval(timer);
  }, [isPaused, isSubmitted, timeLeft, adapter, blueprint.durationMinutes]);

  // The countdown effect above just stops ticking once timeLeft hits 0 — it
  // never actually ended the exam, so a user could keep answering
  // indefinitely past the time limit with the clock frozen at 00:00:00. This
  // is what makes it an actually-timed exam.
  useEffect(() => {
    if (timeLeft <= 0 && !isSubmitted && !isInitialLoading) {
      handleSubmitExam();
    }
  }, [timeLeft, isSubmitted, isInitialLoading]);

  // Derived stats
  const stats = useMemo(() => {
    const s = { answered: 0, review: 0, notAttempted: 0, notVisited: 0 };
    Object.values(statuses).forEach(v => {
      if (v === 'answered') s.answered++;
      else if (v === 'review') s.review++;
      else if (v === 'not_attempted') s.notAttempted++;
      else s.notVisited++;
    });
    return s;
  }, [statuses]);

  // Derived sections based on distribution
  const sections = useMemo(() => {
    if (!blueprint.distribution || Object.keys(blueprint.distribution).length === 0) {
      return [{ subject: "All Questions", count: blueprint.questions, startIndex: 0 }];
    }

    let startIndex = 0;
    const result: Array<{ subject: string, count: number, startIndex: number }> = [];
    for (const [subject, count] of Object.entries(blueprint.distribution)) {
      if (count > 0) {
        result.push({ subject, count, startIndex });
        startIndex += count;
      }
    }

    // Add remaining as 'General' if there are any
    if (startIndex < blueprint.questions) {
      result.push({ subject: "General", count: blueprint.questions - startIndex, startIndex });
    }
    return result;
  }, [blueprint]);

  // Handle answers and navigation
  const formatTime = (seconds: number) => {
    const h = Math.floor(seconds / 3600);
    const m = Math.floor((seconds % 3600) / 60);
    const s = seconds % 60;
    return `${h.toString().padStart(2, '0')}:${m.toString().padStart(2, '0')}:${s.toString().padStart(2, '0')}`;
  };

  const handleOptionSelect = (opt: string) => {
    if (isSubmitted || !currentQuestion) return;
    setAnswers(prev => ({ ...prev, [activeQuestionIdx]: opt }));
    adapter?.submitAnswer(activeQuestionIdx, opt);
  };

  const handleSaveAndNext = () => {
    if (!currentQuestion) return;
    const hasAnswered = !!answers[activeQuestionIdx];

    setStatuses(prev => ({
      ...prev,
      [activeQuestionIdx]: hasAnswered ? 'answered' : 'not_attempted'
    }));

    goToNextQuestion();
  };

  const handleMarkForReview = () => {
    if (!currentQuestion) return;
    setStatuses(prev => ({ ...prev, [activeQuestionIdx]: 'review' }));
    adapter?.toggleReview(activeQuestionIdx);
    goToNextQuestion();
  };

  const handleClearResponse = () => {
    if (!currentQuestion) return;
    setAnswers(prev => {
      const next = { ...prev };
      delete next[activeQuestionIdx];
      return next;
    });
    setStatuses(prev => ({ ...prev, [activeQuestionIdx]: 'not_attempted' }));
    adapter?.clearAnswer(activeQuestionIdx);
  };

  // Extracted so it can fire from every place an exam can end — reaching the
  // last question, the timer running out, or Exit Exam — instead of only
  // the "natural" last-question path (the timer-expiry case in particular
  // used to just freeze the clock with no submission at all).
  const handleSubmitExam = () => {
    setConfirmSubmit(false);
    // Ends the exam. Coding answers are run and written answers graded right
    // after (see the grading effect below); the attempt is saved to the
    // backend only once those scores are in.
    setIsSubmitted(true);
  };

  const goToNextQuestion = () => {
    if (activeQuestionIdx < blueprint.questions - 1) {
      const nextIdx = activeQuestionIdx + 1;
      setActiveQuestionIdx(nextIdx);
      setStatuses(prev => ({
        ...prev,
        [nextIdx]: prev[nextIdx] === 'not_visited' ? 'not_attempted' : prev[nextIdx]
      }));
    } else {
      // Last question: ask first. One extra click used to end the whole test.
      setConfirmSubmit(true);
    }
  };

  const goToPrevQuestion = () => {
    if (activeQuestionIdx > 0) {
      setActiveQuestionIdx(activeQuestionIdx - 1);
    }
  };

  const jumpToQuestion = (qIdx: number) => {
    setActiveQuestionIdx(qIdx);
    setStatuses(prev => ({
      ...prev,
      [qIdx]: prev[qIdx] === 'not_visited' ? 'not_attempted' : prev[qIdx]
    }));
  };

  const [activeResultTab, setActiveResultTab] = useState<'overview' | 'solutions'>('overview');
  const [hasSavedAttempt, setHasSavedAttempt] = useState(false);

  // Short/long-answer questions can't be scored by string comparison like
  // MCQs — each one is graded by an LLM against its model answer + rubric
  // once the exam is submitted. Gates the results screen until grading
  // finishes so the report never shows a score computed before descriptive
  // marks are in.
  type DescriptiveGrade = { marksAwarded: number | null; maxMarks: number; feedback: string; gradingFailed?: boolean };
  const [descriptiveGrades, setDescriptiveGrades] = useState<Record<number, DescriptiveGrade>>({});
  // Coding answers are scored by running the submitted code against the
  // question's own test cases (examples + hidden), reusing the last Run
  // result when the code hasn't changed since — see codingGrade.ts.
  const [codingGrades, setCodingGrades] = useState<Record<number, CodingGrade>>({});
  const [hasStartedGrading, setHasStartedGrading] = useState(false);
  const [gradingComplete, setGradingComplete] = useState(false);

  // Questions by their real index (getAllLoadedQuestions() skips questions
  // that never loaded, which would shift every later index off its answer).
  const loadedQuestionEntries = (): { idx: number; q: Question }[] => {
    if (!adapter) return [];
    const out: { idx: number; q: Question }[] = [];
    for (let idx = 0; idx < blueprint.questions; idx++) {
      const q = adapter.getQuestionSync(idx);
      if (q) out.push({ idx, q });
    }
    return out;
  };

  useEffect(() => {
    if (!isSubmitted || hasStartedGrading || !adapter) return;
    setHasStartedGrading(true);

    const entries = loadedQuestionEntries();
    const descriptiveEntries = entries.filter(({ q }) => q.type === 'short_answer' || q.type === 'long_answer');
    const codingEntries = entries.filter(({ q }) => q.type === 'coding');
    const submittedAnswers = answersRef.current;

    const descriptiveDone = Promise.all(
      descriptiveEntries.map(({ q, idx }) =>
        axiosInstance.post('/assessment/evaluate-descriptive', {
          question: q.question,
          modelAnswer: q.correctAnswer,
          rubric: q.explanation,
          maxMarks: q.maxMarks || 5,
          userAnswer: submittedAnswers[idx] || '',
        })
          .then(res => ({ idx, result: res.data?.data as DescriptiveGrade }))
          .catch(err => {
            console.warn(`[FullExamSimulator] Grading failed for Q${idx + 1}:`, err);
            return {
              idx,
              result: { marksAwarded: null, maxMarks: q.maxMarks || 5, feedback: 'Automatic grading failed — needs manual review.', gradingFailed: true } as DescriptiveGrade,
            };
          })
      )
    ).then((results) => {
      const gradesMap: Record<number, DescriptiveGrade> = {};
      results.forEach(({ idx, result }) => { gradesMap[idx] = result; });
      setDescriptiveGrades(gradesMap);
    });

    const codingDone = gradeCodingAnswers({
      questions: codingEntries,
      answers: submittedAnswers,
      lastRuns: lastRunsRef.current,
      language: codeLanguage,
      maxMarks: markingScheme.correct,
      runCode: async (body) => {
        const res = await axiosInstance.post('/company-assessment/run-code', body);
        return res.data?.data || res.data;
      },
    }).then(setCodingGrades);

    Promise.allSettled([descriptiveDone, codingDone]).then(() => setGradingComplete(true));
  }, [isSubmitted, hasStartedGrading, adapter]);

  /** One question's result, on a common marks scale, for every score/report below. */
  const scoreQuestion = (idx: number, q: Question | null | undefined) => {
    const userAns = answers[idx];
    const isAnswered = !!userAns;
    if (q?.type === 'coding') {
      const grade = codingGrades[idx];
      return {
        kind: 'coding' as const,
        isAnswered,
        isCorrect: !!grade?.allPassed,
        marksAwarded: grade?.marksAwarded ?? 0,
        maxMarks: grade?.maxMarks ?? markingScheme.correct,
        codingGrade: grade,
      };
    }
    if (q?.type === 'short_answer' || q?.type === 'long_answer') {
      const grade = descriptiveGrades[idx];
      const maxMarks = grade?.maxMarks ?? q?.maxMarks ?? 5;
      return {
        kind: 'descriptive' as const,
        isAnswered,
        isCorrect: (grade?.marksAwarded ?? 0) >= maxMarks * 0.6,
        marksAwarded: grade?.marksAwarded ?? 0,
        maxMarks,
        codingGrade: undefined,
      };
    }
    const isCorrect = isMcqCorrect(userAns, q);
    return {
      kind: 'mcq' as const,
      isAnswered,
      isCorrect,
      marksAwarded: isCorrect ? markingScheme.correct : isAnswered ? -markingScheme.incorrect : 0,
      maxMarks: markingScheme.correct,
      codingGrade: undefined,
    };
  };

  // Resolve which section/subject a question index falls under, for
  // per-question analytics — same boundaries used for the results screen's
  // subjectMetrics breakdown.
  const getSubjectForIndex = (idx: number): string => {
    const sec = sections.find(s => idx >= s.startIndex && idx < s.startIndex + s.count);
    return sec?.subject || "General";
  };

  // Save the attempt once grading is done, so coding and written answers
  // count with their real scores (they used to be string-matched like MCQs
  // and never counted).
  useEffect(() => {
    if (isSubmitted && gradingComplete && !hasSavedAttempt && adapter) {
      setHasSavedAttempt(true);
      const entries = loadedQuestionEntries();
      const currentStatuses = statusesRef.current;
      let correct = 0;
      let scoreObtained = 0;
      let totalMarks = 0;
      const codingResults: Record<string, unknown>[] = [];
      // Real per-question breakdown (subject + correctness) — this is what
      // lets the backend compute genuine subject-wise weak/strong topics and
      // write them to CareerMemory/MemoryOS, instead of one flat aggregate
      // that couldn't distinguish which section was actually weak.
      const answerBreakdown = entries.map(({ idx, q }) => {
        const userAns = answers[idx];
        const result = scoreQuestion(idx, q);
        if (result.isCorrect) correct++;
        scoreObtained += result.marksAwarded;
        totalMarks += result.maxMarks;
        if (result.kind === 'coding') {
          const g = result.codingGrade;
          codingResults.push({
            questionId: q._id ?? null,
            questionIndex: idx,
            status: g?.status || 'not_attempted',
            language: g?.language || codeLanguage,
            passedCount: g?.passedCount ?? 0,
            totalTestCases: g?.totalTestCases ?? 0,
            allPassed: !!g?.allPassed,
            marksAwarded: result.marksAwarded,
            maxMarks: result.maxMarks,
            code: userAns ? userAns.slice(0, 20000) : null,
          });
        }
        return {
          questionId: q?._id ?? null,
          subject: getSubjectForIndex(idx),
          selectedAnswer: result.kind === 'coding' ? (userAns ? '[code]' : null) : userAns || null,
          correctAnswer: result.kind === 'coding' ? null : resolveCorrectOption(q) ?? q?.correctAnswer ?? null,
          isCorrect: result.isCorrect,
          skipped: !userAns,
          timeTaken: null,
          markedForReview: currentStatuses[idx] === 'review',
        };
      });
      scoreObtained = Math.max(0, Math.round(scoreObtained * 100) / 100);
      const scorePct = totalMarks > 0 ? Math.min(100, Math.round((scoreObtained / totalMarks) * 100)) : 0;
      const timeSpentSeconds = (blueprint.durationMinutes * 60) - timeLeft;

      // Save attempt in backend
      axiosInstance.post('/company-assessment/submit', {
        companyName: blueprint.exam?.split(' ')[0] || "Standard",
        testName: blueprint.exam,
        sessionId: blueprint.exam ? `${blueprint.exam}_${Date.now()}` : undefined,
        scoreObtained,
        totalMarks,
        sectionScores: { correctCount: correct, totalCount: blueprint.questions, percentage: scorePct },
        codingResults,
        timeSpentSeconds,
        answers: answerBreakdown
      }).catch(err => console.warn("[FullExamSimulator] Auto-save attempt warning:", err));

      // Per-question analytics (question bank stats), with the same correctness.
      axiosInstance.post('/assessment/submit-exam', {
        examName: blueprint.exam,
        sessionId: adapter.sessionId,
        answers: answerBreakdown,
        score: correct,
        totalQuestions: blueprint.questions,
        timeTaken: timeSpentSeconds * 1000,
      }).catch((err: unknown) => console.error('[FullExamSimulator] submit-exam analytics failed:', err));

      // The attempt is now recorded server-side — clear the local autosaved
      // draft so reopening this exam later starts a fresh attempt instead of
      // resuming a completed one.
      adapter.clearSession();
    }
  }, [isSubmitted, gradingComplete, hasSavedAttempt, adapter, answers, blueprint, timeLeft, sections]);

  if (isSubmitted) {
    // Short/long-answer questions are graded asynchronously after
    // submission — don't compute or show a score until that finishes,
    // otherwise the report would render with those questions blank/zeroed.
    if (!gradingComplete) {
      const gradingOverlay = (
        <div className="fixed inset-0 z-[200] bg-background/95 backdrop-blur-2xl flex flex-col items-center justify-center p-6 text-center">
          <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-5">
            <Loader2 className="w-7 h-7 text-primary animate-spin" />
          </div>
          <h2 className="text-lg font-bold text-gray-900 mb-1.5">Scoring your answers...</h2>
          <p className="text-sm text-gray-500 max-w-xs">Running your code against its test cases and grading written answers. This takes a few seconds.</p>
        </div>
      );
      return mounted ? createPortal(gradingOverlay, document.body) : null;
    }

    const timeUsedSeconds = (blueprint.durationMinutes * 60) - timeLeft;
    const timeFormatted = formatTime(timeUsedSeconds > 0 ? timeUsedSeconds : 0);
    const completionPct = Math.round((stats.answered / (blueprint.questions || 1)) * 100);

    // Evaluate answers against loaded questions. MCQ correctness is a binary
    // string match; short/long-answer marks come from the async LLM grading
    // above — both are normalized to a common "marksAwarded / maxMarks" so
    // mixed-format board papers (MCQ + descriptive in the same exam) get one
    // coherent score instead of two incompatible scoring systems.
    const allQuestions = adapter ? adapter.getAllLoadedQuestions() : [];
    let correctCount = 0; // MCQ only — kept for the existing per-question-correct UI
    let wrongCount = 0;
    let totalMarksAwarded = 0;
    let totalMaxMarks = 0;
    const questionEvaluations = Array.from({ length: blueprint.questions }).map((_, idx) => {
      const q = adapter ? adapter.getQuestionSync(idx) : null;
      const userAns = answers[idx] || "Not Answered";
      const isDescriptiveQ = q?.type === 'short_answer' || q?.type === 'long_answer';

      if (q?.type === 'coding') {
        const result = scoreQuestion(idx, q);
        totalMaxMarks += result.maxMarks;
        totalMarksAwarded += result.marksAwarded;
        if (result.isCorrect) correctCount++;
        else if (result.isAnswered) wrongCount++;
        return {
          idx,
          question: q.question || `Question ${idx + 1}`,
          options: [],
          userAnswer: userAns,
          correctAnswer: "",
          explanation: q.explanation || "",
          isCorrect: result.isCorrect,
          isAnswered: result.isAnswered,
          isDescriptive: false,
          isCoding: true,
          marksAwarded: result.marksAwarded,
          maxMarks: result.maxMarks,
          feedback: result.codingGrade?.feedback || (result.isAnswered ? "" : "Not attempted."),
          gradingFailed: false,
        };
      }

      if (isDescriptiveQ) {
        const grade = descriptiveGrades[idx];
        const qMax = grade?.maxMarks ?? q?.maxMarks ?? 5;
        totalMaxMarks += qMax;
        totalMarksAwarded += grade?.marksAwarded ?? 0;
        return {
          idx,
          question: q?.question || `Question ${idx + 1}`,
          options: [],
          userAnswer: userAns,
          correctAnswer: q?.correctAnswer || "Refer to Solution",
          explanation: q?.explanation || "Explanations available in review.",
          isCorrect: (grade?.marksAwarded ?? 0) >= qMax * 0.6,
          isAnswered: userAns !== "Not Answered",
          isDescriptive: true,
          marksAwarded: grade?.marksAwarded ?? null,
          maxMarks: qMax,
          feedback: grade?.feedback || "",
          gradingFailed: !!grade?.gradingFailed,
        };
      }

      let isCorrect = isMcqCorrect(userAns, q);
      totalMaxMarks += markingScheme.correct;
      if (isCorrect) {
        correctCount++;
        totalMarksAwarded += markingScheme.correct;
      } else if (userAns !== "Not Answered") {
        wrongCount++;
        totalMarksAwarded -= markingScheme.incorrect;
      }
      return {
        idx,
        question: q?.question || `Question ${idx + 1}`,
        options: q?.options || [],
        userAnswer: userAns,
        correctAnswer: q?.correctAnswer || "Refer to Solution",
        explanation: q?.explanation || "Explanations available in review.",
        isCorrect,
        isAnswered: userAns !== "Not Answered",
        isDescriptive: false,
      };
    });

    const obtainedMarks = Math.round(totalMarksAwarded * 100) / 100;
    const maxMarks = totalMaxMarks || (blueprint.questions * markingScheme.correct);
    const scorePercentage = Math.round((obtainedMarks / (maxMarks || 1)) * 100);
    const totalAttempted = correctCount + wrongCount;

    // Subject-wise metrics. Written answers count as correct from 60% of their
    // marks, coding answers when every test case passes.
    const subjectMetrics = sections.map((sec) => {
      let secAttempted = 0;
      let secCorrect = 0;
      for (let i = 0; i < sec.count; i++) {
        const qIdx = sec.startIndex + i;
        const q = adapter ? adapter.getQuestionSync(qIdx) : null;
        const userAns = answers[qIdx] || "Not Answered";
        const isDescriptiveQ = q?.type === 'short_answer' || q?.type === 'long_answer';

        if (q?.type === 'coding') {
          const result = scoreQuestion(qIdx, q);
          if (result.isAnswered) {
            secAttempted++;
            if (result.isCorrect) secCorrect++;
          }
        } else if (isDescriptiveQ) {
          const grade = descriptiveGrades[qIdx];
          const qMax = grade?.maxMarks ?? q?.maxMarks ?? 5;
          if (userAns !== "Not Answered") {
            secAttempted++;
            if ((grade?.marksAwarded ?? 0) >= qMax * 0.6) secCorrect++;
          }
        } else {
          if (userAns !== "Not Answered") {
            secAttempted++;
            if (isMcqCorrect(userAns, q)) {
              secCorrect++;
            }
          }
        }
      }
      // Accuracy = right answers out of those attempted, the same as the
      // Accuracy card at the top. Skipped questions are shown separately.
      const accuracy = secAttempted > 0 ? Math.round((secCorrect / secAttempted) * 100) : 0;
      return {
        subject: sec.subject,
        total: sec.count,
        attempted: secAttempted,
        correct: secCorrect,
        accuracy,
      };
    });

    const weakSubjects = subjectMetrics.filter(s => s.accuracy < 60 || s.attempted * 2 < s.total);

    const submittedScreen = (
      <div id="submitted-modal-container" className="fixed inset-0 z-[200] bg-slate-900/60 backdrop-blur-md flex items-center justify-center p-4 md:p-6 overflow-y-auto animate-in fade-in duration-300">
        <div id="diagnostic-report-print" className="bg-white border border-gray-100/80 rounded-3xl max-w-3xl w-full text-center overflow-hidden relative p-6 md:p-8 animate-in zoom-in-95 duration-300 flex flex-col max-h-[90vh]">
          <style dangerouslySetInnerHTML={{ __html: `
            @media print {
              body {
                background: white !important;
                margin: 0 !important;
                padding: 0 !important;
              }
              /* Hide every direct child of body except our submitted modal */
              body > *:not(#submitted-modal-container) {
                display: none !important;
              }
              #submitted-modal-container {
                position: absolute !important;
                left: 0 !important;
                top: 0 !important;
                width: 100% !important;
                height: auto !important;
                background: white !important;
                backdrop-filter: none !important;
                display: block !important;
                overflow: visible !important;
                z-index: 99999 !important;
                padding: 0 !important;
                margin: 0 !important;
              }
              #diagnostic-report-print {
                width: 100% !important;
                max-width: 100% !important;
                height: auto !important;
                max-height: none !important;
                overflow: visible !important;
                border: none !important;
                box-shadow: none !important;
                padding: 0 !important;
                margin: 0 !important;
              }
              .no-print {
                display: none !important;
              }
            }
          `}} />

          {/* Ambient Decorative Blur */}
          <div className="absolute -top-24 left-1/2 -translate-x-1/2 w-96 h-96 bg-emerald-500/10 rounded-full blur-3xl pointer-events-none" />
          <div className="absolute -bottom-24 -right-24 w-80 h-80 bg-primary/10 rounded-full blur-3xl pointer-events-none" />

          {/* Hero Icon Badge */}
          <div className="relative mb-3 inline-flex shrink-0 mx-auto">
            <div className="w-16 h-16 bg-emerald-50 rounded-2xl border border-emerald-100 flex items-center justify-center mx-auto">
              <CheckCircle2 className="w-8 h-8 text-emerald-600" />
            </div>
          </div>

          <div className="mb-4 shrink-0">
            <div className="inline-flex items-center gap-1.5 px-3.5 py-1 rounded-full bg-emerald-100/70 border border-emerald-200/80 text-emerald-800 text-[11px] font-extrabold uppercase tracking-wider mb-2">
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" /> Assessment Completed
            </div>
            <h2 className="text-2xl font-black text-gray-900 tracking-tight leading-tight">
              Test Submitted & Evaluated
            </h2>
            <p className="text-xs font-semibold text-gray-500 mt-0.5">
              {blueprint.exam} <span className="text-gray-300">•</span> Score: <span className="text-emerald-600 font-bold">{scorePercentage}%</span> ({correctCount}/{blueprint.questions} Correct)
            </p>
          </div>

          {/* Navigation Tabs */}
          <div className="flex items-center justify-center gap-2 mb-4 shrink-0 bg-gray-100 p-1 rounded-xl max-w-md mx-auto w-full">
            <button
              onClick={() => setActiveResultTab('overview')}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${activeResultTab === 'overview'
                  ? 'bg-white text-gray-900'
                  : 'text-gray-600 hover:text-gray-900'
                }`}
            >
              Performance Overview
            </button>
            <button
              onClick={() => setActiveResultTab('solutions')}
              className={`flex-1 py-2 text-xs font-bold rounded-lg transition-all ${activeResultTab === 'solutions'
                  ? 'bg-white text-gray-900'
                  : 'text-gray-600 hover:text-gray-900'
                }`}
            >
              View Answer Key & Solutions
            </button>
          </div>

          {/* Tab Content */}
          <div className="flex-1 overflow-y-auto pr-1 space-y-4">
            {activeResultTab === 'overview' ? (
              <>
                {/* Analytics Grid */}
                <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">

                  {/* Score */}
                  <div className="p-3.5 rounded-2xl bg-gradient-to-br from-emerald-50/80 to-teal-100/30 border border-emerald-100 text-left">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-600">Score</span>
                      <Award className="w-4 h-4 text-emerald-500" />
                    </div>
                    <p className="text-xl md:text-2xl font-black text-emerald-950 leading-tight">
                      {obtainedMarks.toFixed(1)} <span className="text-xs font-semibold text-emerald-600">/ {maxMarks}</span>
                    </p>
                    <p className="text-[10px] font-medium text-emerald-600/80 mt-0.5">
                      {scorePercentage}% ({correctCount} Correct)
                    </p>
                  </div>

                  {/* Attempted */}
                  <div className="p-3.5 rounded-2xl bg-gradient-to-br from-blue-50/80 to-blue-100/30 border border-blue-100 text-left">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-blue-600">Attempted</span>
                      <FileText className="w-4 h-4 text-blue-500" />
                    </div>
                    <p className="text-xl md:text-2xl font-black text-blue-950 leading-tight">
                      {totalAttempted} <span className="text-xs font-semibold text-blue-500">/ {blueprint.questions}</span>
                    </p>
                    <p className="text-[10px] font-medium text-blue-600/80 mt-0.5">
                      {blueprint.questions - totalAttempted} Skipped
                    </p>
                  </div>

                  {/* Accuracy */}
                  <div className="p-3.5 rounded-2xl bg-gradient-to-br from-indigo-50/80 to-purple-100/30 border border-indigo-100 text-left">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-indigo-600">Accuracy</span>
                      <TrendingUp className="w-4 h-4 text-indigo-500" />
                    </div>
                    <p className="text-xl md:text-2xl font-black text-indigo-950 leading-tight">
                      {totalAttempted > 0 ? Math.round((correctCount / totalAttempted) * 100) : 0}%
                    </p>
                    <p className="text-[10px] font-medium text-indigo-600/80 mt-0.5">
                      Of attempted questions
                    </p>
                  </div>

                  {/* Time Spent */}
                  <div className="p-3.5 rounded-2xl bg-gradient-to-br from-purple-50/80 to-indigo-100/30 border border-purple-100 text-left">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-[10px] font-bold uppercase tracking-wider text-purple-600">Time Elapsed</span>
                      <Clock className="w-4 h-4 text-purple-500" />
                    </div>
                    <p className="text-xl md:text-2xl font-black text-purple-950 leading-tight">
                      {timeFormatted}
                    </p>
                    <p className="text-[10px] font-medium text-purple-600/80 mt-0.5">
                      of {blueprint.durationMinutes}m allotted
                    </p>
                  </div>

                </div>

                {/* AI Telemetry Sync Card */}
                <div className="bg-slate-900 text-white rounded-2xl p-4 flex items-center justify-between gap-4 text-left">
                  <div className="flex items-center gap-3">
                    <div className="w-9 h-9 rounded-xl bg-primary/20 flex items-center justify-center shrink-0 text-primary">
                      <Sparkles className="w-4 h-4 text-blue-400 animate-pulse" />
                    </div>
                    <div>
                      <h4 className="text-xs font-bold text-white leading-snug">Evaluation Saved to MemoryOS</h4>
                      <p className="text-[11px] text-gray-400 mt-0.5">
                        Attempt performance indexed for AI weak-topic remediation.
                      </p>
                    </div>
                  </div>
                </div>

                {/* DETAILED PERFORMANCE & WEAKNESS REPORT */}
                <div className="bg-white border border-gray-100 rounded-2xl p-5 text-left space-y-4">
                  <div className="flex items-center gap-2 border-b border-gray-100 pb-3">
                    <Award className="w-5 h-5 text-primary" />
                    <h3 className="font-bold text-sm text-gray-900">Detailed Subject-wise Analysis</h3>
                  </div>

                  <div className="space-y-3">
                    {subjectMetrics.map((sm, idx) => (
                      <div key={idx} className="p-3 bg-gray-50/50 border border-gray-100 rounded-xl space-y-2">
                        <div className="flex justify-between items-center">
                          <span className="font-bold text-xs text-gray-800">{sm.subject}</span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                            sm.accuracy >= 75 ? 'bg-green-50 text-green-700 border border-green-200' :
                            sm.accuracy >= 50 ? 'bg-amber-50 text-amber-700 border border-amber-200' :
                            'bg-red-50 text-red-700 border border-red-200'
                          }`}>
                            {sm.attempted > 0 ? `${sm.accuracy}% Accuracy` : 'Not attempted'}
                          </span>
                        </div>
                        <div className="w-full bg-gray-200 h-1.5 rounded-full overflow-hidden">
                          <div 
                            className={`h-full transition-all duration-300 ${
                              sm.accuracy >= 75 ? 'bg-green-500' :
                              sm.accuracy >= 50 ? 'bg-amber-500' :
                              'bg-red-500'
                            }`}
                            style={{ width: `${sm.accuracy}%` }}
                          />
                        </div>
                        <div className="flex justify-between text-[10px] text-gray-500 font-medium">
                          <span>Attempted: {sm.attempted}/{sm.total} Qs</span>
                          <span>Correct: {sm.correct}</span>
                        </div>
                      </div>
                    ))}
                  </div>

                  {/* WEAKNESS AND REMEDIATION REPORT */}
                  <div className="p-4 rounded-xl border border-red-100 bg-red-50/20 space-y-2.5">
                    <div className="flex items-center gap-2 text-red-700">
                      <AlertCircle className="w-4 h-4" />
                      <h4 className="font-bold text-xs">Priority Weak Areas (Requires Attention)</h4>
                    </div>
                    {weakSubjects.length > 0 ? (
                      <div className="space-y-2">
                        <p className="text-[11px] text-gray-600 leading-relaxed font-medium">
                          Our analysis indicates focus is needed on <span className="font-black text-red-700">{weakSubjects.map(s => s.subject).join(', ')}</span>:
                        </p>
                        <ul className="list-disc pl-4 text-[10px] text-gray-500 space-y-1">
                          {weakSubjects.map((s, idx) => (
                            <li key={idx} className="leading-relaxed">
                              {s.attempted === 0 
                                ? `You skipped all questions in ${s.subject}. Practice foundational problems to build confidence.` 
                                : s.accuracy >= 60
                                ? `You left ${s.total - s.attempted} of ${s.total} questions unanswered in ${s.subject}. Your accuracy is good (${s.accuracy}%), so work on speed.`
                                : `Accuracy in ${s.subject} is only ${s.accuracy}%. Review incorrect answers in the solutions tab to analyze core concepts.`
                              }
                            </li>
                          ))}
                        </ul>
                      </div>
                    ) : (
                      <p className="text-[11px] text-emerald-700 leading-relaxed font-semibold">
                        Outstanding! No section is below 60% accuracy or mostly unanswered in this attempt. Keep it up!
                      </p>
                    )}
                  </div>
                </div>
              </>
            ) : (
              /* DETAILED SOLUTION KEY & EXPLANATIONS */
              <div className="space-y-4 text-left">
                {questionEvaluations.map((item) => (
                  <div key={item.idx} className="p-4 rounded-xl bg-gray-50 border border-gray-200 text-xs space-y-2">
                    <div className="flex items-center justify-between border-b border-gray-200 pb-2">
                      <span className="font-bold text-gray-900">{item.isCoding ? `Q${item.idx + 1}. Coding problem` : `Q${item.idx + 1}. ${item.question}`}</span>
                      {item.isCoding ? (
                        <span className={`px-2 py-0.5 rounded font-bold text-[10px] shrink-0 ml-2 ${item.isCorrect ? 'bg-emerald-100 text-emerald-700' : (item.marksAwarded ?? 0) > 0 ? 'bg-amber-100 text-amber-700' : item.isAnswered ? 'bg-red-100 text-red-700' : 'bg-gray-200 text-gray-700'}`}>
                          {item.isAnswered ? `${item.marksAwarded ?? 0}/${item.maxMarks} MARKS` : 'SKIPPED'}
                        </span>
                      ) : item.isDescriptive ? (
                        item.gradingFailed ? (
                          <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-700 font-bold text-[10px] shrink-0 ml-2">
                            NEEDS MANUAL REVIEW
                          </span>
                        ) : (
                          <span className={`px-2 py-0.5 rounded font-bold text-[10px] shrink-0 ml-2 ${item.isCorrect ? 'bg-emerald-100 text-emerald-700' : (item.marksAwarded ?? 0) > 0 ? 'bg-amber-100 text-amber-700' : 'bg-red-100 text-red-700'}`}>
                            {item.marksAwarded ?? 0}/{item.maxMarks} MARKS
                          </span>
                        )
                      ) : item.isCorrect ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-700 font-bold text-[10px]">
                          CORRECT (+{markingScheme.correct.toFixed(1)})
                        </span>
                      ) : item.isAnswered ? (
                        <span className="px-2 py-0.5 rounded bg-red-100 text-red-700 font-bold text-[10px]">
                          INCORRECT (-{markingScheme.incorrect.toFixed(2)})
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded bg-gray-200 text-gray-700 font-bold text-[10px]">
                          SKIPPED
                        </span>
                      )}
                    </div>

                    {item.isCoding ? (
                      <div className="p-2 rounded bg-white border border-gray-200 space-y-1">
                        <span className="font-semibold text-gray-500">Your Code:</span>
                        {item.isAnswered ? (
                          <pre className="max-h-48 overflow-auto whitespace-pre-wrap break-words font-mono text-[11px] bg-slate-950 text-emerald-300 rounded p-2">{item.userAnswer}</pre>
                        ) : (
                          <span className="font-bold text-gray-600"> Not Answered</span>
                        )}
                      </div>
                    ) : (
                      <div className="p-2 rounded bg-white border border-gray-200">
                        <span className="font-semibold text-gray-500">Your Answer: </span>
                        <span className={item.isCorrect ? "font-bold text-emerald-600" : "font-bold text-red-600"}>
                          {item.userAnswer}
                        </span>
                      </div>
                    )}

                    {item.isCoding ? (
                      item.feedback ? (
                        <div className={`p-2.5 rounded border text-[11px] ${item.isCorrect ? 'bg-emerald-50 border-emerald-100 text-emerald-900' : 'bg-amber-50 border-amber-100 text-amber-900'}`}>
                          <span className="font-bold">Test results: </span>
                          {item.feedback}
                        </div>
                      ) : null
                    ) : item.isDescriptive ? (
                      <>
                        {item.feedback && (
                          <div className="p-2.5 rounded bg-amber-50 border border-amber-100 text-amber-900 text-[11px]">
                            <span className="font-bold text-amber-700">Feedback: </span>
                            {item.feedback}
                          </div>
                        )}
                        <div className="p-2.5 rounded bg-emerald-50 border border-emerald-100 text-emerald-900 text-[11px]">
                          <span className="font-bold text-emerald-700">Model Answer:</span>
                          <QuestionMarkdown text={item.correctAnswer} className="prose prose-sm max-w-none [&_p]:mb-2 [&_p]:last:mb-0" />
                        </div>
                        {item.explanation && (
                          <div className="p-2.5 rounded bg-blue-50 border border-blue-100 text-blue-900 text-[11px]">
                            <span className="font-bold text-blue-700">Marking Scheme:</span>
                            <QuestionMarkdown text={item.explanation} className="prose prose-sm max-w-none [&_p]:mb-2 [&_p]:last:mb-0" />
                          </div>
                        )}
                      </>
                    ) : (
                      <>
                        <div className="p-2 rounded bg-white border border-gray-200">
                          <span className="font-semibold text-gray-500">Correct Answer: </span>
                          <span className="font-bold text-emerald-600">{item.correctAnswer}</span>
                        </div>
                        {item.explanation && (
                          <div className="p-2.5 rounded bg-blue-50 border border-blue-100 text-blue-900 text-[11px]">
                            <span className="font-bold text-blue-700">AI Explanation:</span>
                            <QuestionMarkdown text={item.explanation} className="prose prose-sm max-w-none [&_p]:mb-2 [&_p]:last:mb-0" />
                          </div>
                        )}
                      </>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="mt-4 pt-3 border-t border-gray-100 shrink-0 flex items-center justify-between gap-3 no-print">
            <button
              onClick={() => window.print()}
              className="px-5 py-3 bg-blue-50 text-blue-700 hover:bg-blue-100 font-bold text-xs rounded-xl transition-all border border-blue-200 flex items-center gap-2"
            >
              <Award className="w-4 h-4 text-blue-600" />
              <span>Download PDF Diagnostic Report</span>
            </button>
            <button
              onClick={onClose}
              className="px-8 py-3 bg-gradient-to-r from-primary to-blue-600 hover:from-primary/95 text-white font-bold rounded-xl active:scale-[0.98] transition-all text-xs flex items-center gap-2"
            >
              <span>Return to Chat</span>
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        </div>
      </div>
    );
    return mounted ? createPortal(submittedScreen, document.body) : null;
  }

  const status = adapter ? adapter.getStatus(activeQuestionIdx) : 'PENDING';

  if (isInitialLoading) {
    const assemblingOverlay = (
      <div className="fixed inset-0 z-[200] bg-background/95 backdrop-blur-2xl flex flex-col items-center justify-center p-6 text-foreground font-sans transition-all duration-500">
        {/* Background Ambient Glow */}
        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-96 h-96 bg-primary/10 rounded-full blur-3xl pointer-events-none animate-pulse" />

        {/* Exit Button */}
        <button
          onClick={onClose}
          className="absolute top-6 right-6 px-4 py-2 bg-gray-100 hover:bg-gray-200 rounded-xl text-xs font-bold text-gray-500 transition-all"
        >
          Exit Exam
        </button>

        <div className="relative z-10 flex flex-col items-center max-w-md w-full text-center">
          {/* Animated Brain Icon / Pulsing AI Core */}
          <div className="relative mb-8">
            <div className="w-24 h-24 rounded-3xl bg-gradient-to-tr from-primary via-indigo-500 to-purple-500 p-0.5 shadow-lg shadow-primary/20 animate-bounce">
              <div className="w-full h-full bg-white rounded-[22px] flex items-center justify-center">
                <BrainLogo size={52} />
              </div>
            </div>
            <div className="absolute -bottom-2 -right-2 w-8 h-8 rounded-full bg-primary border-4 border-background flex items-center justify-center">
              <Loader2 className="w-4 h-4 text-white animate-spin" />
            </div>
          </div>

          {/* Exam Title */}
          <h2 className="text-2xl font-black tracking-tight text-gray-900 mb-2">
            {blueprint.exam || "Assembling Exam Paper"}
          </h2>

          {/* Metadata Badges */}
          <div className="flex items-center gap-2 px-4 py-1.5 rounded-full bg-gray-100 border border-gray-200 text-xs font-semibold text-gray-500 mb-8">
            <span>{blueprint.questions} Questions</span>
            <span>•</span>
            <span>{blueprint.durationMinutes} Mins</span>
            <span>•</span>
            <span className="text-primary font-bold">AarikaAI Engine</span>
          </div>

          {/* Dynamic Loading Step Message */}
          <div className="h-10 flex items-center justify-center mb-6">
            <p className="text-sm font-semibold text-primary transition-all duration-300">
              ✨ {loadingMessages[loadingStepIdx]}
            </p>
          </div>

          {/* Animated Progress Bar */}
          <div className="w-full bg-gray-100 rounded-full h-2.5 overflow-hidden border border-gray-200 relative mb-4">
            <div className="h-full bg-gradient-to-r from-blue-500 via-primary to-purple-500 rounded-full w-full animate-pulse" />
          </div>

          <p className="text-[11px] text-gray-400 font-medium">
            Preparing questions, difficulty calibration, and marking scheme...
          </p>

          {qStatus === 'FAILED' && (
            <div className="mt-6 flex flex-col items-center gap-2">
              <p className="text-xs font-semibold text-red-600">Failed to generate question paper</p>
              <button
                onClick={() => {
                  adapter?.retryQuestion(0);
                  forceRender(prev => prev + 1);
                }}
                className="px-5 py-2 bg-primary hover:bg-primary/90 text-white rounded-xl text-xs font-bold transition-all shadow-lg"
              >
                Retry Generation
              </button>
            </div>
          )}
        </div>
      </div>
    );

    return mounted ? createPortal(assemblingOverlay, document.body) : null;
  }

  const simulatorUI = (
    <div className="fixed inset-0 z-[100] bg-gray-50 md:bg-white flex flex-col font-sans md:overflow-hidden overflow-y-auto">
      {/* DESKTOP HEADER */}
      <div className="hidden md:flex h-14 bg-background/80 backdrop-blur-md border-b border-border/60 items-center justify-between px-6 shrink-0 z-10">
        <div className="flex items-center gap-4">
          <button
            onClick={() => setIsPaletteOpen(!isPaletteOpen)}
            className="p-1.5 hover:bg-muted rounded-lg text-muted-foreground transition-colors"
          >
            <Menu className="w-4.5 h-4.5" />
          </button>
          <div className="flex items-center gap-1.5">
            <BrainLogo size={32} />
            <span className="font-semibold text-[15px] tracking-tight text-foreground">AarikaAI</span>
          </div>
          <div className="w-px h-6 bg-border mx-2"></div>
          <div>
            <h1 className="font-semibold text-[14px] text-foreground tracking-tight leading-none">{blueprint.exam}</h1>
            <p className="text-[10px] text-muted-foreground mt-0.5 font-medium">Mock Test</p>
          </div>

          {/* Top Problem Tabs for Coding Assessments (CodeSignal / LeetCode Style) */}
          {isCodingQuestion && (
            <div className="flex items-center gap-1.5 ml-4 bg-muted p-1 rounded-lg">
              {Array.from({ length: blueprint.questions }).map((_, qIdx) => (
                <button
                  key={qIdx}
                  onClick={() => jumpToQuestion(qIdx)}
                  className={`px-3 py-1 rounded-md text-[11px] font-bold transition-all flex items-center gap-1.5 ${activeQuestionIdx === qIdx
                      ? 'bg-primary text-primary-foreground'
                      : 'text-muted-foreground hover:text-foreground hover:bg-muted-hover'
                    }`}
                >
                  <span>Problem {qIdx + 1}</span>
                  {statuses[qIdx] === 'answered' && <CheckCircle2 className="w-3 h-3 text-emerald-400" />}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="flex items-center gap-2">
          <button className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-[12px] font-semibold text-muted-foreground hover:bg-muted/50 transition-all">
            <Info className="w-3.5 h-3.5" /> Instructions
          </button>
          <button className="flex items-center gap-1.5 px-3 py-1.5 border border-border rounded-lg text-[12px] font-semibold text-muted-foreground hover:bg-muted/50 transition-all">
            <AlertCircle className="w-3.5 h-3.5" /> Report an Issue
          </button>
          <button
            onClick={() => setConfirmSubmit(true)}
            className="px-4 py-1.5 border border-red-200 text-red-600 bg-red-50 hover:bg-red-100 rounded-lg text-[12px] font-bold transition-all"
          >
            Exit Exam
          </button>
        </div>
      </div>

      {/* MOBILE HEADER */}
      <div className="flex md:hidden sticky top-0 bg-white h-14 items-center justify-between px-4 shrink-0 shadow-sm z-50 border-b border-gray-200">
        <button onClick={() => setConfirmSubmit(true)} className="flex items-center text-primary text-sm font-semibold">
          <ChevronLeft className="w-5 h-5" /> Exit Exam
        </button>
        <div className="flex flex-col items-center">
          <h1 className="font-bold text-gray-900 text-sm leading-tight flex items-center gap-1">{blueprint.exam}</h1>
          <p className="text-[10px] text-gray-500">Mock Test</p>
        </div>
        <button onClick={handleMarkForReview} className="text-primary flex items-center gap-1 text-sm font-semibold">
          <Flag className="w-4 h-4" /> Mark
        </button>
      </div>

      {/* MAIN CONTENT GRID */}
      <div className="flex-1 flex flex-col md:flex-row relative pb-20 md:pb-0 md:min-h-0">

        {/* MOBILE SCROLLABLE CONTENT */}
        <div className="md:hidden flex-1 overflow-y-auto p-4 flex flex-col gap-4">
          {/* Info Card */}
          <div className="bg-white rounded-[5px] p-4 shadow-sm border border-gray-100 flex flex-col">
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <div className="flex flex-col w-[30%] border-r border-gray-100 pr-2">
                <div className="flex items-center gap-1 text-gray-500 text-[10px] font-medium mb-1"><Clock className="w-3.5 h-3.5" /> Time Left</div>
                <div className={`text-xl font-black tracking-tight ${timeLeft < 300 ? 'text-red-500 animate-pulse' : 'text-gray-900'}`}>{formatTime(timeLeft)}</div>
                <div className="w-full h-1 bg-gray-100 rounded-full mt-2 overflow-hidden">
                  <div className={`h-full transition-all ${timeLeft < 300 ? 'bg-red-500' : 'bg-primary'}`} style={{ width: `${(timeLeft / ((blueprint.durationMinutes || 120) * 60)) * 100}%` }} />
                </div>
              </div>
              <div className="flex justify-between flex-1 pl-2">
                <div className="flex flex-col items-center">
                  <span className="text-[10px] text-gray-500 font-medium">Questions</span>
                  <span className="font-bold text-gray-900 text-sm">{blueprint.questions}</span>
                </div>
                <div className="flex flex-col items-center border-l border-gray-100 pl-2">
                  <span className="text-[10px] text-gray-500 font-medium">Attempted</span>
                  <span className="font-bold text-gray-900 text-sm">{stats.answered}</span>
                </div>
                <div className="flex flex-col items-center border-l border-gray-100 pl-2">
                  <span className="text-[10px] text-gray-500 font-medium">Marks</span>
                  <span className="font-bold text-gray-900 text-sm">{markingScheme.correct.toFixed(1)}</span>
                </div>
                <div className="flex flex-col items-center border-l border-gray-100 pl-2">
                  <span className="text-[10px] text-gray-500 font-medium">Negative</span>
                  <span className="font-bold text-gray-900 text-sm">{markingScheme.incorrect.toFixed(2)}</span>
                </div>
              </div>
            </div>
            <div className="flex items-center justify-center gap-4 pt-3 text-[10px] font-medium text-gray-500">
              <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-green-500" /> Answered ({stats.answered})</div>
              <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-orange-500" /> Review ({stats.review})</div>
              <div className="flex items-center gap-1"><span className="w-2 h-2 rounded-sm bg-gray-200" /> Not Attempted ({stats.notAttempted})</div>
            </div>
          </div>

          {/* Question Card */}
          <div className="bg-white rounded-[5px] p-5 shadow-sm border border-gray-100 min-h-[300px]">
            <div className="flex items-center justify-between mb-4">
              <div className="flex items-center gap-2">
                <span className="font-bold text-gray-900">Q. {activeQuestionIdx + 1}</span>
                <span className="px-2 py-0.5 bg-blue-50 text-blue-600 font-bold text-[10px] rounded border border-blue-100">+{markingScheme.correct.toFixed(1)}</span>
                <span className="px-2 py-0.5 bg-red-50 text-red-600 font-bold text-[10px] rounded border border-red-100">-{markingScheme.incorrect.toFixed(2)}</span>
                <SourceLabel question={currentQuestion} blueprint={blueprint} />
              </div>
              <div className="flex items-center gap-2">
                <button onClick={() => setLanguage('Hi')} className="border border-gray-200 rounded px-2 py-0.5 text-xs font-bold text-gray-600">हिं</button>
                <button className="text-gray-500"><MoreVertical className="w-4 h-4" /></button>
              </div>
            </div>

            {qStatus === 'GENERATING' || qStatus === 'PENDING' ? (
              <div className="flex flex-col items-center justify-center h-48 text-gray-400">
                <Loader2 className="w-8 h-8 animate-spin mb-4 text-primary" />
                <p className="text-sm font-medium">Generating Question...</p>
              </div>
            ) : qStatus === 'FAILED' ? (
              <div className="flex flex-col items-center justify-center h-48 text-gray-400">
                <AlertCircle className="w-8 h-8 mb-4 text-red-500" />
                <p className="text-sm font-medium text-red-600 mb-4">Failed to load question</p>
                <button
                  onClick={() => adapter?.retryQuestion(activeQuestionIdx)}
                  className="px-4 py-2 bg-primary text-white rounded font-medium text-sm"
                >
                  Retry
                </button>
              </div>
            ) : currentQuestion ? (
              <>
                <QuestionMarkdown text={currentQuestion.question} className="text-[15px] text-gray-900 font-medium leading-relaxed mb-4" />
                {isDescriptiveQuestion ? (
                  <div className="flex flex-col gap-2">
                    <div className="flex items-center justify-between">
                      <span className="px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold uppercase tracking-wider">
                        {currentQuestion.type === 'long_answer' ? 'Long Answer' : 'Short Answer'} · {currentQuestion.maxMarks || 5} Marks
                      </span>
                      <span className="text-[11px] font-semibold text-gray-500">
                        {(answers[activeQuestionIdx] || "").trim().split(/\s+/).filter(Boolean).length} words
                      </span>
                    </div>
                    <textarea
                      value={answers[activeQuestionIdx] || ""}
                      onChange={(e) => handleOptionSelect(e.target.value)}
                      placeholder="Type your answer here — it will be graded against the marking scheme once you submit the exam..."
                      className="w-full min-h-[180px] p-3 rounded-[5px] border border-gray-200 text-sm text-gray-900 focus:outline-none focus:border-primary resize-y leading-relaxed"
                    />
                  </div>
                ) : (
                  <div className="flex flex-col gap-3">
                    {currentQuestion.options.map((opt, oIdx) => {
                      const label = String.fromCharCode(65 + oIdx);
                      const isSelected = answers[activeQuestionIdx] === opt;
                      return (
                        <button
                          key={oIdx}
                          onClick={() => handleOptionSelect(opt)}
                          className={`flex items-center text-left w-full py-3 px-3 rounded-[5px] border transition-all ${isSelected
                              ? 'border-primary bg-primary/5'
                              : 'border-gray-200 hover:border-gray-300'
                            }`}
                        >
                          <div className={`w-5 h-5 shrink-0 rounded-full border-2 flex items-center justify-center mr-3 transition-colors ${isSelected ? 'border-primary bg-primary' : 'border-gray-300 bg-white'
                            }`}>
                            {isSelected && <div className="w-1.5 h-1.5 rounded-full bg-white" />}
                          </div>
                          <div className="flex items-center gap-3 flex-1">
                            <span className="font-bold text-gray-900 text-sm">{label}.</span>
                            <span className="text-gray-800 text-sm leading-snug">{opt}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </>
            ) : null}
          </div>

          {/* Question Palette Inline */}
          <div className="bg-white rounded-[5px] p-4 shadow-sm border border-gray-100 mt-2 mb-4">
            <div className="flex justify-between items-center mb-3">
              <h4 className="font-bold text-sm text-gray-900">Question Palette</h4>
              <button className="text-primary text-xs font-semibold">View All</button>
            </div>
            <div className="grid grid-cols-6 gap-2 sm:grid-cols-8">
              {Array.from({ length: blueprint.questions }).map((_, qIdx) => {
                const qStatus = statuses[qIdx];
                const isCurrent = activeQuestionIdx === qIdx;

                let bgClass = "bg-white border-gray-200 text-gray-600";
                if (qStatus === 'answered') bgClass = "bg-green-100 border-green-500 text-green-700";
                else if (qStatus === 'review') bgClass = "bg-orange-100 border-orange-500 text-orange-700";
                else if (qStatus === 'not_attempted') bgClass = "bg-gray-100 border-gray-300 text-gray-700";

                return (
                  <button
                    key={qIdx}
                    onClick={() => jumpToQuestion(qIdx)}
                    className={`w-full aspect-square rounded-[5px] flex items-center justify-center text-[10px] font-bold border ${bgClass} ${isCurrent ? 'border-primary bg-primary/10 text-primary' : ''}`}
                  >
                    {qIdx + 1}
                  </button>
                );
              })}
            </div>
          </div>
        </div>

        {/* MOBILE BOTTOM ACTION BAR */}
        <div className="md:hidden fixed bottom-0 left-0 right-0 bg-white border-t border-gray-200 p-3 flex gap-2 z-20">
          <button onClick={goToPrevQuestion} disabled={activeQuestionIdx === 0} className="flex-1 flex justify-center items-center gap-1 py-3 border border-primary/20 text-primary rounded-[5px] font-semibold text-sm">
            <ChevronLeft className="w-4 h-4" /> Previous
          </button>
          <button onClick={handleClearResponse} disabled={!answers[activeQuestionIdx]} className="flex-1 flex justify-center items-center gap-1 py-3 border border-gray-200 text-gray-600 rounded-[5px] font-semibold text-sm">
            <Trash2 className="w-4 h-4" /> Clear
          </button>
          <button onClick={handleSaveAndNext} className="flex-[1.5] flex justify-center items-center gap-1 py-3 bg-primary text-white rounded-[5px] font-bold text-sm shadow-md">
            Save & Next <ChevronRight className="w-4 h-4" />
          </button>
        </div>


        {/* LEFT PANEL - QUESTION PALETTE (Desktop Only) */}
        <div className={`hidden md:flex bg-white border-r border-gray-100 flex-col shrink-0 transition-all duration-300 md:min-h-0 z-20 ${isPaletteOpen ? 'w-80 opacity-100' : 'w-0 opacity-0 overflow-hidden border-none'}`}>
          <div className="p-5 border-b border-gray-100 w-80">
            <h3 className="font-bold text-gray-900 mb-4 text-base">Question Palette</h3>
            <div className="grid grid-cols-2 gap-y-3 gap-x-2 text-xs font-medium text-gray-600">
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-[5px] bg-green-500 text-white flex items-center justify-center shadow-sm">{stats.answered}</span> Answered
              </div>
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-[5px] bg-orange-500 text-white flex items-center justify-center shadow-sm">{stats.review}</span> Review
              </div>
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-[5px] bg-gray-200 text-gray-600 flex items-center justify-center shadow-inner border border-gray-300">{stats.notAttempted}</span> Not Attempted
              </div>
              <div className="flex items-center gap-2">
                <span className="w-5 h-5 rounded-[5px] bg-white text-gray-400 flex items-center justify-center border border-gray-200">{stats.notVisited}</span> Not Visited
              </div>
            </div>
          </div>

          <div className="flex-1 overflow-y-auto p-4 space-y-6">
            <div className="space-y-6">
              {sections.map((section, sIdx) => (
                <div key={sIdx}>
                  <div className="flex items-center justify-between mb-3 px-1">
                    {(() => {
                      const subjectColors = [
                        "bg-blue-50 text-blue-700 border-blue-100",
                        "bg-emerald-50 text-emerald-700 border-emerald-100",
                        "bg-amber-50 text-amber-700 border-amber-100",
                        "bg-purple-50 text-purple-700 border-purple-100"
                      ];
                      const colorClass = subjectColors[sIdx % subjectColors.length];
                      return (
                        <span className={`px-2 py-0.5 rounded-[5px] text-xs font-bold border ${colorClass}`}>
                          {section.subject}
                        </span>
                      );
                    })()}
                    <span className="text-xs font-semibold text-gray-400">{section.count} Qs</span>
                  </div>
                  <div className="grid grid-cols-5 gap-2">
                    {Array.from({ length: section.count }).map((_, offset) => {
                      const qIdx = section.startIndex + offset;
                      const qStatus = statuses[qIdx];
                      const isCurrent = activeQuestionIdx === qIdx;

                      let bgClass = "bg-white border-gray-200 text-gray-600 hover:border-primary"; // not visited
                      if (qStatus === 'answered') bgClass = "bg-green-500 border-green-600 text-white hover:bg-green-600";
                      else if (qStatus === 'review') bgClass = "bg-orange-500 border-orange-600 text-white hover:bg-orange-600";
                      else if (qStatus === 'not_attempted') bgClass = "bg-gray-100 border-gray-300 text-gray-700 shadow-inner hover:bg-gray-200";

                      return (
                        <button
                          key={qIdx}
                          onClick={() => jumpToQuestion(qIdx)}
                          className={`w-10 h-10 rounded-[5px] flex items-center justify-center text-sm font-bold border transition-all ${bgClass} ${isCurrent ? 'ring-2 ring-primary ring-offset-1 bg-primary border-primary text-white z-10 scale-105' : ''}`}
                        >
                          {qIdx + 1}
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>

        {/* CENTER PANEL - QUESTION DISPLAY (Desktop Only) */}
        <div className="hidden md:flex flex-1 flex-col bg-white overflow-hidden relative md:min-h-0">

          <div className="flex-1 flex flex-col p-8 overflow-y-auto md:min-h-0">
            <div className="flex items-center justify-between mb-6">
              <h2 className="text-xl font-bold text-gray-900">Question {activeQuestionIdx + 1}</h2>
              <div className="flex items-center gap-3">
                <div className="flex items-center gap-1.5 text-gray-500 bg-gray-50 px-3 py-1.5 rounded-[5px] border border-gray-200">
                  <Clock className="w-4 h-4" />
                  <span className={`font-bold font-mono tracking-tight ${timeLeft < 300 ? 'text-red-500 animate-pulse' : ''}`}>{formatTime(timeLeft)}</span>
                </div>
              </div>
            </div>

            <div className="flex items-center gap-2 mb-8">
              <span className="px-2.5 py-1 bg-green-50 text-green-700 text-xs font-bold rounded-[5px] border border-green-100">+{markingScheme.correct.toFixed(1)} Marks</span>
              {markingScheme.incorrect > 0 && (
                <span className="px-2.5 py-1 bg-red-50 text-red-700 text-xs font-bold rounded-[5px] border border-red-100">-{markingScheme.incorrect.toFixed(2)} Marks</span>
              )}
              <SourceLabel question={currentQuestion} blueprint={blueprint} />
            </div>

            {qStatus === 'GENERATING' || qStatus === 'PENDING' ? (
              <div className="flex flex-col items-center justify-center flex-1 text-gray-400">
                <Loader2 className="w-10 h-10 animate-spin mb-4 text-primary" />
                <p className="text-base font-medium">Generating Question...</p>
              </div>
            ) : qStatus === 'FAILED' ? (
              <div className="flex flex-col items-center justify-center flex-1 text-gray-400">
                <AlertCircle className="w-10 h-10 mb-4 text-red-500" />
                <p className="text-base font-medium text-red-600 mb-4">Failed to load question</p>
                <button
                  onClick={() => adapter?.retryQuestion(activeQuestionIdx)}
                  className="px-6 py-2 bg-primary text-white rounded-[5px] font-medium"
                >
                  Retry
                </button>
              </div>
            ) : currentQuestion ? (
              <div className="flex-1 flex flex-col h-full">
                {!isCodingQuestion && !isDescriptiveQuestion && (
                  <QuestionMarkdown text={currentQuestion.question} className="prose max-w-none mb-6 text-[15px] text-gray-800 leading-relaxed font-medium" />
                )}

                {isCodingQuestion ? (
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 flex-1 h-full min-h-[500px]">
                    {/* LEFT COLUMN (50% Width) - PROBLEM STATEMENT & CONSTRAINTS */}
                    <div className="bg-slate-50 border border-gray-200 rounded-xl p-6 flex flex-col overflow-y-auto space-y-4 shadow-2xs">
                      <div className="flex items-center justify-between border-b border-gray-200 pb-3">
                        <span className="px-2.5 py-1 text-xs font-bold bg-blue-100 text-blue-700 rounded-full uppercase tracking-wider">
                          Problem Statement
                        </span>
                        <span className="text-xs font-semibold text-gray-500">Coding Assessment Format</span>
                      </div>

                      <QuestionMarkdown text={currentQuestion.question} raw={currentQuestion.type === 'coding'} className="prose max-w-none text-gray-800 font-medium text-sm leading-relaxed" />

                      {currentQuestion.constraints && (
                        <div className="mt-4 pt-4 border-t border-gray-200 space-y-2">
                          <h5 className="text-xs font-bold uppercase tracking-wider text-gray-500">Constraints:</h5>
                          <QuestionMarkdown text={currentQuestion.constraints} raw className="prose prose-sm max-w-none text-xs font-mono text-gray-700" />
                        </div>
                      )}

                      {/* The question's own test cases — "Run Code Sandbox" checks against these (plus any hidden ones). */}
                      <div className="mt-4 pt-4 border-t border-gray-200 space-y-3">
                        <h5 className="text-xs font-bold uppercase tracking-wider text-gray-500">Examples:</h5>
                        {currentQuestion.testCases && currentQuestion.testCases.length > 0 ? (
                          <>
                            {currentQuestion.testCases.map((tc, i) => (
                              <div key={i} className="rounded-lg border border-gray-200 bg-white p-3 text-xs space-y-1.5">
                                <div className="font-semibold text-gray-600">Example {i + 1}</div>
                                <div>
                                  <span className="text-gray-500">Input:</span>
                                  <pre className="mt-0.5 whitespace-pre-wrap break-words font-mono bg-gray-50 border border-gray-100 rounded px-2 py-1 text-gray-800">{tc.input === "" ? "(empty string)" : tc.input}</pre>
                                </div>
                                <div>
                                  <span className="text-gray-500">Expected output:</span>
                                  <pre className="mt-0.5 whitespace-pre-wrap break-words font-mono bg-gray-50 border border-gray-100 rounded px-2 py-1 text-gray-800">{tc.output}</pre>
                                </div>
                                {tc.explanation && <p className="text-gray-500">{tc.explanation}</p>}
                              </div>
                            ))}
                            {!!currentQuestion.hiddenTestCount && (
                              <p className="text-xs text-gray-500">
                                Plus {currentQuestion.hiddenTestCount} hidden test case{currentQuestion.hiddenTestCount === 1 ? "" : "s"}, checked when you run your code.
                              </p>
                            )}
                            <p className="text-xs text-gray-500">
                              {currentQuestion.solutionContract ||
                                "solution(input) receives the input as a string (a plain number arrives as a Number). Return the answer; it's compared as String(result)."}
                            </p>
                          </>
                        ) : (
                          <p className="text-xs text-amber-700 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                            This question has no test cases, so Run Code Sandbox can't check your answer here. Your code is still saved with your answer.
                          </p>
                        )}
                      </div>
                    </div>

                    {/* RIGHT COLUMN (50% Width) - DARK MODE CODE EDITOR IDE */}
                    <div className="flex flex-col gap-3 h-full">
                      {/* IDE Header */}
                      <div className="flex items-center justify-between bg-slate-900 text-white p-3 rounded-t-xl border-b border-slate-800">
                        <div className="flex items-center gap-2">
                          <span className="text-xs font-bold text-slate-400 uppercase tracking-wider">Language:</span>
                          <select
                            value={codeLanguage}
                            onChange={(e: any) => { setCodeLanguage(e.target.value); setCodeResult(null); }}
                            className="bg-slate-800 text-white text-xs font-bold py-1 px-3 rounded border border-slate-700 focus:outline-none focus:ring-1 focus:ring-blue-500"
                          >
                            <option value="javascript">JavaScript (Node.js)</option>
                            <option value="python">Python 3</option>
                            <option value="cpp">C++ (GCC 11)</option>
                            <option value="java">Java 17</option>
                          </select>
                        </div>
                        <button
                          onClick={handleRunCode}
                          disabled={codeRunning}
                          className="flex items-center gap-2 px-4 py-1.5 bg-blue-600 hover:bg-blue-500 text-white text-xs font-bold rounded shadow transition-all disabled:opacity-50"
                        >
                          {codeRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                          <span>{codeRunning ? "Executing..." : "Run Code Sandbox"}</span>
                        </button>
                      </div>

                      {/* Code Editor Textarea */}
                      <div className="flex-1 border border-slate-800 bg-slate-950 rounded-b-xl overflow-hidden shadow-inner flex flex-col min-h-[320px]">
                        <textarea
                          value={codeText}
                          onChange={(e) => {
                            setCodeText(e.target.value);
                            handleOptionSelect(e.target.value);
                          }}
                          placeholder="// Write your solution function here..."
                          className="w-full h-full p-4 font-mono text-sm bg-slate-950 text-emerald-400 focus:outline-none resize-none leading-relaxed flex-1"
                          spellCheck={false}
                        />
                      </div>

                      {/* Execution Output Panel */}
                      {codeResult && (codeResult.error || codeResult.supported === false || codeResult.noTestCases) && (
                        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-white text-xs space-y-1">
                          <div className="font-bold border-b border-slate-800 pb-2">Execution Console</div>
                          <p className={codeResult.error ? "text-red-400 pt-1" : "text-amber-400 pt-1"}>
                            {codeResult.noTestCases
                              ? "This question has no test cases, so there's nothing to run your code against. Your code is still saved with your answer."
                              : codeResult.error
                              ? `Couldn't run your code: ${codeResult.error}`
                              : (codeResult.message || "Running isn't available for this language yet. Switch to JavaScript to test your solution here.")}
                          </p>
                        </div>
                      )}
                      {codeResult && !codeResult.error && codeResult.supported !== false && !codeResult.noTestCases && (
                        <div className="p-4 rounded-xl bg-slate-900 border border-slate-800 text-white text-xs space-y-2 max-h-64 overflow-y-auto">
                          <div className="flex items-center justify-between font-bold border-b border-slate-800 pb-2">
                            <span>Execution Console</span>
                            <span className={codeResult.allPassed ? "text-emerald-400 font-bold" : "text-amber-400 font-bold"}>
                              Passed {codeResult.passedCount}/{codeResult.totalTestCases} Test Cases ({codeResult.passPercentage?.toFixed(0)}%)
                            </span>
                          </div>
                          {codeResult.results?.map((r: any, idx: number) => (
                            <div key={idx} className="py-1 border-b border-slate-800/50">
                              <div className="flex items-center justify-between">
                                <span>{r.hidden ? `Hidden test ${r.testCaseIndex - (codeResult.sampleCount || 0)}` : `Example ${r.testCaseIndex}`}</span>
                                <span className={r.status === "PASSED" ? "text-emerald-400 font-bold" : "text-red-400 font-bold"}>
                                  {r.status} ({r.executionTimeMs}ms)
                                </span>
                              </div>
                              {!r.hidden && r.status === "WRONG_ANSWER" && (
                                <p className="mt-1 font-mono text-[11px] text-slate-300 break-words">
                                  Expected <span className="text-emerald-300">{JSON.stringify(r.expectedOutput)}</span>, got{" "}
                                  <span className="text-red-300">{JSON.stringify(r.actualOutput)}</span>
                                </p>
                              )}
                              {r.errorMessage && (
                                <p className="mt-1 font-mono text-[11px] text-red-300/80 break-words">{r.errorMessage}</p>
                              )}
                            </div>
                          ))}
                          {codeResult.hiddenTestsUnavailable && (
                            <p className="pt-1 text-amber-400">Hidden test cases couldn't be loaded, so only the examples were checked.</p>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                ) : isDescriptiveQuestion ? (
                  /* 50-50 DESCRIPTIVE (SHORT/LONG ANSWER) RESPONSE EDITOR */
                  <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 flex-1 h-full min-h-[500px]">
                    {/* LEFT COLUMN (50% Width) - DESCRIPTIVE QUESTION */}
                    <div className="bg-slate-50 border border-gray-200 rounded-xl p-6 flex flex-col overflow-y-auto space-y-4 shadow-2xs">
                      <div className="flex items-center justify-between border-b border-gray-200 pb-3">
                        <span className="px-2.5 py-1 text-xs font-bold bg-amber-100 text-amber-800 rounded-full uppercase tracking-wider">
                          {currentQuestion.type === 'long_answer' ? 'Long Answer' : 'Short Answer'} Question
                        </span>
                        <span className="text-xs font-semibold text-gray-500">{currentQuestion.maxMarks || 5} Marks</span>
                      </div>

                      <QuestionMarkdown text={currentQuestion.question} className="prose max-w-none text-gray-900 font-bold text-base leading-relaxed" />

                      <div className="mt-4 pt-4 border-t border-gray-200 space-y-2">
                        <h5 className="text-xs font-bold uppercase tracking-wider text-gray-500">Marking Scheme:</h5>
                        <QuestionMarkdown text={currentQuestion.explanation} className="prose prose-sm max-w-none text-xs text-gray-700 [&_p]:mb-1.5 [&_ul]:mb-0" />
                      </div>
                    </div>

                    {/* RIGHT COLUMN (50% Width) - DESCRIPTIVE ANSWER EDITOR */}
                    <div className="flex flex-col gap-3 h-full">
                      <div className="flex items-center justify-between bg-slate-900 text-white p-3 rounded-t-xl">
                        <span className="text-xs font-bold text-slate-300 uppercase tracking-wider">Your Written Answer:</span>
                        <span className="text-xs font-bold text-emerald-400">
                          {(answers[activeQuestionIdx] || "").trim().split(/\s+/).filter(Boolean).length} words
                        </span>
                      </div>
                      <div className="flex-1 border border-gray-300 bg-white rounded-b-xl overflow-hidden shadow-inner flex flex-col min-h-[350px]">
                        <textarea
                          value={answers[activeQuestionIdx] || ""}
                          onChange={(e) => handleOptionSelect(e.target.value)}
                          placeholder="Type your answer here — it will be graded against the marking scheme once you submit the exam..."
                          className="w-full h-full p-4 font-sans text-sm text-gray-900 focus:outline-none resize-none leading-relaxed flex-1"
                        />
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    {currentQuestion.options.map((opt, oIdx) => {
                      const label = String.fromCharCode(65 + oIdx);
                      const isSelected = answers[activeQuestionIdx] === opt;
                      return (
                        <button
                          key={oIdx}
                          onClick={() => handleOptionSelect(opt)}
                          className={`flex items-center text-left py-3 px-4 rounded-[5px] border transition-all ${isSelected
                              ? 'border-primary bg-primary/5'
                              : 'border-gray-200 bg-white'
                            }`}
                        >
                          <div className={`w-5 h-5 shrink-0 rounded-full border-2 flex items-center justify-center mr-4 transition-colors ${isSelected ? 'border-primary bg-primary' : 'border-gray-300 bg-white'
                            }`}>
                            {isSelected && <div className="w-2 h-2 rounded-full bg-white" />}
                          </div>
                          <div className="flex items-center gap-2 flex-1">
                            <span className="font-bold text-gray-900 text-[15px]">{label}.</span>
                            <span className="text-gray-800 text-[15px] leading-snug">{opt}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : null}
          </div>

          <div className="border-t border-gray-100 bg-white p-4 flex items-center justify-between">
            <div className="flex items-center gap-3">
              <button
                onClick={handleMarkForReview}
                className="px-6 py-2.5 border border-orange-300 text-orange-600 hover:bg-orange-50 font-bold text-sm rounded-[5px] transition-colors flex items-center gap-2"
              >
                <Flag className="w-4 h-4" /> Mark for Review
              </button>
              <button
                onClick={handleClearResponse}
                disabled={!answers[activeQuestionIdx]}
                className="px-6 py-2.5 border border-gray-300 text-gray-700 hover:bg-gray-100 disabled:opacity-50 font-bold text-sm rounded-[5px] transition-colors"
              >
                Clear Response
              </button>
            </div>

            <div className="flex items-center gap-3">
              <button
                onClick={goToPrevQuestion}
                disabled={activeQuestionIdx === 0}
                className="px-6 py-2.5 border border-primary/30 text-primary hover:bg-primary/5 disabled:opacity-50 font-bold text-sm rounded-[5px] transition-colors flex items-center gap-2"
              >
                <ChevronLeft className="w-4 h-4" /> Previous
              </button>
              <button
                onClick={handleSaveAndNext}
                className="px-8 py-2.5 bg-primary hover:bg-primary/90 text-white font-bold text-sm rounded-[5px] shadow-sm transition-all flex items-center gap-2"
              >
                Save & Next <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>

        {/* RIGHT PANEL - EXAM PROGRESS & METRICS (Desktop Only) */}
        <div className="hidden lg:flex flex-col w-80 bg-white border-l border-gray-100 shrink-0 p-5 gap-5 overflow-y-auto z-20">
          {/* Exam Progress Card */}
          <div className="bg-gray-50/50 rounded-xl p-4 space-y-4">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Exam Progress</h3>
            <div className="flex items-center gap-4">
              <div className="w-20 h-20 shrink-0">
                <CircularProgressbar
                  value={Math.round((stats.answered / (blueprint.questions || 1)) * 100)}
                  text={`${Math.round((stats.answered / (blueprint.questions || 1)) * 100)}%`}
                  styles={buildStyles({
                    textSize: "18px",
                    pathColor: "#4f46e5",
                    textColor: "#1f2937",
                    trailColor: "#f3f4f6"
                  })}
                />
              </div>
              <div className="flex-1 space-y-1 text-xs">
                <div className="flex justify-between">
                  <span className="text-gray-500">Questions:</span>
                  <span className="font-bold text-gray-900">{blueprint.questions}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Attempted:</span>
                  <span className="font-bold text-green-600">{stats.answered}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Review:</span>
                  <span className="font-bold text-orange-600">{stats.review}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-gray-500">Not Attempted:</span>
                  <span className="font-bold text-gray-600">{stats.notAttempted}</span>
                </div>
              </div>
            </div>
          </div>

          {/* Time Left Card */}
          <div className="bg-gray-50/50 rounded-xl p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Time Left</h3>
            <div className="text-2xl font-black font-mono text-gray-900 tracking-tight text-center py-2">
              {formatTime(timeLeft)}
            </div>
            <div className="w-full h-1 bg-gray-100 rounded-full overflow-hidden">
              <div 
                className={`h-full transition-all duration-300 ${timeLeft < 300 ? 'bg-red-500' : 'bg-primary'}`} 
                style={{ width: `${(timeLeft / ((blueprint.durationMinutes || 120) * 60)) * 100}%` }} 
              />
            </div>
          </div>

          {/* Quick Actions Grid */}
          <div className="bg-gray-50/50 rounded-xl p-4 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-gray-500">Quick Actions</h3>
            <div className="grid grid-cols-2 gap-2">
              <button 
                onClick={handleMarkForReview}
                className="flex items-center gap-1.5 p-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-[11px] font-bold text-gray-600 transition-colors"
              >
                <Flag className="w-3.5 h-3.5" /> Review
              </button>
              <button 
                onClick={handleClearResponse}
                className="flex items-center gap-1.5 p-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-[11px] font-bold text-gray-600 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" /> Clear
              </button>
              <button 
                className="flex items-center gap-1.5 p-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-[11px] font-bold text-gray-600 transition-colors"
              >
                <Calculator className="w-3.5 h-3.5" /> Calculator
              </button>
              <button 
                className="flex items-center gap-1.5 p-2 rounded-lg border border-gray-200 hover:bg-gray-50 text-[11px] font-bold text-gray-600 transition-colors"
              >
                <Info className="w-3.5 h-3.5" /> Instructions
              </button>
            </div>
          </div>
        </div>
      </div>
      
      {/* GLOBAL STATUS FOOTER */}
      <div className="hidden md:flex h-10 bg-gray-50 border-t border-gray-100 items-center justify-between px-6 shrink-0 text-[11px] text-gray-500 font-medium z-20">
        <div className="flex items-center gap-1.5">
          <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
          <span>Your response is autosaved every 10 seconds</span>
        </div>
        <div>Powered by AarikaAI Exam Engine</div>
        <div className="flex items-center gap-1.5">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          <span>Connection: Stable</span>
        </div>
      </div>

      {confirmSubmit && (() => {
        const unanswered = Array.from({ length: blueprint.questions }).filter((_, i) => !answers[i]).length;
        return (
          <div className="fixed inset-0 z-[130] flex items-center justify-center bg-black/50 p-4" onClick={() => setConfirmSubmit(false)}>
            <div
              role="alertdialog"
              aria-modal="true"
              aria-labelledby="submit-exam-title"
              aria-describedby="submit-exam-text"
              onClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => { if (e.key === 'Escape') setConfirmSubmit(false); }}
              className="w-full max-w-sm rounded-2xl bg-white p-6 text-left shadow-xl"
            >
              <h2 id="submit-exam-title" className="text-lg font-bold text-gray-900">Submit your test?</h2>
              <div id="submit-exam-text" className="mt-2 space-y-1 text-sm text-gray-600">
                <p>{unanswered > 0 ? `${unanswered} of ${blueprint.questions} questions ${unanswered === 1 ? 'is' : 'are'} not answered.` : 'You have answered every question.'}</p>
                {stats.review > 0 && <p>{stats.review} marked for review.</p>}
                <p>Time left: {formatTime(Math.max(0, timeLeft))}. You can&apos;t change answers after submitting.</p>
              </div>
              <div className="mt-5 flex justify-end gap-2">
                <button autoFocus onClick={() => setConfirmSubmit(false)} className="rounded-lg border border-gray-200 px-4 py-2 text-sm font-semibold text-gray-700 hover:bg-gray-50">
                  Keep going
                </button>
                <button onClick={handleSubmitExam} className="rounded-lg bg-primary px-4 py-2 text-sm font-bold text-white hover:bg-primary/90">
                  Submit test
                </button>
              </div>
            </div>
          </div>
        );
      })()}
    </div>
  );

  return mounted ? createPortal(simulatorUI, document.body) : null;
};

export default FullExamSimulator;
