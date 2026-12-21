export type Feedback = { tone: "ok" | "error"; text: string } | null;

/** Sempre montado: leitor de tela só anuncia região que já existia. */
export function FeedbackLine({ feedback }: { feedback: Feedback }) {
  return (
    <p
      role="status"
      className={`text-sm empty:hidden ${
        feedback?.tone === "error"
          ? "text-red-600 dark:text-red-400"
          : "text-emerald-700 dark:text-emerald-400"
      }`}
    >
      {feedback?.text}
    </p>
  );
}
