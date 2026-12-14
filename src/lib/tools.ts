import type { AITool } from "@/types";

// {role}, {city} and {skill} are filled in from the user's profile.
const TOOL_TEMPLATES: AITool[] = [
  {
    id: "live_job_scraper",
    name: "Live Job Finder",
    shortName: "Job Finder",
    description: "Current openings matched to your profile, with a link to apply to each one",
    category: "campus",
    icon: "Search",
    badge: "Live jobs",
    placeholder: "Which jobs are you looking for? For example: {role} jobs in {city}...",
    samplePrompts: [
      "Show me {role} jobs in {city}.",
      "Find remote {role} jobs.",
      "Find jobs that match my profile."
    ]
  },
  {
    id: "campus_prep",
    name: "Campus Placement Engine",
    shortName: "Campus Prep",
    description: "Company-specific placement test pattern & interview prep (TCS, Infosys, Wipro, Accenture, Amazon, Google)",
    category: "campus",
    icon: "Building2",
    badge: "Popular",
    placeholder: "Ask for TCS NQT exam pattern, Aptitude mock test, or Infosys coding questions...",
    samplePrompts: [
      "Generate TCS NQT 2026 Aptitude & Reasoning mock test pattern with 5 questions.",
      "Infosys Pseudo-code & Data Structures technical assessment practice.",
      "Accenture Communication & Technical round question breakdown."
    ]
  },
  {
    id: "resume_generator",
    name: "AI Resume Builder & Tailorer",
    shortName: "Resume Gen",
    description: "Generate tailored PDF resumes, ATS keyword matching & resume sections",
    category: "resume",
    icon: "FileText",
    badge: "Essential",
    placeholder: "Generate ATS resume for Frontend Developer role or upload existing resume to tailor...",
    samplePrompts: [
      "Generate an ATS-friendly resume for a {role} role.",
      "Tailor my resume summary and bullets for a {role} job.",
      "Check my ATS keyword match for a {role} job."
    ]
  },
  {
    id: "exam_simulator",
    name: "Quiz & Exam Simulator",
    shortName: "Exam Simulator",
    description: "Interactive timed mock tests with instant scoring and detailed explanations",
    category: "exam",
    icon: "GraduationCap",
    badge: "Interactive",
    placeholder: "Specify topic (e.g. React.js, Python, System Design) to launch interactive exam...",
    samplePrompts: [
      "Create a 5-question timed quiz on {skill}.",
      "Create a mock test on the key topics for a {role} interview.",
      "Python Data Structures & Algorithms interactive assessment test."
    ]
  },
  {
    id: "skill_swot",
    name: "Skill Gap & SWOT Analyzer",
    shortName: "Skill & SWOT",
    description: "Analyze profile strengths, weaknesses, opportunities, threats & target job gaps",
    category: "analytics",
    icon: "BarChart3",
    placeholder: "Analyze my skill gap for Data Scientist or generate personal SWOT matrix...",
    samplePrompts: [
      "Generate my personal SWOT analysis for my target role, {role}.",
      "Compare my current skills with a {role} role and show my skill gaps.",
      "Which skills should I learn first to become a {role}?"
    ]
  },
  {
    id: "career_roadmap",
    name: "Career Roadmap Generator",
    shortName: "Roadmap Gen",
    description: "Step-by-step career path, timeline milestones, and learning roadmap",
    category: "career",
    icon: "MapPin",
    placeholder: "Describe target career goal (e.g. Become AI Engineer in 6 months)...",
    samplePrompts: [
      "Create a 6-month step-by-step roadmap to become a {role}.",
      "What are the next career steps after {role}?",
      "Which certifications matter most for a {role}?"
    ]
  },
  {
    id: "study_guide",
    name: "Study Guide & Revision Notes",
    shortName: "Study Guide",
    description: "Comprehensive topic revision notes, cheat sheets, and technical study guides",
    category: "study",
    icon: "BookOpen",
    placeholder: "Enter topic (e.g. Microservices, SQL Indexes) to generate study guide...",
    samplePrompts: [
      "Generate a study guide on {skill}.",
      "Make a one-page {skill} revision sheet for interviews.",
      "List the topics a {role} should revise before an interview."
    ]
  }
];

const GOAL_LABELS = /^(get a job|upskill|career transition|explore career|prepare for|build personal)/i;

/** The tools with example prompts about this user's own role, city and skill. */
export const toolsForUser = (user?: any): AITool[] => {
  const profile = user?.UserProfile || {};
  const real = (v: unknown) => {
    const t = String(v ?? "").trim();
    return t && t.length <= 60 && !GOAL_LABELS.test(t) ? t : "";
  };
  const role = real(profile.targetRole) || real(profile.currentRole) || "Software Developer";
  const city = real(String(profile.location ?? "").split(",")[0]) || "Bengaluru";
  const firstSkill = user?.UserSkills?.[0]?.Skill?.name ?? user?.skills?.[0]?.name ?? user?.skills?.[0];
  const skill = real(typeof firstSkill === "string" ? firstSkill : "");
  const article = /^[aeiou]/i.test(role) ? "an" : "a";
  const fill = (t: string) =>
    t
      .replace(/\ba \{role\}/g, `${article} {role}`)
      .replace(/\{role\}/g, role)
      .replace(/\{city\}/g, city)
      .replace(/\{skill\}/g, skill || `${role} basics`);
  return TOOL_TEMPLATES.map((tool) => ({ ...tool, placeholder: fill(tool.placeholder), samplePrompts: tool.samplePrompts.map(fill) }));
};

export const AI_TOOLS: AITool[] = toolsForUser();

export const getToolById = (id?: string, user?: any): AITool | undefined => {
  if (!id) return undefined;
  return toolsForUser(user).find((tool) => tool.id === id);
};
