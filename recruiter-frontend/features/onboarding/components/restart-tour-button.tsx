"use client";

import { startTour } from "@/features/onboarding/tour-state";

export function RestartTourButton() {
  return (
    <button
      type="button"
      onClick={startTour}
      className="cursor-pointer self-start text-sm text-zinc-500 underline underline-offset-4 dark:text-zinc-400"
    >
      Rever o tour do Job Tracker
    </button>
  );
}
