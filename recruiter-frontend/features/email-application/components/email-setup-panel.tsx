import Link from "next/link";
import type { EmailSetup } from "@recruit/shared";
import { ResumeFiles } from "@/features/email-application/components/resume-files";
import { SettingsForm } from "@/features/email-application/components/settings-form";
import { TemplateList } from "@/features/email-application/components/template-list";

export function EmailSetupPanel({
  profileId,
  profileName,
  setup,
}: {
  profileId: string;
  profileName: string;
  setup: EmailSetup;
}) {
  return (
    // `key`: trocar de perfil recomeça os formulários. Sem ela o texto
    // digitado num perfil continuaria na tela do outro, a um clique de salvar.
    <div key={profileId} className="flex w-full max-w-4xl flex-col gap-6">
      <div className="flex flex-col gap-1">
        <Link
          href="/candidaturas"
          className="text-sm text-zinc-500 underline underline-offset-4 dark:text-zinc-400"
        >
          Candidaturas
        </Link>
        <h1 className="text-3xl font-semibold">Candidaturas por email</h1>
        <p className="text-sm text-zinc-500 dark:text-zinc-400">
          Prepare o remetente, os PDFs e os modelos. O envio ainda não existe
          no app: nada nesta tela manda mensagem.
        </p>
      </div>

      <SettingsForm
        profileId={profileId}
        profileName={profileName}
        settings={setup.settings}
        balance={setup.balance}
      />
      <ResumeFiles profileId={profileId} files={setup.resumeFiles} />
      <TemplateList
        profileId={profileId}
        templates={setup.templates}
        files={setup.resumeFiles}
      />
    </div>
  );
}
