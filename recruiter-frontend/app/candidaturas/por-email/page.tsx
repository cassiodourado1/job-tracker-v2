import { EmailSetupPanel, getEmailSetup } from "@/features/email-application";
import { getSelectedProfile } from "@/features/profile/current-profile";

export default async function CandidaturasPorEmailPage() {
  const profile = await getSelectedProfile();

  // Sem perfil o gate mostra o modal por cima; não há o que renderizar aqui.
  if (!profile) {
    return null;
  }

  return (
    <EmailSetupPanel
      profileId={profile.id}
      profileName={profile.name}
      setup={await getEmailSetup(profile.id)}
    />
  );
}
