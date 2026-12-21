import { beforeEach, expect, it, vi } from "vitest";
import { render } from "@testing-library/react";
import {
  defaultJobPreferences,
  emptyResume,
  type Metrics,
  type ProfileDetail,
} from "@recruit/shared";
import { ApplicationsPanel } from "@/features/applications/components/applications-panel";
import { EmailSetupPanel } from "@/features/email-application/components/email-setup-panel";
import { JobDiscovery } from "@/features/jobs/components/job-discovery";
import { MetricsPanel } from "@/features/metrics/components/metrics-panel";
import { ResumeForm } from "@/features/profile/components/resume-form";
import { TOUR_STEPS } from "./steps";

// As actions chamam a API no servidor; aqui só interessa a tela.
vi.mock("@/features/applications/actions", () => ({
  createApplicationAction: vi.fn(),
  updateApplicationAction: vi.fn(),
}));
vi.mock("@/features/email-application/actions", () => ({}));
vi.mock("@/features/jobs/actions", () => ({ extractJobAction: vi.fn() }));
vi.mock("@/features/profile/actions", () => ({
  importResumePdfAction: vi.fn(),
  importLinkedInAction: vi.fn(),
}));

beforeEach(() => {
  globalThis.IntersectionObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  } as unknown as typeof IntersectionObserver;
});

/** Cada tela do tour como quem acabou de criar o perfil vê: sem dado nenhum. */
const emptyScreens: Record<string, () => React.ReactNode> = {
  "/curriculo": () => (
    <ResumeForm
      profile={
        {
          id: "perfil",
          name: "Pessoa Exemplo",
          links: {},
          resume: emptyResume,
          history: { notes: null, exclude: [] },
        } as unknown as ProfileDetail
      }
    />
  ),
  "/vagas": () => (
    <JobDiscovery
      profileId="perfil"
      query=""
      preferences={defaultJobPreferences}
      resume={emptyResume}
      savedUrls={[]}
      savedCount={0}
      drill={{}}
    />
  ),
  "/candidaturas": () => (
    <ApplicationsPanel profileId="perfil" applications={[]} suggestions={[]} />
  ),
  "/candidaturas/por-email": () => (
    <EmailSetupPanel
      profileId="perfil"
      profileName="Pessoa Exemplo"
      setup={{
        settings: null,
        balance: { limit: 0, used: 0, remaining: 0 },
        templates: [],
        resumeFiles: [],
      }}
    />
  ),
  "/metricas": () => (
    <MetricsPanel metrics={{ active: 0, funnel: [] } as unknown as Metrics} />
  ),
};

it("são oito etapas, e a última deixa a pessoa em Vagas", () => {
  expect(TOUR_STEPS).toHaveLength(8);
  expect(TOUR_STEPS.at(-1)?.path).toBe("/vagas");
});

it.each(TOUR_STEPS.filter((step) => step.path))(
  "«$title» acha o que destacar em $path sem nada cadastrado",
  ({ path, target }) => {
    render(emptyScreens[path!]());

    expect(document.querySelectorAll(`[data-tour="${target}"]`)).toHaveLength(1);
  },
);
